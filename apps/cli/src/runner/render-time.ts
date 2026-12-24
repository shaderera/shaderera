// Where a host's render time goes (#454, #497), the same in both hosts: how long the source's
// render calls took, for how much of that time an `io.video` frame or a file (#874) was awaited, and
// how long each frame then took to be composited, read back and handed over. `render` prints it at
// the end.

/**
 * A host's render calls since the last reset: how many, their time, their io.video waits, their
 * waits on files (timeFile) while no io.video frame was awaited, and the compositor, readback and
 * hand-off of their frames.
 */
export type RenderTime = {
  renders: number
  renderMs: number
  videoMs: number
  readMs: number
  composeMs: number
}

// Read before the hosts count the wall-clock reads inside render (host.ts, worker.ts): this
// module's imports run first, so its own reads are never counted as the film's.
const now = performance.now.bind(performance)

/** Runs `run` once the work now on the thread is done: a browser's worker has no setImmediate. */
const soon: (run: () => void) => void =
  typeof setImmediate === 'function'
    ? setImmediate
    : (run) => {
        const { port1, port2 } = new MessageChannel()
        port1.onmessage = () => {
          port1.close()
          run()
        }
        port2.postMessage(null)
      }

/** When the thread is first free from now on, in ms: until then it draws, whatever is on its way. */
const whenFree = () => {
  const free = { at: Number.POSITIVE_INFINITY }
  soon(() => {
    free.at = now()
  })
  return free
}

const state = {
  renders: 0,
  renderMs: 0,
  videoMs: 0,
  readMs: 0,
  composeMs: 0,
  rendering: false,
  /** When the current render call first left the thread free. */
  free: { at: 0 },
  /** The waits of the current render call: those that ended in it, while it left the thread free. */
  video: [] as Wait[],
  files: [] as Wait[],
  /** The next render call is not counted: the first after a reset compiles its shaders. */
  skip: false,
  /** The io.video frames the latest render call asked for, in order (footageAsked). */
  asked: [] as FootageAsk[],
}

/** When a wait began and ended, in ms. */
type Wait = readonly [from: number, to: number]

/** One io.video frame a render call asked for: the clip's path and the frame's index. */
export type FootageAsk = { path: string; index: number }

/**
 * The io.video frames the latest render call asked for, in order: what review's `footage-hold`
 * check compares from one sample to the next (#521).
 */
export const footageAsked = (): FootageAsk[] => [...state.asked]

/**
 * How the film drew since the host opened (#508): it opened io.video clips, asked for their frames
 * as RGBA, returned a canvas layer (uploaded every frame), returned a GPUTexture layer, opened
 * io.image stills, asked for a still without a maxSize (#773). `check` and `render`'s frame-time
 * advice name the fast way to draw footage and stills from it.
 */
export type Drawn = {
  clips: boolean
  rgba: boolean
  canvas: boolean
  gpu: boolean
  stills: boolean
  unsized: boolean
}
const drawn: Drawn = {
  clips: false,
  rgba: false,
  canvas: false,
  gpu: false,
  stills: false,
  unsized: false,
}

/** How the film drew so far (Drawn). */
export const drawnSoFar = (): Drawn => ({ ...drawn })
/** The film opened an io.video clip. */
export const noteClip = () => {
  drawn.clips = true
}
/** The film opened an io.image still, with or without a `maxSize`. */
export const noteStill = (maxSize: number | undefined) => {
  drawn.stills = true
  if (maxSize === undefined) drawn.unsized = true
}
/** The film asked for a clip's frame in `format`. */
export const noteFootage = (format: string) => {
  if (format === 'rgba') drawn.rgba = true
}
/** The layers a render call returned: a canvas, a GPUTexture, or neither (bytes, a bitmap). */
export const noteLayers = (layers: readonly { readonly color: unknown }[]) => {
  for (const { color } of layers)
    if (typeof (color as { getContext?: unknown }).getContext === 'function') drawn.canvas = true
    else if (typeof GPUTexture !== 'undefined' && color instanceof GPUTexture) drawn.gpu = true
}

/** The time the waits cover: waits at once, or one inside another, count once. */
const covered = (waits: readonly Wait[]): number => {
  let ms = 0
  let end = 0
  for (const [from, to] of [...waits].sort((a, b) => a[0] - b[0])) {
    if (to <= end) continue
    ms += to - Math.max(from, end)
    end = to
  }
  return ms
}

/** The render calls timed since the last reset. */
export const renderTime = (): RenderTime => ({
  renders: state.renders,
  renderMs: state.renderMs,
  videoMs: state.videoMs,
  readMs: state.readMs,
  composeMs: state.composeMs,
})

/**
 * Starts the figures again (an export, after its preroll): what a kept host rendered before is
 * not this one's, and the next render call, which compiles the film's shaders, is left out.
 */
export const resetRenderTime = () => {
  state.renders = 0
  state.renderMs = 0
  state.videoMs = 0
  state.readMs = 0
  state.composeMs = 0
  state.skip = true
}

/** Runs one of the source's render calls, timed. */
export const timeRender = async <T>(run: () => Promise<T>): Promise<T> => {
  const start = now()
  state.rendering = true
  state.free = whenFree()
  state.asked = []
  state.video = []
  state.files = []
  try {
    return await run()
  } finally {
    state.rendering = false
    if (state.skip) state.skip = false
    else {
      state.renders++
      state.renderMs += now() - start
      const videoMs = covered(state.video)
      state.videoMs += videoMs
      state.readMs += covered([...state.video, ...state.files]) - videoMs
    }
  }
}

/**
 * Runs a wait and adds it to `kind`'s of the render call it ended in, if any: what `wait` does on
 * the thread at once (a font registered), then from when the thread is free, so drawing done before
 * the film awaits what it asked for is not a wait.
 */
const timeWait = async <T>(kind: 'video' | 'files', wait: () => Promise<T>): Promise<T> => {
  const add = (from: number) => {
    const to = now()
    if (state.rendering && from < to) state[kind].push([from, to])
  }
  const from = now()
  const done = wait()
  add(from)
  const free = whenFree()
  try {
    return await done
  } finally {
    add(Math.max(free.at, state.free.at))
  }
}

/**
 * Waits on an io.video frame. The time counted is the union of the waits inside render: two
 * frames awaited at once count once, and a frame asked ahead counts only inside the render call
 * it came in: a call that returned without it did not wait for it.
 * `frame`, asked inside a render call, is noted for footageAsked.
 */
export const timeVideo = async <T>(wait: () => Promise<T>, frame?: FootageAsk): Promise<T> => {
  if (frame && state.rendering) state.asked.push(frame)
  return timeWait('video', wait)
}

/**
 * Waits on a file: io.read and io.font, and what io.image, io.cache and io.bake read and write,
 * counted as timeVideo counts a frame, and as io.video's while one of its frames is awaited too.
 * What the host does with the bytes (a still or a bake frame it decodes itself, io.cache's `make`)
 * stays the film's own work.
 */
export const timeFile = <T>(wait: () => Promise<T>): Promise<T> => timeWait('files', wait)

/** A frame's timer (timeFrame). */
export type FrameTimer = {
  render: <T>(run: () => Promise<T>) => Promise<T>
  done: () => void
}

/**
 * Times one frame: its render call (timeRender), then from the call's end to `done()` (the frame
 * composited, read back and handed over) as its compositor's time. The frame whose render call is
 * left out (the first after a reset) is left out here too.
 */
export const timeFrame = (): FrameTimer => {
  let ended: number | null = null
  let counted = false
  return {
    render: async <T>(run: () => Promise<T>): Promise<T> => {
      counted = !state.skip
      try {
        return await timeRender(run)
      } finally {
        ended = now()
      }
    },
    done: () => {
      if (ended !== null && counted) state.composeMs += now() - ended
      ended = null
    },
  }
}
