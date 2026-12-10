// post-chain: a plain card in scene-linear light, drawn by the preview's own shader in the card's
// square (a dim ground, a band of every hue from shadow to over white, a grey wedge, a light tube
// at 5 and seven lamps from 2 to 40 times white circling once a loop), put through the chain's
// one call. Two looks are written out inline, each a stand-in with a display LUT made in code and
// served to the chain as a file through host.io.read, as a film's LUT file would be. In the 'all'
// state the look cuts every 3 s; a state holds one. The look's name is the big word top left.

import { CARD } from '../../previews/src/card.ts'
import { createHouse, type Word } from '../../previews/src/house.ts'
import { createChain, type Look } from '../../previews/src/post/chain.ts'
import type { OpenPreview } from '../../previews/src/preview.ts'

type Rgb = readonly [number, number, number]
type Segment = { id: string; word: string; note: string; look: Look; hud: string }

/** A 3D .cube of size n from a function of the grid point, red fastest. */
const cube3 = (n: number, f: (c: Rgb) => Rgb) => {
  const rows: string[] = []
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) rows.push(f([r / (n - 1), g / (n - 1), b / (n - 1)]).join(' '))
  return `LUT_3D_SIZE ${n}\n${rows.join('\n')}\n`
}
const luma = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/**
 * The two LUTs: warm highlights and blue mid-shadows; and a bleach, half the colour, cold
 * mid-shadows. Both keep black black, so the house's ground stays as it is.
 */
const LUTS: Record<string, string> = {
  'luts/warm.cube': cube3(17, ([r, g, b]) => {
    const y = luma([r, g, b])
    const lift = y * (1 - y)
    return [r ** 0.92 + 0.06 * lift, g * 0.98 + 0.02 * lift, b ** 1.12 * 0.9 + 0.2 * lift]
  }),
  'luts/bleach.cube': cube3(17, (c) => {
    const y = luma(c)
    const s = c.map((v) => y + 0.45 * (v - y)) as unknown as Rgb
    const k = (v: number) => v * v * (3 - 2 * v)
    const lift = y * (1 - y)
    return [k(s[0]) * 0.97, k(s[1]) + 0.04 * lift, k(s[2]) * 0.95 + 0.15 * lift]
  }),
}

/** The looks in order, half the loop each; the first follows the last. */
const SEGMENTS: Segment[] = [
  {
    id: 'warm',
    word: 'WARM',
    note: 'halation, AgX, a warm LUT at 0.85',
    hud: 'WB 7000 K   +0.3 EV   HALATION 0.35   AGX   LUT 0.85   GRAIN 0.035',
    look: {
      whiteBalance: 7000,
      exposure: 0.3,
      halation: {
        amount: 0.35,
        threshold: 1,
        knee: 0.5,
        radius: 36,
        spread: [1, 0.55, 0.3],
        tint: [1, 0.45, 0.2],
      },
      tonemap: 'agx',
      lut: { path: 'luts/warm.cube', strength: 0.85 },
      grain: { amount: 0.035, size: 1.6, color: 0.25, midtones: 1 },
    },
  },
  {
    id: 'cool',
    word: 'COOL',
    note: 'bloom, PBR Neutral, a bleach LUT at 0.6',
    hud: 'WB 4200 K   −0.4 EV   BLOOM 0.2   PBR NEUTRAL   LUT 0.6   GRAIN 0.05',
    look: {
      whiteBalance: 4200,
      exposure: -0.4,
      bloom: { amount: 0.2, radius: 120, threshold: 1, knee: 0.5, tint: [1, 1, 1] },
      tonemap: 'pbrNeutral',
      lut: { path: 'luts/bleach.cube', strength: 0.6 },
      grain: { amount: 0.05, size: 2.2, color: 0, midtones: 1 },
    },
  },
]

// The card in scene-linear light: u.a is the card's x, y and size (px) and the lamps' turn (rad).
const SCENE = /* wgsl */ `
@vertex fn fullVs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
struct Scene { a: vec4f }
@group(0) @binding(0) var<uniform> u: Scene;

fn hue(h: f32) -> vec3f {
  return clamp(abs(fract(h + vec3f(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, vec3f(0.0), vec3f(1.0));
}

@fragment fn sceneFs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let size = u.a.z;
  let q = pos.xy - u.a.xy;
  if (any(q < vec2f(0.0)) || any(q >= vec2f(size))) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  var c = vec3f(0.02, 0.021, 0.024);
  // Every hue across, from deep shadow at the top of the band to twice white at its foot.
  if (q.x > 60.0 && q.x < size - 60.0 && q.y > 70.0 && q.y < 330.0) {
    let x = (q.x - 60.0) / (size - 120.0);
    let y = (q.y - 70.0) / 260.0;
    c = mix(vec3f(1.0), hue(x), 0.8) * exp2(mix(-6.0, 1.0, y));
  }
  // A grey wedge, 11 steps of a stop each from 1/512 to 2.
  if (q.x > 60.0 && q.x < size - 60.0 && q.y > 360.0 && q.y < 420.0) {
    c = vec3f(exp2(floor((q.x - 60.0) / (size - 120.0) * 11.0) - 9.0));
  }
  let tube = 1.0 - smoothstep(1.5, 3.0, abs(q.y - size * 0.9));
  if (q.x > 90.0 && q.x < size - 90.0) { c += vec3f(5.0, 4.6, 4.0) * tube; }
  let centre = vec2f(size * 0.5, size * 0.7);
  for (var k = 0u; k < 7u; k++) {
    let a = u.a.w + f32(k) * 0.8975979;
    let p = centre + vec2f(cos(a) * 0.38, sin(a) * 0.12) * size;
    let lamp = 1.0 - smoothstep(8.0, 9.5, distance(q, p));
    c += vec3f(2.0 * exp2(f32(k) * 0.72)) * lamp;
  }
  return vec4f(c, 1.0);
}
`

const postChain: OpenPreview = async (host, stateId) => {
  const segments = stateId === 'all' ? SEGMENTS : SEGMENTS.filter((s) => s.id === stateId)
  if (segments.length === 0) throw new Error(`post-chain has no state "${stateId}"`)
  const device = host.gpu
  if (!device) throw new Error('The post-chain preview needs WebGPU (host.gpu)')
  const { width, height, duration } = host.manifest
  const step = duration / segments.length
  // The LUTs made above, read by the chain as files.
  const read = async (path: string) => {
    const text = LUTS[path]
    return text === undefined ? host.io.read(path) : new TextEncoder().encode(text)
  }
  const chain = createChain({ ...host, io: { ...host.io, read } }, { width, height })
  for (const s of segments) await chain.load(s.look)

  const module = device.createShaderModule({ code: SCENE })
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'fullVs' },
    fragment: { module, entryPoint: 'sceneFs', targets: [{ format: 'rgba16float' }] },
    primitive: { topology: 'triangle-list' },
  })
  const uniforms = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  const scene = device.createTexture({
    size: [width, height],
    format: 'rgba16float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  })
  const sceneView = scene.createView()
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniforms } }],
  })

  const canvas = host.io.canvas(width, height)
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D
  const house = createHouse(host, ctx)
  const words: Word[] = segments.map((s, i) => ({
    from: i * step,
    to: (i + 1) * step,
    text: s.word,
  }))
  const notes: Word[] = segments.map((s, i) => ({ ...(words[i] as Word), text: s.note }))
  const card: Word[] = [{ from: 0, to: duration, text: 'ONE CALL' }]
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
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: sceneView, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
        ],
      })
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, group)
      pass.draw(3)
      pass.end()
      device.queue.submit([encoder.finish()])
      const out = await chain.apply(scene, segment.look, { frame: o.frame })

      ctx.clearRect(0, 0, width, height)
      house.index()
      house.words(words, card, t, o.frame)
      house.notes(notes, t, o.frame)
      house.hud(t, o.frame, segment.hud, 'LAMPS 2 TO 40 × WHITE')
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
      return { id: 'chain', look: segmentAt(t).segment.id }
    },
  }
}

export default postChain
