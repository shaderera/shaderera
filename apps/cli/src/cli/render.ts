import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  exportFrames,
  frameTimes,
  type Manifest,
  NotDeterministic,
  type Sink,
} from '@shaderera/core'
import { type LightLevels, toSrt, toVtt, windowCaptions } from '@shaderera/core/host'
import {
  chunkFrames,
  type FrameInput,
  isHdr,
  makePlan,
  mostLight,
  readPlan,
  renderChunk,
  valuesOf,
} from '../deliver/chunks.ts'
import { removePartials } from '../deliver/claim.ts'
import { preflightChunk, preflightPng } from '../deliver/disk.ts'
import { exportFinishing } from '../deliver/finishing.ts'
import { renderReusing } from '../deliver/reuse.ts'
import { refuseSoftware } from '../node/adapter.ts'
import type { Child, ClockReads } from '../node/child.ts'
import { memoryLine, peakMemory, watchMemory } from '../node/host-memory.ts'
import { outside } from '../node/inside.ts'
import { frameError, openHosts, reopening } from '../node/open-host.ts'
import type { Project } from '../node/project.ts'
import { findProject } from '../node/project.ts'
import { retriesOf, withRetries } from '../node/retry.ts'
import {
  checkHdr10Delivery,
  DELIVERY_FLAGS,
  deliveryOf,
  openJob,
  readJob,
  safeName,
  videoOptionsOf,
  windowOf,
} from '../project/jobs.ts'
import { outputRequirements, readRequirements } from '../project/requirements.ts'
import { releaseFrozen, save } from '../project/revisions.ts'
import type { Drawn } from '../runner/render-time.ts'
import { childOptions, draftArgs, open, parseRendering, timesOf } from './args.ts'
import { clockOf, clockWarning } from './clock.ts'
import {
  bitsPerSecond,
  CODECS,
  type Codec,
  canEncode,
  containerOf,
  ENCODERS,
  type Encoder,
  FfmpegError,
  ffmpegArgs,
  ffmpegSink,
  forgetEncoder,
  type HdrEncoder,
  hardwareEncoder,
  hasHevcNvenc,
  hdr10Args,
  type Input,
  keptEncoder,
  type Loudness,
  loudnessLine,
  masteringOf,
  measureLoudness,
  type Probe,
  probe,
  probeLine,
  type Quality,
  requireFfmpeg,
  requireFrames,
  requireHdr10,
  requireHdr10Ffmpeg,
} from './ffmpeg.ts'
import { EXIT, found } from './findings.ts'
import { drawnOn, type FrameTime, frameTime, frameTimeHint, frameTimeLine } from './frame-time.ts'
import { linkedWarning } from './linked.ts'
import { mixWav, openMix } from './mix.ts'
import { blackFrame, fileTimecode, prerollOf, prerollTimes, writePreroll } from './preroll.ts'
import { stoppable, stopRenders } from './render-stop.ts'

/**
 * How many hosts an export uses by default (decision 0007): up to 4, two cores left free, at
 * least 30 frames each; one for a sequential source, which cannot be split.
 */
export const defaultWorkers = (manifest: Project['manifest'], frames: number): number =>
  manifest.sequential
    ? 1
    : Math.max(1, Math.min(4, availableParallelism() - 2, Math.floor(frames / 30)))

/** Options a video export shares with jobs and batches: what file, at what rate, with what sound. */
export type VideoOptions = {
  /** `h264` (an mp4; the default) or ProRes (a mov with PCM audio). */
  codec?: Codec
  /** H.264: a constant bitrate such as `15M` (a floor and a ceiling: CTV). */
  bitrate?: string
  /** H.264: a ceiling on the crf's bitrate such as `10M` (DOOH). */
  maxrate?: string
  /** `false`: an mp4 with no edit list, its audio trimmed by the AAC priming (ffmpegArgs). */
  editList?: boolean
  /** One WAV per clip `group` beside the file (`<name>.stems/<group>.wav`), summing to the mix. */
  stems?: boolean
}

/** The file name extension of a codec's container. */
export const extensionOf = (codec: Codec = 'h264') => (codec === 'h264' ? '.mp4' : '.mov')

/**
 * Refuses an `--out` whose extension the film's codec has no file for, before anything opens (#873):
 * containerOf would write its own container under any other name. The extensions are the ones
 * ffmpeg 9.0 writes whole. An mkv has no `hvc1` tag for HDR10's HEVC, and without an edit list it
 * still skips the AAC priming the mix was trimmed by, so its sound comes 21 ms early.
 */
export const checkOut = (out: string, o: VideoOptions, hdr10 = false) => {
  const prores = (o.codec ?? 'h264') !== 'h264'
  const mkv = prores || (!hdr10 && o.editList !== false)
  const names = [...(prores ? [] : ['.mp4', '.m4v']), '.mov', ...(mkv ? ['.mkv'] : [])]
  if (names.includes(extname(out).toLowerCase())) return
  const film = prores ? 'a ProRes film' : hdr10 ? 'an HDR10 HEVC film' : 'an H.264 film'
  const listed = `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`
  throw new Error(
    `--out ${out}: ${film}${o.editList === false ? ' without an edit list' : ''} is a ${listed} file. Write --out ${named(out, extensionOf(o.codec))}${extname(out).toLowerCase() === '.wav' ? ', or render the sound alone with render --audio-only' : ''}.`,
  )
}

/** `out` with another extension: the name a refusal gives. */
const named = (out: string, ext: string) =>
  `${out.replace(/\.[^./\\]*$/, '').replace(/(^|[/\\])$/, '$1film')}${ext}`

/**
 * What a default file name adds for a window that is not the whole film (#466): its seconds, so
 * `--from 4 --to 6.5` writes `<name>-4.0-6.5.mp4` beside the full film instead of over it.
 */
export const windowParts = (from: number, to: number, duration: number): string[] =>
  from <= 0 && to >= duration ? [] : [from.toFixed(1), to.toFixed(1)]

/**
 * The file an export writes: `out`, or `out/<the project's name>[-<name>…][-<window>]<ext>`. Refused
 * in the project but not in out/: anywhere else there, it would be saved into every later revision.
 */
const fileOf = (
  { root, manifest }: Project,
  o: { out?: string; name?: readonly string[]; from: number; to: number },
  ext: string,
): string => {
  const out = o.out
    ? resolve(root, o.out)
    : join(
        root,
        'out',
        `${[basename(root), ...(o.name ?? []), ...windowParts(o.from, o.to, manifest.duration)].join('-')}${ext}`,
      )
  if (!outside(root, out) && outside(join(root, 'out'), out))
    throw new Error(
      `${out} is in the project but not in out/: render to out/ or outside the project, since every other file in it is saved into each revision.`,
    )
  return out
}

/** Checks options given on the command line or in a job, before anything renders. */
export const checkVideoOptions = (o: VideoOptions) => {
  if (o.codec !== undefined && !CODECS.includes(o.codec))
    throw new Error(`A codec is ${CODECS.join(', ')}, not ${String(o.codec)}.`)
  if (o.bitrate !== undefined) bitsPerSecond(o.bitrate)
  if (o.maxrate !== undefined) bitsPerSecond(o.maxrate)
  if (o.bitrate !== undefined && o.maxrate !== undefined)
    throw new Error('--bitrate is a constant rate already: give it or --maxrate, not both.')
  if ((o.codec ?? 'h264') !== 'h264' && (o.bitrate || o.maxrate || o.editList === false))
    throw new Error('--bitrate, --maxrate and --no-edit-list are for H.264 in an mp4.')
}

/**
 * Exports [from, to] to an mp4 (H.264) or a mov (ProRes) with ffmpeg; returns the file, frame count
 * and seconds, the file as probed and its sidecars. The file is written as `<out>.<pid>.partial` and
 * renamed to `out` only once complete and probed, so `out` holds the previous film or nothing until
 * then; a render that fails (a source that fails exportFrames's determinism check, a host error,
 * `signal` aborted) leaves no `.partial` and `out` as it was. With `workers` > 1 and `more`, frames are spread over that many hosts
 * (`child` and ones `more` opens) and written in order; the hosts `more` opened are closed here. A
 * host that composites on the GPU hands ffmpeg yuv420p for H.264 and 16-bit RGBA for ProRes.
 * A source with `captions()` gets `<name>.srt` and `<name>.vtt` beside the file.
 *
 * Hosts that render `hdr10` (`has.p010`, decision 0023) make an HDR10 mp4 (HEVC Main 10 from P010)
 * or mov (ProRes from the R'G'B' codes) with the manifest's mastering display and the light levels
 * measured from every frame. The levels are known
 * only after the last frame, so the frames go first into one lossless chunk beside the file
 * (`<out>.<pid>.chunks/`, removed after) and are encoded once from it, as `assemble` encodes a plan.
 */
const exportOnce = async (
  project: Project,
  child: Child,
  o: VideoOptions & {
    from?: number
    to?: number
    out?: string
    /**
     * Without `out`, the words after the project's name in the file's name (a variant's, `draft`):
     * such a file goes beside the main film's, never over it.
     */
    name?: readonly string[]
    quality?: Quality
    crf?: number
    /** Each frame written; with `'recheck'`, each frame the determinism re-check rendered again. */
    onFrame?: (i: number, n: number, phase?: 'recheck') => void
    workers?: number
    more?: () => Promise<Child>
    /**
     * Hosts opened already besides `child` (opened with it, so their opens overlap): the frames go
     * round them instead of `workers` from `more`, and the caller closes them.
     */
    hosts?: readonly Child[]
    /**
     * The number of hosts was asked for (--workers): all stay when memory runs low, with a warning.
     * Otherwise hosts after the first are closed then (watchMemory).
     */
    keep?: boolean
    /**
     * By default a GPU's H.264 encoder for a review where this machine has one, x264 for a master
     * or without; for HDR10, NVIDIA's HEVC for a review where it works here, x265 for a master or
     * without.
     */
    encoder?: Encoder | HdrEncoder
    /** `false`: no audio stream, whatever the source's clips (a silent DOOH placement, say). */
    audio?: boolean
    /** A loudness to bring the mix to, in LUFS integrated, by one constant gain (openMix). */
    loudness?: number
    /**
     * Frames rendered already (a plan's chunks), in order and in this input format: encoded as
     * they are instead of rendered here. `child` still gives the sound and the captions. P010
     * frames come with their chunks' light levels, the most of each.
     */
    frames?: {
      input: FrameInput
      count: number
      read: () => AsyncIterable<Uint8Array>
      light?: LightLevels
    }
    /** Stops the render between frames (Ctrl-C): it fails as any other error does. */
    signal?: AbortSignal
    /** The revision that made the film, tagged on the file (`shaderera_revision`). */
    revision: string
  },
): Promise<{
  out: string
  frames: number
  seconds: number
  workers: number
  /** `x264`, a GPU encoder, or `prores` for a mov; `x265` or `nvenc` (HEVC) for HDR10. */
  encoder: Encoder | HdrEncoder | 'prores'
  /**
   * Bits a channel the frames reached the encoder with: 16 from the GPU compositor for ProRes, 10
   * for HDR10.
   */
  bits: 8 | 10 | 16
  /** An HDR10 file's light levels as measured (cd/m²), before `-content_light` rounds them up. */
  light?: LightLevels
  /** The file's audio, measured (EBU R128); null without audio. */
  loudness: Loudness | null
  /** The constant gain a requested loudness applied, in dB. */
  gainDb?: number
  /** The file as ffprobe and its boxes report it: codec, bitrate, colour tags, edit list. */
  probe: Probe
  /** The stems written, one per group (with `stems`). */
  stems?: string[]
  /** The caption sidecars written (a source with captions). */
  captions?: string[]
  /** Wall-clock reads inside render, over every host (counted, never blocked). */
  clock: ClockReads
  /** The most memory a host held, in bytes (peakMemory); none in the browser host. */
  peakMemory?: number
  /** Where the frame time went (#454); none for frames rendered before the encode (hdr10, chunks). */
  time?: FrameTime
  /** How the film drew on its hosts (#508), with `time`: the advice names the fast way from it. */
  drawn?: Drawn
}> => {
  checkVideoOptions(o)
  const { root, manifest } = project
  const codec = o.codec ?? 'h264'
  const prores = codec !== 'h264'
  // The hosts render hdr10, or the frames rendered already are an hdr10 render's.
  const hdr = o.frames ? isHdr(o.frames.input) : child.has.p010 === true
  const review = (o.quality ?? 'review') === 'review'
  const { width, height } = manifest
  let encoder: Encoder | HdrEncoder | 'prores'
  if (hdr) {
    checkHdr10Delivery({ format: prores ? codec : 'mp4', bitrate: o.bitrate, maxrate: o.maxrate })
    requireHdr10Ffmpeg()
    if (!manifest.hdr10) throw new Error('An hdr10 render needs the hdr10 block in shaderera.json.')
    if (o.encoder === 'x264' || o.encoder === 'qsv' || o.encoder === 'amf')
      throw new Error(
        `${o.encoder} encodes H.264: an HDR10 mp4 is HEVC, encoded with x265 or nvenc.`,
      )
    encoder = prores
      ? 'prores'
      : (o.encoder ?? (review && hasHevcNvenc(width, height) ? 'nvenc' : 'x265'))
    if (encoder === 'nvenc' && !hasHevcNvenc(width, height))
      throw new Error(
        'This ffmpeg cannot encode 10-bit HEVC with NVENC here (no NVIDIA GPU, or no driver for it).',
      )
  } else {
    if (o.encoder === 'x265')
      throw new Error('x265 encodes HEVC for HDR10 (--hdr10); an SDR mp4 is H.264.')
    const rated = Boolean(o.bitrate || o.maxrate)
    encoder = prores
      ? 'prores'
      : (o.encoder ??
        (review ? ((await hardwareEncoder(width, height, { rated })) ?? 'x264') : 'x264'))
    if (encoder !== 'prores' && encoder !== 'x264' && !(await canEncode(encoder, width, height)))
      throw new Error(
        `This ffmpeg cannot encode with ${encoder} here (no such GPU, or no driver for it).`,
      )
  }
  requireFfmpeg()
  const from = o.from ?? 0
  const to = o.to ?? manifest.duration
  // A declared preroll comes before `from`: the file, its sound and its captions start at `head`.
  const preroll = prerollOf(manifest)
  const head = from - preroll.seconds
  const out = fileOf(project, { out: o.out, name: o.name, from, to }, extensionOf(codec))
  mkdirSync(dirname(out), { recursive: true })
  // Named by the process: two renders to one out never write one file or remove each other's.
  const partial = `${out}.${process.pid}.partial`
  // What renders of this out that died (killed, the power cut) left, half written. A film ffprobe
  // reads is one that finished but could not replace out (below): it is kept, and named.
  removePartials(out, '.partial', false, (file) => {
    try {
      probe(file)
    } catch {
      return false
    }
    console.warn(
      `! ${file} is a finished film an earlier render could not move into place: rename it to ${out} to keep it.`,
    )
    return true
  })
  const clips = o.audio === false ? [] : ((await child.audio()) ?? [])
  // The mix's temporary files go in the finally (or with its own throw).
  const mix = openMix(root, clips, { from: head, to }, { loudness: o.loudness })
  const workers = manifest.sequential || !o.more ? 1 : Math.max(1, Math.floor(o.workers ?? 1))
  const start = performance.now()
  const base = out.replace(/\.[^./\\]+$/, '')
  const sidecars: string[] = []
  // Everything that can throw is inside the try, so the hosts opened here are always closed.
  let opened: Child[] = []
  // The finished film when only its rename failed; stems this render began to write.
  let finished = false
  let stemsWritten = false
  // A plain HDR10 render's one chunk, measured before the encode.
  const chunks = `${out}.${process.pid}.chunks`
  try {
    if (!o.hosts) opened = await openHosts(o.more as () => Promise<Child>, workers - 1, workers)
    const all = [child, ...(o.hosts ?? opened)]
    // An encode tried again goes on without the hosts closed for memory.
    const hosts = all.filter((h) => !h.retired) as [Child, ...Child[]]
    const memory = watchMemory(hosts, { keep: o.keep === true })
    let rendered = o.frames
    // An hdr10 render's frames: P010 for HEVC, the R'G'B' codes for ProRes.
    const hdrInput = prores ? 'rgb10' : 'p010'
    if (hdr && !rendered) {
      // What renders of this out that died left of their chunks.
      removePartials(out, '.chunks')
      const plan = makePlan(
        {
          name: basename(base),
          id: o.revision,
          output: { width, height, fps: manifest.fps, from, to },
        },
        hdrInput,
        1,
      )
      const record = await renderChunk(hosts, plan, 0, chunks, o.onFrame, o.signal, o.keep)
      rendered = {
        input: hdrInput,
        count: record.frames,
        read: () => chunkFrames(plan, chunks),
        ...(record.light ? { light: record.light } : {}),
      }
    }
    // Every host must give the same bytes in the same format.
    const input: FrameInput = rendered
      ? rendered.input
      : prores
        ? hosts.every((h) => h.has.deep)
          ? 'rgba64'
          : 'rgba'
        : hosts.every((h) => h.has.yuv)
          ? 'yuv420p'
          : 'rgba'
    const timecode =
      manifest.timecode || preroll.frames
        ? { timecode: fileTimecode(manifest, from, preroll.frames) }
        : {}
    // AAC's priming (1024 samples), cut from the mix when the mp4 has no edit list to skip it.
    const audio = mix.encode(!prores && o.editList === false)
    if (hdr && !rendered?.light)
      throw new Error('HDR10 frames came without their light levels: render them again.')
    // HDR10: the mastering display declared, and the light of every frame the file holds.
    const hdr10 = hdr
      ? {
          display: masteringOf((manifest.hdr10 as NonNullable<Manifest['hdr10']>).mastering),
          light: mostLight([
            ...(rendered?.light ? [rendered.light] : []),
            ...(await prerollLight(child, {
              ...preroll,
              from,
              fps: manifest.fps,
              input: hdrInput,
            })),
          ]),
        }
      : undefined
    const args = hdr10
      ? hdr10Args({
          width,
          height,
          fps: manifest.fps,
          from: head,
          to,
          ...timecode,
          out: partial,
          container: containerOf(out, codec),
          quality: o.quality,
          crf: o.crf,
          audio,
          input: hdrInput,
          ...(prores ? { codec } : { encoder: encoder as HdrEncoder }),
          display: hdr10.display,
          levels: { maxCLL: hdr10.light.maxCll, maxFALL: hdr10.light.maxFall },
          ...(o.editList === false ? { editList: false } : {}),
          revision: o.revision,
        })
      : ffmpegArgs({
          ...manifest,
          from: head,
          to,
          ...timecode,
          out: partial,
          container: containerOf(out, codec),
          quality: o.quality,
          crf: o.crf,
          audio,
          input: input as Input,
          codec,
          ...(prores ? {} : { encoder: encoder as Encoder }),
          ...(o.bitrate ? { bitrate: o.bitrate } : {}),
          ...(o.maxrate ? { maxrate: o.maxrate } : {}),
          ...(o.editList === false ? { editList: false } : {}),
          revision: o.revision,
        })
    const sink = ffmpegSink(args, input, codec !== 'prores-4444', { handOver: true })
    await writePreroll(sink, {
      ...preroll,
      from,
      fps: manifest.fps,
      black: () => blackFrame(input, width, height),
      render: async (t) => (await child.render(t, 'final', input)).pixels,
    })
    // Where the frame time went (frameTime): counted from the first frame written, so the preroll,
    // the hosts' earlier calls and the first frame's shader compiles are left out. Best effort: a
    // host that cannot say leaves the figures out, never the render.
    const timing = !rendered && (await resetProfiles(hosts))
    let writeMs = 0
    let exported = performance.now()
    let timed = 0
    const { frames } = rendered
      ? // A plain HDR10 render counted its frames as it rendered them into its chunk.
        await encodeFrames(sink, rendered, o.frames ? o.onFrame : undefined, o.signal)
      : await exportFrames({
          fps: manifest.fps,
          from,
          to,
          // exportFrames sends the frames round the hosts, and splits its re-check between them.
          render: async (t, host) => {
            memory.asked(t, host)
            try {
              return (await (hosts[host] as Child).render(t, 'final', input)).pixels
            } catch (error) {
              throw frameError(error, t, manifest.fps, memory.active())
            }
          },
          inspect: child.has.inspect ? (t, host) => (hosts[host] as Child).inspect(t) : undefined,
          sequential: Boolean(child.has.sequential),
          values: valuesOf(input),
          sink: {
            ...sink,
            write: async (pixels) => {
              const asked = performance.now()
              try {
                await sink.write(pixels)
              } finally {
                writeMs += performance.now() - asked
              }
            },
          },
          onFrame: (i, n, t) => {
            memory.written(i, n, t)
            if (timed++ === 0) {
              exported = performance.now()
              writeMs = 0
            }
            o.onFrame?.(i, n)
          },
          onRecheck: o.onFrame && ((i, n) => o.onFrame?.(i, n, 'recheck')),
          signal: o.signal,
          ahead: hosts.length * 2,
          hosts: memory.active,
        })
    await memory.settled()
    const profiles = timing && timed > 1 ? await profilesOf(hosts) : null
    const time = profiles
      ? frameTime({
          frames: timed - 1,
          wallMs: performance.now() - exported,
          writeMs,
          hosts: profiles.map((p) => p.time),
          closed: hosts.some((h) => h.retired),
        })
      : undefined
    const probed = probe(partial)
    requireFrames(out, probed, preroll.frames + frames)
    if (hdr10) {
      const note = requireHdr10(
        out,
        probed,
        hdr10.display,
        { maxCLL: hdr10.light.maxCll, maxFALL: hdr10.light.maxFall },
        prores ? codec : 'hevc',
        prores ? {} : { encoder: encoder as HdrEncoder, quality: o.quality },
      )
      if (note) console.warn(`! ${note}`)
    }
    const loudness = mix.clips.length > 0 ? measureLoudness(partial) : null
    try {
      renameSync(partial, out)
    } catch (error) {
      // Windows refuses to replace a file another program holds open (a player showing the last
      // film): the new one is finished, so it is kept, never thrown away.
      finished = true
      throw new Error(
        `The film is finished, but ${out} could not be replaced (${(error as NodeJS.ErrnoException).code}): is it open in another program? The new film is ${partial}; close ${out} and rename it.`,
      )
    }
    // The previous film's captions and stems go with it: this render writes its own, if any.
    for (const f of [`${base}.srt`, `${base}.vtt`, `${base}.stems`])
      rmSync(f, { recursive: true, force: true })
    stemsWritten = o.stems === true && mix.clips.length > 0
    const stems = stemsWritten ? mix.stems(`${base}.stems`) : undefined
    const clock = await clockOf(all)
    const peak = await peakMemory(all)
    const captions = await child.captions()
    if (captions) {
      const cues = windowCaptions(captions, head, to)
      writeFileSync(`${base}.srt`, toSrt(cues))
      writeFileSync(`${base}.vtt`, toVtt(cues))
      sidecars.push(`${base}.srt`, `${base}.vtt`)
    }
    return {
      out,
      frames,
      seconds: (performance.now() - start) / 1000,
      workers: hosts.length,
      encoder,
      bits: input === 'rgba64' ? 16 : isHdr(input) ? 10 : 8,
      ...(hdr10 ? { light: hdr10.light } : {}),
      loudness,
      ...(mix.level ? { gainDb: mix.level.gainDb } : {}),
      probe: probed,
      clock,
      ...(peak ? { peakMemory: peak } : {}),
      ...(time ? { time } : {}),
      // Without a GPU compositor a canvas is not uploaded, and there is no videoTexture: no advice.
      ...(time && profiles && child.has.deep ? { drawn: drawnOn(profiles) } : {}),
      ...(stems ? { stems } : {}),
      ...(sidecars.length ? { captions: sidecars } : {}),
    }
  } catch (error) {
    if (!finished) rmSync(partial, { force: true })
    for (const f of sidecars) rmSync(f, { force: true })
    // Only stems this render wrote: the previous film's stay with it.
    if (stemsWritten) rmSync(`${base}.stems`, { recursive: true, force: true })
    // A refused export leaves the previous film in place: say so, so it is not taken for this one.
    if (error instanceof NotDeterministic && existsSync(out))
      error.message += ` ${out} still holds the previous export, from ${statSync(out).mtime.toLocaleString()}.`
    throw error
  } finally {
    await Promise.all(opened.map((h) => h.close()))
    mix.close()
    rmSync(chunks, { recursive: true, force: true })
  }
}

/**
 * The film's sound alone (`render --audio-only`): the mix as the WAV a png job's `audio.wav` is
 * (mixWav), over the window a video of it has, the preroll included, so its stems are the bytes
 * `render --stems` writes. No frame is drawn. The files are written under other names and moved into
 * place once whole, so a run that fails, is stopped, or finds no sound leaves the previous ones.
 */
const exportSound = async (
  project: Project,
  child: Child,
  o: {
    from?: number
    to?: number
    out?: string
    name?: readonly string[]
    stems: boolean
    loudness?: number
    signal: AbortSignal
  },
) => {
  const start = performance.now()
  const { from = 0, to = project.manifest.duration, signal } = o
  const window = { from: from - prerollOf(project.manifest).seconds, to }
  const out = fileOf(project, { out: o.out, name: o.name, from, to }, '.wav')
  const stems = out.replace(/\.[^./\\]+$/, '.stems')
  // A film can compute its sound for minutes: a stop does not wait for it.
  signal.throwIfAborted()
  const stopped = new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
  )
  const clips = (await Promise.race([child.audio(), stopped])) ?? []
  mkdirSync(dirname(out), { recursive: true })
  const made = { wav: `${out}.${process.pid}.partial`, stems: `${stems}.${process.pid}.partial` }
  for (const f of [out, stems]) removePartials(f, '.partial')
  try {
    let mixed: ReturnType<typeof mixWav>
    try {
      mixed = mixWav(project.root, clips, window, {
        out: made.wav,
        ...(o.stems ? { stems: made.stems } : {}),
        ...(o.loudness === undefined ? {} : { loudness: o.loudness }),
      })
    } finally {
      // ffmpeg held this process: a stop asked meanwhile is heard now, before anything is replaced,
      // and is the reason when Ctrl-C ended ffmpeg too.
      await sleep(50)
      signal.throwIfAborted()
    }
    if (mixed.clips.length === 0 || mixed.loudness?.truePeak === Number.NEGATIVE_INFINITY)
      throw new Error(`The film makes no sound from ${from} to ${to} s: nothing was written.`)
    // The WAV moves last, so whatever cannot be replaced, the previous files are put back together.
    const previous = `${stems}.${process.pid}.previous`
    let file = stems
    try {
      if (o.stems) {
        if (existsSync(stems)) renameSync(stems, previous)
        renameSync(made.stems, stems)
      }
      file = out
      renameSync(made.wav, out)
    } catch (error) {
      if (o.stems && !existsSync(made.stems)) rmSync(stems, { recursive: true, force: true })
      if (existsSync(previous)) renameSync(previous, stems)
      throw new Error(
        `${file} could not be replaced (${(error as NodeJS.ErrnoException).code}): is it open in another program? Close it and render the sound again.`,
      )
    }
    rmSync(previous, { recursive: true, force: true })
    const { loudness, gainDb } = mixed
    return {
      out,
      seconds: (performance.now() - start) / 1000,
      loudness,
      ...(gainDb === undefined ? {} : { gainDb }),
      ...(mixed.stems ? { stems: mixed.stems.map((f) => join(stems, basename(f))) } : {}),
    }
  } finally {
    for (const f of Object.values(made)) rmSync(f, { recursive: true, force: true })
  }
}

/** Starts every host's profile again; false when one cannot (its figures are then left out). */
const resetProfiles = (hosts: readonly Child[]) =>
  Promise.all(hosts.map((h) => h.profile(true))).then(
    () => true,
    () => false,
  )

/** Every host's profile, or null when one cannot give it: a finished render never fails on it. */
const profilesOf = (hosts: readonly Child[]) =>
  Promise.all(hosts.map((h) => h.profile())).catch(() => null)

/**
 * When a GPU's H.264 encoder was picked from a kept yes (canEncode) and its ffmpeg exits with an
 * error (encoderFailed), the outcome decides whether it was the encoder:
 *
 * - ffmpeg names the encoder (encoderRefused): the yes is dropped and the film is rendered again
 *   once, with the next encoder found (x264 at the last), saying so on stderr.
 * - It does not (a new driver's words, an output it cannot write): the film is rendered once with
 *   x264, the yes kept. If x264 renders it, it was the encoder: the yes is dropped, saying so. If
 *   x264 fails too, it was not: the first error is thrown and the encoder kept.
 *
 * Never for HDR10, whose HEVC NVENC is asked apart (hasHevcNvenc) and never kept.
 */
const exportFallingBack: typeof exportOnce = async (project, child, o) => {
  const { width, height } = project.manifest
  const auto =
    o.encoder === undefined &&
    (o.codec ?? 'h264') === 'h264' &&
    !(o.frames ? o.frames.input === 'p010' : child.has.p010 === true) &&
    (o.quality ?? 'review') === 'review'
  const picked = auto
    ? await hardwareEncoder(width, height, { rated: Boolean(o.bitrate || o.maxrate) })
    : undefined
  try {
    return await exportOnce(project, child, o)
  } catch (error) {
    if (!picked || !encoderFailed(error) || !keptEncoder(picked, width, height)) throw error
    if (encoderRefused(error)) {
      forgetEncoder(picked, width, height)
      console.warn(`! ${picked} failed where it worked before: rendering again without it.`)
      return exportOnce(project, child, o)
    }
    console.warn(`! ${picked} failed and ffmpeg did not say it was the encoder: trying x264 once.`)
    let done: Awaited<ReturnType<typeof exportOnce>>
    try {
      done = await exportOnce(project, child, { ...o, encoder: 'x264' })
    } catch {
      // x264 fails too: not the encoder. The first error says what went wrong.
      throw error
    }
    forgetEncoder(picked, width, height)
    console.warn(`! ${picked} failed where it worked before and x264 did not: dropped it.`)
    return done
  }
}

/**
 * An encoder ffmpeg that exited with a code other than 0 with the GPU encoder's own words in what
 * it said (encoderSaid): the encoder refused (a GPU or driver gone). Any other failure (an output
 * that cannot be written, a bad option) keeps the encoder. Not a stall, a signal or an exit with
 * 0 while frames still came (ffmpeg's input ended early): those go to `--retries` only
 * (transientEncoder).
 */
export const encoderRefused = (error: unknown): boolean =>
  encoderFailed(error) && (error as FfmpegError).encoder

/** An encoder ffmpeg that exited with a code other than 0 (not a stall, a signal or 0). */
export const encoderFailed = (error: unknown): boolean =>
  error instanceof FfmpegError && error.reason === 'exit' && error.code !== null && error.code !== 0

/**
 * An encoder failure a second try may not repeat: ffmpeg stalled, or exited with 0 while frames
 * were still coming (a demuxer out of memory ends its input), out of memory (AVERROR(ENOMEM): -12;
 * 244 as a POSIX exit status), crashed (a Windows NTSTATUS, 0xC0000000 up) or was ended by a
 * signal. Any other code (a bad option, a missing file) fails the same way again.
 */
export const transientEncoder = (error: unknown): boolean => {
  if (!(error instanceof FfmpegError)) return false
  if (error.reason === 'stall') return true
  const c = error.code
  return (
    c === null ||
    c === 0 ||
    c === -12 ||
    c === 244 ||
    // Signed, as FfmpegError holds it: 0xC0000000 to 0xC0FFFFFF.
    (c >= -0x40000000 && c < -0x3f000000)
  )
}

/**
 * Exports the film (exportOnce, with exportFallingBack's GPU encoder fallback), its window checked
 * first (windowOf). With `retries`, an encode that fails transiently (transientEncoder) is done
 * again from the start, up to that many times (withRetries): the frames are rendered again (or read
 * again from a plan's chunks), and give the same bytes.
 */
export const exportVideo = async (
  project: Project,
  child: Child,
  o: Parameters<typeof exportOnce>[2] & { retries?: number },
): ReturnType<typeof exportOnce> => {
  // Before ffmpeg runs: its refusal of a bad window would read as the GPU encoder's.
  windowOf(project.manifest, o.from, o.to)
  const { retries = 0, ...rest } = o
  return withRetries(() => exportFallingBack(project, child, rest), {
    retries,
    transient: transientEncoder,
    what: 'The encode',
    how: 'from the first frame',
    ...(o.signal ? { signal: o.signal } : {}),
  })
}

/**
 * The light of a preroll the source fills (an hdr10 render's), rendered once to be measured before
 * the encode starts; none for black.
 */
const prerollLight = async (
  child: Child,
  o: {
    frames: number
    fill: 'black' | 'source'
    from: number
    fps: number
    input: 'p010' | 'rgb10'
  },
): Promise<LightLevels[]> => {
  if (o.fill !== 'source') return []
  const light: LightLevels[] = []
  for (const t of prerollTimes(o)) {
    const r = await child.render(t, 'final', o.input)
    if (r.light) light.push(r.light)
  }
  return light
}

/**
 * `shaderera render [--job name|file] [--variant name] [--from s] [--to s] [--out path] [--crf 18]
 * [--format mp4|prores-hq|prores-4444] [--master] [--bitrate r | --maxrate r] [--no-edit-list] [--stems]
 * [--progress] [--trusted] [--workers n] [--encoder name] [--no-audio] [--loudness LUFS]
 * [--hdr10] [--draft [height]] [--force] [--retries n]`. --draft [height]: a review render at draftSize (360 px high by default, never above the film's size) at full fps, to out/<name>-draft.mp4; never with --job. --force: a chunk or png job that the disk-space preflight
 * (deliver/disk.ts) refuses goes ahead. --hdr10: an HDR10 mp4 (HEVC Main 10, decision 0023), or a ProRes mov with --format,
 * of a film whose shaderera.json has `hdr10`, rendered on the GPU through one lossless chunk; a job
 * asks for it when it is made
 * (`shaderera job --hdr10`). --retries: a frame a host failed transiently (crashed, timed out, lost its
 * device) is rendered again on a reopened host, and a transient encoder failure encodes again,
 * up to n times each, with backoff (none by default).
 * --audio-only: the mix alone, as a WAV (exportSound): no frame drawn, no revision saved, one host.
 * --no-audio: no audio stream (or audio.wav), whatever the source's clips. --loudness: bring the
 * mix to that integrated loudness by one constant gain; the true peak is reported, never limited. --workers: how many hosts
 * render frames at once (defaultWorkers; 1 for a sequential source). --encoder (ENCODERS, or x265
 * for --hdr10): by default a GPU encoder for a review where this machine has one, x264 for a master. With --job, the frozen job: its revision, variant, params, seed and
 * window; the working tree does not matter. A png job writes the finishing handoff into
 * out/<job>/ (frames, audio.wav, delivery.json) instead of an mp4. `--job --chunk i [--plan dir]`
 * renders one chunk of a plan; `--job --reuse <plan> --changed <from>-<to>[,…] [--fix] [--plan dir]`
 * writes a plan that renders only the changed spans and reuses the earlier plan's other frames
 * (renderReusing).
 */
const encoderOf = (value: unknown): Encoder | 'x265' => {
  if (value === 'x265') return value
  const found = ENCODERS.find((e) => e === value)
  if (found) return found
  throw new Error(
    `--encoder is one of ${ENCODERS.join(', ')} (x265, nvenc or videotoolbox for --hdr10), not ${String(value)}.`,
  )
}

/** `--crf` (render, assemble): an integer 0–51, refused before ffmpeg would refuse it, or none. */
export const crfOf = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined
  if (!/^\d+$/.test(value) || Number(value) > 51)
    throw new Error(
      `--crf is a whole number 0–51, lower is better, not ${value}; without it, the quality's own.`,
    )
  return Number(value)
}

/** Refuses the flags of `render` that contradict --audio-only, or are about frames alone. */
const checkAudioOnly = (v: { [flag: string]: unknown }) => {
  const picture = ['crf', 'encoder', 'hdr10', 'draft', 'workers', 'retries', 'force']
  const groups: [string, string[]][] = [
    ['it leaves that sound out', ['no-audio']],
    ["for a plan's frames: the sound is mixed whole", ['chunk', 'plan', 'reuse', 'changed', 'fix']],
    [
      'for the picture',
      [...picture, ...Object.keys(DELIVERY_FLAGS).filter((flag) => flag !== 'stems')],
    ],
  ]
  for (const [why, flags] of groups) {
    const given = flags.filter((flag) => v[flag] !== undefined).map((flag) => `--${flag}`)
    if (given.length > 0)
      throw new Error(
        `--audio-only writes the film's sound alone: remove ${given.join(', ')} (${why}).`,
      )
  }
  if (typeof v.out === 'string' && extname(v.out).toLowerCase() !== '.wav')
    throw new Error(
      `--out ${v.out}: the sound alone is a .wav file. Write --out ${named(v.out, '.wav')}.`,
    )
}

export const run = async (argv: readonly string[]): Promise<number> => {
  // `--draft [height]`: a flag whose value may be left out, which parseArgs cannot read.
  const drafted = draftArgs(argv)
  const { values: parsed } = parseRendering(
    drafted.argv,
    {
      job: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      out: { type: 'string' },
      crf: { type: 'string' },
      progress: { type: 'boolean' },
      workers: { type: 'string' },
      encoder: { type: 'string' },
      'no-audio': { type: 'boolean' },
      'audio-only': { type: 'boolean' },
      chunk: { type: 'string' },
      plan: { type: 'string' },
      reuse: { type: 'string' },
      changed: { type: 'string' },
      fix: { type: 'boolean' },
      loudness: { type: 'string' },
      'software-gpu': { type: 'boolean' },
      force: { type: 'boolean' },
      hdr10: { type: 'boolean' },
      retries: { type: 'string' },
      stop: { type: 'boolean' },
      json: { type: 'boolean' },
      ...DELIVERY_FLAGS,
    },
    { command: 'render', times: false },
  )
  const v = { ...parsed, draft: drafted.draft }
  const audioOnly = v['audio-only'] === true
  if (audioOnly) checkAudioOnly(v)
  const audio = v['no-audio'] !== true
  const loudness = v.loudness === undefined ? undefined : Number(v.loudness)
  if (loudness !== undefined && !Number.isFinite(loudness))
    throw new Error('--loudness needs LUFS, such as -23 or -14.')
  const retries = retriesOf(v.retries)
  const crf = crfOf(v.crf)
  const located = await findProject(typeof v.root === 'string' ? v.root : process.cwd())
  const root = located.root
  if (v.stop) {
    const r = await stopRenders(root)
    for (const pid of r.stopped) console.log(`Stopped the render in ${root} (pid ${pid}).`)
    if (r.slow.length > 0) {
      console.error(
        `Asked the render in ${root} (pid ${r.slow.join(', ')}) to stop; it is still ending.`,
      )
      return EXIT.failed
    }
    if (r.stopped.length === 0) console.log(`No render is running in ${root}.`)
    return EXIT.ok
  }
  requireFfmpeg()
  const job = typeof v.job === 'string' ? readJob(root, v.job) : undefined
  const given = Object.keys(DELIVERY_FLAGS).filter((k) => v[k as keyof typeof v] !== undefined)
  if (job && given.length > 0)
    throw new Error(
      `Job ${job.name} froze its delivery (${job.delivery.format}); --${given.join(', --')} belong to shaderera job.`,
    )
  const delivery = job?.delivery ?? deliveryOf(v)
  if (!job && delivery.format === 'png')
    throw new Error(
      "A png delivery is a job's finishing handoff: shaderera job --png, then render --job.",
    )
  const video = videoOptionsOf(delivery)
  checkVideoOptions(video)
  if (job && v.hdr10 !== undefined)
    throw new Error(
      `Job ${job.name} froze its range (${job.range ?? 'sdr'}); make a new job with shaderera job${v.hdr10 ? ' --hdr10' : ''}.`,
    )
  if (v.hdr10) checkHdr10Delivery(delivery)
  if (job && v.draft)
    throw new Error(
      `--draft is a review render of the working tree, never a job: render --draft without --job (job ${job.name} renders the film).`,
    )
  if (job && v.param !== undefined)
    throw new Error(`Job ${job.name} froze its params; make a new job with shaderera job --params.`)
  if (job && v.host !== undefined && v.host !== job.host)
    throw new Error(
      `Job ${job.name} renders in the ${job.host} host; make a new job for --host ${v.host}.`,
    )
  if (audioOnly && job && (v.from ?? v.to ?? v.variant) !== undefined)
    throw new Error(
      `Job ${job.name} froze its window and variant; make a new job with shaderera job --from, --to or --variant.`,
    )
  // A png job's --out is its folder.
  if (typeof v.out === 'string' && !audioOnly && delivery.format !== 'png')
    checkOut(v.out, video, job ? job.range === 'hdr10' : v.hdr10)
  const num = (x: unknown) => (x === undefined ? undefined : Number(x))
  // --from and --to, refused before anything opens when they are not seconds.
  const [from, to] = [v.from, v.to].map((x) => (x === undefined ? undefined : timesOf([x])[0]))
  const planDir = (j: { name: string }) =>
    typeof v.plan === 'string' ? resolve(v.plan) : join(root, 'out', `${j.name}.plan`)
  const reusing = v.reuse !== undefined || v.changed !== undefined || v.fix !== undefined
  // How many hosts besides the first the frames go round: --workers, or defaultWorkers for the
  // frames this run renders (a chunk's, the window's; none for a png job's handoff). They open at
  // once with the first, so their opens overlap each other and the save.
  const extraOf = (m: Manifest) => {
    if (audioOnly) return 0
    const chunkFrames = () => {
      try {
        return job ? (readPlan(planDir(job)).chunks[Number(v.chunk)]?.frames ?? 0) : 0
      } catch {
        return 0
      }
    }
    const frames =
      reusing || v.chunk === undefined
        ? !reusing && job?.delivery.format === 'png'
          ? 0
          : frameTimes(m.fps, job?.output.from ?? from ?? 0, job?.output.to ?? to ?? m.duration)
              .length
        : chunkFrames()
    if (frames === 0 || m.sequential) return 0
    return Math.max(1, Math.floor(num(v.workers) ?? defaultWorkers(m, frames))) - 1
  }
  // The GPU encoders' answers come beside the open (exportVideo asks again, answered).
  if (!audioOnly && (video.codec ?? 'h264') === 'h264')
    void hardwareEncoder(located.manifest.width, located.manifest.height)
  const opened = job
    ? await openJob(root, job, childOptions(v), extraOf)
    : await open(v, undefined, extraOf)
  const { project } = opened
  // A window outside the film (windowOf), and a software adapter unless accepted, are refused
  // before anything is saved. What the output is traced to: the job's revision, or the working
  // tree saved now (the same files give the same id, so an unchanged project saves nothing new).
  // Saved once the source opened: a render refused before it (an unknown param, a stale bake)
  // saves nothing. A save that throws closes the hosts too, or the process waits on them (#770).
  const revision = await (async () => {
    if (!job) windowOf(project.manifest, from, to)
    // Sound alone: no frame for a software GPU to slow, and no film to trace to a revision.
    if (audioOnly) return job?.revision
    await refuseSoftware(opened.child, v['software-gpu'] === true)
    return job?.revision ?? save(root, { by: 'cli' }).id
  })().catch(async (error) => {
    await Promise.all([opened.child, ...opened.extra].map((h) => h.close()))
    throw error
  })
  const linked = linkedWarning(root, opened.child.unheld ?? [])
  if (linked) {
    console.warn(`! ${linked}`)
    found({ code: 'linked-source', severity: 'warning', message: linked })
  }
  // Ctrl-C stops a video render between frames, so it fails like any other: no .partial is left.
  const stop = new AbortController()
  // --retries: a host that fails a frame transiently is reopened and renders it again.
  const retrying = (h: Child) =>
    retries > 0
      ? reopening(h, opened.more, { retries, fps: project.manifest.fps, signal: stop.signal })
      : h
  const child = retrying(opened.child)
  const extra = opened.extra.map(retrying)
  const hosts = [child, ...extra] as const
  // --workers n is obeyed when memory runs low; the default number is not kept (watchMemory).
  const keep = v.workers !== undefined
  const interrupt = () => stop.abort(new Error('Interrupted: the output was left as it was.'))
  // `render --stop` in the project stops a video render or a chunk as Ctrl-C does. Its file goes
  // last, so a render still closing its hosts can be stopped too: then it exits at once (#799).
  let unlisten: (() => void) | undefined
  let closing = false
  const listen = async () => {
    unlisten = await stoppable(root, () => {
      if (closing) process.exit(process.exitCode ?? 1)
      stop.abort(new Error('Stopped by render --stop: the output was left as it was.'))
    })
  }
  // A terminal, or a reader that asks (--progress), gets the line at every frame; a pipe (a
  // background run, --json) one line every 10 s, so a log of a long render says how far it is.
  const progress = process.stderr.isTTY || v.progress === true
  // A draft says so, with its size, wherever the render reports.
  const draft = v.draft ? `draft (${project.manifest.width}×${project.manifest.height})` : undefined
  const onFrame = progressLines({
    every: progress ? 0 : 10_000,
    write: (s) => process.stderr.write(s),
    ...(draft ? { label: draft } : {}),
  })
  try {
    if (audioOnly) {
      process.once('SIGINT', interrupt)
      process.once('SIGTERM', interrupt)
      await listen()
      const done = await exportSound(project, child, {
        from: job?.output.from ?? from,
        to: job?.output.to ?? to,
        out:
          typeof v.out === 'string'
            ? resolve(v.out)
            : job
              ? join(root, 'out', `${job.name}.wav`)
              : undefined,
        name: typeof v.variant === 'string' ? [safeName(v.variant)] : [],
        stems: delivery.stems === true,
        loudness,
        signal: stop.signal,
      })
      if (v.json) {
        console.log(JSON.stringify({ ...done, ...(revision ? { revision } : {}) }, null, 2))
        return 0
      }
      console.log(
        `${done.out}\nthe sound alone in ${done.seconds.toFixed(1)} s, no frames rendered`,
      )
      if (revision) console.log(`revision: ${revision}`)
      for (const f of done.stems ?? []) console.log(f)
      if (done.loudness) console.log(audioLine(done.loudness, done.gainDb, loudness))
      return 0
    }
    if (reusing) {
      // A plan of the job that renders only the changed spans and reuses an earlier plan's frames.
      if (!job || typeof v.reuse !== 'string' || typeof v.changed !== 'string')
        throw new Error(
          '--reuse renders a job from an earlier plan: shaderera render --job <name> --reuse <plan> --changed <from>-<to>[,…] [--fix].',
        )
      if (v.chunk !== undefined) throw new Error('--reuse renders every changed span: no --chunk.')
      const dir = planDir(job)
      const r = await renderReusing(child, job, project.manifest, {
        reuse: v.reuse,
        changed: v.changed,
        fix: v.fix === true,
        dir,
        onFrame,
        extra,
        keep,
      }).finally(() => progress && process.stderr.write('\n'))
      const reused = r.plan.chunks.filter((c) => c.reused).reduce((n, c) => n + c.frames, 0)
      const peak = await peakMemory(hosts)
      for (const c of r.rendered)
        console.log(
          `chunk ${c.index}: ${c.frames} frames from ${Number(c.from.toFixed(4))} s in ${c.seconds.toFixed(1)} s on ${hosts.length} host(s)`,
        )
      if (r.fixed.length > 0)
        console.log(`--fix: rendered around frames ${r.fixed.join(', ')}, which differed`)
      console.log(
        `${join(dir, 'plan.json')}: ${r.rendered.reduce((n, c) => n + c.frames, 0)} frames rendered, ${reused} reused from ${resolve(v.reuse)}; ${r.samples} reused frames rendered again matched`,
      )
      if (peak) console.log(memoryLine(peak))
      console.log(`then: npx shaderera assemble --plan ${dir}`)
      return 0
    }
    if (v.chunk !== undefined) {
      // One chunk of a plan: this machine's share, into the plan's folder.
      if (!job)
        throw new Error(
          '--chunk renders a chunk of a job: shaderera render --job <name> --chunk <i>.',
        )
      const dir = planDir(job)
      const plan = readPlan(dir)
      if (plan.jobId !== job.id)
        throw new Error(`${dir} is a plan of another job (${plan.job}, ${plan.jobId.slice(0, 8)}).`)
      const force = v.force === true
      await preflightChunk(child, plan, Number(v.chunk), dir, {
        sequential: project.manifest.sequential,
        force,
      })
      process.once('SIGINT', interrupt)
      process.once('SIGTERM', interrupt)
      await listen()
      const r = await renderChunk(
        hosts,
        plan,
        Number(v.chunk),
        dir,
        onFrame,
        stop.signal,
        keep,
      ).finally(() => progress && process.stderr.write('\n'))
      console.log(
        `chunk ${r.index}: ${r.frames} frames in ${r.seconds.toFixed(1)} s on ${hosts.length} host(s) → ${join(dir, plan.chunks[r.index]?.file ?? '')}`,
      )
      const peak = await peakMemory(hosts)
      if (peak) console.log(memoryLine(peak))
      return 0
    }
    if (job?.delivery.format === 'png') {
      const dir = typeof v.out === 'string' ? resolve(v.out) : join(root, 'out', job.name)
      const force = v.force === true
      await preflightPng(child, job, dir, { sequential: project.manifest.sequential, force })
      const done = await exportFinishing(project, child, job, {
        dir,
        requirements: outputRequirements(readRequirements(root), {
          variant: job.variant,
          ...job.output,
          duration: job.output.to - job.output.from,
          textless: project.manifest.textless === true,
        }),
        quick: true,
        audio,
        loudness,
        onFrame,
        ...(job.delivery.bits ? { bits: job.delivery.bits } : {}),
        ...(job.delivery.stems ? { stems: true } : {}),
      }).finally(() => progress && process.stderr.write('\n'))
      console.log(
        `${done.dir}\n${done.record.frameCount} frames in ${done.seconds.toFixed(1)} s: ${done.rendered} rendered, ${done.kept} already there`,
      )
      if (done.record.audio?.loudness)
        console.log(`audio: ${loudnessLine(done.record.audio.loudness)}`)
      return 0
    }
    // Only around a chunk and the video export: a png job keeps the default Ctrl-C.
    process.once('SIGINT', interrupt)
    process.once('SIGTERM', interrupt)
    await listen()
    const ext = extensionOf(video.codec)
    const { out, frames, seconds, workers, encoder, ...sound } = await exportVideo(project, child, {
      ...video,
      from: job?.output.from ?? from,
      to: job?.output.to ?? to,
      hosts: extra,
      keep,
      out:
        typeof v.out === 'string'
          ? resolve(v.out)
          : job
            ? join(root, 'out', `${job.name}${ext}`)
            : undefined,
      // A variant and a draft go beside the main film, never over it.
      name: [
        ...(typeof v.variant === 'string' ? [safeName(v.variant)] : []),
        ...(draft ? ['draft'] : []),
      ],
      quality: delivery.quality,
      crf,
      audio,
      loudness,
      onFrame,
      signal: stop.signal,
      revision: revision as string,
      retries,
      ...(v.encoder === undefined ? {} : { encoder: encoderOf(v.encoder) }),
    }).finally(() => progress && process.stderr.write('\n'))
    const host = await child.identity()
    // --json: what MCP `render` gives, with the revision and the host, instead of these lines.
    const say = v.json ? () => {} : console.log
    if (v.json)
      console.log(
        JSON.stringify(
          { out, frames, seconds, workers, encoder, ...sound, revision, host },
          null,
          2,
        ),
      )
    say(
      `${out}\n${frames} frames in ${seconds.toFixed(1)} s on ${workers} host(s), ${encoder}${draft ? `, ${draft}` : ''}`,
    )
    say(`file: ${probeLine(sound.probe)}${sound.bits === 16 ? ', from 16-bit frames' : ''}`)
    if (sound.light) say(`light: ${lightLine(sound.light)}`)
    say(`revision: ${revision}`)
    for (const f of [...(sound.stems ?? []), ...(sound.captions ?? [])]) say(f)
    if (sound.loudness) say(audioLine(sound.loudness, sound.gainDb, loudness))
    else if (loudness !== undefined) say('audio: none to bring to a loudness')
    say(`host: ${JSON.stringify(host)}`)
    if (sound.peakMemory) say(memoryLine(sound.peakMemory))
    if (sound.time) {
      const line = frameTimeLine(sound.time)
      const hint = frameTimeHint(sound.time, sound.drawn, host.host === 'node')
      say(line)
      if (hint) say(hint)
      found({
        code: 'frame-time',
        severity: 'info',
        message: hint ? `${line}. ${hint}` : line,
        measured: JSON.stringify(sound.time),
      })
    }
    const warning = clockWarning(sound.clock)
    if (warning) {
      console.warn(`! ${warning}`)
      found({ code: 'clock', severity: 'warning', message: warning })
    }
    return 0
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    closing = true
    try {
      await Promise.all(extra.map((h) => h.close()))
      await child.close()
      // The job's frozen copy goes once its hosts closed, unless another render uses it.
      if (job) releaseFrozen(root, job.revision)
    } finally {
      unlisten?.()
    }
  }
}

/** A mix's loudness as a render says it, with the gain that brought it to `target` LUFS. */
const audioLine = (l: Loudness, gainDb: number | undefined, target: number | undefined) =>
  `audio: ${loudnessLine(l)}${gainDb === undefined ? '' : ` (gain ${gainDb.toFixed(2)} dB for ${target} LUFS)`}`

/** Seconds as `m:ss`, or `h:mm:ss` from an hour. */
const clockTime = (seconds: number) => {
  const s = Math.max(0, Math.round(seconds))
  const two = (x: number) => String(x).padStart(2, '0')
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
}

/**
 * A render's progress for `onFrame`: `frame 120/600  23.4 fps  0:21 left`, at the pace since its
 * first frame (what came before it, the open or a decoder seeking to a chunk's start, is not the
 * pace). With `every` 0 the line is rewritten in place at each frame (a terminal); otherwise one
 * line is written at most every `every` ms, the first once `every` has passed (a pipe). The
 * determinism re-check that follows the last frame says `re-checking 12/20` instead.
 */
export const progressLines = (o: {
  every: number
  write: (line: string) => void
  now?: () => number
  /** Said after the frame count on every line: `draft (640×360)`. */
  label?: string
}) => {
  const now = o.now ?? (() => performance.now())
  let said = now()
  let first: { t: number; i: number } | undefined
  // The longest line written in place, blanked by a shorter one.
  let width = 0
  return (i: number, n: number, phase?: 'recheck') => {
    const t = now()
    if (!phase) first ??= { t, i }
    if (o.every > 0 && t - said < o.every) return
    said = t
    let line = `re-checking ${i + 1}/${n}`
    if (!phase && first) {
      const done = i - first.i
      const fps = done > 0 && t > first.t ? (done * 1000) / (t - first.t) : 0
      const pace = fps > 0 ? `  ${fps.toFixed(1)} fps  ${clockTime((n - i - 1) / fps)} left` : ''
      line = `frame ${i + 1}/${n}${o.label ? `  ${o.label}` : ''}${pace}`
    }
    width = Math.max(width, line.length)
    o.write(o.every > 0 ? `${line}\n` : `\r${line.padEnd(width)}`)
  }
}

/** An HDR10 file's measured light levels as one line, as `-content_light` writes them. */
export const lightLine = (l: LightLevels) =>
  `MaxCLL ${Number(l.maxCll.toFixed(2))} cd/m², MaxFALL ${Number(l.maxFall.toFixed(2))} cd/m² measured (the file says ${Math.ceil(l.maxCll)} / ${Math.ceil(l.maxFall)})`

/** Writes frames rendered elsewhere into the encoder, counting them against what was planned. */
const encodeFrames = async (
  sink: Sink,
  f: { count: number; read: () => AsyncIterable<Uint8Array> },
  onFrame?: (i: number, n: number) => void,
  signal?: AbortSignal,
): Promise<{ frames: number }> => {
  let frames = 0
  try {
    for await (const pixels of f.read()) {
      signal?.throwIfAborted()
      await sink.write(pixels)
      onFrame?.(frames, f.count)
      frames++
    }
    if (frames !== f.count) throw new Error(`${frames} frames came, not the ${f.count} planned.`)
    await sink.end()
  } catch (error) {
    await sink.abort?.()
    throw error
  }
  return { frames }
}
