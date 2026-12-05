// analysis-camera-motion: a plate shot handheld (a slow pan with shake, made in code from value
// noise), measured by the plugin's own tracker in open, written by the reference-tracks writer and
// read back by its reader, as a film reads it. Left, the plate as shot. Right, what a film can do
// with the data: the path smoothed with the plugin's `smooth`, and the plate moved by the
// difference, so the pan stays and the shake goes. Below, the measured camera x and y (white) and
// the smoothed ones (grey), with the playhead.

import type { Host } from '@shaderera/core'
import { smooth } from '../../previews/src/camera/smooth.ts'
import { createHouse, L, R, RED, type Word } from '../../previews/src/house.ts'
import { FONT, type OpenPreview } from '../../previews/src/preview.ts'
import { at, loadTracks, type Sample, track } from '../../previews/src/reference/tracks.ts'
import { cameraTracks, type Grey, measure } from '../../previews/tools/camera-motion-estimate.ts'
import { fileSource, tracksJson } from '../../previews/tools/reference-tracks.ts'

/** The world the camera looks at, in its pixels, and the plate it shot. */
const WORLD = { w: 2048, h: 1536 }
const PLATE = { w: 1280, h: 720 }
/** The plate is measured at 256 px, as the tool measures. */
const SHRINK = 5
/** The plate starts a second before the loop and ends a second after, so the smoothing has both sides. */
const LEAD = 1
const FPS = 30
const SIGMA = 0.3
const PANEL = { w: 480, h: 270, top: 214 }
const GRAPHS = { x: { top: 540, bottom: 620 }, y: { top: 660, bottom: 740 } }

/** A lattice value in 0..1. */
const cell = (i: number, j: number, o: number) => {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(o, 2246822519)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
/** Value noise over four octaves, 80 px down to 10 px. */
const noise = (x: number, y: number) => {
  let sum = 0
  for (let o = 0; o < 4; o++) {
    const f = 2 ** o / 80
    const u = x * f
    const v = y * f
    const i = Math.floor(u)
    const j = Math.floor(v)
    const s = (q: number) => q * q * (3 - 2 * q)
    const a = s(u - i)
    const b = s(v - j)
    const top = cell(i, j, o) + (cell(i + 1, j, o) - cell(i, j, o)) * a
    const bottom = cell(i, j + 1, o) + (cell(i + 1, j + 1, o) - cell(i, j + 1, o)) * a
    sum += (top + (bottom - top) * b) / 2 ** o
  }
  return sum / 1.875
}

/** The camera as it really moved, at film time t: periodic over the loop, so it loops. */
const truth = (t: number, loop: number) => {
  const w = (cycles: number, phase: number) => Math.sin((2 * Math.PI * cycles * t) / loop + phase)
  return {
    x: 1024 + 160 * w(1, 0) + 10 * w(7, 0.3) + 6 * w(13, 1.1) + 3 * w(29, 2.3),
    y: 768 + 50 * w(2, 1) + 8 * w(8, 0.9) + 5 * w(17, 0.2) + 3 * w(31, 1.7),
    rot: 0.015 * w(5, 0.4) + 0.01 * w(9, 2),
  }
}

const preview: OpenPreview = async (host, stateId) => {
  if (stateId !== 'default') throw new Error(`analysis-camera-motion has no state "${stateId}"`)
  const { width, height, duration } = host.manifest
  const canvas = host.io.canvas(width, height)
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D
  const house = createHouse(host, ctx)
  const mono = `"${FONT.mono}"`

  // The world, once: grey values for measuring and a canvas for drawing.
  const world = new Float32Array(WORLD.w * WORLD.h)
  const worldCanvas = host.io.canvas(WORLD.w, WORLD.h)
  const wctx = worldCanvas.getContext('2d') as OffscreenCanvasRenderingContext2D
  const image = wctx.createImageData(WORLD.w, WORLD.h)
  for (let y = 0; y < WORLD.h; y++)
    for (let x = 0; x < WORLD.w; x++) {
      const v = Math.round(30 + 200 * noise(x, y) ** 1.4)
      world[y * WORLD.w + x] = v
      image.data.set([v, v, v, 255], (y * WORLD.w + x) * 4)
    }
  wctx.putImageData(image, 0, 0)
  const sample = (x: number, y: number) => {
    const i = Math.max(0, Math.min(WORLD.w - 2, Math.floor(x)))
    const j = Math.max(0, Math.min(WORLD.h - 2, Math.floor(y)))
    const a = Math.min(1, Math.max(0, x - i))
    const b = Math.min(1, Math.max(0, y - j))
    const p = (u: number, v: number) => world[v * WORLD.w + u] as number
    const top = p(i, j) + (p(i + 1, j) - p(i, j)) * a
    const bottom = p(i, j + 1) + (p(i + 1, j + 1) - p(i, j + 1)) * a
    return top + (bottom - top) * b
  }

  // The plate's frames at 256 px, measured by the plugin's tracker, from LEAD s before the loop.
  const aw = PLATE.w / SHRINK
  const ah = PLATE.h / SHRINK
  const frames = Array.from({ length: Math.round((duration + 2 * LEAD) * FPS) + 1 }, (_, n) => {
    const s = n / FPS
    const c = truth(s - LEAD, duration)
    const cos = Math.cos(c.rot)
    const sin = Math.sin(c.rot)
    const d = new Float32Array(aw * ah)
    for (let y = 0; y < ah; y++)
      for (let x = 0; x < aw; x++) {
        const px = (x + 0.5) * SHRINK - PLATE.w / 2
        const py = (y + 0.5) * SHRINK - PLATE.h / 2
        d[y * aw + x] = sample(c.x + cos * px - sin * py, c.y + sin * px + cos * py)
      }
    return { t: s, grey: { w: aw, h: ah, d } as Grey }
  })
  const { times, measured } = await measure(frames)

  // Written and read back as a film reads it. The clip is a stand-in: its bytes give the hash.
  const clip = new TextEncoder().encode('handheld plate: value noise, a slow pan with shake')
  const json = tracksJson(
    cameraTracks(
      { width: PLATE.w, height: PLATE.h },
      times,
      measured,
      await fileSource('footage/plate.mp4', clip),
      { script: 'preview/index.ts' },
      {},
    ),
  )
  const files = new Map([
    ['footage/plate.mp4', clip],
    ['footage/plate.camera.tracks.json', new TextEncoder().encode(json)],
  ])
  const reader = {
    ...host,
    io: {
      ...host.io,
      read: async (path: string) => {
        const b = files.get(path)
        if (!b) throw new Error(`No file ${path}`)
        return b
      },
    },
  } as Host
  const motion = await loadTracks(reader, 'footage/plate.camera.tracks.json')
  const measuredOf = (channel: string) => track(motion, 'camera', channel)
  const steady = Object.fromEntries(
    ['x', 'y', 'rotate'].map((c) => [
      c,
      { ...measuredOf(c), samples: smooth(measuredOf(c).samples, SIGMA) },
    ]),
  )
  const read = (channel: string, s: number, smoothed: boolean) =>
    at(smoothed ? (steady[channel] as ReturnType<typeof track>) : measuredOf(channel), s, {
      between: 'linear',
      after: 'hold',
    }) ?? 0
  const sourceOf = (t: number) => t + LEAD

  /** The plate as the camera at `c` saw it, into a panel, moved by `shift` and turned by `turn`. */
  const plate = (
    left: number,
    c: { x: number; y: number; rot: number },
    shift = [0, 0],
    turn = 0,
    zoom = 1,
  ) => {
    const k = (PANEL.w / PLATE.w) * zoom
    ctx.save()
    ctx.beginPath()
    ctx.rect(left, PANEL.top, PANEL.w, PANEL.h)
    ctx.clip()
    ctx.fillStyle = '#000'
    ctx.fillRect(left, PANEL.top, PANEL.w, PANEL.h)
    ctx.translate(left + PANEL.w / 2, PANEL.top + PANEL.h / 2)
    ctx.scale(k, k)
    ctx.rotate(turn)
    ctx.translate(shift[0] as number, shift[1] as number)
    ctx.rotate(-c.rot)
    ctx.translate(-c.x, -c.y)
    ctx.drawImage(worldCanvas as unknown as CanvasImageSource, 0, 0)
    ctx.restore()
    ctx.strokeStyle = 'rgba(255,255,255,0.5)'
    ctx.lineWidth = 1
    ctx.strokeRect(left + 0.5, PANEL.top + 0.5, PANEL.w - 1, PANEL.h - 1)
    // The frame's centre.
    ctx.fillStyle = RED
    ctx.fillRect(left + PANEL.w / 2 - 8, PANEL.top + PANEL.h / 2 - 1, 16, 2)
    ctx.fillRect(left + PANEL.w / 2 - 1, PANEL.top + PANEL.h / 2 - 8, 2, 16)
  }

  /** A channel over the loop: measured white, smoothed grey, the playhead red. */
  const graph = (channel: 'x' | 'y', box: { top: number; bottom: number }, s: number) => {
    const pts = (smoothed: boolean): [number, number][] =>
      (smoothed ? (steady[channel] as { samples: Sample[] }).samples : measuredOf(channel).samples)
        .filter(([u, v]) => v !== null && u >= LEAD - 1e-9 && u <= LEAD + duration + 1e-9)
        .map(([u, v]) => [u, v as number])
    const all = pts(false)
    const lo = Math.min(...all.map((p) => p[1]))
    const hi = Math.max(...all.map((p) => p[1]))
    const tx = (u: number) => L + ((u - LEAD) / duration) * (R - L)
    const ty = (v: number) => box.bottom - ((v - lo) / (hi - lo || 1)) * (box.bottom - box.top)
    for (const [smoothed, colour, w] of [
      [true, 'rgba(255,255,255,0.4)', 4],
      [false, '#fff', 1.5],
    ] as const) {
      ctx.strokeStyle = colour
      ctx.lineWidth = w
      ctx.beginPath()
      for (const [i, [u, v]] of pts(smoothed).entries())
        if (i) ctx.lineTo(tx(u), ty(v))
        else ctx.moveTo(tx(u), ty(v))
      ctx.stroke()
    }
    ctx.fillStyle = RED
    ctx.fillRect(tx(s) - 1, box.top - 8, 2, box.bottom - box.top + 16)
    ctx.font = `13px ${mono}`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = '#8a8a8a'
    ctx.fillText(`CAMERA ${channel.toUpperCase()}  SOURCE-PX`, L, box.top - 14)
  }

  const top: Word[] = [{ from: 0, to: 99, text: 'CAMERA' }]
  const bottom: Word[] = [{ from: 0, to: 99, text: 'MEASURED' }]

  return {
    async render(t, o) {
      const s = sourceOf(t)
      const c = truth(t, duration)
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, width, height)
      house.index()

      // As shot; then steadied by the film's own code: the plate moved by measured minus smoothed.
      const mx = read('x', s, false)
      const my = read('y', s, false)
      const mr = read('rotate', s, false)
      const sx = read('x', s, true)
      const sy = read('y', s, true)
      const sr = read('rotate', s, true)
      plate(L, c)
      plate(R - PANEL.w, c, [mx - sx, my - sy], mr - sr, 1.1)
      ctx.font = `13px ${mono}`
      ctx.textAlign = 'left'
      ctx.fillStyle = '#8a8a8a'
      ctx.fillText('AS SHOT', L, PANEL.top - 14)
      ctx.fillText(`STEADIED  smooth(x.samples, ${SIGMA})`, R - PANEL.w, PANEL.top - 14)

      graph('x', GRAPHS.x, s)
      graph('y', GRAPHS.y, s)

      house.words(top, bottom, t, o.frame)
      house.note('measured once from the plate; the film takes the shake out')
      house.hud(
        t,
        o.frame,
        `X ${mx.toFixed(1)}   SHAKE ${(mx - sx).toFixed(1)} PX`,
        `${times.length} FRAMES   ${FPS} FPS   σ ${SIGMA} S`,
      )
      return [{ color: canvas }]
    },
    status(t) {
      const s = sourceOf(t)
      return `shake ${(read('x', s, false) - read('x', s, true)).toFixed(1)} px`
    },
    inspect(t) {
      const s = sourceOf(t)
      const c = truth(t, duration)
      return {
        id: 'camera-motion',
        source: s,
        measured: {
          x: read('x', s, false),
          y: read('y', s, false),
          rotate: read('rotate', s, false),
        },
        smoothed: { x: read('x', s, true), y: read('y', s, true), rotate: read('rotate', s, true) },
        truth: c,
        frames: times.length,
        confidence: read('confidence', s, false),
        trusted: measured.filter((m) => m.trusted).length,
      }
    },
  }
}

export default preview
