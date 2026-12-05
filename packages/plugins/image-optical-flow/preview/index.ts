// image-optical-flow: a checkerboard ground that sways, and a finer checkered disc that orbits and
// turns over it, both drawn in code. Every frame the plugin measures the flow from the frame before
// to this one; the flow is read back here and drawn as arrows over the dimmed picture, one a 24 px
// cell from its most confident pixel, four times as long as the motion, as bright as the
// confidence. The flat insides of the squares and the lone edges have nothing to pin the motion
// down, so they get no arrow: the corners carry it. Reading the texture back is this preview's,
// not the plugin's.

import { createHouse, type Word } from '../../previews/src/house.ts'
import { createOpticalFlow } from '../../previews/src/image/optical-flow.ts'
import { FONT, type OpenPreview } from '../../previews/src/preview.ts'

const PIC = { x: 48, y: 180, w: 984, h: 560 }
const STEP = 24
const LONGER = 4
const TRUSTED = 0.3
const FPS = 30

/** Half floats to numbers. */
const half = (h: number) => {
  const s = h & 0x8000 ? -1 : 1
  const e = (h >> 10) & 0x1f
  const m = h & 0x3ff
  if (e === 0) return s * 2 ** -14 * (m / 1024)
  if (e === 31) return m ? Number.NaN : s * Number.POSITIVE_INFINITY
  return s * 2 ** (e - 15) * (1 + m / 1024)
}

const preview: OpenPreview = async (host, stateId) => {
  if (stateId !== 'default') throw new Error(`image-optical-flow has no state "${stateId}"`)
  const device = host.gpu
  if (!device) throw new Error('The image-optical-flow preview needs WebGPU (host.gpu)')
  const { width, height, duration } = host.manifest
  const canvas = host.io.canvas(width, height)
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D
  const house = createHouse(host, ctx)
  const mono = `"${FONT.mono}"`

  /** The scene at s: the ground's sway, the disc's centre and turn. Periodic over the loop. */
  const scene = (s: number) => {
    const a = (2 * Math.PI * s) / duration
    return {
      ground: { x: 120 * Math.sin(a), y: 40 * Math.sin(2 * a) },
      disc: { x: PIC.w / 2 + 230 * Math.cos(a), y: PIC.h / 2 + 130 * Math.sin(a), r: 150 },
      turn: 0.6 * Math.sin(a),
    }
  }
  const frames = [host.io.canvas(PIC.w, PIC.h), host.io.canvas(PIC.w, PIC.h)] as const
  /** The picture at s into canvas c. */
  const draw = (c: OffscreenCanvas, s: number) => {
    const p = scene(s)
    const g = c.getContext('2d') as OffscreenCanvasRenderingContext2D
    g.fillStyle = 'rgb(40,40,40)'
    g.fillRect(0, 0, PIC.w, PIC.h)
    g.fillStyle = 'rgb(200,200,200)'
    const big = 64
    const ox = ((p.ground.x % (2 * big)) + 2 * big) % (2 * big)
    const oy = ((p.ground.y % (2 * big)) + 2 * big) % (2 * big)
    for (let y = -2 * big; y < PIC.h + 2 * big; y += big)
      for (let x = -2 * big; x < PIC.w + 2 * big; x += big)
        if ((Math.round((x + 2 * big) / big) + Math.round((y + 2 * big) / big)) % 2 === 0)
          g.fillRect(x + ox, y + oy, big, big)
    g.save()
    g.beginPath()
    g.arc(p.disc.x, p.disc.y, p.disc.r, 0, Math.PI * 2)
    g.clip()
    g.translate(p.disc.x, p.disc.y)
    g.rotate(p.turn)
    const small = 30
    for (let y = -6; y < 6; y++)
      for (let x = -6; x < 6; x++) {
        g.fillStyle = (x + y) % 2 === 0 ? 'rgb(250,250,250)' : 'rgb(90,90,90)'
        g.fillRect(x * small, y * small, small, small)
      }
    g.restore()
    return c
  }

  const flow = createOpticalFlow(host, { width: PIC.w, height: PIC.h })
  const { width: gw, height: gh } = flow.size
  const row = gw * 8
  const padded = Math.ceil(row / 256) * 256
  const staging = device.createBuffer({
    size: padded * gh,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  })
  const field = new Float32Array(gw * gh * 3)
  /** The flow texture read into `field`: dx, dy, confidence a texel. */
  const readBack = async (t: GPUTexture) => {
    const encoder = device.createCommandEncoder()
    encoder.copyTextureToBuffer({ texture: t }, { buffer: staging, bytesPerRow: padded }, [gw, gh])
    device.queue.submit([encoder.finish()])
    await staging.mapAsync(GPUMapMode.READ)
    const u16 = new Uint16Array(staging.getMappedRange())
    for (let y = 0; y < gh; y++)
      for (let x = 0; x < gw; x++) {
        const i = (y * padded) / 2 + x * 4
        field.set(
          [half(u16[i] as number), half(u16[i + 1] as number), half(u16[i + 2] as number)],
          (y * gw + x) * 3,
        )
      }
    staging.unmap()
  }
  const kx = gw / PIC.w
  const ky = gh / PIC.h
  const texel = (x: number, y: number) => {
    const i = (Math.min(gh - 1, Math.floor(y * ky)) * gw + Math.min(gw - 1, Math.floor(x * kx))) * 3
    return { dx: field[i] as number, dy: field[i + 1] as number, c: field[i + 2] as number }
  }
  /** The most confident texel in the STEP-px cell at (cx, cy), and where it is in picture px. */
  const best = (cx: number, cy: number) => {
    let at = { x: cx + STEP / 2, y: cy + STEP / 2, p: texel(cx + STEP / 2, cy + STEP / 2) }
    for (let v = cy; v < Math.min(PIC.h, cy + STEP); v += 1 / ky)
      for (let u = cx; u < Math.min(PIC.w, cx + STEP); u += 1 / kx) {
        const p = texel(u, v)
        if (p.c > at.p.c) at = { x: u + 0.5 / kx, y: v + 0.5 / ky, p }
      }
    return at
  }
  /** The median motion of the trusted texels within r px of (x, y). */
  const probe = (x: number, y: number, r: number) => {
    const xs: number[] = []
    const ys: number[] = []
    for (let v = y - r; v <= y + r; v += 2)
      for (let u = x - r; u <= x + r; u += 2) {
        if (u < 0 || v < 0 || u >= PIC.w || v >= PIC.h || (u - x) ** 2 + (v - y) ** 2 > r * r)
          continue
        const p = texel(u, v)
        if (p.c < TRUSTED) continue
        xs.push(p.dx)
        ys.push(p.dy)
      }
    const mid = (a: number[]) => [...a].sort((m, n) => m - n)[Math.floor(a.length / 2)] ?? null
    return { dx: mid(xs), dy: mid(ys), n: xs.length }
  }

  let shown = -1
  let trusted = 0
  /** The flow from the frame before s to s. */
  const measure = async (s: number) => {
    if (s === shown) return
    const out = flow.between(draw(frames[0], s - 1 / FPS), draw(frames[1], s))
    await readBack(out)
    shown = s
    let n = 0
    for (let i = 2; i < field.length; i += 3) if ((field[i] as number) >= TRUSTED) n++
    trusted = n / (gw * gh)
  }
  const truth = (s: number) => {
    const a = scene(s - 1 / FPS)
    const b = scene(s)
    return {
      ground: { dx: b.ground.x - a.ground.x, dy: b.ground.y - a.ground.y },
      disc: { dx: b.disc.x - a.disc.x, dy: b.disc.y - a.disc.y },
    }
  }
  /** Where the ground is probed: the corner farthest from the disc. */
  const groundProbe = (s: number) => {
    const d = scene(s).disc
    return { x: d.x < PIC.w / 2 ? PIC.w - 90 : 90, y: d.y < PIC.h / 2 ? PIC.h - 90 : 90 }
  }

  const top: Word[] = [{ from: 0, to: 99, text: 'FLOW' }]
  const bottom: Word[] = [{ from: 0, to: 99, text: 'PER PIXEL' }]

  return {
    async render(t, o) {
      await measure(t)
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, width, height)
      house.index()
      ctx.globalAlpha = 0.45
      ctx.drawImage(frames[1] as unknown as CanvasImageSource, PIC.x, PIC.y)
      ctx.globalAlpha = 1
      ctx.strokeStyle = 'rgba(255,255,255,0.5)'
      ctx.lineWidth = 1
      ctx.strokeRect(PIC.x + 0.5, PIC.y + 0.5, PIC.w - 1, PIC.h - 1)

      // The arrows: from each point along its motion, ×LONGER, as bright as the confidence.
      ctx.lineWidth = 2
      ctx.lineCap = 'round'
      for (let cy = 0; cy < PIC.h; cy += STEP)
        for (let cx = 0; cx < PIC.w; cx += STEP) {
          const { x, y, p } = best(cx, cy)
          if (!(p.c >= TRUSTED)) continue
          const len = Math.hypot(p.dx, p.dy) * LONGER
          if (len < 1.5) {
            ctx.fillStyle = `rgba(255,255,255,${p.c})`
            ctx.fillRect(PIC.x + x - 1.5, PIC.y + y - 1.5, 3, 3)
            continue
          }
          const ux = (p.dx * LONGER) / len
          const uy = (p.dy * LONGER) / len
          const x0 = PIC.x + x
          const y0 = PIC.y + y
          const x1 = x0 + p.dx * LONGER
          const y1 = y0 + p.dy * LONGER
          const head = Math.min(6, len * 0.45)
          ctx.strokeStyle = `rgba(255,255,255,${p.c})`
          ctx.beginPath()
          ctx.moveTo(x0, y0)
          ctx.lineTo(x1, y1)
          ctx.moveTo(x1 - head * (ux - uy * 0.6), y1 - head * (uy + ux * 0.6))
          ctx.lineTo(x1, y1)
          ctx.lineTo(x1 - head * (ux + uy * 0.6), y1 - head * (uy - ux * 0.6))
          ctx.stroke()
        }

      ctx.font = `13px ${mono}`
      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
      ctx.fillStyle = '#8a8a8a'
      ctx.fillText(
        `createOpticalFlow → between(previous, frame)   ARROWS × ${LONGER}`,
        PIC.x,
        PIC.y - 14,
      )

      house.words(top, bottom, t, o.frame)
      house.note('how far each pixel moved since the frame before; flat squares give no arrow')
      house.hud(
        t,
        o.frame,
        `GRID ${gw} × ${gh}   ${flow.levels} LEVELS`,
        `TRUSTED ${Math.round(trusted * 100)} %`,
      )
      return [{ color: canvas }]
    },
    status() {
      return `${Math.round(trusted * 100)} % trusted`
    },
    async inspect(t) {
      await measure(t)
      const d = scene(t).disc
      const gp = groundProbe(t)
      return {
        id: 'optical-flow',
        grid: { width: gw, height: gh },
        levels: flow.levels,
        trusted,
        disc: { measured: probe(d.x, d.y, 100), truth: truth(t).disc },
        ground: { at: gp, measured: probe(gp.x, gp.y, 70), truth: truth(t).ground },
      }
    },
  }
}

export default preview
