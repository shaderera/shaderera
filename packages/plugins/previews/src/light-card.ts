// The card in scene-linear light that post-chain's preview and every look's preview pass through
// a look: a dim ground, a band of every hue from deep shadow to twice white, a grey wedge of a
// stop a step, a light tube at 5 and seven lamps from 2 to 40 times white circling once a loop,
// in the card's square. Drawn by its own shader into an rgba16float texture of host.gpu, so light
// over white reaches the look's halation, bloom and tone map.

import type { Host } from '@shaderera/core'
import { CARD } from './card.ts'

// u.a is the card's x, y and size (px) and the lamps' turn (rad).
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

/** Makes the card's pipeline and texture once; `draw(t)` draws the card at t and returns it. */
export const createLightCard = (host: Host) => {
  const device = host.gpu
  if (!device) throw new Error('The light card needs WebGPU (host.gpu)')
  const { width, height, duration } = host.manifest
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
  const view = scene.createView()
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniforms } }],
  })
  return {
    draw(t: number): GPUTexture {
      device.queue.writeBuffer(
        uniforms,
        0,
        new Float32Array([CARD.x, CARD.y, CARD.size, (t / duration) * Math.PI * 2]),
      )
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
      })
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, group)
      pass.draw(3)
      pass.end()
      device.queue.submit([encoder.finish()])
      return scene
    },
  }
}
