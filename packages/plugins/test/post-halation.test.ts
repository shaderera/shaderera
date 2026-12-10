// post-halation, headless on Dawn. Checked: amount 0 is the source itself; on flat patches of
// light from deep shadow to far over white, in colour, the frame is what a CPU reference of the
// threshold, the soft knee and the tinted composite gives, within rgba16float's precision; below
// the knee nothing changes; beside an edge each channel's glow is a Gaussian of σ radius × spread
// / 2; a source of another size is refused; red's glow reaches farther than
// green's and green's than blue's (nearer in, the narrower glows are the brighter: each
// spreads the same light); and the same call gives the same values.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HalationParams } from '../post-halation/src/post/halation.ts'
import { openFrame } from './frame.ts'
import { layOut } from './lay-out.ts'

const { createHalation } = (await layOut('post-halation')(
  'src/post/halation.ts',
)) as typeof import('../post-halation/src/post/halation.ts')

type Rgb = readonly [number, number, number]

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)

/** The CPU reference for a flat patch, where any blur gives back what it was given. */
const flat = (c: Rgb, p: Required<Omit<HalationParams, 'radius' | 'spread'>>): Rgb => {
  const br = Math.max(...c)
  const k = p.knee
  let q = Math.min(Math.max(br - p.threshold + k, 0), 2 * k)
  q = (q * q) / (4 * k + 0.00001)
  const w = Math.max(q, br - p.threshold) / Math.max(br, 0.00001)
  return c.map((v, i) => {
    return v + p.amount * toLinear(p.tint[i] ?? 0) * v * w
  }) as unknown as Rgb
}

/** IEEE half floats, as an rgba16float texture reads back. */
const halves = (b: Uint8Array) => {
  const u = new Uint16Array(b.buffer, b.byteOffset, b.byteLength / 2)
  return Array.from(u, (h) => {
    const e = (h >> 10) & 31
    const m = h & 1023
    const v =
      e === 0 ? m * 2 ** -24 : e === 31 ? Number.POSITIVE_INFINITY : (1 + m / 1024) * 2 ** (e - 15)
    return h & 0x8000 ? -v : v
  })
}

const open = async (W: number, H: number) => {
  const g = await openFrame(W, H)
  const halation = createHalation(g.host, { width: W, height: H })
  /** A scene-linear rgba32float frame from a function of the pixel. */
  const source = (rgb: (x: number, y: number) => Rgb) => {
    const texture = g.device.createTexture({
      size: [W, H],
      format: 'rgba32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    })
    const px = new Float32Array(W * H * 4)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) px.set([...rgb(x, y), 1], (y * W + x) * 4)
    g.device.queue.writeTexture({ texture }, px, { bytesPerRow: W * 16 }, [W, H])
    return texture
  }
  const run = async (src: GPUTexture, p: HalationParams) =>
    halves(await g.read(halation.apply(src, p), 8))
  const done = () => {
    halation.dispose()
    g.done()
  }
  return { source, run, done, halation, device: g.device }
}

test('post-halation: amount 0 is the source; flat patches match the CPU reference', async () => {
  const patches: Rgb[] = [
    [0, 0, 0],
    [0.05, 0.05, 0.05],
    [0.3, 0.3, 0.3],
    [0.45, 0.2, 0.1],
    [0.6, 0.6, 0.6],
    [0.8, 0.8, 0.8],
    [1, 1, 1],
    [1.3, 1.3, 1.3],
    [1.6, 0.4, 0.1],
    [0.1, 0.5, 2],
    [2, 2, 2],
    [4, 1, 0.25],
    [10, 10, 10],
    [30, 6, 1],
    [120, 120, 120],
    [0.2, 3, 0.2],
  ]
  const S = 32
  const W = S * patches.length
  const H = 32
  const h = await open(W, H)
  const src = h.source((x) => patches[Math.floor(x / S)] as Rgb)
  assert.equal(h.halation.apply(src), src, 'amount 0 by default: the source comes back')
  assert.equal(h.halation.apply(src, { amount: 0, threshold: 0 }), src)

  const cases: Required<Omit<HalationParams, 'radius' | 'spread'>>[] = [
    { amount: 0.7, threshold: 1, knee: 0.5, tint: [1, 0.45, 0.2] },
    { amount: 1.5, threshold: 2, knee: 0, tint: [1, 1, 1] },
    { amount: 1, threshold: 0.5, knee: 0.5, tint: [0.2, 0.9, 1] },
  ]
  for (const p of cases) {
    const out = await h.run(src, { ...p, radius: 4 })
    patches.forEach((c, n) => {
      const want = flat(c, p)
      // The middle of the patch, far from its neighbours for a blur of σ 2.
      const i = ((H / 2) * W + n * S + S / 2) * 4
      for (let ch = 0; ch < 3; ch++) {
        const got = out[i + ch] ?? Number.NaN
        // rgba16float holds 11 bits, in the pyramid and in the frame.
        const tol = Math.abs(want[ch] ?? 0) * 0.002 + 1e-4
        assert.ok(
          Math.abs(got - (want[ch] ?? 0)) <= tol,
          `${JSON.stringify(p)} patch ${c} channel ${ch}: ${got} vs ${want[ch]}`,
        )
      }
      if (Math.max(...c) <= p.threshold - p.knee)
        assert.ok(
          out[i] === Math.fround(c[0]) || Math.abs((out[i] ?? 0) - c[0]) <= c[0] * 0.001,
          'below the knee: unchanged',
        )
      assert.equal(out[i + 3], 1, 'alpha is the source’s')
    })
  }
  h.done()
})

test('post-halation: beside an edge, each channel is a Gaussian of its own σ', async () => {
  const W = 512
  const H = 256
  const h = await open(W, H)
  // Light of 3 on the right half: 2 over a hard threshold of 1, and its glow spills left.
  const src = h.source((x) => (x >= W / 2 ? [3, 3, 3] : [0, 0, 0]))
  const small = h.device.createTexture({
    size: [8, 8],
    format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING,
  })
  assert.throws(
    () => h.halation.apply(small, { amount: 1 }),
    /the source is 8×8, not the frame's 512×256/,
  )
  const spread = [1, 0.55, 0.3] as const
  const out = await h.run(src, { amount: 1, radius: 40, knee: 0, tint: [1, 1, 1], spread })
  spread.forEach((s, ch) => {
    // The glow along the middle row, the source taken off, is the edge blurred: its slope's spread
    // is the σ, measured as post-blur's own test measures it.
    const row = Array.from(
      { length: W },
      (_, x) => (out[((H / 2) * W + x) * 4 + ch] ?? 0) - (x >= W / 2 ? 3 : 0),
    )
    let sum = 0
    let mean = 0
    let spread2 = 0
    for (let x = 1; x < W; x++) {
      const d = (row[x] ?? 0) - (row[x - 1] ?? 0)
      sum += d
      mean += d * x
    }
    mean /= sum
    for (let x = 1; x < W; x++) spread2 += ((row[x] ?? 0) - (row[x - 1] ?? 0)) * (x - mean) ** 2
    const sigma = Math.sqrt(spread2 / sum)
    const want = (40 * s) / 2
    assert.ok(
      Math.abs(sigma / want - 1) < 0.05,
      `channel ${ch}: σ ${sigma.toFixed(2)}, not ${want}`,
    )
    assert.ok(Math.abs(sum - 2) < 0.02, `channel ${ch}: the glow carries the 2 over the threshold`)
  })
  h.done()
})

test('post-halation: red spreads widest, blue least; the same call, the same values', async () => {
  const W = 256
  const H = 256
  const h = await open(W, H)
  const c = W / 2
  const src = h.source((x, y) =>
    Math.abs(x - c) <= 6 && Math.abs(y - H / 2) <= 6 ? [20, 20, 20] : [0, 0, 0],
  )
  const p: HalationParams = { amount: 1, radius: 40, tint: [1, 1, 1] }
  const out = await h.run(src, p)
  const at = (x: number, ch: number) => out[((H / 2) * W + x) * 4 + ch] ?? Number.NaN
  for (const d of [24, 32, 40]) {
    assert.ok(at(c + d, 0) > at(c + d, 1) && at(c + d, 1) > at(c + d, 2), `at ${d} px: r > g > b`)
    assert.ok(
      Math.abs(at(c + d, 0) - at(c - d, 0)) < at(c + d, 0) * 0.03,
      `at ${d} px: the same either side`,
    )
  }
  assert.ok(at(c + 40, 0) > 0.001, 'red still glows at the radius')
  assert.ok(at(c + 40, 2) < at(c + 40, 0) * 0.05, 'blue has all but gone by then')
  assert.ok(at(W - 1, 0) < at(c + 40, 0) * 0.1, 'and it fades away')
  assert.deepEqual(await h.run(src, p), out, 'the same call gives the same values')
  h.done()
})
