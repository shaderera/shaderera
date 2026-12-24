import type { Drawn, RenderTime } from '../runner/render-time.ts'

/** Where the speed guide says how to draw footage and stills on the GPU. */
export const GPU_FOOTAGE = 'guides/speed.md, "Footage and stills on the GPU"'
/** Where the speed guide says when more hosts render faster, and to work from a fast disk. */
const EXPENSIVE = 'guides/speed.md, "Expensive films"'

/**
 * Where a render's frame time went (#454, #497): what `render` prints at its end, and `--json`
 * holds. While the encoder is idle, a host's parts (its drawing, io.video and file waits, compositor
 * and readback) over the hosts, plus the encoder's, add up to the frame time within a quarter of it
 * (docs/cli.md, "Where the time went"); a busy encoder's wait overlaps the hosts' work.
 */
export type FrameTime = {
  frames: number
  /** The hosts that took the frames: how many worked on average when some were closed for memory. */
  hosts: number
  /** The wall time of the export over its frames, in ms. */
  frameMs: number
  /** A host's render call on average, and of that the waits on io.video frames and on files, in ms. */
  renderMs: number
  videoMs: number
  readMs: number
  /** A host's compositor, readback and hand-off of the frame after the render call, in ms. */
  composeMs: number
  /** How long a frame waited on average for the encoder to take it, in ms. */
  encoderMs: number
  /** The encoder waited on the frames: writes took at most a quarter of the time. */
  encoderIdle: boolean
  /** The film's own drawing (render without its io.video and file waits) set the pace. */
  drawing: boolean
  /** The compositor, readback and hand-off set the pace. */
  compositor: boolean
  /** The waits on files set the pace. */
  files: boolean
}

/**
 * The frame time of an export of `frames` in `wallMs`, whose writes to the encoder took `writeMs`
 * in all, from each host's render time (re-checked and preroll frames are render calls too: the
 * hosts' figures are per call). A host's part sets the pace when the encoder is idle, it is the
 * largest of the drawing, the io.video waits, the file waits and the compositor, and on its hosts it
 * fills at least half the wall time. `closed`: some hosts were closed when memory ran low (#868). The
 * frames go round the hosts there are, and the one with the most renders worked all along.
 */
export const frameTime = (o: {
  frames: number
  wallMs: number
  writeMs: number
  hosts: readonly RenderTime[]
  closed?: boolean
}): FrameTime => {
  const renders = o.hosts.reduce((n, h) => n + h.renders, 0)
  const per = (ms: number) => (renders > 0 ? ms / renders : 0)
  const renderMs = per(o.hosts.reduce((n, h) => n + h.renderMs, 0))
  const videoMs = Math.min(renderMs, per(o.hosts.reduce((n, h) => n + h.videoMs, 0)))
  const readMs = Math.min(renderMs - videoMs, per(o.hosts.reduce((n, h) => n + h.readMs, 0)))
  const composeMs = per(o.hosts.reduce((n, h) => n + h.composeMs, 0))
  const frameMs = o.frames > 0 ? o.wallMs / o.frames : 0
  const most = Math.max(0, ...o.hosts.map((h) => h.renders))
  const hosts = o.closed && most > 0 ? renders / most : Math.max(1, o.hosts.length)
  const encoderIdle = o.writeMs <= o.wallMs / 4
  const own = renderMs - videoMs - readMs
  const paces = (ms: number, ...others: number[]) =>
    encoderIdle && frameMs > 0 && others.every((n) => ms > n) && ms / hosts >= frameMs / 2
  return {
    frames: o.frames,
    hosts,
    frameMs,
    renderMs,
    videoMs,
    readMs,
    composeMs,
    encoderMs: o.frames > 0 ? o.writeMs / o.frames : 0,
    encoderIdle,
    drawing: paces(own, videoMs, readMs, composeMs),
    compositor: paces(composeMs, own, videoMs, readMs),
    files: paces(readMs, own, videoMs, composeMs),
  }
}

const ms = (n: number) => `${n.toFixed(1)} ms`

/** One line: `time: 40.0 ms a frame · on the host: drawing 22.0 ms, compositor and readback 7.0 ms, …`. */
export const frameTimeLine = (t: FrameTime) =>
  `time: ${ms(t.frameMs)} a frame · ${t.hosts > 1 ? (Number.isInteger(t.hosts) ? `on each of ${t.hosts} hosts` : `on each host, ${t.hosts.toFixed(1)} at work on average`) : 'on the host'}: drawing ${ms(t.renderMs - t.videoMs - t.readMs)}, compositor and readback ${ms(t.composeMs)}, waiting on io.video ${ms(t.videoMs)}, waiting on files ${ms(t.readMs)} · ${
    t.encoderIdle
      ? `encoder idle (it took each frame in ${ms(t.encoderMs)} and waited for the next)`
      : `encoder busy (each frame waited ${ms(t.encoderMs)} for it)`
  }`

/**
 * The slow way a film draws its footage and stills, and the fast way (#508, #773), or null: it opens
 * io.video clips or io.image stills and returns a canvas layer (with io.image's `maxSize` when it
 * asked for a still without one), or asks for clips' frames as RGBA while it returns GPU layers.
 * `check` notes it, and `render` names it when the drawing or the compositor sets the pace, on a
 * host with a GPU compositor (`has.deep`).
 */
export const footageFix = (d: Drawn): string | null => {
  if (d.canvas && (d.clips || d.stills)) {
    const opens = [d.clips && 'io.video clips', d.stills && 'io.image stills']
    const fixes = [
      d.clips &&
        `ask for the clips' frames as 'yuv420p', draw them with videoTexture (@shaderera/core/gpu) on host.gpu`,
      d.stills && 'upload each still once to a GPU texture',
    ]
    const size =
      d.stills && d.unsized
        ? ' io.image was asked for a still without a maxSize: give it the largest size the film draws the still, so a large still is not decoded at full size.'
        : ''
    return `The film opens ${opens.filter(Boolean).join(' and ')} and returns a canvas layer, which is uploaded every frame: ${fixes.filter(Boolean).join(', ')}, and return GPU textures.${size} See ${GPU_FOOTAGE}.`
  }
  return d.clips && d.rgba && d.gpu
    ? `The film asks io.video for RGBA frames while it returns GPU layers: ask for 'yuv420p' and convert them with videoTexture (@shaderera/core/gpu), 1.5 bytes a pixel, not 4. See ${GPU_FOOTAGE}.`
    : null
}

/**
 * The hint naming the host's part that sets the pace, or null. `drawn`, how the film drew on its
 * hosts: with clips, stills or a canvas layer, the hint names the fast way to draw them (footageFix).
 * A film that waits on its files (#874) is told how to wait less, however it draws.
 * While the encoder is idle and no one part sets the pace (the io.video waits lead, or the parts are
 * even), a film that draws its footage the slow way still gets footageFix: it makes all three
 * smaller (#771). In the Node host (`node`), a canvas whose drawing sets the pace is drawn on the
 * CPU: the hint says so, or an idle GPU reads as a fault (#867).
 */
export const frameTimeHint = (t: FrameTime, drawn?: Drawn, node = false): string | null => {
  const fix =
    drawn &&
    (footageFix(drawn) ??
      (drawn.canvas
        ? `The film returns a canvas layer, which is uploaded every frame: draw on host.gpu and return a GPU texture. See ${GPU_FOOTAGE}.`
        : null))
  const cpu =
    node && drawn?.canvas
      ? ` Canvas2D in the Node host draws on the CPU, so an idle GPU is expected.${drawn.clips ? '' : " --host browser draws it on Chrome's GPU, often faster, with slightly different pixels."}`
      : ''
  return t.drawing
    ? fix
      ? `The film's own drawing takes most of each frame while the encoder waits.${cpu} ${fix}`
      : `The film's own drawing takes most of each frame while the encoder waits: footage and stills drawn on the CPU are the usual cause. See ${GPU_FOOTAGE}.`
    : t.compositor
      ? `The compositor and readback take most of each frame while the encoder waits: every frame's layers are composited, read back and handed to the CLI on its host, so more hosts (--workers) on idle cores, fewer layers, and layers as GPU textures rather than canvases make it faster. See ${EXPENSIVE}.${fix ? ` ${fix}` : ''}`
      : t.files
        ? `The film waits on its files for most of each frame while the encoder waits: put the project, with its .shaderera/cache, on a faster disk, give io.image the largest size the film draws a still (maxSize), and ask for the next shot's stills ahead, before the shot starts. See ${EXPENSIVE}.`
        : t.encoderIdle && t.frameMs > 0 && drawn && footageFix(drawn)
          ? `The hosts take each frame while the encoder waits. ${footageFix(drawn)}`
          : null
}

/** How the film drew on any of its hosts (Drawn), or undefined when a host could not say. */
export const drawnOn = (hosts: readonly ({ drawn?: Drawn } | undefined)[]): Drawn | undefined =>
  hosts.every((h) => h?.drawn)
    ? hosts.reduce<Drawn>(
        (all, h) => {
          const d = h?.drawn as Drawn
          return {
            clips: all.clips || d.clips,
            rgba: all.rgba || d.rgba,
            canvas: all.canvas || d.canvas,
            gpu: all.gpu || d.gpu,
            stills: all.stills || d.stills,
            unsized: all.unsized || d.unsized,
          }
        },
        { clips: false, rgba: false, canvas: false, gpu: false, stills: false, unsized: false },
      )
    : undefined
