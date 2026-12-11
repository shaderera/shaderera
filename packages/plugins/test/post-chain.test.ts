// post-chain, headless on Dawn, with LUT files made in the test and served through host.io.
// Checked: a look with only a LUT gives what color-lut's applyLut gives on the frame's display
// values, within one 8-bit step, for a .cube and for a HaldCLUT image; strength 0 is the look with
// no LUT, byte for byte, and 0.5 the mix of the two in display values; the empty look is toSrgb
// alone; the colour stages on the GPU are chainColor's on the CPU, a log decode, white balance,
// exposure and a tone map before the LUT (and the order shows: exposure before the tone map is
// not exposure after it); a log-to-display LUT in place of the tone map; a missing file, a Hald of
// the wrong size, an unknown space and an incomplete stage throw; the same frame gives the same
// bytes twice, and frame N straight away equals frame N after frame N-1; readLook types JSON
// and throws what load throws.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Look } from '../post-chain/src/post/chain.ts'
import { openFrame } from './frame.ts'
import { layOut } from './lay-out.ts'

const load = layOut('post-chain')
const { createChain, chainColor, readLook } = (await load(
  'src/post/chain.ts',
)) as typeof import('../post-chain/src/post/chain.ts')
const { applyLut, readCube, readHald } = (await load(
  'src/color/lut.ts',
)) as typeof import('../color-lut/src/color/lut.ts')
const { toSrgb } = (await load(
  'src/render/srgb.ts',
)) as typeof import('../render-srgb/src/render/srgb.ts')
const { pbrNeutral } = (await load(
  'src/color/tonemap.ts',
)) as typeof import('../color-tonemap/src/color/tonemap.ts')

type Rgb = readonly [number, number, number]

/** A grade that mixes and bends the channels, so a wrong input shows. */
const grade = ([r, g, b]: Rgb): Rgb => [
  0.85 * r + 0.15 * g * g,
  g ** 0.8 * (1 - 0.25 * b) + 0.05,
  0.6 * b + 0.3 * r * g + 0.05,
]

/** A 3D .cube of size n from a function of the grid point, red fastest. */
const cube3 = (n: number, f: (c: Rgb) => Rgb) => {
  const rows: string[] = []
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) rows.push(f([r / (n - 1), g / (n - 1), b / (n - 1)]).join(' '))
  return `LUT_3D_SIZE ${n}\n${rows.join('\n')}\n`
}

/** A level L HaldCLUT's 8-bit RGBA pixels from a function of the grid point. */
const hald = (level: number, f: (c: Rgb) => Rgb) => {
  const n = level * level
  const side = level ** 3
  const px = new Uint8Array(side * side * 4)
  for (let k = 0; k < n ** 3; k++) {
    const c = f([
      (k % n) / (n - 1),
      (Math.floor(k / n) % n) / (n - 1),
      Math.floor(k / n / n) / (n - 1),
    ])
    px.set([...c.map((v) => Math.round(Math.min(Math.max(v, 0), 1) * 255)), 255], k * 4)
  }
  return { data: px, width: side, height: side, bits: 8 as const }
}

/** A log-to-display LUT: ACEScct in, a display curve out (a stand-in for a film print LUT). */
const logLut = cube3(
  17,
  (c) => c.map((v) => Math.min(Math.max((v - 0.15) / 0.55, 0), 1) ** 0.9) as unknown as Rgb,
)

const FILES: Record<string, string> = {
  'luts/grade.cube': cube3(33, grade),
  'luts/log.cube': logLut,
}
const IMAGES = {
  'luts/grade.png': hald(4, grade),
  'luts/odd.png': { ...hald(4, grade), width: 63 },
}

const open = async (W: number, H: number) => {
  const g = await openFrame(W, H)
  Object.assign(g.host.io, {
    read: async (path: string) => {
      const text = FILES[path]
      if (text === undefined) throw new Error(`ENOENT: no such file, open '${path}'`)
      return new TextEncoder().encode(text)
    },
    image: async (path: string) => {
      const image = IMAGES[path as keyof typeof IMAGES]
      if (!image) throw new Error(`ENOENT: no such file, open '${path}'`)
      return image
    },
  })
  const chain = createChain(g.host, { width: W, height: H })
  /** A float frame from a function of the pixel. */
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
  const run = async (src: GPUTexture, look: Look, frame?: number) =>
    g.read(await chain.apply(src, look, frame === undefined ? {} : { frame }))
  const done = () => {
    chain.dispose()
    g.done()
  }
  return { chain, source, run, done }
}

/** Every pixel's RGB within `steps` 8-bit steps of the colour expected for it, clamped to 0–1 as rgba8unorm holds it. */
const within = (got: Uint8Array, want: (k: number) => Rgb, steps: number, what: string) => {
  let worst = 0
  for (let k = 0; k < got.length / 4; k++) {
    const w = want(k)
    for (let c = 0; c < 3; c++)
      worst = Math.max(
        worst,
        Math.abs((got[k * 4 + c] ?? 0) - Math.min(Math.max(w[c] ?? 0, 0), 1) * 255),
      )
  }
  assert.ok(worst <= steps, `${what}: off by ${worst.toFixed(2)} steps`)
}

// A spread of light: dark to far over white, every hue.
const W = 64
const H = 32
const lightAt = (x: number, y: number): Rgb => [
  (x / (W - 1)) * 1.6,
  ((y / (H - 1)) * 1.2) ** 1.5,
  (((x * 7 + y * 3) % 23) / 22) * 0.9,
]
const lightOf = (k: number) => lightAt(k % W, Math.floor(k / W))

test('post-chain: a look with only a LUT is applyLut on the display values, .cube and Hald', async () => {
  const h = await open(W, H)
  const src = h.source(lightAt)
  const shown = (k: number) => lightOf(k).map(toSrgb) as unknown as Rgb
  const empty = await h.run(src, {})
  within(empty, shown, 1, 'the empty look is toSrgb alone')

  const cube = readCube(FILES['luts/grade.cube'] as string)
  const full = await h.run(src, { lut: { path: 'luts/grade.cube', strength: 1 } })
  within(full, (k) => applyLut(cube, shown(k)), 1, 'a .cube at strength 1')
  const look: Look = { lut: { path: 'luts/grade.cube', strength: 1 } }
  within(full, (k) => chainColor(lightOf(k), look, cube), 1, 'chainColor, the same')

  const image = IMAGES['luts/grade.png']
  const hl = readHald(image.data, image.width, image.height)
  const fromHald = await h.run(src, { lut: { path: 'luts/grade.png', strength: 1 } })
  within(fromHald, (k) => applyLut(hl, shown(k)), 1, 'a HaldCLUT at strength 1')

  const zero = await h.run(src, { lut: { path: 'luts/grade.cube', strength: 0 } })
  assert.deepEqual(zero, empty, 'strength 0 is the look with no LUT, byte for byte')
  const half = await h.run(src, { lut: { path: 'luts/grade.cube', strength: 0.5 } })
  within(
    half,
    (k) =>
      shown(k).map((v, c) => 0.5 * v + 0.5 * (applyLut(cube, shown(k))[c] ?? 0)) as unknown as Rgb,
    1,
    'strength 0.5 is the mix in display values',
  )
  h.done()
})

test('post-chain: the colour stages in order, as chainColor has them', async () => {
  const h = await open(W, H)
  // S-Log3 codes, limited range, for light from 0 to 4.
  const toSlog3 = (v: number) =>
    v >= 0.01125
      ? (420 + Math.log10((v + 0.01) / 0.19) * 261.5) / 1023
      : ((v * (171.2102946929 - 95)) / 0.01125 + 95) / 1023
  const codes = (x: number, y: number) =>
    lightAt(x, y).map((v) => (toSlog3(v * 2.5) * 1023 - 64) / 876) as unknown as Rgb
  const src = h.source(codes)
  const cube = readCube(FILES['luts/grade.cube'] as string)
  const look: Look = {
    input: { transfer: 'slog3', gamut: 'sgamut3cine', range: 'limited' },
    whiteBalance: 3600,
    exposure: -0.5,
    tonemap: 'agx',
    lut: { path: 'luts/grade.cube', strength: 0.8 },
  }
  const got = await h.run(src, look)
  const codeOf = (k: number) => codes(k % W, Math.floor(k / W))
  within(got, (k) => chainColor(codeOf(k), look, cube), 1, 'decode, balance, expose, agx, LUT')

  // Exposure goes before the tone map: one stop on the light is not one stop on what it shows.
  const before = await h.run(h.source(lightAt), { exposure: 1, tonemap: 'pbrNeutral' })
  within(
    before,
    (k) => pbrNeutral(lightOf(k).map((v) => v * 2) as unknown as Rgb).map(toSrgb) as unknown as Rgb,
    1,
    'exposure, then the tone map',
  )
  const plain = await h.run(h.source(lightAt), { tonemap: 'pbrNeutral' })
  assert.notDeepEqual(before, plain)
  const lutOnly = await h.run(h.source(lightAt), { lut: { path: 'luts/grade.cube', strength: 1 } })
  const exposed = await h.run(h.source(lightAt), {
    exposure: 1,
    lut: { path: 'luts/grade.cube', strength: 1 },
  })
  assert.notDeepEqual(exposed, lutOnly, 'exposure moves the light before the LUT sees it')

  // A log-to-display LUT takes the light in ACEScct, in place of the tone map and toSrgb.
  const logLook: Look = {
    lut: { path: 'luts/log.cube', strength: 1, input: { transfer: 'acescct', gamut: 'ap1' } },
  }
  const log = await h.run(h.source(lightAt), logLook)
  const logCube = readCube(logLut)
  within(log, (k) => chainColor(lightOf(k), logLook, logCube), 1, 'a log-to-display LUT')
  // And one made for LogC3 codes in limited range, at a strength.
  const logcLook: Look = {
    lut: {
      path: 'luts/log.cube',
      strength: 0.6,
      input: { transfer: 'logc3', gamut: 'awg3', range: 'limited' },
    },
  }
  const logc = await h.run(h.source(lightAt), logcLook)
  assert.notDeepEqual(logc, log)
  within(logc, (k) => chainColor(lightOf(k), logcLook, logCube), 1, 'a LogC3 LUT, limited range')
  h.done()
})

test('post-chain: a stage it cannot apply throws, with what went wrong', async () => {
  const h = await open(W, H)
  const src = h.source(lightAt)
  const fails = (look: unknown, message: RegExp, frame?: number) =>
    assert.rejects(h.run(src, look as Look, frame), message)
  await fails({ lut: { path: 'luts/missing.cube', strength: 1 } }, /luts\/missing\.cube.*ENOENT/)
  await fails({ lut: { path: 'luts/odd.png', strength: 1 } }, /luts\/odd\.png.*Hald/)
  await fails({ lut: { path: 'luts/grade.tif', strength: 1 } }, /\.cube file or a HaldCLUT/)
  await fails({ lut: { path: 'luts/grade.cube', strength: 2 } }, /strength is 0–1/)
  await fails({ input: { transfer: 'pq', gamut: 'rec2020' } }, /transfer "pq" is not one of/)
  await fails(
    { input: { transfer: 'slog3', gamut: 'sgamut3' } },
    /range must be 'full' or 'limited'/,
  )
  await fails({ input: { transfer: 'linear', gamut: 'xyz' } }, /gamut "xyz" is not one of/)
  await fails({ tonemap: 'aces' }, /tonemap "aces" is not one of/)
  await fails({ whiteBalance: 900 }, /900 K is out of range/)
  await fails({ halation: { amount: 0.3 } }, /halation needs every setting; missing threshold/)
  await fails(
    {
      tonemap: 'agx',
      lut: { path: 'luts/log.cube', strength: 1, input: { transfer: 'acescct', gamut: 'ap1' } },
    },
    /replaces the tone map/,
  )
  const grain = { amount: 0.04, size: 1.5, color: 0, midtones: 0.7 }
  await fails({ grain }, /grain needs a seed/)
  await assert.rejects(h.chain.load({ lut: { path: 'luts/missing.cube', strength: 1 } }), /ENOENT/)
  h.done()
})

test('post-chain: readLook types a look from JSON and throws what load throws', () => {
  const json: unknown = JSON.parse(
    '{"halation":{"amount":0.1,"threshold":1,"knee":0.5,"radius":18,"spread":[1,0.55,0.3],"tint":[1,0.45,0.2]},"tonemap":"agx"}',
  )
  const look: Look = readLook(json)
  assert.equal(look, json)
  assert.throws(() => readLook([]), /a look is a JSON object, not \[\]/)
  assert.throws(() => readLook(null), /a look is a JSON object, not null/)
  assert.throws(() => readLook({ tonemap: 'aces' }), /tonemap "aces" is not one of/)
  assert.throws(
    () => readLook({ grain: { amount: 0.1 } }),
    /grain needs every setting; missing size/,
  )
})

test('post-chain: the same frame gives the same bytes, in any order', async () => {
  const S = 64
  const look: Look = {
    whiteBalance: [0.33, 0.34],
    exposure: 0.3,
    halation: {
      amount: 0.4,
      threshold: 1,
      knee: 0.5,
      radius: 8,
      spread: [1, 0.55, 0.3],
      tint: [1, 0.45, 0.2],
    },
    bloom: { amount: 0.2, radius: 16, threshold: 1, knee: 0.5, tint: [1, 1, 1] },
    tonemap: 'agx',
    lut: { path: 'luts/grade.cube', strength: 0.7 },
    grain: { amount: 0.04, size: 1.5, color: 0.3, midtones: 0.7 },
  }
  const scene = (x: number, y: number): Rgb =>
    Math.hypot(x - 32, y - 32) < 6 ? [8, 6, 4] : [x / S, y / S, 0.2]
  const a = await open(S, S)
  const src = a.source(scene)
  await a.chain.load(look)
  const five = await a.run(src, look, 5)
  assert.deepEqual(await a.run(src, look, 5), five, 'the same frame twice')
  assert.notDeepEqual(await a.run(src, look, 6), five, 'the grain lives from frame to frame')
  const b = await open(S, S)
  const srcB = b.source(scene)
  await b.run(srcB, look, 4)
  assert.deepEqual(await b.run(srcB, look, 5), five, 'frame 5 after frame 4 is frame 5')
  const held = { ...look, grain: { ...(look.grain as NonNullable<Look['grain']>), seed: 9 } }
  assert.deepEqual(await b.run(srcB, held, 1), await b.run(srcB, held, 2), 'a fixed seed holds')
  a.done()
  b.done()
})
