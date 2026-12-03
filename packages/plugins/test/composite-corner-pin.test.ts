// composite-corner-pin, headless on Dawn. Checked: the frame's own corners with a same-size picture
// give it back; a picture's corners land on the quad's corners and its centre maps through the
// matrix; a smaller picture scales up; outside the shape is transparent and the edge is
// antialiased, or feathered; a straight picture is sampled premultiplied; a canvas works;
// homography() round-trips points; a folded or flat shape and bad parameters throw.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Canvas } from '@napi-rs/canvas'
import { openFrame } from './frame.ts'
import { layOut } from './lay-out.ts'

const { createCornerPin, homography, mapPoint } = (await layOut('composite-corner-pin')(
  'src/composite/corner-pin.ts',
)) as typeof import('../composite-corner-pin/src/composite/corner-pin.ts')

const W = 32
const H = 16

test('composite-corner-pin: homography maps the four corners and round-trips points', () => {
  const from = [
    [0, 0],
    [100, 0],
    [100, 50],
    [0, 50],
  ] as const
  const to = [
    [12, 7],
    [90, 15],
    [80, 60],
    [5, 44],
  ] as const
  const m = homography(from, to)
  for (let i = 0; i < 4; i++) {
    const [x, y] = mapPoint(m, from[i]!)
    assert.ok(Math.abs(x - to[i]![0]) < 1e-9 && Math.abs(y - to[i]![1]) < 1e-9, `corner ${i}`)
  }
  const back = homography(to, from)
  const [x, y] = mapPoint(back, mapPoint(m, [37, 21]))
  assert.ok(Math.abs(x - 37) < 1e-9 && Math.abs(y - 21) < 1e-9, 'there and back')
  assert.throws(
    () =>
      homography(from, [
        [0, 0],
        [1, 1],
        [2, 2],
        [0, 5],
      ]),
    /one line/,
  )
})

test('composite-corner-pin: identity, placement, edges, inputs and errors', async () => {
  const g = await openFrame(W, H)
  const pin = createCornerPin(g.host, { width: W, height: H })
  const opaque = (t: GPUTexture) => ({ color: t, alpha: 'opaque' as const })
  const { texture: src, px } = g.frame((x, y) => [x * 8, y * 16, 100, 255])
  const frame = [
    [0, 0],
    [W, 0],
    [W, H],
    [0, H],
  ] as const

  const same = await g.read(pin.apply(opaque(src), { corners: frame }))
  assert.deepEqual([...same], [...px], "the frame's corners give the picture back")

  // a 2×2 picture of four colours into the left half: each quarter its colour, the right half empty
  const quad = g.device.createTexture({
    size: [2, 2],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  })
  const colours = [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]
  g.device.queue.writeTexture(
    { texture: quad },
    new Uint8Array(colours),
    { bytesPerRow: 8 },
    [2, 2],
  )
  const left = [
    [0, 0],
    [16, 0],
    [16, 16],
    [0, 16],
  ] as const
  const placed = await g.read(pin.apply(opaque(quad), { corners: left }))
  assert.equal(g.at(placed, 1, 1, 0), 255, 'top-left quarter red')
  assert.equal(g.at(placed, 14, 1, 1), 255, 'top-right quarter green')
  assert.equal(g.at(placed, 1, 14, 2), 255, 'bottom-left quarter blue')
  assert.equal(g.at(placed, 20, 8, 3), 0, 'outside the shape is transparent')
  assert.equal(g.at(placed, 15, 8, 3), 255, 'the last pixel inside is covered')

  // a tilted quad: the pixel at a corner shows the picture's corner, the centre the mapped centre
  const tilted = [
    [4, 2],
    [28, 3],
    [26, 14],
    [6, 13],
  ] as const
  const tl = await g.read(pin.apply(opaque(src), { corners: tilted }))
  assert.ok(g.at(tl, 5, 3, 0) <= 16 && g.at(tl, 5, 3, 1) <= 24, 'near top-left shows the top-left')
  const toSrc = homography(tilted, frame)
  const [cx, cy] = mapPoint(toSrc, [16.5, 8.5])
  const want = (cx - 0.5) * 8
  assert.ok(Math.abs(g.at(tl, 16, 8, 0) - want) <= 2, 'the centre maps through the matrix')
  assert.ok(Math.abs(g.at(tl, 16, 8, 1) - (cy - 0.5) * 16) <= 2, 'in y too')

  // a half-pixel edge: covered by half; a feather of 4 fades over 4 px
  const half = await g.read(
    pin.apply(opaque(src), {
      corners: [
        [0, 0],
        [10.5, 0],
        [10.5, H],
        [0, H],
      ],
    }),
  )
  assert.ok(Math.abs(g.at(half, 10, 8, 3) - 127.5) <= 1, 'antialiased edge')
  const soft = await g.read(pin.apply(opaque(src), { corners: frame, feather: 4 }))
  assert.ok(Math.abs(g.at(soft, 1, 8, 3) - (1.5 / 4) * 255) <= 1, 'feathered inside the edge')
  assert.equal(g.at(soft, 8, 8, 3), 255, 'and whole past the feather')

  // white opaque next to transparent black, straight: half way is white at half alpha, not grey
  const edge = g.frame((x) => (x < 16 ? [255, 255, 255, 255] : [0, 0, 0, 0]))
  const shifted = await g.read(
    pin.apply(
      { color: edge.texture, alpha: 'straight' },
      {
        corners: [
          [0.5, 0],
          [W + 0.5, 0],
          [W + 0.5, H],
          [0.5, H],
        ],
      },
    ),
  )
  assert.ok(
    Math.abs(g.at(shifted, 16, 5, 3) - 127.5) <= 1 &&
      Math.abs(g.at(shifted, 16, 5, 0) - 127.5) <= 1,
    'premultiplied sampling: no halo',
  )

  const canvas = new Canvas(4, 4)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#0f0'
  ctx.fillRect(0, 0, 4, 4)
  const fromCanvas = await g.read(
    pin.apply(canvas as unknown as OffscreenCanvas, { corners: frame }),
  )
  assert.equal(g.at(fromCanvas, 20, 9, 1), 255, 'a canvas of another size')

  assert.throws(
    () =>
      pin.apply(opaque(src), {
        corners: [
          [0, 0],
          [W, 0],
          [0, H],
          [W, H],
        ],
      }),
    /folds over itself at the/,
  )
  assert.throws(
    () =>
      pin.apply(opaque(src), {
        corners: [
          [0, 0],
          [W, 0],
          [W, H],
        ] as never,
      }),
    /four \[x, y\]/,
  )
  assert.throws(() => pin.apply(opaque(src), { corners: frame, feather: -1 }), /feather/)
  assert.throws(
    () =>
      pin.apply(opaque(src), {
        corners: [
          [0, 0],
          [W, Number.NaN],
          [W, H],
          [0, H],
        ] as never,
      }),
    /top-right is \[x, y\]/,
  )
  pin.dispose()
  g.done()
})
