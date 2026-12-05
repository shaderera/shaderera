// One review of a project: principal frames, a contact sheet and technical checks. The CLI and MCP
// both call this; each opens the child (for a variant or a frozen revision) itself.
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import type { Json, SampledClip } from '@shaderera/core'
import { CODE_LIGHT, frameCount, whiteOf } from '@shaderera/core/host'
import { checkChild } from '../cli/check.ts'
import type { Loudness } from '../cli/ffmpeg.ts'
import { mixWav } from '../cli/mix.ts'
import type { Child } from '../node/child.ts'
import type { Project } from '../node/project.ts'
import type { Requirements } from '../project/requirements.ts'
import type { FootageAsk } from '../runner/render-time.ts'
import { cmapCodePoints, missingGlyphs } from './cmap.ts'
import {
  blankTimes,
  boxContrast,
  type CaptionStat,
  captionStats,
  captionsOver,
  endHold,
  excerpt,
  type FootageHold,
  fontFamilies,
  footageHolds,
  frameStats,
  layoutSignature,
  loopHolds,
  loopSeam,
  lumaGrid,
  meanAbsDiff,
  missingCopy,
  type Shot,
  shotAt,
  shotsOf,
  type TextRun,
  textFit,
  textOverlaps,
  textRuns,
} from './measure.ts'
import { evaluateTimings } from './timing.ts'

/** Mean luma difference above which two widths of one frame mean sheared read-back rows. */
const READBACK_LIMIT = 8
export type Check = {
  id: string
  title: string
  /**
   * `info`: measured, with nothing declared to judge it against. Craft rules (an end hold, a
   * reading time, a safe area, text overlap, blank frames) are judged only when requirements.json
   * declares them (decision 0011).
   */
  status: 'pass' | 'fail' | 'unknown' | 'info'
  measured?: string
  detail?: string
  at?: number[]
  /** Where in the frame, for a check about text: the run (or the overlap), its t and box in pixels. */
  where?: { id: string; t: number; box: [number, number, number, number] }[]
}

export type ReviewFrame = { t: number; label: string; file: string; thumb: string }

export type ReviewReport = {
  version: 1
  manifest: { width: number; height: number; fps: number; duration: number }
  frames: ReviewFrame[]
  contactSheet: string
  checks: Check[]
  diagnostics: {
    exposure: { t: number; meanLuma: number; clipped: number; crushed: number }[]
    contrast: { id: string; t: number; ratio: number | null }[]
    motion: { samples: number; staticPercent: number | null }
    alpha: { nonOpaque: number }
    /** Each caption measured, in order of start (seconds and grapheme clusters); null without captions(). */
    captions: CaptionStat[] | null
    /** The clips heard (a src without sound is not), how much of the film they cover, and their mix's loudness (EBU R128). */
    audio: { clips: number; coverage: number; loudness: Loudness | null } | null
    /**
     * A film with `hdr10`: each principal frame's light in its hdr10 render (decision 0023), in
     * cd/m², and the share of its pixels brighter than Graphics White; absent without `hdr10`.
     */
    hdr10?: { t: number; maxCll: number; maxFall: number; aboveWhite: number }[]
  }
  elapsedMs: number
}

export type ReviewOptions = {
  project: Project
  child: Child
  outDir: string
  requirements?: Requirements
  quick?: boolean
  /** Frame times to render instead of the shots. */
  times?: number[]
  /** Opens the same source at another size, for the readback check; without it, `unknown`. */
  reopen?: (size: { width: number; height: number }) => Promise<Child>
  /**
   * Opens the same source in an hdr10 range, for a film with `hdr10`: its light is reported as
   * numbers, never shown (decision 0023). `child` is the SDR version, which the frames show.
   */
  hdr?: () => Promise<Child>
}

/**
 * The light of a film's hdr10 render at each principal frame: MaxCLL and MaxFALL as the host
 * measured them, and the share of pixels whose max(R',G',B') code is brighter than `white`.
 */
const hdrLight = async (hdr: Child, times: readonly number[], white: number) => {
  const out: NonNullable<ReviewReport['diagnostics']['hdr10']> = []
  for (const t of times) {
    const r = await hdr.render(t, 'final', 'rgb10')
    const codes = new Uint32Array(r.pixels.buffer, r.pixels.byteOffset, r.pixels.length / 4)
    let above = 0
    for (const w of codes)
      if ((CODE_LIGHT[Math.max(w & 1023, (w >>> 10) & 1023, (w >>> 20) & 1023)] as number) > white)
        above++
    out.push({
      t,
      maxCll: round(r.light?.maxCll ?? 0, 2),
      maxFall: round(r.light?.maxFall ?? 0, 2),
      aboveWhite: round(codes.length ? above / codes.length : 0, 4),
    })
  }
  return out
}

const THUMB = 1600
const round = (n: number, d = 3) => Number(n.toFixed(d))

/**
 * RGBA pixels as a PNG, scaled down to fit `max` pixels on the long side. Encoded off the main
 * thread (on libuv's pool), so that frames encode in parallel: pngWriter.
 */
export const toPng = (
  px: Uint8Array,
  width: number,
  height: number,
  max = Infinity,
): Promise<Buffer> => {
  const ctx = createCanvas(width, height).getContext('2d')
  const image = ctx.createImageData(width, height)
  image.data.set(px)
  ctx.putImageData(image, 0, 0)
  const scale = Math.min(1, max / Math.max(width, height))
  if (scale === 1) return ctx.canvas.encode('png')
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  const small = createCanvas(w, h).getContext('2d')
  small.drawImage(ctx.canvas, 0, 0, w, h)
  return small.canvas.encode('png')
}

/** PNGs encoding at once: about libuv's pool (4 threads) and a few frames' pixels held. */
const ENCODES = 8

/**
 * Writes PNGs as they finish encoding, at most ENCODES at once: `write` waits only when that many
 * are in flight. `done` waits for the rest and throws the first error.
 */
export const pngWriter = () => {
  const pending = new Set<Promise<void>>()
  let failed: { error: unknown } | undefined
  return {
    async write(file: string, png: Promise<Buffer>): Promise<void> {
      const p: Promise<void> = png
        .then((b) => writeFile(file, b))
        .catch((error: unknown) => {
          failed ??= { error }
        })
        .finally(() => pending.delete(p))
      pending.add(p)
      if (pending.size >= ENCODES) await Promise.race(pending)
    },
    async done(): Promise<void> {
      await Promise.all(pending)
      if (failed) throw failed.error
    },
  }
}

/** A grid of frames, `columns` (4) across, each labelled with its t and shot label underneath. */
export const contactSheet = (
  frames: readonly { t: number; label: string; pixels: Uint8Array }[],
  width: number,
  height: number,
  columns = 4,
): Promise<Buffer> => {
  const cols = Math.min(columns, Math.max(1, frames.length))
  const rows = Math.ceil(frames.length / cols)
  const tileW = Math.min(width, Math.floor((THUMB - 8 * (cols + 1)) / cols))
  const tileH = Math.round((height * tileW) / width)
  const label = 22
  const pad = 8
  const sheet = createCanvas(
    pad + cols * (tileW + pad),
    pad + rows * (tileH + label + pad),
  ).getContext('2d')
  sheet.fillStyle = '#16181c'
  sheet.fillRect(0, 0, sheet.canvas.width, sheet.canvas.height)
  const full = createCanvas(width, height).getContext('2d')
  frames.forEach((f, i) => {
    const x = pad + (i % cols) * (tileW + pad)
    const y = pad + Math.floor(i / cols) * (tileH + label + pad)
    const image = full.createImageData(width, height)
    image.data.set(f.pixels)
    full.clearRect(0, 0, width, height)
    full.putImageData(image, 0, 0)
    // A checkerboard shows transparency.
    sheet.fillStyle = '#3a3d44'
    sheet.fillRect(x, y, tileW, tileH)
    sheet.drawImage(full.canvas, x, y, tileW, tileH)
    sheet.fillStyle = '#e6e8ec'
    sheet.font = '14px sans-serif'
    const text = `${f.t.toFixed(2)} s  ${f.label}`
    let shown = text
    while (shown.length > 4 && sheet.measureText(shown).width > tileW) shown = shown.slice(0, -2)
    sheet.fillText(shown === text ? text : `${shown}…`, x, y + tileH + 16)
  })
  return sheet.canvas.encode('png')
}

/**
 * How long each text is on screen: the longest stretch of 0.25 s samples in which the same text
 * (by id) is visible (opacity ≥ 0.5), with its character count.
 */
export const readingTimes = (runs: (TextRun & { t: number })[], sampleT: number[]) => {
  const step = 0.25
  const sampled = new Set(sampleT)
  // Samples snap to frames, so at 30 fps they are 0.2667 s or 0.2333 s apart: a stretch is
  // consecutive samples, never a gap measured in seconds.
  const index = new Map([...sampled].sort((a, b) => a - b).map((t, i) => [t, i]))
  const seen = new Map<string, number[]>()
  for (const r of runs)
    if (sampled.has(r.t) && (r.opacity ?? 1) >= 0.5 && r.text.trim()) {
      const key = `${r.id}\u0000${r.text}`
      seen.set(key, [...(seen.get(key) ?? []), r.t])
    }
  const chars = (text: string) => [...new Intl.Segmenter().segment(text.replace(/\s+/g, ''))].length
  const shown: { id: string; text: string; shown: number; chars: number }[] = []
  for (const [key, times] of seen) {
    const [id, text] = key.split('\u0000') as [string, string]
    const ts = [...new Set(times)].sort((a, b) => a - b)
    let best = 0
    for (let i = 0, start = 0; i < ts.length; i++) {
      if (i > 0 && index.get(ts[i] as number) !== (index.get(ts[i - 1] as number) as number) + 1)
        start = i
      best = Math.max(best, (ts[i] as number) - (ts[start] as number) + step)
    }
    shown.push({ id, text, shown: round(best, 2), chars: chars(text) })
  }
  return shown
}

/** Texts on screen for less than a declared reading time: max(min, characters / charsPerSecond). */
export const readingShort = (
  runs: (TextRun & { t: number })[],
  sampleT: number[],
  rule: { min: number; charsPerSecond: number },
) =>
  readingTimes(runs, sampleT).flatMap((r) => {
    const need = Math.max(rule.min, r.chars / rule.charsPerSecond)
    return r.shown + 1e-6 < need
      ? [{ id: r.id, text: r.text, shown: r.shown, need: round(need, 2) }]
      : []
  })

/** A check's status: judged when its rule is declared, otherwise only measured. */
const judged = (declared: boolean, failing: boolean): Check['status'] =>
  declared ? (failing ? 'fail' : 'pass') : 'info'

/** CSS generic families: naming one accepts whatever font the system picks. */
const GENERIC = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'emoji',
  'math',
  'fangsong',
])

/** Frames a contact sheet without shots spreads evenly: 7 up to 70 s, one per 10 s, at most 24. */
export const sheetFrames = (duration: number) =>
  Math.min(24, Math.max(7, Math.round(duration / 10)))

/** Seconds between the 0.25 s samples: what review inspects and reads the text at. */
const SAMPLE = 0.25

/** Every how many 0.25 s samples review renders away from text and shot changes: 1 up to 30 s, then about 120 renders a film (each 2.5 s at 5 minutes). */
export const previewStride = (duration: number) => Math.max(1, Math.round(duration / 120 / SAMPLE))

/**
 * Which of the 0.25 s samples review renders, for blank frames and motion: one every
 * previewStride, the last, both sides of a sample where the text on screen (`text`, one signature
 * a sample) changes, and every sample within 0.5 s of a shot.
 */
export const previewTimes = (
  sampleT: readonly number[],
  text: readonly string[],
  shots: readonly number[],
  duration: number,
): number[] => {
  const stride = previewStride(duration)
  return sampleT.filter(
    (t, i) =>
      i % stride === 0 ||
      i === sampleT.length - 1 ||
      (i > 0 && text[i] !== text[i - 1]) ||
      (i + 1 < sampleT.length && text[i] !== text[i + 1]) ||
      shots.some((s) => Math.abs(s - t) <= 0.5 + 1e-9),
  )
}

/**
 * Frame times (snapped to frames) and labels: each shot, each transition (the overlap of two spans,
 * else the midpoint between two moments) and the last frame.
 */
export const reviewTimes = (
  shots: readonly Shot[],
  fps: number,
  duration: number,
): { t: number; label: string }[] => {
  const frames = Math.max(1, frameCount(fps, duration))
  const snap = (t: number) => Math.min(frames - 1, Math.max(0, Math.round(t * fps))) / fps
  const last = (frames - 1) / fps
  const out: { t: number; label: string }[] = []
  if (shots.length > 0) {
    shots.forEach((s, i) => {
      out.push({ t: snap(s.at), label: s.label ?? s.id ?? `shot ${i + 1}` })
      const next = shots[i + 1]
      if (!next) return
      // Spans: the middle of their overlap, or no transition frame at a cut. Moments: the midpoint.
      if (s.end !== undefined && next.start !== undefined) {
        if (next.start < s.end) out.push({ t: snap((next.start + s.end) / 2), label: 'transition' })
      } else out.push({ t: snap((s.at + next.at) / 2), label: 'transition' })
    })
  } else {
    const n = sheetFrames(duration)
    for (let i = 0; i < n; i++) out.push({ t: snap((i * duration) / n), label: `${i + 1}/${n}` })
  }
  out.push({ t: last, label: 'last frame' })
  const seen = new Set<number>()
  return out.filter((f) => !seen.has(f.t) && seen.add(f.t))
}

export const review = async (o: ReviewOptions): Promise<ReviewReport> => {
  const start = performance.now()
  const { child, requirements: req = { version: 1 } } = o
  const { width, height, fps, duration } = o.project.manifest
  const count = Math.max(1, frameCount(fps, duration))
  const last = (count - 1) / fps
  const snap = (t: number) => Math.min(count - 1, Math.max(0, Math.round(t * fps))) / fps
  mkdirSync(o.outDir, { recursive: true })
  // Frames from an earlier run (another fps or times) would mix in: remove only what review writes.
  for (const f of readdirSync(o.outDir))
    if (/^\d+-\d+\.\d+s(\.thumb)?\.png$|^contact-sheet\.png$/.test(f)) rmSync(join(o.outDir, f))
  const checks: Check[] = []

  const inspected = new Map<number, Json | null>()
  const inspect = async (t: number) => {
    if (!child.has.inspect) return null
    if (!inspected.has(t)) inspected.set(t, await child.inspect(t))
    return inspected.get(t) ?? null
  }
  const shots = shotsOf(await inspect(0))

  // Principal frames.
  const picked = o.times
    ? o.times.map((t) => ({ t: snap(t), label: '' }))
    : reviewTimes(shots, fps, duration)
  const frames: ReviewFrame[] = []
  const rendered: { t: number; label: string; pixels: Uint8Array }[] = []
  const pngs = pngWriter()
  for (const [i, f] of picked.entries()) {
    const { pixels } = await child.render(f.t, 'final')
    const name = `${String(i).padStart(2, '0')}-${f.t.toFixed(2)}s`
    const file = join(o.outDir, `${name}.png`)
    const thumb = join(o.outDir, `${name}.thumb.png`)
    const png = toPng(pixels, width, height)
    await pngs.write(file, png)
    // A frame that fits the thumb is its own thumb: the same bytes, not encoded again.
    await pngs.write(
      thumb,
      Math.max(width, height) <= THUMB ? png : toPng(pixels, width, height, THUMB),
    )
    frames.push({ t: f.t, label: f.label, file, thumb })
    rendered.push({ ...f, pixels })
  }
  const contactSheetFile = join(o.outDir, 'contact-sheet.png')
  await pngs.write(contactSheetFile, contactSheet(rendered, width, height))

  // format
  const want = req.format ?? {}
  const keys = (['width', 'height', 'fps', 'duration'] as const).filter(
    (k) => want[k] !== undefined,
  )
  const actual = { width, height, fps, duration }
  const measuredFormat = `${width}×${height} at ${fps} fps, ${duration} s`
  const wrong = keys.filter((k) => Math.abs((want[k] as number) - actual[k]) > 1e-6)
  checks.push(
    keys.length === 0
      ? {
          id: 'format',
          title: 'format',
          status: 'unknown',
          measured: measuredFormat,
          detail: 'no format in requirements',
        }
      : {
          id: 'format',
          title: 'format',
          status: wrong.length ? 'fail' : 'pass',
          measured: measuredFormat,
          detail: wrong.length
            ? wrong.map((k) => `${k} ${actual[k]} ≠ ${want[k]}`).join(', ')
            : undefined,
        },
  )

  // determinism
  if (o.quick) {
    checks.push({
      id: 'determinism',
      title: 'determinism',
      status: 'unknown',
      detail: 'skipped (quick)',
    })
  } else {
    const r = await checkChild(child, o.project.manifest, { samples: 6 })
    const at = [...new Set(r.failures.map((f) => f.t))]
    checks.push({
      id: 'determinism',
      title: 'determinism',
      status: at.length ? 'fail' : 'pass',
      measured: `${at.length} of ${r.times.length} t differ in two orders (${r.what})`,
      at: at.length ? at : undefined,
    })
  }

  // Samples every 0.25 s for text.
  const sampleT = [
    ...new Set(Array.from({ length: Math.floor(last / SAMPLE) + 1 }, (_, i) => snap(i * SAMPLE))),
  ]
  if (!sampleT.includes(last)) sampleT.push(last)

  // Text, at every sample and principal t: what the source reports through inspect, and the DOM
  // text the host measured itself. Neither renders a frame, so no text is missed on a long film.
  const textT = [...new Set([...sampleT, ...picked.map((p) => p.t)])].sort((a, b) => a - b)
  const runs: (TextRun & { t: number })[] = []
  const runsAt = new Map<number, TextRun[]>()
  for (const t of textT) {
    const at = [...(child.has.inspect ? textRuns(await inspect(t)) : []), ...(await child.text(t))]
    runsAt.set(t, at)
    for (const r of at) runs.push({ ...r, t })
  }
  const noText =
    runs.length > 0
      ? undefined
      : child.has.inspect
        ? 'neither inspect nor the DOM shows text'
        : 'the source has no inspect(t) and no DOM text'

  // Renders (preview) for blank frames and motion: dense where the text or a shot changes, sparse
  // elsewhere on a long film (previewTimes).
  const renderT = previewTimes(
    sampleT,
    sampleT.map((t) => layoutSignature(runsAt.get(t) ?? [], null)),
    shots.map((s) => s.at),
    duration,
  )
  const samples: { t: number; std: number; diff: number | null }[] = []
  // The io.video frames each render asked for (the host's profile), for footage-hold.
  const asked: { t: number; footage: FootageAsk[] }[] = []
  let prev: Uint8Array | null = null
  for (const t of renderT) {
    const { pixels } = await child.render(t, 'preview')
    samples.push({ t, std: frameStats(pixels).std, diff: prev ? meanAbsDiff(prev, pixels) : null })
    asked.push({ t, footage: (await child.profile()).footage ?? [] })
    prev = pixels
  }
  const every =
    renderT.length === sampleT.length
      ? 'every 0.25 s'
      : `every ${previewStride(duration) * SAMPLE} s, every 0.25 s where text or shots change`
  const blank = blankTimes(samples, duration)
  checks.push({
    id: 'blank-frames',
    title: 'blank frames',
    status: judged(req.noBlankFrames === true, blank.length > 0),
    measured: `${blank.length} of ${samples.length} samples (${every}) flat (luma std-dev < 1) outside the first and last 0.3 s`,
    at: blank.length ? blank : undefined,
  })

  // footage-hold: a clip asked for the same frame over consecutive samples (#521). Only where a
  // film asks io.video for frames, or declares the holds it means.
  const marks = req.footageHolds
  if (marks || asked.some((a) => a.footage.length)) {
    const holds = footageHolds(asked)
    const meant = (h: FootageHold) =>
      marks?.some(
        (m) =>
          (m.clip === undefined || m.clip === h.path) &&
          m.at >= h.from - SAMPLE &&
          m.at <= h.to + SAMPLE,
      ) === true
    const unmeant = holds.filter((h) => !meant(h))
    const say = (h: FootageHold) => {
      const shot = shotAt(shots, h.from)
      const name = shot ? (shot.label ?? shot.id) : undefined
      return `footage holds one frame for ${round(h.to - h.from, 2)} s at t=${round(h.from, 2)} (${h.path}${name ? `, ${name}` : ''})`
    }
    checks.push({
      id: 'footage-hold',
      title: 'footage hold',
      status: judged(marks !== undefined, unmeant.length > 0),
      measured: `${unmeant.length} holds of one io.video frame longer than 0.3 s in ${asked.length} samples (${every})${holds.length > unmeant.length ? `, ${holds.length - unmeant.length} marked in footageHolds` : ''}`,
      detail: unmeant.length
        ? `${unmeant.slice(0, 8).map(say).join('; ')}${marks ? '' : `; an intended hold is marked in requirements.json: "footageHolds": [{ "at": ${round((unmeant[0] as FootageHold).from, 2)} }]`}`
        : undefined,
      at: unmeant.length ? unmeant.map((h) => h.from) : undefined,
    })
  }

  // end-hold: 10 fps over the last 3 s.
  const holdT: number[] = []
  for (let t = Math.max(0, last - 3); t <= last + 1e-9; t += 0.1) holdT.push(snap(t))
  const holdTimes = [...new Set([...holdT, last])].sort((a, b) => a - b)
  // Held means a reader's view is still: every pixel, or else the text and the camera (light, a
  // glint or a watch's seconds hand may keep moving on a held end card).
  const diffs: number[] = [0]
  const layout: number[] = [0]
  let before: Uint8Array | null = null
  let signature: string | null = null
  for (const t of holdTimes) {
    const { pixels } = await child.render(t, 'final')
    if (before) diffs.push(meanAbsDiff(before, pixels))
    before = pixels
    if (child.has.inspect) {
      const now = layoutSignature(
        textRuns(await inspect(t)),
        child.has.camera ? await child.camera(t) : null,
      )
      if (signature !== null) layout.push(now === signature ? 0 : 1)
      signature = now
    }
  }
  const stillPixels = endHold(holdTimes, diffs)
  const stillLayout = child.has.inspect ? endHold(holdTimes, layout) : 0
  const hold = Math.max(stillPixels, stillLayout)
  const needHold = req.endHold
  const span = last - (holdTimes[0] as number) - 1e-9
  const say = (s: number) => `${s >= span ? '≥ ' : ''}${round(s, 2)} s`
  checks.push({
    id: 'end-hold',
    title: 'end hold',
    status: judged(needHold !== undefined, hold + 1e-6 < (needHold ?? 0)),
    measured: `${say(hold)} held at the end${needHold === undefined ? '' : ` (need ${needHold} s)`}: pixels still ${say(stillPixels)}${child.has.inspect ? `, text and camera still ${say(stillLayout)}` : ''}`,
  })

  // loop (#809): the step from the last frame to frame 0 against the ordinary steps between
  // neighbouring frames at both ends, at the film's own frame times.
  const wantLoop = req.loop
  const maxSeam = typeof wantLoop === 'object' ? wantLoop.maxSeam : 2
  if (count < 3)
    checks.push({
      id: 'loop',
      title: 'loop',
      status: 'unknown',
      detail: `${count} frame${count === 1 ? '' : 's'}: too few to compare the wrap with an ordinary step`,
    })
  else {
    const k = Math.min(4, Math.floor((count - 1) / 2))
    const frameAt = async (i: number) => (await child.render(i / fps, 'preview')).pixels
    const ends = [
      ...Array.from({ length: k + 1 }, (_, j) => count - 1 - k + j),
      ...Array.from({ length: k + 1 }, (_, j) => j),
    ]
    const px = new Map<number, Uint8Array>()
    for (const i of new Set(ends)) px.set(i, await frameAt(i))
    const at = (i: number) => px.get(i) as Uint8Array
    const steps: number[] = []
    for (let j = 0; j < k; j++) {
      steps.push(meanAbsDiff(at(count - 1 - k + j), at(count - k + j)))
      steps.push(meanAbsDiff(at(j), at(j + 1)))
    }
    const s = loopSeam(meanAbsDiff(at(count - 1), at(0)), steps)
    const moves = s.motion >= 0.5 || samples.some((p) => (p.diff ?? 0) >= 0.5)
    const holds = loopHolds(s, maxSeam)
    const seamText =
      s.seam === null
        ? `the ends hold still, and the last frame and frame 0 ${s.wrap < 0.5 ? 'match' : 'differ'}`
        : `${round(s.seam, 2)}× the median step between neighbouring frames at both ends (${round(s.motion, 2)})`
    checks.push({
      id: 'loop',
      title: 'loop',
      status: judged(wantLoop !== undefined, !moves || !holds),
      measured: `wrap from the last frame to frame 0: ${round(s.wrap, 2)}, ${seamText}${wantLoop === undefined ? '' : `; at most ${maxSeam}×`}`,
      detail:
        wantLoop !== undefined && !moves
          ? 'the film does not move: nothing loops'
          : wantLoop !== undefined && !holds
            ? 'the last frame jumps to frame 0: a seamless loop draws at t = duration what it draws at 0, and its last frame is the one before'
            : undefined,
      at: wantLoop !== undefined && moves && !holds ? [last, 0] : undefined,
    })
  }

  // reading: each text stays visible long enough to read, from the 0.25 s samples.
  if (noText)
    checks.push({ id: 'reading', title: 'reading time', status: 'unknown', detail: noText })
  else {
    const rule = req.readingTime
    if (rule) {
      const short = readingShort(runs, sampleT, rule)
      checks.push({
        id: 'reading',
        title: 'reading time',
        status: short.length ? 'fail' : 'pass',
        measured: `${short.length} texts shown for less than their reading time (sampled every 0.25 s; need max(${rule.min} s, characters / ${rule.charsPerSecond} per s))`,
        detail: short.length
          ? short
              .map((r) => `${r.id} "${excerpt(r.text, 40)}": ${r.shown} s, need ${r.need} s`)
              .join('; ')
          : undefined,
      })
    } else {
      const shortest = readingTimes(runs, sampleT).sort((a, b) => a.shown - b.shown)[0]
      checks.push({
        id: 'reading',
        title: 'reading time',
        status: 'info',
        measured: shortest
          ? `shortest on screen: ${shortest.shown} s, ${shortest.id} "${excerpt(shortest.text, 40)}" (sampled every 0.25 s)`
          : 'no visible text at the samples',
      })
    }
  }

  // text-fit
  if (noText) checks.push({ id: 'text-fit', title: 'text fit', status: 'unknown', detail: noText })
  else {
    const fit = textFit(runs, width, height, req.safeArea)
    const ids = [...new Set(fit.outside.map((f) => `${f.id} (${f.side})`))]
    const minimum = `min margin ${round((fit.minMargin ?? 0) * 100, 1)} %`
    const inFrame = textFit(runs, width, height)
    checks.push({
      id: 'text-fit',
      title: req.safeArea ? 'text inside safe area' : 'text inside frame',
      // Judged against a declared safe area, or the frame when exact copy must be readable.
      status: judged(!!req.safeArea || !!req.copy?.length, fit.outside.length > 0),
      measured: `${new Set(runs.map((r) => r.id)).size} runs at ${textT.length} t, ${minimum}`,
      detail: fit.outside.length
        ? ids.slice(0, 8).join(', ')
        : req.safeArea
          ? undefined
          : `no safe area in requirements; ${inFrame.outside.length} outside the frame`,
      at: fit.outside.length ? [...new Set(fit.outside.map((f) => f.t))] : undefined,
      where: fit.outside.length
        ? fit.outside.map((f) => ({ id: `${f.id} (${f.side})`, t: f.t, box: f.box }))
        : undefined,
    })
  }

  // text-overlap
  if (noText)
    checks.push({ id: 'text-overlap', title: 'text overlap', status: 'unknown', detail: noText })
  else {
    const limit = req.textOverlap
    const overlaps = textOverlaps(runs, limit ?? 0)
    const pairs = [...new Set(overlaps.map((p) => `${p.a} × ${p.b}`))]
    const largest = Math.max(0, ...overlaps.map((p) => p.fraction))
    checks.push({
      id: 'text-overlap',
      title: 'text overlap',
      status: judged(limit !== undefined, overlaps.length > 0),
      measured:
        limit === undefined
          ? `${pairs.length} pairs overlap, the largest ${round(largest * 100, 1)} % of the smaller box`
          : `${pairs.length} pairs overlap > ${round(limit * 100, 1)} % of the smaller box`,
      detail: pairs.length ? pairs.slice(0, 8).join(', ') : undefined,
      at: overlaps.length ? [...new Set(overlaps.map((p) => p.t))] : undefined,
      where: overlaps.length
        ? overlaps.map((p) => ({ id: `${p.a} × ${p.b}`, t: p.t, box: p.box }))
        : undefined,
    })
  }

  // glyphs and assets: what the host registered and what failed.
  const host = await child.fonts()
  if (noText)
    checks.push({ id: 'glyphs', title: 'glyph coverage', status: 'unknown', detail: noText })
  else {
    const cmaps = new Map<string, Set<number>>()
    for (const f of host.fonts) {
      try {
        const set = cmapCodePoints(new Uint8Array(readFileSync(f.path)))
        const prior = cmaps.get(f.family.toLowerCase())
        cmaps.set(f.family.toLowerCase(), prior ? new Set([...prior, ...set]) : set)
      } catch {}
    }
    const missing = new Map<string, Set<string>>()
    const unresolved = new Set<string>()
    /** DOM runs a system font drew that the run's font-family did not name: the named font lacks glyphs. */
    const fellBack = new Map<string, Set<string>>()
    for (const r of runs) {
      if (r.rendered) {
        const named = fontFamilies(r.font ?? '')
          .map((f) => f.toLowerCase())
          .filter((f) => !GENERIC.has(f))
        for (const f of r.rendered)
          if (named.length && !f.custom && f.glyphs > 0 && !named.includes(f.family.toLowerCase()))
            fellBack.set(r.id, (fellBack.get(r.id) ?? new Set()).add(f.family))
        continue
      }
      const sets = r.font
        ? fontFamilies(r.font).flatMap((f) => cmaps.get(f.toLowerCase()) ?? [])
        : []
      const set =
        sets.length === 1 ? sets[0] : sets.length ? new Set(sets.flatMap((x) => [...x])) : undefined
      if (!set) {
        unresolved.add(r.font ?? '(no font)')
        continue
      }
      const m = missingGlyphs(r.text, set)
      if (m.length) {
        const s = missing.get(r.id) ?? new Set()
        for (const c of m) s.add(c)
        missing.set(r.id, s)
      }
    }
    const status = missing.size || fellBack.size ? 'fail' : unresolved.size ? 'unknown' : 'pass'
    checks.push({
      id: 'glyphs',
      title: 'glyph coverage',
      status,
      measured: `${missing.size + fellBack.size} runs miss glyphs; ${cmaps.size} fonts read from io.font; ${runs.filter((r) => r.rendered).length} DOM runs checked by the fonts that drew them`,
      detail:
        [
          ...[...missing].map(
            ([id, s]) =>
              `${id}: ${[...s].map((c) => `U+${c.codePointAt(0)?.toString(16).toUpperCase()}`).join(' ')}`,
          ),
          ...[...fellBack].map(
            ([id, f]) =>
              `${id}: drawn partly in ${[...f].join(', ')}, which its font-family does not name`,
          ),
          unresolved.size ? `not registered through io.font: ${[...unresolved].join(', ')}` : '',
        ]
          .filter(Boolean)
          .join('; ') || undefined,
    })
  }

  // copy
  const copy = (req.copy ?? []).map((c) => c.text)
  if (copy.length === 0)
    checks.push({ id: 'copy', title: 'copy', status: 'unknown', detail: 'no copy in requirements' })
  else if (noText) checks.push({ id: 'copy', title: 'copy', status: 'unknown', detail: noText })
  else {
    const missingC = missingCopy(copy, runs)
    checks.push({
      id: 'copy',
      title: 'copy',
      status: missingC.length ? 'fail' : 'pass',
      measured: `${copy.length - missingC.length} of ${copy.length} required texts found verbatim`,
      detail: missingC.length ? missingC.map((c) => JSON.stringify(c)).join(', ') : undefined,
    })
  }

  // textless: declared by the manifest or variant; then text on screen fails it.
  if (o.project.manifest.textless) {
    const shown = runs.filter((r) => r.text.trim() && (r.opacity ?? 1) >= 0.5)
    checks.push({
      id: 'textless',
      title: 'textless',
      status: shown.length ? 'fail' : noText && !child.has.inspect ? 'unknown' : 'pass',
      measured: shown.length
        ? `${new Set(shown.map((r) => r.id)).size} text runs on screen`
        : `no text in inspect or the DOM at ${textT.length} t (text drawn without either cannot be seen)`,
      ...(shown.length
        ? {
            detail: [...new Set(shown.map((r) => `${r.id} "${excerpt(r.text, 30)}"`))]
              .slice(0, 8)
              .join(', '),
            at: [...new Set(shown.map((r) => r.t))],
            where: shown.slice(0, 50).map((r) => ({ id: r.id, t: r.t, box: r.box })),
          }
        : {}),
    })
  }

  // timing: only what the author declared (decision 0011).
  if (req.timing?.length) {
    if (!child.has.inspect)
      checks.push({
        id: 'timing',
        title: 'timing',
        status: 'unknown',
        detail: 'requirements.json declares timings, but the source has no inspect(t)',
      })
    else {
      const results = await evaluateTimings(req.timing, (t) => child.inspect(t), o.project.manifest)
      const failing = results.filter((r) => !r.ok)
      checks.push({
        id: 'timing',
        title: 'timing',
        status: failing.length ? 'fail' : 'pass',
        measured: `${results.length - failing.length} of ${results.length} declared timings hold`,
        detail: failing.length
          ? failing
              .slice(0, 6)
              .map((r) => `${r.timing.note ?? r.timing.path}: ${r.detail}`)
              .join('; ')
          : undefined,
        at: failing.length ? [...new Set(failing.flatMap((r) => r.t))].slice(0, 50) : undefined,
      })
    }
  }

  // captions: the subtitle sidecar every export writes, measured; judged only on declared limits.
  const cues = await child.captions()
  const limits = req.captions
  const captions = cues ? captionStats(cues) : null
  if (!captions)
    checks.push({
      id: 'captions',
      title: 'captions',
      status: judged(limits !== undefined, true),
      measured: 'no captions(): exports write no subtitle sidecar',
      detail: limits ? 'requirements.json declares caption limits' : undefined,
    })
  else {
    // A caption the export refuses is an error, declared or not: render and deliver stop on it.
    const refused = captions.filter((c) => c.refused)
    const over = limits ? captionsOver(captions, limits) : []
    const timed = captions.filter((c) => !c.refused)
    const most = (k: 'cps' | 'lines' | 'longestLine') =>
      round(Math.max(0, ...timed.map((c) => c[k] ?? 0)), 2)
    const least = (k: 'duration' | 'gap') => {
      const v = timed.flatMap((c) => (c[k] === null ? [] : [c[k] as number]))
      return v.length ? `${round(Math.min(...v))} s` : 'none'
    }
    const pairs = timed.reduce((n, c) => n + c.overlaps.filter((o) => o > (c.index ?? 0)).length, 0)
    // The SRT's cue number, or for a caption no SRT carries, its place in captions() as render names it.
    const say = (c: CaptionStat) =>
      `${c.index === null ? `item ${c.item} of captions()` : `#${c.index}`} ${JSON.stringify(excerpt(c.text, 30))} at ${round(c.start)} s`
    const measuredCaptions = `${captions.length} captions: at most ${most('cps')} cps, ${most('lines')} lines, ${most('longestLine')} characters a line (grapheme clusters); shortest ${least('duration')}, smallest gap ${least('gap')}; ${pairs} overlapping pairs${refused.length ? `; ${refused.length} refused by every export` : ''}`
    const failing = [...refused, ...over]
    checks.push({
      id: 'captions',
      title: 'captions',
      status: refused.length ? 'fail' : judged(limits !== undefined, over.length > 0),
      measured: limits
        ? `${measuredCaptions}; ${over.length} over the declared limits (${Object.entries(limits)
            .map(([k, v]) => `${k} ${v}`)
            .join(', ')})`
        : measuredCaptions,
      detail: failing.length
        ? [
            ...refused.map((c) => `${say(c)}: ${c.refused}, which every export refuses`),
            ...over.slice(0, 8).map((c) => `${say(c)}: ${c.why.join(', ')}`),
          ].join('; ')
        : undefined,
      at: failing.length
        ? [...new Set(failing.flatMap((c) => (Number.isNaN(c.start) ? [] : [round(c.start)])))]
        : undefined,
    })
  }

  checks.push({
    id: 'assets',
    title: 'assets',
    status: host.failures.length ? 'fail' : 'pass',
    measured: `${host.failures.length} failed io.read/io.font calls; ${host.fonts.length} fonts loaded`,
    detail: host.failures.length
      ? host.failures.map((f) => `${f.call} ${f.path}: ${f.error}`).join('; ')
      : undefined,
  })

  // readback
  if (o.quick)
    checks.push({ id: 'readback', title: 'readback', status: 'unknown', detail: 'skipped (quick)' })
  else if ((width * 4) % 256 === 0)
    checks.push({
      id: 'readback',
      title: 'readback',
      status: 'pass',
      measured: `row of ${width * 4} bytes is 256-aligned`,
    })
  else if (!o.reopen)
    checks.push({
      id: 'readback',
      title: 'readback',
      status: 'unknown',
      detail: 'no way to open the source at an aligned width',
    })
  else {
    const hero =
      shots.find((s) => /hero/i.test(`${s.id} ${s.label}`)) ?? shots[Math.floor(shots.length / 2)]
    const t = snap(hero?.at ?? duration / 2)
    const aligned = Math.ceil(width / 64) * 64
    const other = await o.reopen({ width: aligned, height })
    try {
      const a = (await child.render(t, 'final')).pixels
      const b = (await other.render(t, 'final')).pixels
      const gw = Math.max(1, Math.round(width / 10))
      const gh = Math.max(1, Math.round(height / 10))
      const ga = lumaGrid(a, width, height, gw, gh)
      const gb = lumaGrid(b, aligned, height, gw, gh)
      let sum = 0
      for (let k = 0; k < ga.length; k++) sum += Math.abs((ga[k] as number) - (gb[k] as number))
      const mean = sum / ga.length
      // Sheared rows drift a few pixels per row and scramble the frame (Meridian read 18.8);
      // the 0.7 % reframing between the two widths alone stays under about 4.5.
      checks.push({
        id: 'readback',
        title: 'readback',
        status: mean > READBACK_LIMIT ? 'fail' : 'pass',
        measured: `mean luma diff ${round(mean, 2)} on a ${gw}×${gh} grid, ${width} vs ${aligned} px wide at t=${t} (limit ${READBACK_LIMIT})`,
        at: [t],
      })
    } finally {
      await other.close()
    }
  }

  // hdr10: the film's HDR as numbers, at the principal frames (never shown: a PQ image read as
  // sRGB would mislead).
  let hdr10: ReviewReport['diagnostics']['hdr10']
  const declared = o.project.manifest.hdr10
  if (declared) {
    const white = whiteOf(declared)
    const peak = declared.mastering.peak
    if (!o.hdr)
      checks.push({
        id: 'hdr10',
        title: 'HDR10 light',
        status: 'unknown',
        detail: 'no hdr10 host to measure the HDR10 render with',
      })
    else {
      // No GPU for an hdr10 host: unknown. A frame past the peak, or a layer's light it cannot
      // carry: a failure.
      const host = await o.hdr().catch((error: Error) => {
        checks.push({ id: 'hdr10', title: 'HDR10 light', status: 'unknown', detail: error.message })
        return undefined
      })
      if (host)
        try {
          const measured = await hdrLight(
            host,
            rendered.map((r) => r.t),
            white,
          )
          hdr10 = measured
          const most = (k: 'maxCll' | 'maxFall' | 'aboveWhite') =>
            Math.max(0, ...measured.map((f) => f[k]))
          checks.push({
            id: 'hdr10',
            title: 'HDR10 light',
            status: 'info',
            measured: `MaxCLL ${most('maxCll')} cd/m², MaxFALL ${most('maxFall')} cd/m², at most ${round(most('aboveWhite') * 100, 2)} % of pixels above Graphics White (${white} cd/m²) at ${measured.length} principal frames; mastering peak ${peak} cd/m²`,
          })
        } catch (error) {
          checks.push({
            id: 'hdr10',
            title: 'HDR10 light',
            status: 'fail',
            detail: (error as Error).message,
          })
        } finally {
          await host.close()
        }
    }
  }

  // alpha
  const nonOpaque = Math.max(...rendered.map((r) => frameStats(r.pixels).nonOpaque))
  checks.push({
    id: 'alpha',
    title: 'alpha',
    status: nonOpaque === 0 ? 'pass' : 'unknown',
    measured: `${round(nonOpaque * 100, 2)} % non-opaque pixels (worst principal frame)`,
    detail: nonOpaque === 0 ? undefined : 'diagnostic: no requirement says the output is opaque',
  })

  // Diagnostics.
  const exposure = rendered.map((r) => {
    const s = frameStats(r.pixels)
    return {
      t: r.t,
      meanLuma: round(s.mean, 1),
      clipped: round(s.clipped, 2),
      crushed: round(s.crushed, 2),
    }
  })
  const contrast: ReviewReport['diagnostics']['contrast'] = []
  for (const r of rendered) {
    for (const run of runs.filter((x) => x.t === r.t && x.text.trim())) {
      const ratio = boxContrast({ t: r.t, pixels: r.pixels, width, height }, run.box)
      contrast.push({ id: run.id, t: r.t, ratio: ratio === null ? null : round(ratio, 2) })
    }
  }
  const moved = samples.filter((s) => s.diff !== null)
  const listed = await child.audio()
  let audio: ReviewReport['diagnostics']['audio'] = null
  if (listed) {
    // Measured, never judged: a loudness target is the placement's, declared where it applies.
    // Coverage and loudness are of the clips heard: a src without sound is silence.
    let heard: readonly SampledClip[] = listed
    let loudness: Loudness | null = null
    try {
      const mixed = mixWav(o.project.root, listed, { from: 0, to: duration })
      heard = mixed.clips
      loudness = mixed.loudness
    } catch {
      // No ffmpeg, or a clip it cannot read: the audio check of render and deliver says so.
    }
    const spans = heard
      .map((c) => [c.at, c.to !== undefined ? c.at + c.to - (c.from ?? 0) : duration] as const)
      .sort((a, b) => a[0] - b[0])
    let covered = 0
    let end = 0
    for (const [a, b] of spans) {
      const s = Math.max(a, end)
      const e = Math.min(b, duration)
      if (e > s) covered += e - s
      end = Math.max(end, b)
    }
    audio = { clips: heard.length, coverage: round(covered / duration, 3), loudness }
  }

  // The frames and the sheet have encoded beside the checks.
  await pngs.done()
  return {
    version: 1,
    manifest: { width, height, fps, duration },
    frames,
    contactSheet: contactSheetFile,
    checks,
    diagnostics: {
      exposure,
      contrast,
      motion: {
        samples: samples.length,
        staticPercent: moved.length
          ? round((100 * moved.filter((s) => (s.diff as number) < 0.5).length) / moved.length, 1)
          : null,
      },
      alpha: { nonOpaque: round(nonOpaque, 4) },
      captions:
        captions?.map((c) => ({
          ...c,
          duration: c.duration === null ? null : round(c.duration),
          cps: c.cps === null ? null : round(c.cps, 2),
          gap: c.gap === null ? null : round(c.gap),
        })) ?? null,
      audio,
      ...(hdr10 ? { hdr10 } : {}),
    },
    elapsedMs: Math.round(performance.now() - start),
  }
}
