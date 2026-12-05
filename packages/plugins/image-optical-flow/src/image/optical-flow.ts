// The motion between two pictures, per pixel, as a texture: pyramidal Lucas-Kanade on the GPU, in
// fragment passes on host.gpu, with no readback and no state between calls. Every texture, buffer
// and bind group is made once, in createOpticalFlow; a call uploads canvases if it is given any,
// writes two small uniforms and submits one command buffer. The solver is ported from RSMPS (MIT;
// the notice is in optical-flow.wgsl.ts).

import type { Host } from '@shaderera/core'
import { createCanvasTexture } from '../render/canvas-texture.ts'
import { FLOW_WGSL } from './optical-flow.wgsl.ts'

/**
 * A picture at the size the flow was made for: a Canvas2D canvas (straight alpha), or a texture
 * or canvas that says how its alpha is stored, as a protocol layer does.
 */
export type Picture =
  | OffscreenCanvas
  | {
      color: GPUTexture | OffscreenCanvas
      alpha: 'premultiplied' | 'straight' | 'opaque'
    }

export type OpticalFlowOptions = {
  /** The pictures' size, px. */
  width: number
  height: number
  /** The flow grid against the pictures, 0.05–1 (never under 16 texels on the short side). RSMPS: 0.5. */
  scale?: number
  /** Pyramid levels, coarse to fine; fewer when the coarsest would be under 6 texels. RSMPS: 3. */
  levels?: number
  /** Solver passes per level. RSMPS: 2. */
  iterations?: number
  /** Window radius in texels of the level, 1–6 (1 is 3×3, 3 is 7×7). RSMPS: 3. */
  window?: number
  /** Confidence: the corner strength (smaller eigenvalue of the window's luma gradients) at which it is 0.5. Ours: 0.00005, a luma gradient of about 2 of 255 a texel. */
  corner?: number
  /** Confidence: the luma residual after the fit at which it falls to 1/e. Ours: 0.02, about 5 of 255. */
  residual?: number
}

/** RSMPS's tuning, and ours for the confidence. */
export const FLOW_DEFAULTS = {
  scale: 0.5,
  levels: 3,
  iterations: 2,
  window: 3,
  corner: 0.00005,
  residual: 0.02,
} as const

/** The flow grid for pictures W×H: at least 16 texels on the short side, never larger than the pictures. */
export const flowGrid = (width: number, height: number, scale: number) => {
  const s = Math.min(1, Math.max(0.05, scale))
  const short = Math.min(width, height)
  const k = Math.min(1, Math.max(s, Math.min(16, short) / short))
  return {
    width: Math.max(1, Math.round(width * k)),
    height: Math.max(1, Math.round(height * k)),
  }
}

/** Levels that still leave at least 6 texels on the short side. */
export const usableLevels = (grid: { width: number; height: number }, levels: number) => {
  let n = 1
  let w = Math.min(grid.width, grid.height)
  while (n < Math.round(levels) && Math.ceil(w / 2) >= 6) {
    w = Math.ceil(w / 2)
    n++
  }
  return n
}

const ALPHA = { straight: 0, premultiplied: 1, opaque: 2 } as const
const FORMAT = 'rgba16float'

/** The optical flow for two pictures of W×H. */
export const createOpticalFlow = (host: Host, o: OpticalFlowOptions) => {
  const device = host.gpu
  if (!device) throw new Error('image-optical-flow needs WebGPU (host.gpu)')
  if (!(o.width >= 1 && o.height >= 1))
    throw new Error('image-optical-flow: give the pictures’ width and height in px')
  const opt = { ...FLOW_DEFAULTS, ...o }
  for (const k of ['scale', 'levels', 'iterations', 'window', 'corner', 'residual'] as const)
    if (!(Number.isFinite(opt[k]) && opt[k] > 0))
      throw new Error(`image-optical-flow: ${k} is a number above 0, not ${opt[k]}`)
  const grid = flowGrid(o.width, o.height, opt.scale)
  const L = usableLevels(grid, opt.levels)
  const I = Math.max(1, Math.round(opt.iterations))
  const R = Math.max(1, Math.min(6, Math.round(opt.window)))

  const module = device.createShaderModule({ code: FLOW_WGSL })
  const pipeline = (entryPoint: string) =>
    device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'fullVs' },
      fragment: { module, entryPoint, targets: [{ format: FORMAT }] },
      primitive: { topology: 'triangle-list' },
    })
  const lumaPipe = pipeline('lumaFs')
  const downPipe = pipeline('downFs')
  const lkPipe = pipeline('lkFs')
  const smp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' })
  const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
  const texture = (size: { width: number; height: number }, extra = 0) =>
    device.createTexture({ size: [size.width, size.height], format: FORMAT, usage: usage | extra })
  const owned: (GPUTexture | GPUBuffer)[] = []
  const own = <T extends GPUTexture | GPUBuffer>(r: T) => {
    owned.push(r)
    return r
  }

  /** A uniform buffer with the pass's values. */
  const uniforms = (p: {
    size: { width: number; height: number }
    gscale?: number
    last?: boolean
    hasEst?: boolean
  }) => {
    const data = new ArrayBuffer(48)
    const f = new Float32Array(data)
    const n = new Uint32Array(data)
    f.set([
      p.size.width,
      p.size.height,
      p.gscale ?? 1,
      R,
      o.width / grid.width,
      o.height / grid.height,
    ])
    n.set([p.last ? 1 : 0, p.hasEst ? 1 : 0, 0], 6)
    f.set([opt.corner, opt.residual], 9)
    const buffer = own(
      device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    )
    device.queue.writeBuffer(buffer, 0, data)
    return { buffer, data }
  }

  // The two pyramids: level 0 on the flow grid, then each half the one before.
  const sizes = [grid]
  for (let l = 1; l < L; l++) {
    const s = sizes[l - 1] as { width: number; height: number }
    sizes.push({ width: Math.ceil(s.width / 2), height: Math.ceil(s.height / 2) })
  }
  const pyramid = () => sizes.map((s) => own(texture(s)))
  const first = pyramid()
  const second = pyramid()
  // Two estimates a level, written in turn; the very last pass writes `out`.
  const estimates = sizes.map((s) => [own(texture(s)), own(texture(s))] as const)
  const out = own(texture(grid, GPUTextureUsage.COPY_SRC))
  const none = own(device.createTexture({ size: [1, 1], format: FORMAT, usage }))

  type Pass = { pipe: GPURenderPipeline; target: GPUTexture; group: GPUBindGroup }
  const group = (pipe: GPURenderPipeline, entries: [number, GPUBindingResource][]) =>
    device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: entries.map(([binding, resource]) => ({ binding, resource })),
    })
  const passes: Pass[] = []
  for (const levels of [first, second])
    for (let l = 1; l < L; l++) {
      const target = levels[l] as GPUTexture
      const u = uniforms({ size: sizes[l] as { width: number; height: number } })
      passes.push({
        pipe: downPipe,
        target,
        group: group(downPipe, [
          [0, { buffer: u.buffer }],
          [1, smp],
          [2, (levels[l - 1] as GPUTexture).createView()],
        ]),
      })
    }
  let est: GPUTexture | null = null
  for (let l = L - 1; l >= 0; l--)
    for (let it = 0; it < I; it++) {
      const last = l === 0 && it === I - 1
      const target = last ? out : ((estimates[l] as readonly GPUTexture[])[it % 2] as GPUTexture)
      const u = uniforms({
        size: sizes[l] as { width: number; height: number },
        gscale: it === 0 ? 2 : 1,
        last,
        hasEst: est !== null,
      })
      passes.push({
        pipe: lkPipe,
        target,
        group: group(lkPipe, [
          [0, { buffer: u.buffer }],
          [1, smp],
          [2, (second[l] as GPUTexture).createView()],
          [3, (first[l] as GPUTexture).createView()],
          [4, (est ?? none).createView()],
        ]),
      })
      est = target
    }

  // The luma passes read the call's pictures; their uniforms say how each one's alpha is stored.
  const lumaUniforms = [uniforms({ size: grid }), uniforms({ size: grid })] as const
  const uploads = [createCanvasTexture(host), createCanvasTexture(host)] as const
  const views = new WeakMap<GPUTexture, GPUTextureView>()
  const viewOf = (t: GPUTexture) => {
    let v = views.get(t)
    if (!v) {
      v = t.createView()
      views.set(t, v)
    }
    return v
  }
  const targets = new WeakMap<GPUTexture, GPUTextureView>()
  const targetOf = (t: GPUTexture) => {
    let v = targets.get(t)
    if (!v) {
      v = t.createView()
      targets.set(t, v)
    }
    return v
  }
  const lumaPass = (p: Picture, i: 0 | 1, name: string): Pass => {
    const { color, alpha } = 'getContext' in p ? { color: p, alpha: 'straight' as const } : p
    const kind = ALPHA[alpha]
    if (kind === undefined)
      throw new Error(
        `image-optical-flow: the ${name}'s alpha is straight, premultiplied or opaque, not "${alpha}"`,
      )
    const tex = 'createView' in color ? color : uploads[i].upload(color)
    if (tex.width !== o.width || tex.height !== o.height)
      throw new Error(
        `image-optical-flow: the ${name} is ${tex.width}×${tex.height}, not ${o.width}×${o.height}`,
      )
    const u = lumaUniforms[i]
    new Uint32Array(u.data)[8] = kind
    device.queue.writeBuffer(u.buffer, 0, u.data)
    const target = (i === 0 ? first : second)[0] as GPUTexture
    return {
      pipe: lumaPipe,
      target,
      group: group(lumaPipe, [
        [0, { buffer: u.buffer }],
        [1, smp],
        [2, viewOf(tex)],
      ]),
    }
  }

  return {
    /** The flow texture's size: the flow grid, `scale` of the pictures'. */
    size: grid,
    /** The pyramid levels used. */
    levels: L,
    /**
     * The motion from `from` to `to`, as an rgba16float texture of host.gpu on the flow grid
     * (`size`): at each pixel of `to`, r and g are how far its content moved since `from`, in px
     * of the pictures (positive right and down), b the confidence 0–1, a 1. Sample it at any size.
     * The texture is reused on every call.
     */
    between(from: Picture, to: Picture): GPUTexture {
      const encoder = device.createCommandEncoder()
      for (const p of [
        lumaPass(from, 0, 'first picture'),
        lumaPass(to, 1, 'second picture'),
        ...passes,
      ]) {
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: targetOf(p.target),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: [0, 0, 0, 0],
            },
          ],
        })
        pass.setPipeline(p.pipe)
        pass.setBindGroup(0, p.group)
        pass.draw(3)
        pass.end()
      }
      device.queue.submit([encoder.finish()])
      return out
    },
    dispose() {
      for (const r of owned) r.destroy()
      for (const u of uploads) u.dispose()
    },
  }
}
