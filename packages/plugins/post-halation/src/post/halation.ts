// Film halation on scene-linear light, before the tone map: the red-orange glow around bright
// highlights. The light over a threshold (a soft knee) goes into post-blur's pyramid once, each
// channel reads it back as a Gaussian of its own reach (red widest, blue least), and the glow is
// tinted and added. A GPU texture in, an rgba16float texture out; at amount 0 the source itself.
// Everything is made once in createHalation; a frame writes uniforms and draws, and keeps nothing.

import type { Host } from '@shaderera/core'
import { toLinear } from '../render/srgb.ts'
import { DOWN_WGSL } from './blur.wgsl.ts'
import { HALATION_WGSL, OVER_WGSL } from './halation.wgsl.ts'

export type HalationParams = {
  /** How much of the light over the threshold comes back as glow, 0 up; 0 changes nothing. */
  amount?: number
  /** The linear light a pixel's brightest channel must pass to glow. */
  threshold?: number
  /** Half the width of the soft start around the threshold, in linear light; 0 is a hard edge. */
  knee?: number
  /** How far red's glow reaches, in px of the frame (a Gaussian of σ half of it). */
  radius?: number
  /** Each channel's reach as a share of the radius: red widest, blue least. */
  spread?: readonly [number, number, number]
  /** The glow's colour, display values 0–1. */
  tint?: readonly [number, number, number]
}

const SPREAD = [1, 0.55, 0.3] as const
const TINT = [1, 0.45, 0.2] as const

/** Halation for a W×H frame. */
export const createHalation = (host: Host, o: { width: number; height: number }) => {
  const device = host.gpu
  if (!device) throw new Error('post-halation needs WebGPU (host.gpu)')
  const { width: W, height: H } = o
  const levels = Math.max(2, Math.min(12, Math.floor(Math.log2(Math.min(W, H)))))
  const pipelineOf = (code: string, entryPoint: string) => {
    const module = device.createShaderModule({ code })
    return device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'fullVs' },
      fragment: { module, entryPoint, targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    })
  }
  const over = pipelineOf(OVER_WGSL, 'overFs')
  const down = pipelineOf(DOWN_WGSL, 'downFs')
  const halation = pipelineOf(HALATION_WGSL, 'halationFs')
  const sampler = device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
  })
  const overUniforms = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  const uniforms = device.createBuffer({
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  const overData = new Float32Array(4)
  const data = new Float32Array(8)

  // The pyramid: level 0 is the light over the threshold at the frame's size; each level is half.
  const work = device.createTexture({
    size: [W, H],
    format: 'rgba16float',
    mipLevelCount: levels,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  })
  const level = Array.from({ length: levels }, (_, k) =>
    work.createView({ baseMipLevel: k, mipLevelCount: 1 }),
  )
  const downGroups = level.slice(0, -1).map((view) =>
    device.createBindGroup({
      layout: down.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: view },
        { binding: 1, resource: sampler },
      ],
    }),
  )
  const out = device.createTexture({
    size: [W, H],
    format: 'rgba16float',
    usage:
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_SRC,
  })
  const workView = work.createView()
  const outView = out.createView()

  // Bind groups are made once per source texture, never per frame.
  const groups = new WeakMap<GPUTexture, { over: GPUBindGroup; halation: GPUBindGroup }>()
  const groupsOf = (source: GPUTexture) => {
    let g = groups.get(source)
    if (!g) {
      const view = source.createView()
      g = {
        over: device.createBindGroup({
          layout: over.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: overUniforms } },
            { binding: 1, resource: view },
          ],
        }),
        halation: device.createBindGroup({
          layout: halation.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: uniforms } },
            { binding: 1, resource: workView },
            { binding: 2, resource: sampler },
            { binding: 3, resource: view },
          ],
        }),
      }
      groups.set(source, g)
    }
    return g
  }

  const draw = (
    encoder: GPUCommandEncoder,
    pipeline: GPURenderPipeline,
    group: GPUBindGroup,
    view: GPUTextureView,
  ) => {
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
    })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    pass.draw(3)
    pass.end()
  }

  return {
    /**
     * The scene-linear frame in `source` (a texture of host.gpu at the frame's size, with
     * TEXTURE_BINDING) with halation, as an rgba16float texture, alpha as it came. At amount 0 it
     * is `source` itself; otherwise the same texture on every call. Tone map it next.
     */
    apply(source: GPUTexture, p: HalationParams = {}): GPUTexture {
      const amount = p.amount ?? 0
      if (!(amount > 0)) return source
      if (source.width !== W || source.height !== H)
        throw new Error(
          `post-halation: the source is ${source.width}×${source.height}, not the frame's ${W}×${H}`,
        )
      const tint = (p.tint ?? TINT).map((v) => toLinear(v) * amount)
      const sigma = (p.spread ?? SPREAD).map((s) => (Math.max(p.radius ?? 24, 0) * s) / 2)
      overData.set([p.threshold ?? 1, Math.max(p.knee ?? 0.5, 0)])
      data.set([...tint, levels, ...sigma])
      device.queue.writeBuffer(overUniforms, 0, overData)
      device.queue.writeBuffer(uniforms, 0, data)
      const group = groupsOf(source)
      const encoder = device.createCommandEncoder()
      draw(encoder, over, group.over, level[0] as GPUTextureView)
      downGroups.forEach((d, k) => {
        draw(encoder, down, d, level[k + 1] as GPUTextureView)
      })
      draw(encoder, halation, group.halation, outView)
      device.queue.submit([encoder.finish()])
      return out
    },
    dispose() {
      work.destroy()
      out.destroy()
      overUniforms.destroy()
      uniforms.destroy()
    },
  }
}
