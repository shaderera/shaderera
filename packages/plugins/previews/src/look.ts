// A look's preview: the light card (light-card.ts), the same for every look, without the look for
// the first half of the loop and through it for the second, so looks compare on one card. The
// look is its settings file (looks/<name>.json, copied in with its LUT by scripts/render.ts),
// read with post-chain's readLook and applied with post-chain, as a film would. "Without" is the
// empty look: toSrgb alone, the light over white clipped.

import type { Host } from '@shaderera/core'
import { createHouse, placeOf, type Word } from './house.ts'
import { createLightCard } from './light-card.ts'
import { createChain, type Look, readLook } from './post/chain.ts'
import type { Preview } from './preview.ts'

const num = (v: number) => String(Math.round(v * 1000) / 1000)

/** The look's settings in a line, for the HUD. */
const hudOf = (look: Look) =>
  [
    look.input && `IN ${look.input.transfer.toUpperCase()}`,
    typeof look.whiteBalance === 'number' && `WB ${look.whiteBalance} K`,
    Array.isArray(look.whiteBalance) && `WB ${look.whiteBalance.map(num).join(',')}`,
    look.exposure !== undefined &&
      `${look.exposure >= 0 ? '+' : '−'}${num(Math.abs(look.exposure))} EV`,
    look.halation && `HALATION ${num(look.halation.amount)}`,
    look.bloom && `BLOOM ${num(look.bloom.amount)}`,
    look.tonemap && (look.tonemap === 'agx' ? 'AGX' : 'PBR NEUTRAL'),
    look.lut && `LUT ${num(look.lut.strength)}`,
    look.grain && `GRAIN ${num(look.grain.amount)}`,
  ]
    .filter(Boolean)
    .join('   ')

/** The look whose settings file is at `path` (params.look) in the project, checked. */
export const readLookFile = async (host: Host, path: string): Promise<Look> => {
  try {
    return readLook(JSON.parse(new TextDecoder().decode(await host.io.read(path))))
  } catch (e) {
    throw new Error(`The look ${placeOf(host).item} (${path}): ${(e as Error).message}`, {
      cause: e,
    })
  }
}

/**
 * Opens the preview of `look`. With `stock` (the film stock it resembles), the big word over the
 * look is that stock, and the corner word LOOK beside it reads "PORTRA 400 ... LOOK".
 */
export const openLook = async (host: Host, look: Look, stock: string): Promise<Preview> => {
  const { width, height, duration } = host.manifest
  const name = placeOf(host).item
  const chain = createChain(host, { width, height })
  await chain.load(look)
  const card = createLightCard(host)

  const canvas = host.io.canvas(width, height)
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D
  const house = createHouse(host, ctx)
  const half = duration / 2
  const segments = [
    { id: 'without', word: 'WITHOUT', note: 'the card, no look', look: {} as Look, hud: 'TOSRGB' },
    {
      id: 'with',
      word: (stock || name).toUpperCase(),
      note: stock ? `${name}, the same card through the look` : 'the same card, the look',
      look,
      hud: hudOf(look),
    },
  ]
  const words: Word[] = segments.map((s, i) => ({
    from: i * half,
    to: (i + 1) * half,
    text: s.word,
  }))
  const notes: Word[] = segments.map((s, i) => ({ ...(words[i] as Word), text: s.note }))
  const corner: Word[] = [{ from: 0, to: duration, text: 'LOOK' }]
  const segmentAt = (t: number) => segments[t < half ? 0 : 1] as (typeof segments)[number]

  return {
    async render(t, o) {
      const segment = segmentAt(t)
      const out = await chain.apply(card.draw(t), segment.look, { frame: o.frame })
      ctx.clearRect(0, 0, width, height)
      house.words(words, corner, t, o.frame)
      house.notes(notes, t, o.frame)
      house.hud(t, o.frame, segment.hud, 'LAMPS 2 TO 40 × WHITE')
      return [
        { color: out, alpha: 'opaque' },
        { color: canvas, name: 'house' },
      ]
    },
    status: (t) => segmentAt(t).id,
    inspect: (t) => ({ id: 'look', look: name, shown: segmentAt(t).id }),
  }
}
