// image-optical-flow, headless on Dawn. Checked: a textured square moving (5, −3) px over a still
// textured ground reads as (5, −3) inside it and still around it, and is not trusted where it
// uncovers the ground; a whole picture shifted the same
// way, at a finer grid and in canvases; two identical pictures give no motion and high confidence;
// a flat picture gives low confidence; the same two pictures give the same bytes; and the errors.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Canvas } from '@napi-rs/canvas'
import { openFrame, type Rgba } from './frame.ts'
import { layOut } from './lay-out.ts'

const { createOpticalFlow, flowGrid, usableLevels, FLOW_DEFAULTS } = (await layOut(
  'image-optical-flow',
)('src/image/optical-flow.ts')) as typeof import('../image-optical-flow/src/image/optical-flow.ts')

const W = 256
const H = 192

/** A lattice value in 0..1. */
const cell = (i: number, j: number, o: number) => {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(o, 2246822519)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
/** Value noise over three octaves, 24 px down to 6 px, 0..255. */
const noise = (x: number, y: number, seed = 0) => {
  let sum = 0
  for (let o = 0; o < 3; o++) {
    const f = 2 ** o / 24
    const u = x * f + 50
    const v = y * f + 50
    const i = Math.floor(u)
    const j = Math.floor(v)
    const s = (q: number) => q * q * (3 - 2 * q)
    const a = s(u - i)
    const b = s(v - j)
    const c = (di: number, dj: number) => cell(i + di, j + dj, o + seed)
    const top = c(0, 0) + (c(1, 0) - c(0, 0)) * a
    const bottom = c(0, 1) + (c(1, 1) - c(0, 1)) * a
    sum += (top + (bottom - top) * b) / 2 ** o
  }
  return (sum / 1.75) * 255
}
const grey = (v: number): Rgba => [v, v, v, 255]

/** Half floats to numbers. */
const half = (bytes: Uint8Array) => {
  const u16 = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)
  return Float32Array.from(u16, (h) => {
    const s = h & 0x8000 ? -1 : 1
    const e = (h >> 10) & 0x1f
    const m = h & 0x3ff
    if (e === 0) return s * 2 ** -14 * (m / 1024)
    if (e === 31) return m ? Number.NaN : s * Number.POSITIVE_INFINITY
    return s * 2 ** (e - 15) * (1 + m / 1024)
  })
}
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)] as number
}

/** The flow read back: r, g, b of each texel of the w×h grid, and the grid in picture px. */
const readFlow = async (g: Awaited<ReturnType<typeof openFrame>>, t: GPUTexture) => {
  const f = half(await g.read(t, 8))
  const w = t.width
  const k = W / w
  return {
    bytes: f,
    /** The texels whose centres fall inside a box of picture px. */
    within(x0: number, y0: number, x1: number, y1: number) {
      const out: { dx: number; dy: number; c: number }[] = []
      for (let y = 0; y < t.height; y++)
        for (let x = 0; x < w; x++) {
          const px = (x + 0.5) * k
          const py = (y + 0.5) * k
          if (px < x0 || px >= x1 || py < y0 || py >= y1) continue
          const i = (y * w + x) * 4
          out.push({ dx: f[i] as number, dy: f[i + 1] as number, c: f[i + 2] as number })
        }
      return out
    },
  }
}

test('image-optical-flow: a square moving (5, −3) px over a still ground', async () => {
  const g = await openFrame(W, H)
  const S = { x: 80, y: 60, size: 96 }
  const at = (dx: number, dy: number) => (x: number, y: number) => {
    const inside = x >= S.x + dx && x < S.x + S.size + dx && y >= S.y + dy && y < S.y + S.size + dy
    return grey(inside ? noise(x - dx, y - dy, 7) : noise(x, y))
  }
  const flow = createOpticalFlow(g.host, { width: W, height: H })
  assert.deepEqual(flow.size, { width: 128, height: 96 })
  assert.equal(flow.levels, 3)
  const a = g.frame(at(0, 0))
  const b = g.frame(at(5, -3))
  const out = flow.between(
    { color: a.texture, alpha: 'opaque' },
    { color: b.texture, alpha: 'opaque' },
  )
  const read = await readFlow(g, out)
  // Inside the square, kept clear of its edges by a window and the shift.
  const inside = read.within(S.x + 20, S.y + 14, S.x + S.size - 14, S.y + S.size - 20)
  const mx = median(inside.map((p) => p.dx))
  const my = median(inside.map((p) => p.dy))
  assert.ok(Math.abs(mx - 5) <= 0.5, `square x ${mx}`)
  assert.ok(Math.abs(my + 3) <= 0.5, `square y ${my}`)
  assert.ok(median(inside.map((p) => p.c)) > 0.5, 'the square is trusted')
  // Its left edge, where the ground it uncovers is in neither picture's place: not trusted.
  const edge = read.within(S.x - 2, S.y + 14, S.x + 6, S.y + S.size - 20)
  assert.ok(median(edge.map((p) => p.c)) < 0.25, 'the uncovered edge is not trusted')
  // The ground around it, well away from the square and the frame's edge.
  const ground = read.within(200, 20, 240, 170)
  assert.ok(Math.abs(median(ground.map((p) => p.dx))) <= 0.2, 'ground x still')
  assert.ok(Math.abs(median(ground.map((p) => p.dy))) <= 0.2, 'ground y still')

  // The same two pictures give the same bytes.
  const again = await readFlow(
    g,
    flow.between({ color: a.texture, alpha: 'opaque' }, { color: b.texture, alpha: 'opaque' }),
  )
  assert.deepEqual(again.bytes, read.bytes)
  flow.dispose()
  g.done()
})

test('image-optical-flow: a whole picture shifted, at full grid, in canvases', async () => {
  const g = await openFrame(W, H)
  const canvas = (dx: number, dy: number) => {
    const c = new Canvas(W, H)
    const ctx = c.getContext('2d')
    const img = ctx.createImageData(W, H)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) img.data.set(grey(noise(x - dx, y - dy)), (y * W + x) * 4)
    ctx.putImageData(img, 0, 0)
    return c as unknown as OffscreenCanvas
  }
  const flow = createOpticalFlow(g.host, { width: W, height: H, scale: 1, levels: 4 })
  assert.deepEqual(flow.size, { width: W, height: H })
  const read = await readFlow(g, flow.between(canvas(0, 0), canvas(5, -3)))
  const mid = read.within(24, 24, W - 24, H - 24)
  assert.ok(Math.abs(median(mid.map((p) => p.dx)) - 5) <= 0.5)
  assert.ok(Math.abs(median(mid.map((p) => p.dy)) + 3) <= 0.5)
  flow.dispose()
  g.done()
})

test('image-optical-flow: no motion between identical pictures; a flat picture is not trusted', async () => {
  const g = await openFrame(W, H)
  const flow = createOpticalFlow(g.host, { width: W, height: H })
  const a = g.frame((x, y) => grey(noise(x, y)))
  const still = await readFlow(
    g,
    flow.between({ color: a.texture, alpha: 'opaque' }, { color: a.texture, alpha: 'opaque' }),
  )
  const all = still.within(0, 0, W, H)
  assert.ok(Math.max(...all.map((p) => Math.hypot(p.dx, p.dy))) < 0.05, 'no motion')
  assert.ok(median(all.map((p) => p.c)) > 0.75, 'high confidence')
  const flat = g.frame(() => grey(120))
  const none = await readFlow(
    g,
    flow.between(
      { color: flat.texture, alpha: 'opaque' },
      { color: flat.texture, alpha: 'opaque' },
    ),
  )
  assert.ok(Math.max(...none.within(0, 0, W, H).map((p) => p.c)) < 0.05, 'a flat picture')
  flow.dispose()
  g.done()
})

test('image-optical-flow: grid, levels and errors', async () => {
  assert.deepEqual(flowGrid(1920, 1080, 0.5), { width: 960, height: 540 })
  assert.deepEqual(flowGrid(64, 20, 0.1), { width: 51, height: 16 }, 'never under 16 texels')
  assert.equal(usableLevels({ width: 960, height: 540 }, 3), 3)
  assert.equal(usableLevels({ width: 24, height: 16 }, 5), 2)
  assert.equal(FLOW_DEFAULTS.scale, 0.5)
  const g = await openFrame(W, H)
  assert.throws(() => createOpticalFlow(g.host, { width: W, height: H, window: 0 }), /window/)
  const flow = createOpticalFlow(g.host, { width: W, height: H })
  const small = g.frame(() => grey(0))
  const other = g.device.createTexture({
    size: [W / 2, H],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING,
  })
  assert.throws(
    () =>
      flow.between({ color: small.texture, alpha: 'opaque' }, { color: other, alpha: 'opaque' }),
    /second picture is 128×192, not 256×192/,
  )
  flow.dispose()
  other.destroy()
  g.done()
})
