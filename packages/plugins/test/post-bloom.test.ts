// post-bloom, on the CPU and headless on Dawn. Checked: amount 0 gives the source back; on a flat
// frame the GPU gives the CPU's frame + amount × tint × highlights, below, inside and above the
// knee and in colour; a point of light spreads into a neutral glow that falls off with distance,
// reaches farther at a larger radius, and carries amount × its highlights' light; and the same call
// gives the same bytes.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toLinear } from '../render-srgb/src/render/srgb.ts'
import { openFrame } from './frame.ts'
import { layOut } from './lay-out.ts'

const { createBloom, highlights } = (await layOut('post-bloom')(
  'src/post/bloom.ts',
)) as typeof import('../post-bloom/src/post/bloom.ts')

type Rgb = [number, number, number]

/** A half float's value. */
const half = (h: number) => {
  const e = (h >> 10) & 31
  const m = h & 1023
  const v =
    e === 0 ? m * 2 ** -24 : e === 31 ? Number.POSITIVE_INFINITY : (1 + m / 1024) * 2 ** (e - 15)
  return h & 0x8000 ? -v : v
}

const open = async (W: number, H: number) => {
  const g = await openFrame(W, H)
  const bloom = createBloom(g.host, { width: W, height: H })
  /** A scene-linear rgba32float frame from a function of the pixel. */
  const frame = (light: (x: number, y: number) => Rgb, w = W, h = H) => {
    const texture = g.device.createTexture({
      size: [w, h],
      format: 'rgba32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    })
    const px = new Float32Array(w * h * 4)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) px.set([...light(x, y), 1], (y * w + x) * 4)
    g.device.queue.writeTexture({ texture }, px, { bytesPerRow: w * 16 }, [w, h])
    return { texture, px }
  }
  /** The bloomed frame read back as floats, four a pixel. */
  const read = async (texture: GPUTexture) => {
    const b = await g.read(texture, 8)
    const u16 = new Uint16Array(b.buffer, b.byteOffset, b.length / 2)
    return Float32Array.from(u16, half)
  }
  const done = () => {
    bloom.dispose()
    g.done()
  }
  return { bloom, frame, read, done }
}

test('post-bloom: the CPU knee is zero below, quadratic inside, linear above, and keeps the hue', () => {
  assert.deepEqual(highlights([0.4, 0.4, 0.4], 1, 0.5), [0, 0, 0])
  // At the threshold the quadratic gives knee / 4.
  assert.ok(Math.abs((highlights([1, 1, 1], 1, 0.5)[0] ?? 0) - 0.125) < 1e-12)
  // Where the knee ends it meets the line: peak − threshold.
  assert.ok(Math.abs((highlights([1.5, 1.5, 1.5], 1, 0.5)[0] ?? 0) - 0.5) < 1e-12)
  assert.deepEqual(highlights([5, 5, 5], 1, 0.5), [4, 4, 4])
  const [r, g, b] = highlights([4, 2, 1], 1, 0.5)
  assert.ok(
    Math.abs(r - 3) < 1e-12 && Math.abs(g / r - 0.5) < 1e-12 && Math.abs(b / r - 0.25) < 1e-12,
  )
  // Knee 0 is a hard edge: what passes the threshold, from the threshold on.
  assert.ok(Math.abs((highlights([1.2, 1.2, 1.2], 1, 0)[0] ?? 0) - 0.2) < 1e-12)
  assert.deepEqual(highlights([0.999, 0.999, 0.999], 1, 0), [0, 0, 0])
})

test('post-bloom: amount 0 is the source; a flat frame gets the CPU knee, amount and tint', async () => {
  const W = 64
  const H = 64
  const g = await open(W, H)
  const flat = g.frame(() => [3, 1, 0.2])
  assert.equal(g.bloom.apply(flat.texture), flat.texture, 'amount 0 by default')
  assert.equal(g.bloom.apply(flat.texture, { amount: 0, radius: 50 }), flat.texture)

  // A flat frame blurs to itself, so every pixel is the frame + amount × tint × highlights.
  const params = { amount: 0.5, threshold: 1, knee: 0.5, tint: [1, 0.5, 0.25] as Rgb, radius: 40 }
  const tint = params.tint.map(toLinear)
  for (const c of [
    [0.2, 0.2, 0.2],
    [0.8, 0.8, 0.8],
    [1, 1, 1],
    [1.3, 1.3, 1.3],
    [4, 4, 4],
    [20, 20, 20],
    [3, 1, 0.2],
  ] as Rgb[]) {
    const out = await g.read(g.bloom.apply(g.frame(() => c).texture, params))
    const h = highlights(c, params.threshold, params.knee)
    const want = c.map((v, i) => v + params.amount * (tint[i] ?? 0) * (h[i] ?? 0))
    for (const [x, y] of [
      [0, 0],
      [W / 2, H / 2],
      [W - 1, H - 1],
    ] as const)
      for (let i = 0; i < 3; i++) {
        const got = out[(y * W + x) * 4 + i] ?? Number.NaN
        const w = want[i] ?? 0
        assert.ok(
          Math.abs(got - w) <= 2e-3 * Math.max(1, w),
          `${c} at ${x},${y}[${i}]: ${got} is not ${w}`,
        )
      }
    assert.equal(out[3], 1, 'alpha as it came')
  }
  g.done()
})

test('post-bloom: a point spreads into a neutral glow of amount × its light, wider at a larger radius', async () => {
  const W = 256
  const H = 256
  const g = await open(W, H)
  const base = 0.05
  const point = g.frame((x, y) => {
    const v = Math.abs(x - 127.5) < 2 && Math.abs(y - 127.5) < 2 ? 50 : base
    return [v, v, v]
  })
  const light = 16 * (highlights([50, 50, 50], 1, 0.5)[0] ?? 0)
  const glowAt = (out: Float32Array, x: number, y = 128) => (out[(y * W + x) * 4] ?? 0) - base

  const wide = await g.read(g.bloom.apply(point.texture, { amount: 0.3, radius: 120 }))
  let sum = 0
  for (let i = 0; i < wide.length; i += 4) {
    assert.ok(wide[i] === wide[i + 1] && wide[i] === wide[i + 2], 'neutral')
    sum += (wide[i] ?? 0) - (point.px[i] ?? 0)
  }
  assert.ok(Math.abs(sum / (0.3 * light) - 1) < 0.05, `the glow carries amount × the light: ${sum}`)
  for (const d of [4, 8, 16, 32, 64])
    assert.ok(glowAt(wide, 128 + d) > glowAt(wide, 128 + 2 * d), `falls off from ${d} px`)

  const narrow = await g.read(g.bloom.apply(point.texture, { amount: 0.3, radius: 12 }))
  assert.ok(glowAt(narrow, 128 + 40) < 0.1 * glowAt(wide, 128 + 40), 'a small radius stays close')
  assert.ok(glowAt(narrow, 128 + 4) > glowAt(wide, 128 + 4), 'and is brighter near the light')

  assert.deepEqual(
    await g.read(g.bloom.apply(point.texture, { amount: 0.3, radius: 120 })),
    wide,
    'the same call gives the same bytes',
  )
  assert.throws(
    () => g.bloom.apply(g.frame(() => [1, 1, 1], 8, 8).texture, { amount: 1 }),
    /the source is 8×8, not the frame's 256×256/,
  )
  g.done()
})
