// The camera's motion through a shot, measured once from a video file and written as reference
// tracks (analysis-reference-tracks): element `camera`, its pose at every frame in the first frame's
// pixels. What the film does with it (steady the shot, put a shake back, pin a graphic to the
// scene, drift a CG camera with the plate) is the film's code. Run from the project root, with the
// video inside the project. Needs ffmpeg and ffprobe on PATH.
//
//   node tools/camera-motion.ts footage/walk.mp4                       # footage/walk.camera.tracks.json
//   node tools/camera-motion.ts footage/walk.mp4 --out analysis/walk.tracks.json
//
// Each frame is shrunk to 256 px on its long side, in grey, as ffmpeg decodes it (rotation
// metadata applied, as io.video applies it), at the presentation time of its packet.

import { execFileSync, spawn } from 'node:child_process'
import { ANALYSIS_SIDE, cameraTracks, KEEP, measure, UNCERTAIN } from './camera-motion-estimate.ts'
import { fileSource, tracksJson } from './reference-tracks.ts'

/** The size the frames are measured at: `side` px on the long side, never enlarged. */
export const analysisSize = (width: number, height: number, side = ANALYSIS_SIDE) => {
  const s = Math.min(1, side / Math.max(width, height))
  return { w: Math.max(1, Math.round(width * s)), h: Math.max(1, Math.round(height * s)) }
}

/** A video's first stream: its displayed size (rotation applied) and its frames' presentation times. */
export const probe = (file: string) => {
  const run = (args: string[]) => {
    try {
      return execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', ...args, file], {
        encoding: 'utf8',
        maxBuffer: 1 << 28,
      })
    } catch (e) {
      throw new Error(`ffprobe cannot read ${file}: ${(e as Error).message}`)
    }
  }
  const [w, h, rotation] = run([
    '-show_entries',
    'stream=width,height:stream_side_data=rotation',
    '-of',
    'default=nw=1:nk=1',
  ])
    .trim()
    .split(/\s+/)
    .map(Number)
  if (!w || !h) throw new Error(`${file} has no video stream`)
  const turned = Math.abs(Math.round(rotation ?? 0)) % 180 === 90
  const times: number[] = []
  for (const line of run(['-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0']).split(
    '\n',
  )) {
    const [pts, flags] = line.trim().split(',')
    if (!pts || flags?.includes('D')) continue
    const t = Number(pts)
    if (pts === 'N/A' || !Number.isFinite(t))
      throw new Error(`${file} has a frame without a presentation time: remux it once`)
    times.push(t)
  }
  times.sort((a, b) => a - b)
  return { width: turned ? h : w, height: turned ? w : h, times }
}

/** The video's frames in order, grey at `w` × `h`, decoded by ffmpeg as io.video decodes them. */
export async function* greyFrames(file: string, w: number, h: number, times: readonly number[]) {
  const proc = spawn(
    'ffmpeg',
    [
      ...['-v', 'error', '-i', file, '-map', '0:v:0'],
      ...['-vf', `scale=${w}:${h}:flags=area,format=gray`],
      ...['-fps_mode', 'passthrough', '-f', 'rawvideo', '-'],
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let errors = ''
  proc.stderr.on('data', (d) => {
    errors += d
  })
  const exited = new Promise<number | null>((ok) => proc.on('close', ok))
  const size = w * h
  let pending = Buffer.alloc(0)
  let n = 0
  for await (const chunk of proc.stdout) {
    pending = Buffer.concat([pending, chunk as Buffer])
    while (pending.length >= size) {
      const d = Float32Array.from(pending.subarray(0, size))
      pending = pending.subarray(size)
      if (n >= times.length)
        throw new Error(`ffmpeg decoded more frames of ${file} than its ${times.length} packets`)
      yield { t: times[n] as number, grey: { w, h, d } }
      n++
    }
  }
  const code = await exited
  if (code !== 0) throw new Error(`ffmpeg cannot decode ${file}: ${errors.trim()}`)
  if (n !== times.length)
    throw new Error(`ffmpeg decoded ${n} frames of ${file}, but it has ${times.length} packets`)
}

if (import.meta.main) {
  const { readFileSync, writeFileSync, mkdirSync } = await import('node:fs')
  const { dirname, extname, isAbsolute, join, relative, resolve } = await import('node:path')
  const fail = (message: string): never => {
    console.error(message)
    process.exit(2)
  }
  const args = process.argv.slice(2)
  const at = args.indexOf('--out')
  const outArg = at >= 0 ? args.splice(at, 2)[1] : undefined
  const [video] = args
  if (!video || args.length !== 1)
    fail('Usage: node tools/camera-motion.ts <video> [--out <file>.tracks.json]')
  const path = relative(process.cwd(), resolve(video as string)).replaceAll('\\', '/')
  if (path === '' || path.startsWith('../') || path === '..' || isAbsolute(path))
    fail(`${video} is outside this project: run from the project root, with the video inside it`)
  try {
    const started = performance.now()
    const info = probe(path)
    const { w, h } = analysisSize(info.width, info.height)
    const { times, measured, held } = await measure(greyFrames(path, w, h, info.times))
    const ffmpeg = execFileSync('ffmpeg', ['-version'], { encoding: 'utf8' }).split('\n')[0]
    const doc = cameraTracks(
      info,
      times,
      measured,
      await fileSource(path, readFileSync(path)),
      { script: 'tools/camera-motion.ts', ffmpeg: ffmpeg?.trim() ?? 'ffmpeg' },
      { side: ANALYSIS_SIDE, uncertain: UNCERTAIN, keep: KEEP },
    )
    const out =
      outArg ??
      join(
        dirname(path),
        `${path.slice(0, -extname(path).length).split('/').pop()}.camera.tracks.json`,
      )
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, tracksJson(doc))
    const shaky = doc.limits.length
    console.log(
      `${out.replaceAll('\\', '/')}: ${times.length} frames (${held} held), ${shaky ? `${shaky} spans with no motion found` : 'every step found'}, ${Math.round((performance.now() - started) / 100) / 10} s`,
    )
  } catch (e) {
    fail((e as Error).message)
  }
}
