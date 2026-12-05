// The motion between two frames of a shot as a similarity (shift, rotation, zoom), a tracker that
// places every frame on the camera's path, and the path as reference tracks. Pure code on small
// grey pictures: no GPU, no files, no clock, so a preview or a test runs it as the tool does.
//
// Corners are picked on a grid so they spread over the frame; each is followed into the next frame
// by matching a small patch (zero-mean normalised correlation), coarse to fine over an image
// pyramid, starting from a whole-frame shift found on the coarsest level, so a jump of a quarter of
// the frame is still found. RANSAC fits a similarity to the matches, leaving moving subjects and
// wrong matches out; the share that agrees is the confidence.
//
// Coordinates are normalised: origin at the frame's centre, x right, y down, 1 = the frame's long
// side, so one number means the same at any size and rotation is not skewed by the aspect ratio.
// A similarity maps z = x + iy to exp(ls + i·rot)·z + (x + iy).
//
// The corners, matching, RANSAC and similarity maths are ported from RSMPS's
// src/engine/lib/stabilize.ts (github.com/GustafMos/rsmps, its analysis half only); the keyframe
// tracker and the tracks are Shaderera's. RSMPS's licence:
//
//   MIT License
//
//   Copyright (c) 2026 PixelArtify Studio contributors
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software
//   and associated documentation files (the "Software"), to deal in the Software without
//   restriction, including without limitation the rights to use, copy, modify, merge, publish,
//   distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
//   Software is furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all copies or
//   substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
//   BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
//   NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
//   DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import type { TracksDoc } from './reference-tracks.ts'

/** A grey picture: luma 0–255, row by row. */
export type Grey = { w: number; h: number; d: Float32Array }

/** The long side, in pixels, motion is measured at. */
export const ANALYSIS_SIDE = 256

/** Half size, each pixel the average of four. */
export const down2 = (g: Grey): Grey => {
  const w = Math.max(1, g.w >> 1)
  const h = Math.max(1, g.h >> 1)
  const d = new Float32Array(w * h)
  const px = (x: number, y: number) =>
    g.d[Math.min(g.h - 1, y) * g.w + Math.min(g.w - 1, x)] as number
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      d[y * w + x] =
        (px(2 * x, 2 * y) +
          px(2 * x + 1, 2 * y) +
          px(2 * x, 2 * y + 1) +
          px(2 * x + 1, 2 * y + 1)) *
        0.25
  return { w, h, d }
}

/** Level 0 is the picture, each next level half the size: 4 levels at 256 px. */
export const pyramid = (g: Grey): Grey[] => {
  const long = Math.max(g.w, g.h)
  const levels = Math.max(1, Math.min(4, Math.floor(Math.log2(Math.max(1, long) / 24)) + 1))
  const out = [g]
  for (let i = 1; i < levels; i++) out.push(down2(out[i - 1] as Grey))
  return out
}

/** Whether two pictures are the same, value for value (a held frame of a stop motion). */
export const sameGrey = (a: Grey, b: Grey) =>
  a.w === b.w && a.h === b.h && a.d.every((v, i) => v === b.d[i])

export type Corner = { x: number; y: number; score: number }

/**
 * Shi-Tomasi corners (the smaller eigenvalue of the gradient structure over a 5×5 window), the
 * best in each grid cell so they spread over the whole frame, clear of the edge by `border`.
 */
export const findCorners = (
  g: Grey,
  o: { cell?: number; border?: number; min?: number } = {},
): Corner[] => {
  const { w, h, d } = g
  const long = Math.max(w, h)
  const cell = o.cell ?? Math.max(10, Math.round(long / 14))
  const border = o.border ?? Math.max(8, Math.round(long / 28))
  const min = o.min ?? 20
  if (w < 2 * border + 6 || h < 2 * border + 6) return []
  const ixx = new Float32Array(w * h)
  const iyy = new Float32Array(w * h)
  const ixy = new Float32Array(w * h)
  const v = (i: number) => d[i] as number
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const gx = (v(i + 1) - v(i - 1)) * 0.5
      const gy = (v(i + w) - v(i - w)) * 0.5
      ixx[i] = gx * gx
      iyy[i] = gy * gy
      ixy[i] = gx * gy
    }
  const r = 2
  const area = (2 * r + 1) ** 2
  const best = new Map<number, Corner>()
  const cw = Math.ceil(w / cell)
  for (let y = border; y < h - border; y++)
    for (let x = border; x < w - border; x++) {
      let a = 0
      let b = 0
      let c = 0
      for (let yy = y - r; yy <= y + r; yy++)
        for (let xx = x - r; xx <= x + r; xx++) {
          const i = yy * w + xx
          a += ixx[i] as number
          c += iyy[i] as number
          b += ixy[i] as number
        }
      a /= area
      b /= area
      c /= area
      const score = (a + c - Math.sqrt((a - c) * (a - c) + 4 * b * b)) * 0.5
      if (score < min) continue
      const key = Math.floor(y / cell) * cw + Math.floor(x / cell)
      const cur = best.get(key)
      if (!cur || score > cur.score) best.set(key, { x, y, score })
    }
  return [...best.values()].sort((p, q) => p.y * w + p.x - (q.y * w + q.x))
}

type Template = { v: Float32Array; norm: number; hs: number }

const template = (g: Grey, cx: number, cy: number, hs: number): Template | null => {
  if (cx - hs < 0 || cy - hs < 0 || cx + hs >= g.w || cy + hs >= g.h) return null
  const n = (2 * hs + 1) ** 2
  const v = new Float32Array(n)
  let sum = 0
  let k = 0
  for (let y = cy - hs; y <= cy + hs; y++)
    for (let x = cx - hs; x <= cx + hs; x++) {
      const p = g.d[y * g.w + x] as number
      v[k++] = p
      sum += p
    }
  const mean = sum / n
  let sq = 0
  for (let i = 0; i < n; i++) {
    const p = (v[i] as number) - mean
    v[i] = p
    sq += p * p
  }
  const norm = Math.sqrt(sq)
  return norm < 1e-3 * n ? null : { v, norm, hs }
}

/** Zero-mean normalised correlation with the patch of `g` centred at (cx, cy); -1 off the picture or flat. */
const zncc = (t: Template, g: Grey, cx: number, cy: number) => {
  const hs = t.hs
  if (cx - hs < 0 || cy - hs < 0 || cx + hs >= g.w || cy + hs >= g.h) return -1
  const n = (2 * hs + 1) ** 2
  let sum = 0
  let sq = 0
  let dot = 0
  let k = 0
  for (let y = cy - hs; y <= cy + hs; y++)
    for (let x = cx - hs; x <= cx + hs; x++) {
      const p = g.d[y * g.w + x] as number
      sum += p
      sq += p * p
      dot += p * (t.v[k++] as number)
    }
  const varc = sq - (sum * sum) / n
  if (varc < 1e-3 * n) return -1
  return dot / (t.norm * Math.sqrt(varc))
}

/** The best whole-pixel position within `r` of (gx, gy), and its score. */
const searchBest = (t: Template, g: Grey, gx: number, gy: number, r: number) => {
  let best = { x: gx, y: gy, s: -2 }
  for (let y = gy - r; y <= gy + r; y++)
    for (let x = gx - r; x <= gx + r; x++) {
      const s = zncc(t, g, x, y)
      if (s > best.s) best = { x, y, s }
    }
  return best
}

/** The peak of the parabola through three scores, in -0.5..0.5. */
const peak = (m: number, c: number, p: number) => {
  const den = m - 2 * c + p
  if (den >= -1e-9) return 0
  return Math.max(-0.5, Math.min(0.5, (0.5 * (m - p)) / den))
}

/**
 * The shift of the whole picture from `a` to `b`, trying every shift up to `range` of the picture
 * and keeping the best correlation of the overlap; a small pull toward no shift settles ties on
 * repeating textures.
 */
export const globalShift = (a: Grey, b: Grey, range = 0.3) => {
  const rx = Math.max(2, Math.round(a.w * range))
  const ry = Math.max(2, Math.round(a.h * range))
  let best = { sx: 0, sy: 0, score: -2 }
  let bestAdj = -9
  for (let sy = -ry; sy <= ry; sy++)
    for (let sx = -rx; sx <= rx; sx++) {
      const x0 = Math.max(0, -sx)
      const x1 = Math.min(a.w, b.w - sx)
      const y0 = Math.max(0, -sy)
      const y1 = Math.min(a.h, b.h - sy)
      const n = (x1 - x0) * (y1 - y0)
      if (n < a.w * a.h * 0.3) continue
      let sa = 0
      let sb = 0
      let saa = 0
      let sbb = 0
      let sab = 0
      for (let y = y0; y < y1; y++) {
        let ia = y * a.w + x0
        let ib = (y + sy) * b.w + x0 + sx
        for (let x = x0; x < x1; x++, ia++, ib++) {
          const u = a.d[ia] as number
          const v = b.d[ib] as number
          sa += u
          sb += v
          saa += u * u
          sbb += v * v
          sab += u * v
        }
      }
      const va = saa - (sa * sa) / n
      const vb = sbb - (sb * sb) / n
      if (va < 1e-3 * n || vb < 1e-3 * n) continue
      const score = (sab - (sa * sb) / n) / Math.sqrt(va * vb)
      const adj = score - 0.04 * ((sx / rx) ** 2 + (sy / ry) ** 2)
      if (adj > bestAdj) {
        bestAdj = adj
        best = { sx, sy, score }
      }
    }
  return best
}

/** z' = exp(ls + i·rot)·z + (x + iy), in normalised coordinates. */
export type Sim = { ls: number; rot: number; x: number; y: number }

export const IDENTITY: Sim = { ls: 0, rot: 0, x: 0, y: 0 }

/** `outer` after `inner`: outer(inner(z)). */
export const compose = (outer: Sim, inner: Sim): Sim => {
  const s = Math.exp(outer.ls)
  const c = Math.cos(outer.rot) * s
  const n = Math.sin(outer.rot) * s
  return {
    ls: outer.ls + inner.ls,
    rot: outer.rot + inner.rot,
    x: c * inner.x - n * inner.y + outer.x,
    y: n * inner.x + c * inner.y + outer.y,
  }
}

export const invert = (t: Sim): Sim => {
  const s = Math.exp(-t.ls)
  const c = Math.cos(-t.rot) * s
  const n = Math.sin(-t.rot) * s
  return { ls: -t.ls, rot: -t.rot, x: -(c * t.x - n * t.y), y: -(n * t.x + c * t.y) }
}

export const applySim = (t: Sim, x: number, y: number): [number, number] => {
  const s = Math.exp(t.ls)
  const c = Math.cos(t.rot) * s
  const n = Math.sin(t.rot) * s
  return [c * x - n * y + t.x, n * x + c * y + t.y]
}

type Pairs = { px: Float64Array; py: Float64Array; qx: Float64Array; qy: Float64Array }
const P = (a: Float64Array, i: number) => a[i] as number

/** The similarity through two point pairs. */
const fit2 = (m: Pairs, i: number, j: number): Sim | null => {
  const dpx = P(m.px, j) - P(m.px, i)
  const dpy = P(m.py, j) - P(m.py, i)
  const dqx = P(m.qx, j) - P(m.qx, i)
  const dqy = P(m.qy, j) - P(m.qy, i)
  const den = dpx * dpx + dpy * dpy
  if (den < 1e-12) return null
  const re = (dqx * dpx + dqy * dpy) / den
  const im = (dqy * dpx - dqx * dpy) / den
  const mag = Math.hypot(re, im)
  if (mag < 1e-6) return null
  const x0 = P(m.px, i)
  const y0 = P(m.py, i)
  return {
    ls: Math.log(mag),
    rot: Math.atan2(im, re),
    x: P(m.qx, i) - (re * x0 - im * y0),
    y: P(m.qy, i) - (im * x0 + re * y0),
  }
}

/** The least-squares similarity over the pairs `idx` (closed form on complex numbers). */
const fitAll = (m: Pairs, idx: readonly number[]): Sim | null => {
  const n = idx.length
  if (n < 2) return null
  let pcx = 0
  let pcy = 0
  let qcx = 0
  let qcy = 0
  for (const i of idx) {
    pcx += P(m.px, i)
    pcy += P(m.py, i)
    qcx += P(m.qx, i)
    qcy += P(m.qy, i)
  }
  pcx /= n
  pcy /= n
  qcx /= n
  qcy /= n
  let re = 0
  let im = 0
  let den = 0
  for (const i of idx) {
    const ax = P(m.px, i) - pcx
    const ay = P(m.py, i) - pcy
    const bx = P(m.qx, i) - qcx
    const by = P(m.qy, i) - qcy
    re += ax * bx + ay * by
    im += ax * by - ay * bx
    den += ax * ax + ay * ay
  }
  if (den < 1e-12) return null
  re /= den
  im /= den
  const mag = Math.hypot(re, im)
  if (mag < 1e-6) return null
  return {
    ls: Math.log(mag),
    rot: Math.atan2(im, re),
    x: qcx - (re * pcx - im * pcy),
    y: qcy - (im * pcx + re * pcy),
  }
}

/** Which pairs `t` maps within `tol`, and their summed error. */
const agree = (m: Pairs, t: Sim, tol: number) => {
  const s = Math.exp(t.ls)
  const c = Math.cos(t.rot) * s
  const n = Math.sin(t.rot) * s
  const idx: number[] = []
  let err = 0
  for (let i = 0; i < m.px.length; i++) {
    const e = Math.hypot(
      c * P(m.px, i) - n * P(m.py, i) + t.x - P(m.qx, i),
      n * P(m.px, i) + c * P(m.py, i) + t.y - P(m.qy, i),
    )
    if (e < tol) {
      idx.push(i)
      err += e
    }
  }
  return { idx, err }
}

/**
 * RANSAC: a similarity from two pairs at a time, drawn by a fixed pseudo-random sequence (the same
 * input gives the same answer); keep the one most pairs agree with within `tol`, then refit on
 * those three times. Moving subjects and wrong matches stay outside.
 */
export const ransacSimilarity = (
  m: Pairs,
  tol: number,
  iterations = 160,
): { sim: Sim; inliers: number } | null => {
  const n = m.px.length
  if (n < 3) return null
  let seed = 0x9e3779b9
  const rnd = (k: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % k
  }
  let best: Sim | null = null
  let bestCount = 0
  let bestErr = Number.POSITIVE_INFINITY
  for (let it = 0; it < iterations; it++) {
    const i = rnd(n)
    let j = rnd(n)
    if (j === i) j = (j + 1) % n
    if (Math.hypot(P(m.px, i) - P(m.px, j), P(m.py, i) - P(m.py, j)) < 0.08) continue
    const t = fit2(m, i, j)
    if (!t || Math.abs(t.ls) > 0.5) continue
    const { idx, err } = agree(m, t, tol)
    if (idx.length > bestCount || (idx.length === bestCount && err < bestErr)) {
      best = t
      bestCount = idx.length
      bestErr = err
    }
  }
  if (!best) return null
  for (let round = 0; round < 3; round++) {
    const t = fitAll(m, agree(m, best, tol).idx)
    if (!t) break
    best = t
  }
  return { sim: best, inliers: agree(m, best, tol).idx.length }
}

/** The motion from one frame to the next. */
export type Step = {
  /** Where the first frame's content is in the second (normalised coordinates). */
  sim: Sim
  /** 0..1: how much of the evidence agrees. Below UNCERTAIN it is not trusted. */
  confidence: number
  inliers: number
  matches: number
  corners: number
}

/** A step whose confidence is below this is not trusted. */
export const UNCERTAIN = 0.4

const NONE: Step = { sim: IDENTITY, confidence: 0, inliers: 0, matches: 0, corners: 0 }

/** The motion from frame `a` to frame `b`, each given as its pyramid. */
export const estimateStep = (pa: readonly Grey[], pb: readonly Grey[]): Step => {
  const K = Math.min(pa.length, pb.length)
  const g0 = pa[0] as Grey
  const b0 = pb[0] as Grey
  if (g0.w !== b0.w || g0.h !== b0.h) return NONE
  // The whole frame's shift on the coarsest level: every corner's first guess.
  let gx = 0
  let gy = 0
  if (K >= 2) {
    const gs = globalShift(pa[K - 1] as Grey, pb[K - 1] as Grey)
    if (gs.score > 0.25) {
      gx = gs.sx
      gy = gs.sy
    }
  }
  const corners = findCorners(g0)
  const start = Math.max(0, K - 2)
  const up = 2 ** (K - 1 - start)
  const L = Math.max(g0.w, g0.h)
  const px: number[] = []
  const py: number[] = []
  const qx: number[] = []
  const qy: number[] = []
  for (const c of corners) {
    let dx = gx * up
    let dy = gy * up
    let ok = true
    for (let lv = start; lv >= 0; lv--) {
      const f = 2 ** lv
      const ga = pa[lv] as Grey
      const gb = pb[lv] as Grey
      const tx = Math.round(c.x / f)
      const ty = Math.round(c.y / f)
      const t = template(ga, tx, ty, lv === 0 ? 5 : lv === 1 ? 4 : 3)
      if (!t) {
        ok = false
        break
      }
      const m = searchBest(t, gb, Math.round(tx + dx), Math.round(ty + dy), lv === start ? 4 : 2)
      if (m.s < (lv === 0 ? 0.75 : 0.35)) {
        ok = false
        break
      }
      dx = m.x - tx
      dy = m.y - ty
      if (lv === 0) {
        // Below a pixel, by a parabola through the neighbouring scores.
        dx += peak(zncc(t, gb, m.x - 1, m.y), m.s, zncc(t, gb, m.x + 1, m.y))
        dy += peak(zncc(t, gb, m.x, m.y - 1), m.s, zncc(t, gb, m.x, m.y + 1))
      } else {
        dx *= 2
        dy *= 2
      }
    }
    if (!ok) continue
    px.push((c.x + 0.5 - g0.w / 2) / L)
    py.push((c.y + 0.5 - g0.h / 2) / L)
    qx.push((c.x + dx + 0.5 - g0.w / 2) / L)
    qy.push((c.y + dy + 0.5 - g0.h / 2) / L)
  }
  const matches = px.length
  if (matches < 4) return { ...NONE, matches, corners: corners.length }
  const fit = ransacSimilarity(
    {
      px: Float64Array.from(px),
      py: Float64Array.from(py),
      qx: Float64Array.from(qx),
      qy: Float64Array.from(qy),
    },
    2.0 / L,
  )
  if (!fit) return { ...NONE, matches, corners: corners.length }
  // Few agreeing points are weak evidence, even when they are all the matches there are.
  let confidence = (fit.inliers / matches) * Math.min(1, fit.inliers / 10)
  if (fit.inliers < 6) confidence = Math.min(confidence, 0.2)
  return { sim: fit.sim, confidence, inliers: fit.inliers, matches, corners: corners.length }
}

/** A measurement this strong from the keyframe keeps the keyframe; weaker, the tracker moves on. */
export const KEEP = 0.6

/** One frame as the tracker measured it. */
export type Measured = {
  /** Where frame 0's content is in this frame; the camera's pose is its inverse. */
  content: Sim
  /** The confidence of the measurement that placed it: 1 for frame 0 and for a held frame. */
  confidence: number
  /** Whether it was placed by a trusted measurement (else it holds the frame before's place). */
  trusted: boolean
  /** Whether it is the same picture as the frame before, so was not measured. */
  held: boolean
}

/**
 * The tracker: each frame is measured against a keyframe, not the frame before, so the small
 * error of each measurement does not add up from frame to frame. While the keyframe still matches
 * well (confidence at least KEEP) it stays; otherwise the frame is measured from the frame before
 * and becomes the next keyframe. A frame no measurement trusts keeps the place of the frame before
 * and becomes the keyframe, so the path goes on from it.
 */
export const createTracker = () => {
  let key: { levels: Grey[]; content: Sim } | undefined
  let prev: { grey: Grey; levels: Grey[]; content: Sim } | undefined
  return (grey: Grey): Measured => {
    if (!prev) {
      const levels = pyramid(grey)
      key = { levels, content: IDENTITY }
      prev = { grey, levels, content: IDENTITY }
      return { content: IDENTITY, confidence: 1, trusted: true, held: false }
    }
    if (sameGrey(prev.grey, grey))
      return { content: prev.content, confidence: 1, trusted: true, held: true }
    const levels = pyramid(grey)
    const fromKey = estimateStep((key as { levels: Grey[] }).levels, levels)
    let placed: Measured
    if (fromKey.confidence >= KEEP) {
      const content = compose(fromKey.sim, (key as { content: Sim }).content)
      placed = { content, confidence: fromKey.confidence, trusted: true, held: false }
    } else {
      const step = estimateStep(prev.levels, levels)
      const trusted = step.confidence >= UNCERTAIN
      const content = trusted ? compose(step.sim, prev.content) : prev.content
      placed = { content, confidence: step.confidence, trusted, held: false }
      key = { levels, content }
    }
    prev = { grey, levels, content: placed.content }
    return placed
  }
}

/** A frame as decoded: its source time and its grey picture. */
export type Frame = { t: number; grey: Grey }

/** Every frame measured by one tracker, in order, with its time. */
export const measure = async (frames: AsyncIterable<Frame> | Iterable<Frame>) => {
  const track = createTracker()
  const times: number[] = []
  const measured: Measured[] = []
  for await (const f of frames) {
    times.push(f.t)
    measured.push(track(f.grey))
  }
  return { times, measured, held: measured.filter((m) => m.held).length }
}

/**
 * The reference-tracks document for a video `width` × `height` (as displayed) from its frames'
 * times and measurements: the camera's centre (`x`, `y`, source px of the first frame, origin
 * top-left), turn (`rotate`, radians, clockwise on screen) and the size of its view (`scale`, 1 =
 * the first frame's; 0.5 = zoomed in to half of it), and the `confidence` of each measurement.
 * Where none is trusted the pose is null and a limit says the path assumes no motion across it.
 */
export const cameraTracks = (
  video: { width: number; height: number },
  times: readonly number[],
  measured: readonly Measured[],
  source: TracksDoc['source'],
  tool: Record<string, unknown>,
  params: Record<string, unknown>,
): TracksDoc => {
  if (times.length === 0) throw new Error('The video has no frames')
  const L = Math.max(video.width, video.height)
  const m = (i: number) => measured[i] as Measured
  const channel = (name: string, unit: string, value: (i: number) => number | null) => ({
    element: 'camera',
    channel: name,
    unit,
    samples: times.map((t, i) => [t, value(i)] as [number, number | null]),
  })
  const pose =
    (f: (p: ReturnType<typeof invert>) => number) =>
    (i: number): number | null =>
      m(i).trusted ? f(invert(m(i).content)) : null
  const limits: TracksDoc['limits'] = []
  for (let i = 1; i < times.length; i++) {
    if (m(i).trusted) continue
    let j = i
    while (j + 1 < times.length && !m(j + 1).trusted) j++
    const one = i === j
    limits.push({
      where: 'camera',
      reason: `no motion found into ${one ? 'this frame' : 'these frames'} (confidence below ${UNCERTAIN}): the path assumes none across ${one ? 'it' : 'them'}`,
      from: times[i] as number,
      to: times[j] as number,
    })
    i = j
  }
  return {
    format: 'shaderera.analysis/1',
    kind: 'reference-tracks',
    source,
    tool,
    params,
    frame: { width: video.width, height: video.height, pixelRatio: 1 },
    tracks: [
      channel('confidence', 'ratio', (i) => m(i).confidence),
      channel(
        'rotate',
        'rad',
        pose((p) => p.rot),
      ),
      channel(
        'scale',
        'ratio',
        pose((p) => Math.exp(p.ls)),
      ),
      channel(
        'x',
        'source-px',
        pose((p) => video.width / 2 + p.x * L),
      ),
      channel(
        'y',
        'source-px',
        pose((p) => video.height / 2 + p.y * L),
      ),
    ],
    declared: [],
    limits,
  }
}
