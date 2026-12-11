// A film look's chain applied in order, in one call: the input decoded (color-spaces), white
// balance and exposure (color-primary), halation (post-halation), bloom (post-bloom), the tone map
// (color-tonemap), toSrgb (render-srgb), the display LUT at a strength (color-lut), grain
// (post-film-grain). The look is plain data, every stage optional; a missing stage is skipped and
// nothing has a default here. Pipelines and textures are made in createChain; a LUT file is read
// through host.io and put on the GPU once, on its first use, cached by path. chainColor is the
// colour stages on the CPU, the same values, for a swatch or a test.

import type { Host } from '@shaderera/core'
import { applyLut, type Lut, lutTexture, readCube, readHald } from '../color/lut.ts'
import {
  applyMatrix,
  D65,
  kelvinToXy,
  type Mat3,
  mul,
  toMat3x3f,
  whiteBalance,
} from '../color/primary.ts'
import {
  acescctToLinear,
  GAMUTS,
  type Gamut,
  type GamutName,
  gamutMatrix,
  linearToAcescct,
  linearToClog3,
  linearToDavinci,
  linearToFlog2,
  linearToLogc3,
  linearToLogc4,
  linearToSlog3,
  linearToVlog,
  TO_LINEAR,
} from '../color/spaces.ts'
import { agx, pbrNeutral } from '../color/tonemap.ts'
import { toLinear, toSrgb } from '../render/srgb.ts'
import { type BloomParams, createBloom } from './bloom.ts'
import { CHAIN_WGSL } from './chain.wgsl.ts'
import { createGrain, type GrainParams } from './grain.ts'
import { createHalation, type HalationParams } from './halation.ts'

type Rgb = readonly [number, number, number]

/** A transfer the chain decodes, and a log LUT's input encodes to. */
export type Transfer = 'linear' | 'srgb' | 'acescct' | keyof typeof TO_LINEAR

/** A space: a transfer and a gamut (a name of color-spaces' GAMUTS, or primaries and white in xy). */
export type Space = {
  readonly transfer: Transfer
  readonly gamut: GamutName | Gamut
  /**
   * For the camera curves (slog3, logc3, logc4, vlog, clog3, flog2) only, and then required: how
   * the 0–1 values are stored, as `clip.colour.range` says (or as a log LUT was made). `limited`
   * means the curves' 10-bit code is (876 v + 64) / 1023: decoding turns v into it, and a log
   * LUT's input is turned back from it.
   */
  readonly range?: 'full' | 'limited'
}

/** A film look's chain as plain data. Every stage is optional; a stage left out is skipped. */
export type Look = {
  /** The source's space, decoded to scene-linear Rec.709. Left out: the source is that already. */
  readonly input?: Space
  /** The white the scene was lit by, in Kelvin (1667–25000) or xy, shown as D65 (Bradford). */
  readonly whiteBalance?: number | readonly [number, number]
  /** Exposure in stops: the light times 2^stops. */
  readonly exposure?: number
  /** post-halation's settings, every one given. */
  readonly halation?: Required<HalationParams>
  /** post-bloom's settings, every one given. */
  readonly bloom?: Required<BloomParams>
  /** color-tonemap's curve. Left out: no tone map, and toSrgb clips the light at white. */
  readonly tonemap?: 'pbrNeutral' | 'agx'
  /** A LUT file read through host.io, and how much of it shows. */
  readonly lut?: {
    /** A .cube file, or a HaldCLUT image (.png, .jpg) decoded with host.io.image. */
    readonly path: string
    /**
     * 0–1: the LUT's output mixed with what the chain shows without it, in display values.
     * 0 is the frame without the LUT, byte for byte; 1 is the LUT alone.
     */
    readonly strength: number
    /**
     * Left out: a display LUT, display values in and out, after the tone map and toSrgb. Given:
     * a log-to-display LUT that takes the light encoded in this space, in place of the tone map
     * and toSrgb (so a look with this has no tonemap).
     */
    readonly input?: Space
  }
  /** post-film-grain's settings, every one given but the seed (options.frame when left out). */
  readonly grain?: Required<Omit<GrainParams, 'seed'>> & { readonly seed?: number }
}

const TRANSFERS = [
  'linear',
  'srgb',
  'acescct',
  'slog3',
  'logc3',
  'logc4',
  'vlog',
  'clog3',
  'flog2',
  'davinci',
] as const satisfies readonly Transfer[]
const CAMERA = new Set<Transfer>(['slog3', 'logc3', 'logc4', 'vlog', 'clog3', 'flog2'])
const TONEMAPS = ['pbrNeutral', 'agx'] as const

const fail = (what: string): never => {
  throw new Error(`post-chain: ${what}`)
}

const transferOf = (s: Space, what: string) => {
  const t = TRANSFERS.indexOf(s.transfer as (typeof TRANSFERS)[number])
  if (t < 0) fail(`${what}.transfer "${s.transfer}" is not one of ${TRANSFERS.join(', ')}`)
  const camera = CAMERA.has(s.transfer)
  if (camera && s.range !== 'full' && s.range !== 'limited')
    fail(`${what}.range must be 'full' or 'limited' for ${s.transfer} (clip.colour.range)`)
  if (!camera && s.range !== undefined)
    fail(`${what}.range is for the camera curves only, not ${s.transfer}`)
  return { t, limited: s.range === 'limited' }
}

const gamutOf = (g: GamutName | Gamut, what: string): GamutName | Gamut => {
  if (typeof g === 'string' && !(g in GAMUTS))
    fail(`${what}.gamut "${g}" is not one of ${Object.keys(GAMUTS).join(', ')}`)
  return g
}

/** The look checked, and turned into the numbers the passes take. Throws on anything wrong. */
const plan = (look: Look) => {
  const input = look.input && transferOf(look.input, 'input')
  const gamut = look.input ? gamutMatrix(gamutOf(look.input.gamut, 'input'), 'rec709') : null
  const wb = look.whiteBalance
  if (wb !== undefined && typeof wb !== 'number' && !(Array.isArray(wb) && wb.length === 2))
    fail(`whiteBalance is a Kelvin number or an xy pair, not ${JSON.stringify(wb)}`)
  const white = wb === undefined ? D65 : typeof wb === 'number' ? kelvinToXy(wb) : wb
  const stops = look.exposure ?? 0
  if (!Number.isFinite(stops)) fail(`exposure is a number of stops, not ${look.exposure}`)
  const scale = 2 ** stops
  const balanced = gamut ? mul(whiteBalance(white), gamut) : whiteBalance(white)
  const toLight = balanced.map((v) => v * scale) as unknown as Mat3
  const tonemap = look.tonemap === undefined ? 0 : TONEMAPS.indexOf(look.tonemap) + 1
  if (tonemap === 0 && look.tonemap !== undefined)
    fail(`tonemap "${look.tonemap}" is not one of ${TONEMAPS.join(', ')}`)
  const lut = look.lut
  if (lut) {
    if (typeof lut.path !== 'string' || lut.path === '') fail('lut.path names a file')
    if (!(lut.strength >= 0 && lut.strength <= 1)) fail(`lut.strength is 0–1, not ${lut.strength}`)
    if (lut.input && tonemap) fail('a log LUT (lut.input) replaces the tone map: leave out tonemap')
  }
  const lutIn = lut?.input && transferOf(lut.input, 'lut.input')
  const toLut = lut?.input ? gamutMatrix('rec709', gamutOf(lut.input.gamut, 'lut.input')) : null
  for (const [name, p] of [
    ['halation', look.halation],
    ['bloom', look.bloom],
    ['grain', look.grain],
  ] as const)
    if (p) {
      const missing = REQUIRED[name].filter(
        (k) => (p as unknown as Record<string, unknown>)[k] === undefined,
      )
      if (missing.length) fail(`${name} needs every setting; missing ${missing.join(', ')}`)
    }
  return { input, toLight, tonemap, lutIn, toLut }
}

/**
 * A look read from JSON (a look item's settings file), checked with the errors `load` gives and
 * returned typed. A JSON import widens the 3-tuples (`spread`, `tint`) to number[], so it is not
 * a `Look` to TypeScript until it has been read here.
 */
export const readLook = (value: unknown): Look => {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail(`a look is a JSON object, not ${JSON.stringify(value)}`)
  plan(value as Look)
  return value as Look
}

const REQUIRED = {
  halation: ['amount', 'threshold', 'knee', 'radius', 'spread', 'tint'],
  bloom: ['amount', 'radius', 'threshold', 'knee', 'tint'],
  grain: ['amount', 'size', 'color', 'midtones'],
} as const

const FROM_LINEAR: Record<Transfer, (v: number) => number> = {
  linear: (v) => v,
  srgb: toSrgb,
  acescct: linearToAcescct,
  slog3: linearToSlog3,
  logc3: linearToLogc3,
  logc4: linearToLogc4,
  vlog: linearToVlog,
  clog3: linearToClog3,
  flog2: linearToFlog2,
  davinci: linearToDavinci,
}
const TO_LIGHT: Record<Transfer, (v: number) => number> = {
  linear: (v) => v,
  srgb: toLinear,
  acescct: acescctToLinear,
  ...TO_LINEAR,
}

/**
 * The colour stages on the CPU, the same values the GPU gives within an 8-bit step: one pixel of
 * the source through the decode, white balance, exposure, tone map, toSrgb and the LUT at its
 * strength (the LUT already read, as readCube or readHald gives it). Halation, bloom and grain
 * work on neighbours and are not here. Display values out, 0–1.
 */
export const chainColor = (source: Rgb, look: Look, lut?: Lut): [number, number, number] => {
  const p = plan(look)
  if (look.lut && !lut) fail('chainColor needs the LUT the look names, read')
  const code = (v: number) => (p.input?.limited ? (876 * v + 64) / 1023 : v)
  const decode = TO_LIGHT[look.input?.transfer ?? 'linear']
  const light = applyMatrix(p.toLight, source.map((v) => decode(code(v))) as unknown as Rgb)
  const c = light.map((v) => Math.max(v, 0)) as unknown as Rgb
  const mapped = p.tonemap === 1 ? pbrNeutral(c) : p.tonemap === 2 ? agx(c) : c
  const shown = mapped.map(toSrgb) as [number, number, number]
  if (!look.lut || !lut || look.lut.strength === 0) return shown
  const encode = FROM_LINEAR[look.lut.input?.transfer ?? 'linear']
  const stored = (v: number) => (p.lutIn?.limited ? (v * 1023 - 64) / 876 : v)
  const x = p.toLut
    ? (applyMatrix(p.toLut, light).map((v) => stored(encode(v))) as unknown as Rgb)
    : shown
  const graded = applyLut(lut, x)
  const s = look.lut.strength
  return shown.map((v, i) => v * (1 - s) + (graded[i] ?? 0) * s) as [number, number, number]
}

/** The chain for a W×H frame. */
export const createChain = (host: Host, o: { width: number; height: number }) => {
  const device = host.gpu
  if (!device) throw new Error('post-chain needs WebGPU (host.gpu)')
  const { width: W, height: H } = o
  const halation = createHalation(host, o)
  const bloom = createBloom(host, o)
  const grain = createGrain(host, o)
  const module = device.createShaderModule({ code: CHAIN_WGSL })
  const pipelineOf = (entryPoint: string, format: GPUTextureFormat) =>
    device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'fullVs' },
      fragment: { module, entryPoint, targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    })
  const primary = pipelineOf('primaryFs', 'rgba16float')
  const finish = pipelineOf('finishFs', 'rgba8unorm')
  const target = (format: GPUTextureFormat) =>
    device.createTexture({
      size: [W, H],
      format,
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    })
  const light = target('rgba16float')
  const shown = target('rgba8unorm')
  const lightView = light.createView()
  const shownView = shown.createView()
  // One uniform buffer for each pass, so the two never share a write within a frame.
  const uniformOf = () =>
    device.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const primaryUniforms = uniformOf()
  const finishUniforms = uniformOf()
  const data = new ArrayBuffer(192)
  const f32 = new Float32Array(data)
  const u32 = new Uint32Array(data)
  // Stand-ins bound when a look has no 3D table or no 1D one.
  const blank = (size: number[], dimension: GPUTextureDimension) =>
    device.createTexture({
      size,
      dimension,
      format: 'rgba32float',
      usage: GPUTextureUsage.TEXTURE_BINDING,
    })
  const none = { lut: blank([2, 2, 2], '3d'), shaper: blank([2, 1], '2d') }

  type Loaded = { lut: Lut; table: GPUTexture; shaper: GPUTexture; key: string }
  const loads = new Map<string, Promise<Loaded>>()
  const read = async (path: string): Promise<Loaded> => {
    const lower = path.toLowerCase()
    let lut: Lut
    try {
      if (lower.endsWith('.cube'))
        lut = readCube(new TextDecoder().decode(await host.io.read(path)))
      else if (/\.(png|jpe?g)$/.test(lower)) {
        if (!host.io.image) throw new Error('this host has no io.image to decode a HaldCLUT')
        const { data: px, width, height } = await host.io.image(path)
        lut = readHald(px, width, height)
      } else throw new Error('a LUT is a .cube file or a HaldCLUT image (.png, .jpg)')
    } catch (e) {
      throw new Error(`post-chain: lut.path "${path}": ${(e as Error).message}`, { cause: e })
    }
    const three = lut.dimensions === 3
    const tex = lutTexture(device, lut)
    const shaper = lut.shaper ? lutTexture(device, lut.shaper) : three ? none.shaper : tex
    return { lut, table: three ? tex : none.lut, shaper, key: path }
  }
  const loadLut = (path: string) => {
    let l = loads.get(path)
    if (!l) {
      l = read(path)
      loads.set(path, l)
      // A failed read is tried again next time, so a fixed file is picked up.
      l.catch(() => loads.delete(path))
    }
    return l
  }

  const groups = new WeakMap<GPUTexture, Map<string, GPUBindGroup>>()
  const groupOf = (
    pipeline: GPURenderPipeline,
    uniforms: GPUBuffer,
    source: GPUTexture,
    l: Loaded | null,
  ) => {
    let bySource = groups.get(source)
    if (!bySource) {
      bySource = new Map()
      groups.set(source, bySource)
    }
    const key = `${pipeline === primary ? 'p' : 'f'}:${l?.key ?? ''}`
    let g = bySource.get(key)
    if (!g) {
      const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: { buffer: uniforms } },
        { binding: 1, resource: source.createView() },
      ]
      if (pipeline === finish)
        entries.push(
          { binding: 2, resource: (l?.table ?? none.lut).createView() },
          { binding: 3, resource: (l?.shaper ?? none.shaper).createView() },
        )
      g = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })
      bySource.set(key, g)
    }
    return g
  }

  const draw = (pipeline: GPURenderPipeline, group: GPUBindGroup, view: GPUTextureView) => {
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
    })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    pass.draw(3)
    pass.end()
    device.queue.submit([encoder.finish()])
  }

  return {
    /**
     * Checks the look and reads the file it names onto the GPU, once per path. apply does this on
     * its first use; call it in open to have a bad look fail there, before the first frame.
     */
    async load(look: Look): Promise<void> {
      plan(look)
      if (look.lut) await loadLut(look.lut.path)
    },
    /**
     * The look applied to `source` (a texture of host.gpu at the frame's size, with
     * TEXTURE_BINDING: scene-linear Rec.709 unless look.input says otherwise), as an opaque
     * rgba8unorm texture of display values. Return it as { color, alpha: 'opaque' }. The same
     * texture on every call. Throws, with what went wrong, on a stage it cannot apply.
     */
    async apply(source: GPUTexture, look: Look, options: { frame?: number } = {}) {
      if (source.width !== W || source.height !== H)
        fail(`the source is ${source.width}×${source.height}, not the frame's ${W}×${H}`)
      const p = plan(look)
      const g = look.grain
      const seed = g?.seed ?? options.frame
      if (g && seed === undefined) fail('grain needs a seed: pass { frame } or set grain.seed')
      const l = look.lut ? await loadLut(look.lut.path) : null
      const glow = Boolean(look.halation?.amount || look.bloom?.amount)
      f32.fill(0)
      f32.set(toMat3x3f(p.toLight), 0)
      if (p.toLut) f32.set(toMat3x3f(p.toLut), 12)
      const lutKind =
        !l || look.lut?.strength === 0 ? 0 : l.lut.shaper ? 3 : l.lut.dimensions === 3 ? 1 : 2
      u32.set([p.input?.t ?? 0, p.input?.limited ? 1 : 0, p.tonemap, lutKind], 24)
      u32.set([glow ? 0 : 1, p.lutIn?.t ?? 0, p.lutIn?.limited ? 1 : 0], 28)
      if (l) {
        const s = l.lut.shaper ?? (l.lut.dimensions === 1 ? l.lut : null)
        f32.set([...l.lut.domainMin, look.lut?.strength ?? 0, ...l.lut.domainMax], 32)
        if (s) f32.set([...s.domainMin, 0, ...s.domainMax], 40)
      }
      let lit = source
      if (glow) {
        device.queue.writeBuffer(primaryUniforms, 0, data)
        draw(primary, groupOf(primary, primaryUniforms, source, null), lightView)
        lit = bloom.apply(halation.apply(light, look.halation), look.bloom)
      }
      device.queue.writeBuffer(finishUniforms, 0, data)
      draw(finish, groupOf(finish, finishUniforms, lit, l), shownView)
      return g ? grain.apply(shown, { ...g, seed: seed as number }) : shown
    },
    dispose() {
      halation.dispose()
      bloom.dispose()
      grain.dispose()
      light.destroy()
      shown.destroy()
      primaryUniforms.destroy()
      finishUniforms.destroy()
      none.lut.destroy()
      none.shaper.destroy()
      for (const l of loads.values())
        l.then(
          (x) => {
            if (x.table !== none.lut) x.table.destroy()
            if (x.shaper !== none.shaper && x.shaper !== x.table) x.shaper.destroy()
          },
          () => {},
        )
    },
  }
}
