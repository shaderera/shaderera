// Optical bloom on a scene-linear frame, before the tone map: the highlights above a threshold,
// taken with a soft knee, spread over several scales of post-blur's pyramid and added back,
// neutral or tinted. A GPU texture in, an rgba16float texture of the same light out. Everything is
// made once in createBloom; a frame writes uniforms and draws, and keeps nothing for the next.

import type { Host } from '@shaderera/core'
import { toLinear } from '../render/srgb.ts'
import { BLOOM_WGSL, KNEE_WGSL } from './bloom.wgsl.ts'
import { DOWN_WGSL } from './blur.wgsl.ts'

export type BloomParams = {
  /** How much of the highlights' light comes back as glow, 0 up: 0 changes nothing. */
  amount?: number
  /** How far the glow reaches, in px: the widest scale's σ is half of it. 4 or more. */
  radius?: number
  /** The linear light where blooming starts, judged on a pixel's brightest channel. */
  threshold?: number
  /** Half the width of the soft start around the threshold, in linear light; 0 is a hard edge. */
  knee?: number
  /** The glow's colour, display values 0–1; white keeps it neutral. */
  tint?: readonly [number, number, number]
}

/**
 * The share of a pixel's light that blooms, on the CPU, the same as the shader: none below
 * threshold − knee, what passes the threshold above threshold + knee, a quadratic between,
 * scaled by the brightest channel so the hue holds. Linear light in, linear light out.
 */
export const highlights = (
  c: readonly [number, number, number],
  threshold: number,
  knee: number,
): [number, number, number] => {
  const [r, g, b] = c.map((v) => Math.max(v, 0)) as [number, number, number]
  const peak = Math.max(r, g, b)
  const soft = Math.min(Math.max(peak - threshold + knee, 0), 2 * knee)
  const curve = (soft * soft) / Math.max(4 * knee, 1e-6)
  const k = Math.max(curve, peak - threshold) / Math.max(peak, 1e-6)
  return [r * k, g * k, b * k]
}

/** The σ in px of pyramid level k read through the B-spline, as post-blur measured it. */
const sigmaOf = (k: number) => [0.577, 1.75, 3.74][k] ?? 0.9555 * 2 ** k

/**
 * Each level's share of the glow: every level from 1 up to the one whose σ is radius / 2 alike,
 * the last in part so the radius moves smoothly. Equal shares per octave fall off about as 1/r².
 */
const weightsOf = (radius: number, levels: number, into: Float32Array) => {
  into.fill(0)
  const sigma = radius / 2
  let sum = 0
  for (let k = 1; k < levels; k++) {
    const below = sigmaOf(k - 1)
    const w =
      k === 1
        ? 1
        : Math.min(Math.max(Math.log2(sigma / below) / Math.log2(sigmaOf(k) / below), 0), 1)
    into[k] = w
    sum += w
  }
  for (let k = 0; k < levels; k++) into[k] = (into[k] ?? 0) / sum
}

/** Bloom for a W×H frame. */
export const createBloom = (host: Host, o: { width: number; height: number }) => {
  const device = host.gpu
  if (!device) throw new Error('post-bloom needs WebGPU (host.gpu)')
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
  const knee = pipelineOf(KNEE_WGSL, 'kneeFs')
  const down = pipelineOf(DOWN_WGSL, 'downFs')
  const bloom = pipelineOf(BLOOM_WGSL, 'bloomFs')
  const sampler = device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
  })
  const kneeUniforms = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  const uniforms = device.createBuffer({
    size: 64,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  const kneeData = new Float32Array(4)
  const data = new Float32Array(16)
  const weights = data.subarray(4)

  // The pyramid: level 0 is the highlights at the frame's size; each level above is half.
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
  const groups = new WeakMap<GPUTexture, { knee: GPUBindGroup; bloom: GPUBindGroup }>()
  const groupsOf = (source: GPUTexture) => {
    let g = groups.get(source)
    if (!g) {
      const view = source.createView()
      g = {
        knee: device.createBindGroup({
          layout: knee.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: kneeUniforms } },
            { binding: 1, resource: view },
          ],
        }),
        bloom: device.createBindGroup({
          layout: bloom.getBindGroupLayout(0),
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
     * The scene-linear frame in `source` with its bloom added, as an rgba16float texture of host.gpu
     * at the frame's size, alpha as it came. At amount 0 it is `source` itself; otherwise the same
     * texture on every call. Tone map it next.
     */
    apply(source: GPUTexture, p: BloomParams = {}): GPUTexture {
      const amount = p.amount ?? 0
      if (!(amount > 0)) return source
      if (source.width !== W || source.height !== H)
        throw new Error(
          `post-bloom: the source is ${source.width}×${source.height}, not the frame's ${W}×${H}`,
        )
      const [r, g, b] = (p.tint ?? [1, 1, 1]).map(toLinear) as [number, number, number]
      kneeData.set([p.threshold ?? 1, Math.max(p.knee ?? 0.5, 0)])
      data.set([r * amount, g * amount, b * amount, levels])
      weightsOf(Math.max(p.radius ?? 96, 4), levels, weights)
      device.queue.writeBuffer(kneeUniforms, 0, kneeData)
      device.queue.writeBuffer(uniforms, 0, data)
      const group = groupsOf(source)
      const encoder = device.createCommandEncoder()
      draw(encoder, knee, group.knee, level[0] as GPUTextureView)
      downGroups.forEach((d, k) => {
        draw(encoder, down, d, level[k + 1] as GPUTextureView)
      })
      draw(encoder, bloom, group.bloom, outView)
      device.queue.submit([encoder.finish()])
      return out
    },
    dispose() {
      work.destroy()
      out.destroy()
      kneeUniforms.destroy()
      uniforms.destroy()
    },
  }
}
