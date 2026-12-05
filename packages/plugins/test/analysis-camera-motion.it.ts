// analysis-camera-motion end to end with ffmpeg: a 1280×720 value-noise picture, cropped by a
// 640×360 window that pans right at 120 px/s and bobs 15 px up and down once a second, encoded as
// H.264; the tool, run as a person runs it, reads the camera's centre back within a pixel and a
// half (the crop lands on whole pixels).

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { encode } from 'fast-png'

const plugins = join(import.meta.dirname, '..')
const root = join(plugins, 'out', 'analysis-camera-motion-it')
rmSync(root, { recursive: true, force: true })
for (const name of ['analysis-camera-motion', 'analysis-reference-tracks']) {
  const label = JSON.parse(readFileSync(join(plugins, name, 'shaderera.item.json'), 'utf8')) as {
    files: string[]
  }
  for (const f of label.files) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    cpSync(join(plugins, name, f), join(root, f))
  }
}
writeFileSync(join(root, 'package.json'), '{ "type": "module" }\n')

const cell = (i: number, j: number, o: number) => {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(o, 2246822519)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
const texture = (x: number, y: number) => {
  let sum = 0
  for (let o = 0; o < 4; o++) {
    const f = 2 ** o / 24
    const u = x * f
    const v = y * f
    const i = Math.floor(u)
    const j = Math.floor(v)
    const s = (q: number) => q * q * (3 - 2 * q)
    const a = s(u - i)
    const b = s(v - j)
    const top = cell(i, j, o) + (cell(i + 1, j, o) - cell(i, j, o)) * a
    const bottom = cell(i, j + 1, o) + (cell(i + 1, j + 1, o) - cell(i, j + 1, o)) * a
    sum += (top + (bottom - top) * b) / 2 ** o
  }
  return Math.round((sum / 1.875) * 255)
}

test('camera-motion: a panning crop of a still picture is read back as the camera path', () => {
  const TW = 1280
  const TH = 720
  const data = new Uint8Array(TW * TH)
  for (let y = 0; y < TH; y++) for (let x = 0; x < TW; x++) data[y * TW + x] = texture(x, y)
  mkdirSync(join(root, 'footage'), { recursive: true })
  writeFileSync(
    join(root, 'footage', 'still.png'),
    encode({ width: TW, height: TH, data, channels: 1 }),
  )
  execFileSync(
    'ffmpeg',
    [
      ...['-v', 'error', '-y', '-loop', '1', '-framerate', '30', '-i', 'footage/still.png'],
      ...['-vf', "crop=640:360:'40+t*120':'60+15*sin(2*PI*t)',format=yuv420p", '-t', '2'],
      ...['-c:v', 'libx264', '-crf', '12', 'footage/pan.mp4'],
    ],
    { cwd: root },
  )

  const run = spawnSync(process.execPath, ['tools/camera-motion.ts', 'footage/pan.mp4'], {
    cwd: root,
    encoding: 'utf8',
  })
  assert.equal(run.status, 0, run.stderr)
  assert.match(
    run.stdout,
    /footage\/pan\.camera\.tracks\.json: 60 frames \(0 held\), every step found/,
  )
  const doc = JSON.parse(readFileSync(join(root, 'footage', 'pan.camera.tracks.json'), 'utf8'))
  assert.equal(doc.kind, 'reference-tracks')
  assert.deepEqual(doc.frame, { width: 640, height: 360, pixelRatio: 1 })
  assert.match(doc.tool.ffmpeg, /^ffmpeg version/)
  const channel = (name: string) =>
    doc.tracks.find((t: { channel: string }) => t.channel === name).samples as [number, number][]
  const x = channel('x')
  const y = channel('y')
  assert.equal(x.length, 60)
  // The crop's corner at t, on whole pixels as ffmpeg's crop places it, against frame 0's.
  const corner = (t: number) => [
    Math.floor(40 + t * 120),
    Math.floor(60 + 15 * Math.sin(2 * Math.PI * t)),
  ]
  const [x0, y0] = corner(0) as [number, number]
  let worst = 0
  for (let i = 0; i < 60; i++) {
    const [t, vx] = x[i] as [number, number]
    const vy = (y[i] as [number, number])[1]
    const [cx, cy] = corner(t) as [number, number]
    worst = Math.max(worst, Math.abs(vx - (320 + cx - x0)), Math.abs(vy - (180 + cy - y0)))
  }
  assert.ok(worst <= 1.5, `the path is off by ${worst} px at most`)
  for (const [, r] of channel('rotate')) assert.ok(Math.abs(r) < 0.003, `rotate ${r}`)
  for (const [, s] of channel('scale')) assert.ok(Math.abs(s - 1) < 0.004, `scale ${s}`)
  assert.deepEqual(doc.limits, [])

  const again = spawnSync(
    process.execPath,
    ['tools/camera-motion.ts', 'footage/pan.mp4', '--out', 'analysis/pan.tracks.json'],
    { cwd: root, encoding: 'utf8' },
  )
  assert.equal(again.status, 0, again.stderr)
  const first = readFileSync(join(root, 'footage', 'pan.camera.tracks.json'), 'utf8')
  assert.equal(
    readFileSync(join(root, 'analysis', 'pan.tracks.json'), 'utf8'),
    first,
    'the same bytes twice',
  )

  const outside = spawnSync(
    process.execPath,
    ['tools/camera-motion.ts', join(plugins, 'README.md')],
    { cwd: root, encoding: 'utf8' },
  )
  assert.equal(outside.status, 2)
  assert.match(outside.stderr, /is outside this project/)
})
