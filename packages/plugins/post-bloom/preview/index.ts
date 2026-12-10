// post-bloom: a plain scene-linear test card made in the preview's own shader, a row of small lights
// from half of white to 32 times it, three coloured lamps, and a ramp from a quarter of white to 8
// times it, all drifting once round a small circle over the loop. The plugin's one call blooms it;
// the preview's output shader tone maps it with color-tonemap's PBR Neutral and encodes it with
// render-srgb, as a film would. In the 'all' state the bloom cuts at 3 s: neutral and wide, then
// tinted and close; a state holds one. A red tick marks where the ramp passes the threshold.

import { TONEMAP_WGSL } from '../../previews/src/color/tonemap.wgsl.ts'
import { createHouse, L, R, RED, type Word } from '../../previews/src/house.ts'
import { type BloomParams, createBloom } from '../../previews/src/post/bloom.ts'
import { FONT, type OpenPreview } from '../../previews/src/preview.ts'
import { SRGB_WGSL } from '../../previews/src/render/srgb.wgsl.ts'

type Segment = { id: string; word: string; note: string; params: BloomParams }

/** The blooms in order, half the loop each; the first follows the last. */
const SEGMENTS: Segment[] = [
  {
    id: 'neutral',
    word: 'NEUTRAL',
    note: 'only light above white glows, as wide glare',
    params: { amount: 0.25, radius: 240, threshold: 1, knee: 0.5 },
  },
  {
    id: 'tinted',
    word: 'TINTED',
    note: 'a warm tint, a closer radius',
    params: { amount: 0.4, radius: 48, threshold: 1, knee: 0.5, tint: [1, 0.72, 0.45] },
  },
]

/** The lights: centre (px), radius (px), linear light. */
const LIGHTS: readonly (readonly [number, number, number, number, number, number])[] = [
  ...[0.5, 1, 2, 4, 8, 16, 32].map(
    (v, i) => [L + 70 + i * ((R - L - 140) / 6), 330, 9, v, v, v] as const,
  ),
  [300, 520, 14, 12, 0.6, 0.15],
  [540, 520, 14, 0.4, 6, 0.8],
  [780, 520, 14, 0.5, 1.2, 14],
]
/** The ramp: its box (px) and its light at either end. */
const RAMP = { x: L + 40, y: 680, w: R - L - 80, h: 24, from: 0.25, to: 8 }
/** How far the card drifts round its circle, in px. */
const DRIFT = 14

const SHADER = /* wgsl */ `
struct Card { drift: vec4f, ramp: vec4f, rampLight: vec4f, lights: array<vec4f, 20> }
@group(0) @binding(0) var<uniform> u: Card;

@vertex fn fullVs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

// The card in linear light: a faint ground, the lights as soft-edged discs, the ramp.
@fragment fn cardFs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = pos.xy - u.drift.xy;
  var c = vec3f(0.004);
  for (var i = 0u; i < 10u; i++) {
    let a = u.lights[i * 2u];
    let edge = clamp(a.z - distance(p, a.xy) + 0.5, 0.0, 1.0);
    c = mix(c, u.lights[i * 2u + 1u].rgb, edge);
  }
  let q = (p - u.ramp.xy) / u.ramp.zw;
  if (all(q >= vec2f(0.0)) && all(q < vec2f(1.0))) {
    c = vec3f(u.rampLight.x * exp2(q.x * log2(u.rampLight.y / u.rampLight.x)));
  }
  return vec4f(c, 1.0);
}
`

const OUTPUT = /* wgsl */ `${SRGB_WGSL}${TONEMAP_WGSL}
@group(0) @binding(0) var hdr: texture_2d<f32>;

@vertex fn fullVs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment fn outputFs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let light = max(textureLoad(hdr, vec2u(pos.xy), 0).rgb, vec3f(0.0));
  return vec4f(toSrgb(pbrNeutral(light)), 1.0);
}
`

const postBloom: OpenPreview = async (host, stateId) => {
  const segments = stateId === 'all' ? SEGMENTS : SEGMENTS.filter((s) => s.id === stateId)
  if (segments.length === 0) throw new Error(`post-bloom has no state "${stateId}"`)
  const device = host.gpu
  if (!device) throw new Error('The post-bloom preview needs WebGPU (host.gpu)')
  const { width, height, duration } = host.manifest
  const step = duration / segments.length
  const bloom = createBloom(host, { width, height })
  const pipelineOf = (code: string, entryPoint: string, format: GPUTextureFormat) => {
    const module = device.createShaderModule({ code })
    return device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'fullVs' },
      fragment: { module, entryPoint, targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    })
  }
  const card = pipelineOf(SHADER, 'cardFs', 'rgba16float')
  const output = pipelineOf(OUTPUT, 'outputFs', 'rgba8unorm')
  const uniforms = device.createBuffer({
    size: 16 * 23,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  const data = new Float32Array(4 * 23)
  data.set([RAMP.x, RAMP.y, RAMP.w, RAMP.h, RAMP.from, RAMP.to], 4)
  LIGHTS.forEach(([x, y, r, ...light], i) => {
    data.set([x, y, r, 0, ...light, 0], 12 + i * 8)
  })
  const hdr = device.createTexture({
    size: [width, height],
    format: 'rgba16float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  })
  const out = device.createTexture({
    size: [width, height],
    format: 'rgba8unorm',
    usage:
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_SRC,
  })
  const hdrView = hdr.createView()
  const outView = out.createView()
  const cardGroup = device.createBindGroup({
    layout: card.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniforms } }],
  })
  // The bloomed frame is a texture of the plugin's own, the same one on every call.
  let outputGroup: { from: GPUTexture; group: GPUBindGroup } | undefined
  const outputGroupOf = (from: GPUTexture) => {
    if (outputGroup?.from !== from)
      outputGroup = {
        from,
        group: device.createBindGroup({
          layout: output.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: from.createView() }],
        }),
      }
    return outputGroup.group
  }
  const pass = (
    encoder: GPUCommandEncoder,
    pipeline: GPURenderPipeline,
    group: GPUBindGroup,
    view: GPUTextureView,
  ) => {
    const p = encoder.beginRenderPass({
      colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
    })
    p.setPipeline(pipeline)
    p.setBindGroup(0, group)
    p.draw(3)
    p.end()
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
  const bottom: Word[] = [{ from: 0, to: duration, text: 'LINEAR LIGHT' }]
  const segmentAt = (t: number) => {
    const n = Math.floor(t / step) % segments.length
    return { n, segment: segments[n] as Segment }
  }
  /** The card's offset at t: once round a circle over the loop. */
  const driftAt = (t: number): [number, number] => {
    const a = (t / duration) * Math.PI * 2
    return [DRIFT * Math.cos(a), DRIFT * Math.sin(a)]
  }

  return {
    async render(t, o) {
      const { segment } = segmentAt(t)
      const [dx, dy] = driftAt(t)
      data.set([dx, dy], 0)
      device.queue.writeBuffer(uniforms, 0, data)
      let encoder = device.createCommandEncoder()
      pass(encoder, card, cardGroup, hdrView)
      device.queue.submit([encoder.finish()])
      const light = bloom.apply(hdr, segment.params)
      encoder = device.createCommandEncoder()
      pass(encoder, output, outputGroupOf(light), outView)
      device.queue.submit([encoder.finish()])

      ctx.clearRect(0, 0, width, height)
      house.index()
      house.words(words, bottom, t, o.frame)
      house.notes(notes, t, o.frame)
      // The ramp's light under it, and a red tick where it passes the threshold.
      const xOf = (v: number) =>
        dx + RAMP.x + (Math.log2(v / RAMP.from) / Math.log2(RAMP.to / RAMP.from)) * RAMP.w
      const y = dy + RAMP.y + RAMP.h
      ctx.font = `14px "${FONT.mono}"`
      ctx.fillStyle = '#9a9a9a'
      ctx.textBaseline = 'alphabetic'
      for (const v of [0.25, 1, 4, 8]) {
        ctx.textAlign = v === 0.25 ? 'left' : v === 8 ? 'right' : 'center'
        ctx.fillText(`${v}×`, xOf(v), y + 30)
      }
      const threshold = segment.params.threshold ?? 1
      ctx.strokeStyle = RED
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.moveTo(xOf(threshold), y + 4)
      ctx.lineTo(xOf(threshold), y + 14)
      ctx.stroke()
      house.hud(
        t,
        o.frame,
        `AMOUNT ${segment.params.amount}   RADIUS ${segment.params.radius} PX   THRESHOLD ${threshold}`,
        'RGBA16FLOAT IN, TONE MAPPED AFTER',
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
      const { segment } = segmentAt(t)
      return { id: 'bloom', bloom: segment.id, drift: driftAt(t) }
    },
  }
}

export default postBloom
