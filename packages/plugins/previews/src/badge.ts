// A look's badge: one film-box mark every look gets, painted with the look itself. Swatches in
// scene-linear light (a paper white, a near black, seven hues, a grey ramp) go through post-chain's
// chainColor with the look's settings and LUT, so a warm look gives a warm box and a look with
// lifted blacks gives grey ink, with nothing picked by hand. On it, in the house's type: the film
// stock the look resembles, big, with LOOK beside it ("PORTRA 400 LOOK", decision 0026 point 5),
// or the look's own name when it resembles none. Never a maker's logo or a real box's lettering.

import type { Host } from '@shaderera/core'
import { type Lut, readCube, readHald } from './color/lut.ts'
import { chainColor, type Look } from './post/chain.ts'
import { FONT, type Preview } from './preview.ts'

type Rgb = readonly [number, number, number]

const hue = (h: number): Rgb =>
  [0, 2 / 3, 1 / 3].map((o) =>
    Math.min(1, Math.max(0, Math.abs(((((h + o) % 1) + 1) % 1) * 6 - 3) - 1)),
  ) as unknown as Rgb

/** The swatches, in scene-linear Rec.709. */
const PAPER: Rgb = [0.62, 0.62, 0.62]
const INK: Rgb = [0.004, 0.004, 0.004]
const HUES = Array.from({ length: 7 }, (_, i) =>
  hue(i / 7).map((v) => 0.04 + 0.3 * v),
) as unknown as Rgb[]
const GREYS = Array.from({ length: 8 }, (_, i): Rgb => {
  const v = 2 ** (i - 7) * 1.4
  return [v, v, v]
})

/** The LUT the look names, read as post-chain reads it. */
const readLut = async (host: Host, path: string): Promise<Lut> => {
  if (/\.cube$/i.test(path)) return readCube(new TextDecoder().decode(await host.io.read(path)))
  if (!host.io.image) throw new Error('this host has no io.image to decode a HaldCLUT')
  const { data, width, height } = await host.io.image(path)
  return readHald(data, width, height)
}

/** Opens the badge of `look` (its name `name`, the stock it resembles `stock`, or ''). */
export const openBadge = async (
  host: Host,
  look: Look,
  name: string,
  stock: string,
): Promise<Preview> => {
  const { width, height } = host.manifest
  const lut = look.lut ? await readLut(host, look.lut.path) : undefined
  const css = (c: Rgb) => {
    const [r, g, b] = chainColor(c, look, lut).map((v) => Math.round(v * 255))
    return `rgb(${r},${g},${b})`
  }
  const paper = css(PAPER)
  const ink = css(INK)
  const hues = HUES.map(css)
  const greys = GREYS.map(css)

  const canvas = host.io.canvas(width, height)
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D
  // The box's face, and where its parts sit on it.
  const box = { x: 190, y: 120, w: 700, h: 840 }
  const inner = { l: box.x + 48, r: box.x + box.w - 48 }
  const big = (stock || name).toUpperCase()

  const draw = () => {
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = paper
    ctx.beginPath()
    ctx.roundRect(box.x, box.y, box.w, box.h, 14)
    ctx.fill()
    // The lid's edge.
    ctx.fillStyle = ink
    ctx.globalAlpha = 0.35
    ctx.fillRect(box.x, box.y + 150, box.w, 3)
    ctx.globalAlpha = 1

    ctx.textBaseline = 'alphabetic'
    ctx.font = `22px "${FONT.mono}"`
    ctx.textAlign = 'left'
    ctx.fillText('SHADERERA', inner.l, box.y + 70)
    ctx.textAlign = 'right'
    ctx.fillText('LOOKS', inner.r, box.y + 70)

    // The stock (or the name), as big as fits the face, and LOOK small beneath it.
    ctx.textAlign = 'left'
    let size = 150
    ctx.font = `${size}px "${FONT.monoBold}"`
    const room = inner.r - inner.l
    const measured = ctx.measureText(big).width
    if (measured > room) {
      size = Math.floor((size * room) / measured)
      ctx.font = `${size}px "${FONT.monoBold}"`
    }
    ctx.fillText(big, inner.l, box.y + 320)
    if (stock) {
      ctx.font = `44px "${FONT.monoBold}"`
      ctx.fillText('LOOK', inner.l, box.y + 390)
    }

    // The look's colours: seven hues, then its grey ramp from shadow to highlight.
    const band = { y: box.y + 470, h: 150 }
    const stripe = box.w / hues.length
    hues.forEach((c, i) => {
      ctx.fillStyle = c
      ctx.fillRect(box.x + i * stripe, band.y, Math.ceil(stripe), band.h)
    })
    const step = box.w / greys.length
    greys.forEach((c, i) => {
      ctx.fillStyle = c
      ctx.fillRect(box.x + i * step, band.y + band.h, Math.ceil(step), 60)
    })

    ctx.fillStyle = ink
    ctx.font = `26px "${FONT.mono}"`
    ctx.textAlign = 'left'
    const note = stock ? 'A LOOK, NOT THE FILM' : 'A LOOK'
    // A long name goes on its own line above the note, so the two never overlap.
    const apart =
      ctx.measureText(name).width + ctx.measureText(note).width + 32 <= inner.r - inner.l
    ctx.fillText(name, inner.l, box.y + box.h - (apart ? 56 : 96))
    ctx.textAlign = 'right'
    ctx.fillText(note, inner.r, box.y + box.h - 56)
  }

  return {
    async render() {
      draw()
      return [{ color: canvas, alpha: 'opaque' }]
    },
    inspect: () => ({ id: 'badge', look: name, stock, paper, ink, hues, greys }),
  }
}
