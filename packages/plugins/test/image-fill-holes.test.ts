// image-fill-holes, headless on Dawn. Checked: a flat picture's hole fills with its colour; a
// horizontal gradient's hole continues the gradient; every pixel outside the mask keeps its bytes;
// a soft mask mixes the fill (from the pixels it does not touch) over the picture; the transparent part of a canvas is filled from the
// drawn part, opaque; the mask's luma and alpha; the same call gives the same bytes; the errors.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Canvas } from '@napi-rs/canvas'
import { openFrame, type Rgba } from './frame.ts'
import { layOut } from './lay-out.ts'

const { createFillHoles } = (await layOut('image-fill-holes')(
  'src/image/fill-holes.ts',
)) as typeof import('../image-fill-holes/src/image/fill-holes.ts')

const W = 96
const H = 64
/** The hole: a disc in the middle. */
const inHole = (x: number, y: number) => (x - 48) ** 2 + (y - 32) ** 2 < 18 ** 2
const holeMask = (x: number, y: number): Rgba =>
  inHole(x, y) ? [255, 255, 255, 255] : [0, 0, 0, 255]
const gradient = (x: number): number => Math.round(20 + (x / (W - 1)) * 200)

test('image-fill-holes: a flat picture fills with its colour, outside unchanged', async () => {
  const g = await openFrame(W, H)
  const fill = createFillHoles(g.host, { width: W, height: H })
  // Outside the hole, a colour with a little per-pixel noise in the low bits, to show they are kept.
  const at = (x: number, y: number): Rgba => [180 + ((x * 7 + y * 3) % 2), 90, 40, 255]
  const picture = g.frame((x, y) => (inHole(x, y) ? [255, 0, 255, 255] : at(x, y)))
  const mask = g.frame(holeMask)
  const out = await g.read(
    fill.apply(
      { color: picture.texture, alpha: 'opaque' },
      { mask: { color: mask.texture, alpha: 'opaque' }, channel: 'luma' },
    ),
  )
  let worst = 0
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4
      if (!inHole(x, y)) {
        assert.deepEqual(
          [...out.subarray(i, i + 4)],
          [...picture.px.subarray(i, i + 4)],
          `kept at ${x},${y}`,
        )
        continue
      }
      worst = Math.max(
        worst,
        Math.abs((out[i] ?? 0) - 180.5),
        Math.abs((out[i + 1] ?? 0) - 90),
        Math.abs((out[i + 2] ?? 0) - 40),
      )
      assert.equal(out[i + 3], 255)
    }
  assert.ok(worst <= 1.5, `the hole is the picture's colour, off by ${worst}`)
  fill.dispose()
  g.done()
})

test('image-fill-holes: a horizontal gradient continues through the hole', async () => {
  const g = await openFrame(W, H)
  const fill = createFillHoles(g.host, { width: W, height: H })
  const picture = g.frame((x, y) =>
    inHole(x, y) ? [0, 0, 0, 255] : [gradient(x), gradient(x), gradient(x), 255],
  )
  const mask = g.frame(holeMask)
  const run = () =>
    fill.apply(
      { color: picture.texture, alpha: 'opaque' },
      { mask: { color: mask.texture, alpha: 'opaque' }, channel: 'luma' },
    )
  const out = await g.read(run())
  let worst = 0
  let sum = 0
  let n = 0
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (inHole(x, y)) {
        const e = Math.abs((out[(y * W + x) * 4] ?? 0) - gradient(x))
        worst = Math.max(worst, e)
        sum += e
        n++
      }
  assert.ok(sum / n <= 1, `mean error ${(sum / n).toFixed(2)} of 255`)
  assert.ok(worst <= 3, `worst error ${worst} of 255`)
  assert.deepEqual(await g.read(run()), out, 'the same call gives the same bytes')
  fill.dispose()
  g.done()
})

test('image-fill-holes: a soft mask mixes; a canvas is filled where it is transparent; mask alpha', async () => {
  const g = await openFrame(W, H)
  const fill = createFillHoles(g.host, { width: W, height: H })
  // A red disc on blue under a mask of half coverage over the disc: the fill is the blue around
  // it (the disc's own pixels are not known), mixed half over the red.
  const disc = g.frame((x, y) => (inHole(x, y) ? [255, 0, 0, 255] : [0, 0, 255, 255]))
  const half = g.frame((x, y) => (inHole(x, y) ? [128, 128, 128, 255] : [0, 0, 0, 255]))
  const mixed = await g.read(
    fill.apply(
      { color: disc.texture, alpha: 'opaque' },
      { mask: { color: half.texture, alpha: 'opaque' }, channel: 'luma' },
    ),
  )
  const centre = [...mixed.subarray((32 * W + 48) * 4, (32 * W + 48) * 4 + 4)]
  for (const [got, want] of [
    [centre[0], 127],
    [centre[1], 0],
    [centre[2], 128],
    [centre[3], 255],
  ] as const)
    assert.ok(Math.abs((got ?? -9) - want) <= 2, `half red, half blue: ${centre}`)

  // A canvas with a red left half and nothing on the right, the right half masked by alpha:
  // the right fills red and opaque, the left is kept.
  const c = new Canvas(W, H)
  const ctx = c.getContext('2d')
  ctx.fillStyle = 'rgb(220,30,30)'
  ctx.fillRect(0, 0, W / 2, H)
  const m = new Canvas(W, H)
  const mctx = m.getContext('2d')
  mctx.fillStyle = 'white'
  mctx.fillRect(W / 2, 0, W / 2, H)
  const out = await g.read(
    fill.apply(c as unknown as OffscreenCanvas, {
      mask: m as unknown as OffscreenCanvas,
      channel: 'alpha',
    }),
  )
  const px = (x: number, y: number) => [...out.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)]
  assert.deepEqual(px(10, 10), [220, 30, 30, 255], 'kept')
  assert.deepEqual(px(90, 50), [220, 30, 30, 255], 'filled from the drawn half, opaque')
  fill.dispose()
  g.done()
})

test('image-fill-holes: errors', async () => {
  const g = await openFrame(W, H)
  assert.throws(() => createFillHoles(g.host, { width: W, height: H, relax: -1 }), /relax/)
  assert.throws(
    () => createFillHoles(g.host, { width: W, height: H, direction: { angle: 0, amount: 2 } }),
    /direction/,
  )
  const fill = createFillHoles(g.host, { width: W, height: H })
  const picture = g.frame(() => [0, 0, 0, 255])
  const small = g.device.createTexture({
    size: [W, H / 2],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING,
  })
  assert.throws(
    () =>
      fill.apply(
        { color: picture.texture, alpha: 'opaque' },
        { mask: { color: small, alpha: 'opaque' }, channel: 'luma' },
      ),
    /mask is 96×32, not 96×64/,
  )
  assert.throws(
    () =>
      fill.apply(
        { color: picture.texture, alpha: 'opaque' },
        {
          mask: { color: picture.texture, alpha: 'opaque' },
          channel: 'red' as 'luma',
        },
      ),
    /channel is 'luma' or 'alpha'/,
  )
  small.destroy()
  fill.dispose()
  g.done()
})
