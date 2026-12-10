// post-halation: a plain night card in scene-linear light, drawn by the preview's own shader in the
// card's square: a dim ground, a grey patch at 0.5 (under the threshold, so it never glows), a
// light tube at 5 and seven small lamps from 2 to 40 times white circling once a loop. The plugin's
// one call goes over it, then the preview's output shader tone maps it with color-tonemap's PBR
// Neutral and encodes it, as a film would. In the 'all' state the setting cuts every 2 s: tight
// halation, none (amount 0), wide; a state holds one. The setting is the big word top left.

import { CARD } from '../../previews/src/card.ts'
import { TONEMAP_WGSL } from '../../previews/src/color/tonemap.wgsl.ts'
import { createHouse, type Word } from '../../previews/src/house.ts'
import { createHalation, type HalationParams } from '../../previews/src/post/halation.ts'
import type { OpenPreview } from '../../previews/src/preview.ts'
import { SRGB_WGSL } from '../../previews/src/render/srgb.wgsl.ts'

type Segment = { id: string; word: string; note: string; params: HalationParams }

/** The settings in order, a third of the loop each; the first follows the last. */
const SEGMENTS: Segment[] = [
  {
    id: 'tight',
    word: 'HALATION',
    note: 'a warm halo, red at its edge',
    params: { amount: 0.35, radius: 36 },
  },
  { id: 'off', word: 'OFF', note: 'amount 0: the frame as it was', params: { amount: 0 } },
  {
    id: 'wide',
    word: 'WIDE',
    note: 'the red reaching farther',
    params: { amount: 0.3, radius: 90, threshold: 1.5 },
  },
]

const FULL_VS = /* wgsl */ `
@vertex fn fullVs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
`

// The card in scene-linear light: u.a is the card's x, y and size (px) and the lamps' turn (rad).
const SCENE = /* wgsl */ `${FULL_VS}
struct Scene { a: vec4f }
@group(0) @binding(0) var<uniform> u: Scene;

@fragment fn sceneFs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let size = u.a.z;
  let q = pos.xy - u.a.xy;
  if (any(q < vec2f(0.0)) || any(q >= vec2f(size))) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  var c = vec3f(0.012, 0.014, 0.022);
  if (all(q > vec2f(70.0, 70.0)) && all(q < vec2f(250.0, 190.0))) { c = vec3f(0.5); }
  let tube = 1.0 - smoothstep(1.5, 3.0, abs(q.y - size * 0.8));
  if (q.x > 90.0 && q.x < size - 90.0) { c += vec3f(5.0, 4.6, 4.0) * tube; }
  let centre = vec2f(size * 0.5, size * 0.46);
  for (var k = 0u; k < 7u; k++) {
    let a = u.a.w + f32(k) * 0.8975979;
    let p = centre + vec2f(cos(a), sin(a) * 0.55) * size * 0.33;
    let lamp = 1.0 - smoothstep(8.0, 9.5, distance(q, p));
    c += vec3f(2.0 * exp2(f32(k) * 0.72)) * lamp;
  }
  return vec4f(c, 1.0);
}
`

// The output: PBR Neutral, then the sRGB encode.
const OUTPUT = /* wgsl */ `${FULL_VS}${SRGB_WGSL}${TONEMAP_WGSL}
@group(0) @binding(0) var light: texture_2d<f32>;

@fragment fn outputFs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let c = max(textureLoad(light, vec2u(pos.xy), 0).rgb, vec3f(0.0));
  return vec4f(toSrgb(pbrNeutral(c)), 1.0);
}
`

const postHalation: OpenPreview = async (host, stateId) => {
  const segments = stateId === 'all' ? SEGMENTS : SEGMENTS.filter((s) => s.id === stateId)
  if (segments.length === 0) throw new Error(`post-halation has no state "${stateId}"`)
  const device = host.gpu
  if (!device) throw new Error('The post-halation preview needs WebGPU (host.gpu)')
  const { width, height, duration } = host.manifest
  const step = duration / segments.length
  const halation = createHalation(host, { width, height })
  const pipelineOf = (code: string, entryPoint: string, format: GPUTextureFormat) => {
    const module = device.createShaderModule({ code })
    return device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'fullVs' },
      fragment: { module, entryPoint, targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    })
  }
  const scenePipeline = pipelineOf(SCENE, 'sceneFs', 'rgba16float')
  const outputPipeline = pipelineOf(OUTPUT, 'outputFs', 'rgba8unorm')
  const uniforms = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  const texture = (format: GPUTextureFormat) =>
    device.createTexture({
      size: [width, height],
      format,
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    })
  const scene = texture('rgba16float')
  const out = texture('rgba8unorm')
  const sceneGroup = device.createBindGroup({
    layout: scenePipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniforms } }],
  })
  const outputGroups = new Map<GPUTexture, GPUBindGroup>()
  const outputGroupOf = (light: GPUTexture) => {
    let g = outputGroups.get(light)
    if (!g) {
      g = device.createBindGroup({
        layout: outputPipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: light.createView() }],
      })
      outputGroups.set(light, g)
    }
    return g
  }
  const draw = (pipeline: GPURenderPipeline, group: GPUBindGroup, target: GPUTexture) => {
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
      ],
    })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    pass.draw(3)
    pass.end()
    device.queue.submit([encoder.finish()])
  }

  const canvas = host.io.canvas(width, height)
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D
  const house = createHouse(host, ctx)
  const words: Word[] = segments.map((s, i) => ({
    from: i * step,
    to: (i + 1) * step,
    text: s.word,
  }))
  const notes: Word[] = segments.map((s, i) => ({ ...(words[i] as Word), text: s.note }))
  const card: Word[] = [{ from: 0, to: duration, text: 'LINEAR LIGHT' }]
  const segmentAt = (t: number) => {
    const n = Math.floor(t / step) % segments.length
    return { n, segment: segments[n] as Segment }
  }

  return {
    async render(t, o) {
      const { segment } = segmentAt(t)
      device.queue.writeBuffer(
        uniforms,
        0,
        new Float32Array([CARD.x, CARD.y, CARD.size, (t / duration) * Math.PI * 2]),
      )
      draw(scenePipeline, sceneGroup, scene)
      draw(outputPipeline, outputGroupOf(halation.apply(scene, segment.params)), out)

      ctx.clearRect(0, 0, width, height)
      house.index()
      house.words(words, card, t, o.frame)
      house.notes(notes, t, o.frame)
      const p = segment.params
      house.hud(
        t,
        o.frame,
        p.amount
          ? `AMOUNT ${p.amount}   RADIUS ${p.radius} PX   THRESHOLD ${p.threshold ?? 1}`
          : 'AMOUNT 0',
        'LAMPS 2 TO 40 × WHITE',
      )
      return [
        { color: out, alpha: 'opaque' },
        { color: canvas, name: 'house' },
      ]
    },
    status(t) {
      const { n, segment } = segmentAt(t)
      if (segments.length === 1) return segment.id
      return `${String(n + 1).padStart(2, '0')}/${String(segments.length).padStart(2, '0')}  ${segment.id}`
    },
    inspect(t) {
      return { id: 'halation', setting: segmentAt(t).segment.id }
    },
  }
}

export default postHalation
