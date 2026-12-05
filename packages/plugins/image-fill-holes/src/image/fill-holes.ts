// Fill where a mask says from the pixels around it, on the GPU: push-pull (the known pixels
// averaged down a pyramid, then pulled back up into the hole and relaxed smooth), in fragment
// passes on host.gpu. Smooth colour, not texture: it is not a generative inpaint. Every pyramid
// texture and bind group is made once in createFillHoles; a call writes one uniform and submits one
// command buffer. Ported from RSMPS (MIT; the notice is in fill-holes.wgsl.ts).

import type { Host } from '@shaderera/core'
import { createCanvasTexture } from '../render/canvas-texture.ts'
import { FILL_WGSL } from './fill-holes.wgsl.ts'

/**
 * A picture at the size the fill was made for: a Canvas2D canvas (straight alpha), or a texture or
 * canvas that says how its alpha is stored, as a protocol layer does.
 */
export type Picture =
  | OffscreenCanvas
  | {
      color: GPUTexture | OffscreenCanvas
      alpha: 'premultiplied' | 'straight' | 'opaque'
    }

export type FillHolesOptions = {
  /** The pictures' size, px. */
  width: number
  height: number
  /** Jacobi relaxation passes a level (0 is pure push-pull). RSMPS: 2. */
  relax?: number
  /** Extra relaxation passes on the two finest levels, which smooth the pyramid's steps. RSMPS: 4. */
  fineRelax?: number
  /**
   * A direction the fill runs along more than across: `angle` in radians (0 along x), `amount`
   * 0–1. RSMPS: none.
   */
  direction?: { angle: number; amount: number }
}

export type FillParams = {
  /** Where to fill: 1 fills, 0 keeps, between mixes the fill over the picture. */
  mask: Picture
  /** What of the mask is that coverage. Required: 'luma' (times its alpha, white fills) or 'alpha'. */
  channel: 'luma' | 'alpha'
}

/** RSMPS's tuning. */
export const FILL_DEFAULTS = { relax: 2, fineRelax: 4 } as const

const ALPHA = { straight: 0, premultiplied: 1, opaque: 2 } as const
const CHANNEL = { luma: 0, alpha: 1 } as const
const FORMAT = 'rgba16float'

/** The fill for pictures of W×H. */
export const createFillHoles = (host: Host, o: FillHolesOptions) => {
  const device = host.gpu
  if (!device) throw new Error('image-fill-holes needs WebGPU (host.gpu)')
  if (!(o.width >= 1 && o.height >= 1))
    throw new Error('image-fill-holes: give the pictures’ width and height in px')
  const relax = Math.round(o.relax ?? FILL_DEFAULTS.relax)
  const fineRelax = Math.round(o.fineRelax ?? FILL_DEFAULTS.fineRelax)
  if (!(relax >= 0 && fineRelax >= 0))
    throw new Error('image-fill-holes: relax and fineRelax are whole numbers, 0 or more')
  const dir = o.direction ?? { angle: 0, amount: 0 }
  if (!(Number.isFinite(dir.angle) && dir.amount >= 0 && dir.amount <= 1))
    throw new Error('image-fill-holes: direction is { angle in radians, amount 0–1 }')
  const wh = 1 + dir.amount * (2 * Math.cos(dir.angle) ** 2 - 1)

  const module = device.createShaderModule({ code: FILL_WGSL })
  const pipelines = new Map<string, GPURenderPipeline>()
  const pipeline = (entryPoint: string, format: GPUTextureFormat = FORMAT) => {
    const key = `${entryPoint} ${format}`
    let p = pipelines.get(key)
    if (!p) {
      p = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'fullVs' },
        fragment: { module, entryPoint, targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      })
      pipelines.set(key, p)
    }
    return p
  }
  const smp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' })
  const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
  const owned: (GPUTexture | GPUBuffer)[] = []
  const own = <T extends GPUTexture | GPUBuffer>(r: T) => {
    owned.push(r)
    return r
  }
  const texture = (s: { width: number; height: number }) =>
    own(device.createTexture({ size: [s.width, s.height], format: FORMAT, usage }))
  const uniform = own(
    device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
  )
  const data = new ArrayBuffer(32)
  new Float32Array(data, 0, 2).set([wh, 2 - wh])

  // The pyramid: level 0 at the pictures' size, each next half the one before, down to 1×1.
  const sizes = [{ width: o.width, height: o.height }]
  for (let s = sizes[0] as { width: number; height: number }; s.width > 1 || s.height > 1; ) {
    s = { width: Math.ceil(s.width / 2), height: Math.ceil(s.height / 2) }
    sizes.push(s)
  }
  const known = sizes.map(texture)
  // Two fills a level, written in turn.
  const fills = sizes.map((s) => [texture(s), texture(s)] as const)

  type Pass = { pipe: GPURenderPipeline; target: GPUTexture; group: GPUBindGroup }
  /** What each pass reads besides its textures: the uniform, the sampler. */
  const USES: Record<string, { uniform: boolean; sampler: boolean }> = {
    initFs: { uniform: true, sampler: false },
    pushFs: { uniform: false, sampler: false },
    topFs: { uniform: false, sampler: false },
    pullFs: { uniform: false, sampler: true },
    relaxFs: { uniform: true, sampler: false },
    finalFs: { uniform: true, sampler: false },
  }
  const group = (entryPoint: string, textures: GPUTexture[], format: GPUTextureFormat = FORMAT) => {
    const uses = USES[entryPoint] as { uniform: boolean; sampler: boolean }
    const pipe = pipeline(entryPoint, format)
    return {
      pipe,
      group: device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          ...(uses.uniform ? [{ binding: 0, resource: { buffer: uniform } }] : []),
          ...(uses.sampler ? [{ binding: 1, resource: smp }] : []),
          ...textures.map((t, i) => ({ binding: 2 + i, resource: t.createView() })),
        ],
      }),
    }
  }
  const passes: Pass[] = []
  for (let l = 1; l < sizes.length; l++)
    passes.push({
      target: known[l] as GPUTexture,
      ...group('pushFs', [known[l - 1] as GPUTexture]),
    })
  const top = sizes.length - 1
  let filled = (fills[top] as readonly GPUTexture[])[0] as GPUTexture
  passes.push({
    target: filled,
    ...group('topFs', [known[top] as GPUTexture]),
  })
  for (let l = top - 1; l >= 0; l--) {
    const [x, y] = fills[l] as readonly [GPUTexture, GPUTexture]
    passes.push({
      target: x,
      ...group('pullFs', [known[l] as GPUTexture, filled]),
    })
    filled = x
    const n = relax + (l <= 1 ? fineRelax : 0)
    for (let i = 0; i < n; i++) {
      const next = filled === x ? y : x
      passes.push({
        target: next,
        ...group('relaxFs', [known[l] as GPUTexture, filled]),
      })
      filled = next
    }
  }
  const fill0 = filled

  // The output, one a format: the picture's own, so what is outside the mask is its bytes.
  const outs = new Map<GPUTextureFormat, GPUTexture>()
  const outOf = (format: GPUTextureFormat) => {
    let t = outs.get(format)
    if (!t) {
      t = own(
        device.createTexture({
          size: [o.width, o.height],
          format,
          usage: usage | GPUTextureUsage.COPY_SRC,
        }),
      )
      outs.set(format, t)
    }
    return t
  }
  const uploads = [createCanvasTexture(host), createCanvasTexture(host)] as const
  const read = (p: Picture, i: 0 | 1, name: string) => {
    const { color, alpha } = 'getContext' in p ? { color: p, alpha: 'straight' as const } : p
    const kind = ALPHA[alpha]
    if (kind === undefined)
      throw new Error(
        `image-fill-holes: the ${name}'s alpha is straight, premultiplied or opaque, not "${alpha}"`,
      )
    const tex = 'createView' in color ? color : uploads[i].upload(color)
    if (tex.width !== o.width || tex.height !== o.height)
      throw new Error(
        `image-fill-holes: the ${name} is ${tex.width}×${tex.height}, not ${o.width}×${o.height}`,
      )
    return { tex, kind }
  }

  return {
    /**
     * The picture with the mask's area filled from around it, as a texture of host.gpu at its size,
     * in its format, its alpha stored as it was given. Outside the mask every pixel is the
     * picture's as it was; inside, the fill is opaque. The texture is reused on every call.
     */
    apply(picture: Picture, p: FillParams): GPUTexture {
      const channel = CHANNEL[p.channel]
      if (channel === undefined)
        throw new Error(`image-fill-holes: channel is 'luma' or 'alpha', not "${p.channel}"`)
      const src = read(picture, 0, 'picture')
      const mask = read(p.mask, 1, 'mask')
      new Uint32Array(data, 8, 3).set([src.kind, mask.kind, channel])
      device.queue.writeBuffer(uniform, 0, data)
      const out = outOf(src.tex.format)
      const all: Pass[] = [
        {
          target: known[0] as GPUTexture,
          ...group('initFs', [src.tex, mask.tex]),
        },
        ...passes,
        {
          target: out,
          ...group('finalFs', [src.tex, mask.tex, fill0], out.format),
        },
      ]
      const encoder = device.createCommandEncoder()
      for (const pass of all) {
        const r = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: pass.target.createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: [0, 0, 0, 0],
            },
          ],
        })
        r.setPipeline(pass.pipe)
        r.setBindGroup(0, pass.group)
        r.draw(3)
        r.end()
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
