// A corner pin, one WebGPU pass: one picture drawn into four corners on the frame by a projective
// homography, as After Effects' Corner Pin does. A picture of any size in (a canvas, or a texture
// that says how its alpha is stored), one premultiplied texture at the frame's size out.

import type { Host } from '@shaderera/core'
import { createCanvasTexture } from '../render/canvas-texture.ts'
import { CORNER_PIN_WGSL } from './corner-pin.wgsl.ts'

/** A picture: a Canvas2D canvas (straight alpha), or a texture or canvas that says its alpha. */
export type Picture =
  | OffscreenCanvas
  | {
      color: GPUTexture | OffscreenCanvas
      alpha: 'premultiplied' | 'straight' | 'opaque'
    }

export type Point = readonly [number, number]
/** Top-left, top-right, bottom-right, bottom-left. */
export type Corners = readonly [Point, Point, Point, Point]

/** A 3×3 matrix, row-major. */
export type Matrix = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
]

const NAMES = ['top-left', 'top-right', 'bottom-right', 'bottom-left'] as const

/**
 * The projective map that takes each of `from`'s four points to the same corner of `to`: a 3×3
 * matrix, row-major, with the last entry 1. Throws when three points of either lie on one line.
 */
export const homography = (from: Corners, to: Corners): Matrix => {
  for (const q of [from, to])
    for (let i = 0; i < 4; i++) {
      const [a, b, c] = [q[i], q[(i + 1) % 4], q[(i + 2) % 4]] as Point[]
      const area = (b![0] - a![0]) * (c![1] - a![1]) - (b![1] - a![1]) * (c![0] - a![0])
      const scale =
        Math.hypot(b![0] - a![0], b![1] - a![1]) * Math.hypot(c![0] - a![0], c![1] - a![1])
      if (!(Math.abs(area) > scale * 1e-9))
        throw new Error('composite-corner-pin: three of the corners lie on one line')
    }
  // eight equations in h0..h7 (h8 = 1), solved by Gaussian elimination with partial pivoting
  const a: number[][] = []
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i] as Point
    const [X, Y] = to[i] as Point
    a.push([x, y, 1, 0, 0, 0, -x * X, -y * X, X])
    a.push([0, 0, 0, x, y, 1, -x * Y, -y * Y, Y])
  }
  for (let c = 0; c < 8; c++) {
    let best = c
    for (let r = c + 1; r < 8; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[best]![c]!)) best = r
    if (Math.abs(a[best]![c]!) < 1e-12)
      throw new Error('composite-corner-pin: three of the corners lie on one line')
    ;[a[c], a[best]] = [a[best]!, a[c]!]
    const row = a[c]!
    for (let r = 0; r < 8; r++) {
      if (r === c) continue
      const k = a[r]![c]! / row[c]!
      if (k !== 0) for (let j = c; j < 9; j++) a[r]![j]! -= k * row[j]!
    }
  }
  const h = a.map((row, i) => row[8]! / row[i]!)
  return [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1]
}

/** Where `m` takes the point `p`. */
export const mapPoint = (m: Matrix, [x, y]: Point): Point => {
  const w = m[6] * x + m[7] * y + m[8]
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w]
}

// The four sides as lines, each a·x + b·y + c = px inside; throws on a shape that folds over itself.
const sides = (c: Corners) => {
  for (const [i, p] of c.entries())
    if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite))
      throw new Error(`composite-corner-pin: corner ${NAMES[i]} is [x, y] in px`)
  const turn = c.map((p, i) => {
    const a = c[(i + 3) % 4] as Point
    const b = c[(i + 1) % 4] as Point
    return (p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0])
  })
  const sign = Math.sign(turn.reduce((s, t) => s + t, 0)) || 1
  const bad = turn.findIndex((t) => Math.sign(t) !== sign)
  if (bad >= 0)
    throw new Error(
      `composite-corner-pin: the shape folds over itself at the ${NAMES[bad]} corner (the four corners must make a convex shape)`,
    )
  return c.map((p, i) => {
    const q = c[(i + 1) % 4] as Point
    const dx = q[0] - p[0]
    const dy = q[1] - p[1]
    const len = Math.hypot(dx, dy)
    const a = (-dy / len) * sign
    const b = (dx / len) * sign
    return [a, b, -(a * p[0] + b * p[1]), 0]
  })
}

const ALPHA = { straight: 0, premultiplied: 1, opaque: 2 } as const

export type CornerPinParams = {
  /** Where the picture's top-left, top-right, bottom-right and bottom-left land, in frame px. */
  corners: Corners
  /** Px of soft edge inside the shape; 0 (default) is one pixel of antialiasing. */
  feather?: number
}

/** The corner pin for a W×H frame. */
export const createCornerPin = (host: Host, o: { width: number; height: number }) => {
  const device = host.gpu
  if (!device) throw new Error('composite-corner-pin needs WebGPU (host.gpu)')
  const module = device.createShaderModule({ code: CORNER_PIN_WGSL })
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'fullVs' },
    fragment: { module, entryPoint: 'pinFs', targets: [{ format: 'rgba8unorm' }] },
    primitive: { topology: 'triangle-list' },
  })
  const uniforms = device.createBuffer({
    size: 128,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  const out = device.createTexture({
    size: [o.width, o.height],
    format: 'rgba8unorm',
    usage:
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_SRC,
  })
  const outView = out.createView()
  const upload = createCanvasTexture(host)
  const views = new WeakMap<GPUTexture, GPUTextureView>()
  const viewOf = (t: GPUTexture) => {
    let v = views.get(t)
    if (!v) {
      v = t.createView()
      views.set(t, v)
    }
    return v
  }

  return {
    /**
     * `source` drawn into `corners`, transparent outside, as a premultiplied texture of host.gpu at
     * the frame's size. Return it as a layer: { color, alpha: 'premultiplied' }, or put it over a
     * plate. The texture is reused on every call.
     */
    apply(source: Picture, p: CornerPinParams): GPUTexture {
      if (!p?.corners || p.corners.length !== 4)
        throw new Error('composite-corner-pin: corners is four [x, y] points')
      const feather = p.feather ?? 0
      if (!Number.isFinite(feather) || feather < 0)
        throw new Error('composite-corner-pin: feather is px, 0 or more')
      const lines = sides(p.corners)
      const { color, alpha } =
        'getContext' in source ? { color: source, alpha: 'straight' as const } : source
      const texture = 'createView' in color ? color : upload.upload(color)
      const w = texture.width
      const h = texture.height
      const m = homography(p.corners, [
        [0, 0],
        [w, 0],
        [w, h],
        [0, h],
      ])
      const data = new ArrayBuffer(128)
      const f = new Float32Array(data)
      // mat3x3f: three columns of vec4 (column-major); m is row-major
      for (let col = 0; col < 3; col++)
        for (let row = 0; row < 3; row++) f[col * 4 + row] = m[row * 3 + col]!
      for (const [i, l] of lines.entries()) f.set(l, 12 + i * 4)
      f[28] = feather
      new Uint32Array(data, 116, 1)[0] = ALPHA[alpha]
      device.queue.writeBuffer(uniforms, 0, data)
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniforms } },
          { binding: 1, resource: viewOf(texture) },
        ],
      })
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: outView, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
        ],
      })
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, group)
      pass.draw(3)
      pass.end()
      device.queue.submit([encoder.finish()])
      return out
    },
    dispose() {
      out.destroy()
      upload.dispose()
      uniforms.destroy()
    },
  }
}
