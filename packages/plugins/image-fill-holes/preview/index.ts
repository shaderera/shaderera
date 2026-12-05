// image-fill-holes: a plate made in code (a sky going down to a haze, two ranges of hills, a little
// grain) with a dark post walking across it and back. Above, the plate as shot with the mask's
// outline in red; below, the plugin's fill of the mask: the post gone, the hole filled smooth from
// the pixels around it. The grain does not come back inside the hole, as the plugin says: grain or
// texture over a fill is the film's. The plate is drawn into a canvas the frame's size, transparent
// around it, so nothing outside the plate gives the fill colour.

import { createHouse, L, R, RED, type Word } from '../../previews/src/house.ts'
import { createFillHoles } from '../../previews/src/image/fill-holes.ts'
import { FONT, type OpenPreview } from '../../previews/src/preview.ts'

const PANEL = { w: R - L, h: 260 }
const TOP = 180
const BOTTOM = 490
const POST = { w: 54, h: 196 }
/** The mask is the post with this much margin. */
const MARGIN = 8

/** A deterministic 0–1 hash of a pixel. */
const grain = (x: number, y: number) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

const preview: OpenPreview = async (host, stateId) => {
  if (stateId !== 'default') throw new Error(`image-fill-holes has no state "${stateId}"`)
  if (!host.gpu) throw new Error('The image-fill-holes preview needs WebGPU (host.gpu)')
  const { width, height, duration } = host.manifest
  const canvas = host.io.canvas(width, height)
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D
  const house = createHouse(host, ctx)
  const mono = `"${FONT.mono}"`

  // The clean plate, once, at the panel's size.
  const clean = host.io.canvas(PANEL.w, PANEL.h)
  const cctx = clean.getContext('2d') as OffscreenCanvasRenderingContext2D
  const sky = cctx.createLinearGradient(0, 0, 0, PANEL.h)
  sky.addColorStop(0, 'rgb(38,62,104)')
  sky.addColorStop(0.55, 'rgb(196,170,150)')
  sky.addColorStop(1, 'rgb(230,200,170)')
  cctx.fillStyle = sky
  cctx.fillRect(0, 0, PANEL.w, PANEL.h)
  const hills = (base: number, amp: number, k: number, colour: string) => {
    cctx.fillStyle = colour
    cctx.beginPath()
    cctx.moveTo(0, PANEL.h)
    for (let x = 0; x <= PANEL.w; x += 4)
      cctx.lineTo(x, base - amp * (0.6 * Math.sin(x * k) + 0.4 * Math.sin(x * k * 2.7 + 1.3)))
    cctx.lineTo(PANEL.w, PANEL.h)
    cctx.fill()
  }
  hills(170, 26, 0.006, 'rgb(112,96,110)')
  hills(215, 18, 0.011, 'rgb(58,52,64)')
  const img = cctx.getImageData(0, 0, PANEL.w, PANEL.h)
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (grain((i / 4) % PANEL.w, Math.floor(i / 4 / PANEL.w)) - 0.5) * 14
    for (let c = 0; c < 3; c++)
      img.data[i + c] = Math.max(0, Math.min(255, (img.data[i + c] ?? 0) + n))
  }
  cctx.putImageData(img, 0, 0)

  /** The post's box in the panel at t: across and back once a loop. */
  const postAt = (t: number) => {
    const x =
      PANEL.w / 2 + (PANEL.w / 2 - 120) * Math.sin((2 * Math.PI * t) / duration) - POST.w / 2
    return { x, y: PANEL.h - POST.h - 20, w: POST.w, h: POST.h }
  }
  const drawPost = (g: OffscreenCanvasRenderingContext2D, ox: number, oy: number, t: number) => {
    const p = postAt(t)
    g.fillStyle = 'rgb(24,20,22)'
    g.beginPath()
    g.roundRect(ox + p.x, oy + p.y, p.w, p.h, 10)
    g.fill()
    g.fillStyle = 'rgb(210,70,40)'
    g.fillRect(ox + p.x, oy + p.y + 40, p.w, 16)
  }

  const fill = createFillHoles(host, { width, height })
  const plate = host.io.canvas(width, height)
  const pctx = plate.getContext('2d') as OffscreenCanvasRenderingContext2D
  const mask = host.io.canvas(width, height)
  const mctx = mask.getContext('2d') as OffscreenCanvasRenderingContext2D

  const top: Word[] = [{ from: 0, to: 99, text: 'FILL' }]
  const bottom: Word[] = [{ from: 0, to: 99, text: 'FROM EDGES' }]

  return {
    async render(t, o) {
      const p = postAt(t)
      // The plate below, alone in a transparent frame; the mask over the post.
      pctx.clearRect(0, 0, width, height)
      pctx.drawImage(clean as unknown as CanvasImageSource, L, BOTTOM)
      drawPost(pctx, L, BOTTOM, t)
      mctx.clearRect(0, 0, width, height)
      mctx.fillStyle = '#fff'
      mctx.beginPath()
      mctx.roundRect(
        L + p.x - MARGIN,
        BOTTOM + p.y - MARGIN,
        p.w + 2 * MARGIN,
        p.h + 2 * MARGIN,
        16,
      )
      mctx.fill()
      const filled = fill.apply(plate, { mask, channel: 'alpha' })

      ctx.clearRect(0, 0, width, height)
      // Black all over but where the filled plate shows through.
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, width, height)
      ctx.clearRect(L, BOTTOM, PANEL.w, PANEL.h)
      house.index()
      // The plate as shot, with the mask's outline.
      ctx.drawImage(clean as unknown as CanvasImageSource, L, TOP)
      drawPost(ctx, L, TOP, t)
      ctx.strokeStyle = RED
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.roundRect(L + p.x - MARGIN, TOP + p.y - MARGIN, p.w + 2 * MARGIN, p.h + 2 * MARGIN, 16)
      ctx.stroke()
      ctx.font = `13px ${mono}`
      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
      ctx.fillStyle = '#8a8a8a'
      ctx.fillText('AS SHOT   MASK IN RED', L, TOP - 14)
      ctx.fillText("fill.apply(plate, { mask, channel: 'alpha' })", L, BOTTOM - 14)

      house.words(top, bottom, t, o.frame)
      house.note('smooth colour from around the hole, not texture: the grain is the film’s')
      house.hud(
        t,
        o.frame,
        `MASK ${p.w + 2 * MARGIN} × ${p.h + 2 * MARGIN} PX`,
        'PUSH-PULL   ONE GPU JOB',
      )
      return [
        { color: filled, alpha: 'straight' },
        { color: canvas, name: 'house' },
      ]
    },
    status(t) {
      return `post at ${Math.round(postAt(t).x)} px`
    },
    inspect(t) {
      return {
        id: 'fill-holes',
        post: postAt(t),
        margin: MARGIN,
        panel: { x: L, y: BOTTOM, ...PANEL },
      }
    },
  }
}

export default preview
