// analysis-camera-motion, headless: copied into a project the way `add` lays it out (with
// analysis-reference-tracks, which it requires); synthetic frames of a value-noise texture seen
// through known similarities, measured and written as reference tracks, read back with the
// reference reader; and the smoothing helper.

import assert from 'node:assert/strict'
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const plugins = join(import.meta.dirname, '..')
const project = join(plugins, 'out', 'analysis-camera-motion')
rmSync(project, { recursive: true, force: true })
for (const name of ['analysis-camera-motion', 'analysis-reference-tracks']) {
  const label = JSON.parse(readFileSync(join(plugins, name, 'shaderera.item.json'), 'utf8')) as {
    files: string[]
  }
  for (const f of label.files) {
    mkdirSync(dirname(join(project, f)), { recursive: true })
    cpSync(join(plugins, name, f), join(project, f))
  }
}
const from = (p: string) => import(pathToFileURL(join(project, p)).href)
const est = (await from(
  'tools/camera-motion-estimate.ts',
)) as typeof import('../analysis-camera-motion/tools/camera-motion-estimate.ts')
const { analysisSize } = (await from(
  'tools/camera-motion.ts',
)) as typeof import('../analysis-camera-motion/tools/camera-motion.ts')
const { cameraTracks, measure } = est
const { smooth } = (await from(
  'src/camera/smooth.ts',
)) as typeof import('../analysis-camera-motion/src/camera/smooth.ts')
const { readTracks, track } = (await from(
  'src/reference/tracks.ts',
)) as typeof import('../analysis-reference-tracks/src/reference/tracks.ts')
const { tracksJson } = (await from(
  'tools/reference-tracks.ts',
)) as typeof import('../analysis-reference-tracks/tools/reference-tracks.ts')
type Sim = import('../analysis-camera-motion/tools/camera-motion-estimate.ts').Sim
type Grey = import('../analysis-camera-motion/tools/camera-motion-estimate.ts').Grey

const W = 256
const H = 144
const L = Math.max(W, H)

/** A lattice value in 0..1, the same for the same cell. */
const cell = (i: number, j: number, o: number) => {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(o, 2246822519)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
/** Value noise over four octaves at a point in normalised units: a texture with corners at every scale. */
const texture = (u: number, v: number) => {
  let sum = 0
  for (let o = 0; o < 4; o++) {
    const f = 12 * 2 ** o
    const x = u * f + 100
    const y = v * f + 100
    const i = Math.floor(x)
    const j = Math.floor(y)
    const a = x - i
    const b = y - j
    const s = (q: number) => q * q * (3 - 2 * q)
    const top = cell(i, j, o) + (cell(i + 1, j, o) - cell(i, j, o)) * s(a)
    const bottom = cell(i, j + 1, o) + (cell(i + 1, j + 1, o) - cell(i, j + 1, o)) * s(a)
    sum += (top + (bottom - top) * s(b)) / 2 ** o
  }
  return (sum / 1.875) * 255
}
/** The frame that shows the texture moved by `content` (where frame 0's content lands). */
const frame = (content: Sim, paint?: (x: number, y: number) => number | undefined): Grey => {
  const back = est.invert(content)
  const d = new Float32Array(W * H)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const [u, v] = est.applySim(back, (x + 0.5 - W / 2) / L, (y + 0.5 - H / 2) / L)
      d[y * W + x] = paint?.(x, y) ?? texture(u, v)
    }
  return { w: W, h: H, d }
}
const step = (a: Grey, b: Grey) => est.estimateStep(est.pyramid(a), est.pyramid(b))
const near = (got: number, want: number, tol: number, what: string) =>
  assert.ok(Math.abs(got - want) <= tol, `${what}: ${got}, want ${want} ± ${tol}`)

test('camera-motion: a shift, a turn and a zoom between two frames are measured', () => {
  const still = frame(est.IDENTITY)
  const shift = step(still, frame({ ls: 0, rot: 0, x: 6 / L, y: -4 / L }))
  near(shift.sim.x * L, 6, 0.25, 'shift x px')
  near(shift.sim.y * L, -4, 0.25, 'shift y px')
  assert.ok(shift.confidence > 0.8, `confidence ${shift.confidence}`)

  const turn = step(still, frame({ ls: Math.log(1.04), rot: 0.03, x: 2 / L, y: 1 / L }))
  near(turn.sim.rot, 0.03, 0.003, 'rotation rad')
  near(Math.exp(turn.sim.ls), 1.04, 0.004, 'zoom')
  near(turn.sim.x * L, 2, 0.4, 'turn x px')
})

test('camera-motion: a quarter-frame jump is found from the whole-frame shift', () => {
  const s = step(frame(est.IDENTITY), frame({ ls: 0, rot: 0, x: 60 / L, y: 10 / L }))
  near(s.sim.x * L, 60, 0.4, 'jump x px')
  near(s.sim.y * L, 10, 0.4, 'jump y px')
})

test('camera-motion: a subject moving over a still ground leaves the camera still', () => {
  // A textured square a quarter of the frame wide moves 10 px; the ground does not.
  const square = (dx: number) => (x: number, y: number) =>
    x >= 40 + dx && x < 104 + dx && y >= 40 && y < 104 ? texture(x / 30 + 9, y / 30) : undefined
  const s = step(frame(est.IDENTITY, square(0)), frame(est.IDENTITY, square(10)))
  near(s.sim.x * L, 0, 0.2, 'x px')
  near(s.sim.y * L, 0, 0.2, 'y px')
  assert.ok(s.confidence >= est.UNCERTAIN, `confidence ${s.confidence}`)
})

test('camera-motion: frames placed on the camera path; held and flat frames; written as reference tracks', async () => {
  const flat: Grey = { w: W, h: H, d: new Float32Array(W * H).fill(90) }
  const pan = (px: number): Sim => ({ ls: 0, rot: 0, x: -px / L, y: 0 })
  const frames = [
    { t: 0, grey: frame(pan(0)) },
    { t: 0.04, grey: frame(pan(3)) },
    { t: 0.08, grey: frame(pan(3)) }, // held
    { t: 0.12, grey: frame(pan(6)) },
    { t: 0.16, grey: flat }, // nothing to match
    { t: 0.2, grey: flat },
  ]
  const { times, measured, held } = await measure(frames)
  assert.equal(held, 2, 'the repeated frame and the second flat frame are not measured again')
  assert.deepEqual(times, [0, 0.04, 0.08, 0.12, 0.16, 0.2])
  assert.equal(measured[4]?.confidence, 0)
  assert.equal(measured[4]?.trusted, false)

  const source = { path: 'footage/pan.mp4', bytes: 1, sha256: 'a'.repeat(64) }
  // Measured at 256 px; the clip is 1024 px wide, so 3 px measured is 12 px of the clip.
  const doc = cameraTracks(
    { width: 1024, height: 576 },
    times,
    measured,
    source,
    { script: 't' },
    {},
  )
  const read = readTracks(tracksJson(doc), 'footage/pan.camera.tracks.json')
  const x = track(read, 'camera', 'x').samples
  // Content moving left 3 px = the camera's centre moving right 12 px of the clip.
  near(x[0]?.[1] as number, 512, 1e-9, 'x at frame 0')
  near(x[1]?.[1] as number, 524, 1, 'x at frame 1')
  near(x[2]?.[1] as number, 524, 1, 'x held')
  near(x[3]?.[1] as number, 536, 1, 'x at frame 3')
  // The flat frame: no motion found, so no pose; the second is held on it (a step of 1).
  assert.equal(x[4]?.[1], null)
  assert.notEqual(x[5]?.[1], null)
  assert.deepEqual(read.limits, [
    {
      where: 'camera',
      reason:
        'no motion found into this frame (confidence below 0.4): the path assumes none across it',
      from: 0.16,
      to: 0.16,
    },
  ])
  assert.deepEqual(
    read.tracks.map((t) => [t.channel, t.unit]),
    [
      ['confidence', 'ratio'],
      ['rotate', 'rad'],
      ['scale', 'ratio'],
      ['x', 'source-px'],
      ['y', 'source-px'],
    ],
  )
  assert.deepEqual(read.frame, { width: 1024, height: 576, pixelRatio: 1 })
  assert.deepEqual(analysisSize(1024, 576), { w: 256, h: 144 })
  assert.deepEqual(analysisSize(200, 100), { w: 200, h: 100 }, 'never enlarged')
})

test('camera-motion: a camera that turns and zooms reads as turn and scale of its view', () => {
  // Content turned by +0.02 rad and grown 5 %: the camera turned -0.02 rad and its view is 1/1.05.
  const s = step(frame(est.IDENTITY), frame({ ls: Math.log(1.05), rot: 0.02, x: 0, y: 0 }))
  const track = est.createTracker()
  track(frame(est.IDENTITY))
  const pose = est.invert(track(frame({ ls: Math.log(1.05), rot: 0.02, x: 0, y: 0 })).content)
  near(pose.rot, -0.02, 0.003, 'camera rotate')
  near(Math.exp(pose.ls), 1 / 1.05, 0.004, 'camera view scale')
  near(s.sim.rot, 0.02, 0.003, 'the step itself')
})

test('smooth: a straight pan stays straight, shake is taken out, null stays null', () => {
  const line = Array.from(
    { length: 50 },
    (_, i) => [i / 25, 100 + 40 * (i / 25)] as [number, number],
  )
  for (const [t, v] of smooth(line, 0.3)) near(v as number, 100 + 40 * t, 1e-6, `line at ${t}`)
  const shaky = line.map(([t, v], i) => [t, v + (i % 2 ? 3 : -3)] as [number, number | null])
  shaky[10] = [shaky[10]?.[0] as number, null]
  const out = smooth(shaky, 0.2)
  assert.equal(out[10]?.[1], null)
  for (let i = 5; i < 45; i++) {
    if (i === 10) continue
    const [t, v] = out[i] as [number, number]
    near(v, 100 + 40 * t, 0.6, `smoothed at ${t}`)
  }
  assert.throws(() => smooth(line, 0), /give the width in seconds, above 0/)
})
