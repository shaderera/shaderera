// image-regions' point analyser with the real model: SlimSAM-77 through transformers.js on the CPU,
// fetched once into ~/.shaderera/models (about 40 MB). A disc on a flat ground, one point inside it,
// copied into a project as `add` lays it out and run as a person runs it.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { encode } from 'fast-png'

const plugins = join(import.meta.dirname, '..')
const root = join(plugins, 'out', 'image-regions-points')
rmSync(root, { recursive: true, force: true })
const item = JSON.parse(
  readFileSync(join(plugins, 'image-regions', 'shaderera.item.json'), 'utf8'),
) as { files: string[] }
for (const f of item.files) {
  mkdirSync(dirname(join(root, f)), { recursive: true })
  cpSync(join(plugins, 'image-regions', f), join(root, f))
}

const W = 320
const H = 200
const disc = { x: 190, y: 105, r: 55 }
const inside = (x: number, y: number) => (x - disc.x) ** 2 + (y - disc.y) ** 2 < disc.r ** 2
const rgb = new Uint8Array(W * H * 3)
for (let y = 0; y < H; y++)
  for (let x = 0; x < W; x++)
    rgb.set(inside(x, y) ? [220, 60, 40] : [40, 110, 160], (y * W + x) * 3)
mkdirSync(join(root, 'assets'), { recursive: true })
writeFileSync(
  join(root, 'assets', 'disc.png'),
  encode({ width: W, height: H, data: rgb, channels: 3 }),
)

const run = () =>
  spawnSync(
    process.execPath,
    ['tools/regions-points.ts', 'assets/disc.png', `disc=${disc.x},${disc.y}`],
    { cwd: root, encoding: 'utf8' },
  )

test('image-regions points: one point inside a disc gives the disc, the same bytes twice', () => {
  const first = run()
  assert.equal(first.status, 0, first.stderr)
  const doc = JSON.parse(readFileSync(join(root, 'regions', 'disc', 'regions.json'), 'utf8'))
  const r = doc.regions[0]
  assert.equal(r.id, 'disc-0')
  assert.equal(doc.tool.model, 'Xenova/slimsam-77-uniform')
  assert.ok(r.score > 0.8 && r.score <= 1, `score ${r.score}`)
  const mask = readFileSync(join(root, 'regions', 'disc', 'disc-0.u8'))
  let both = 0
  let either = 0
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const [ax, ay] = r.mask.at as [number, number]
      const inBox = x >= ax && y >= ay && x < ax + r.mask.width && y < ay + r.mask.height
      const on = inBox && (mask[(y - ay) * r.mask.rowStride + (x - ax)] as number) > 127
      if (on && inside(x, y)) both++
      if (on || inside(x, y)) either++
    }
  assert.ok(both / either > 0.95, `IoU ${both / either}`)
  assert.ok(
    Math.abs(r.centre[0] - disc.x) < 2 && Math.abs(r.centre[1] - disc.y) < 2,
    `centre ${r.centre}`,
  )

  const again = run()
  assert.equal(again.status, 0, again.stderr)
  assert.deepEqual(readFileSync(join(root, 'regions', 'disc', 'disc-0.u8')), mask)
  assert.ok(
    readFileSync(join(root, 'regions', 'disc', 'check.png')).length > 0,
    'check.png written',
  )
})
