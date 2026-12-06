// An analyser that needs only Node: regions from points, by SlimSAM-77 (a slimmed Segment
// Anything, Apache-2.0) through transformers.js on the CPU. Each label=points makes one region;
// the same label again makes another (eye=… eye=…). Writes regions/<image>/ as the other analysers
// do. Run from the project root; the image must be inside the project.
//
//   node tools/regions-points.ts assets/portrait.png subject=640,420+700,180 hair=650,90-640,300
//   node tools/regions-points.ts assets/portrait.png eye=410,300 eye=530,302 --out regions/face
//
// Points are image pixels, origin top-left, as io.image reads the file (EXIF orientation is not
// applied). `+x,y` is a point on the region (the first point's + may be left out), `-x,y` a point
// that is not.
//
// Needs `npm i @huggingface/transformers@4.3.2` in the project (not installed with the plugin:
// only this analyser uses it). The weights (about 40 MB) are fetched once into ~/.shaderera/models,
// pinned to one revision, and refused if their sha256 differs.
//
// The approach (SlimSAM as ONNX, pinned weights, one image embedding then one decode per region) is
// RSMPS's AI Mask's (github.com/GustafMos/rsmps, MIT); no code is copied from it.

import { encode } from 'fast-png'
import { imageSize, type Masked, regionsFromMasks, type Written } from './regions-from-masks.ts'

/** The model, pinned to one revision and precision so every run reads the same weights. */
export const MODEL = {
  id: 'Xenova/slimsam-77-uniform',
  revision: '5850ab45f587c112167512ffef949107115e26a0',
  dtype: 'fp32',
  from: 'nielsr/slimsam-77-uniform',
  licence: 'Apache-2.0',
  /** Each weight file as it lies in the cache, and its sha256. */
  weights: {
    'onnx/vision_encoder.onnx': '9f8433273a6750b587779baa0cf5508111001bf7e7acfcf585d370139fd366d0',
    'onnx/prompt_encoder_mask_decoder.onnx':
      'f4514391764fbd56e08e119060d874ecd7d52994bfb1968af159e12d4943b5bb',
  } as Record<string, string>,
}
const TRANSFORMERS = '@huggingface/transformers'

/** One point of a prompt: on the region (1) or not (0), in image pixels. */
export type Point = { x: number; y: number; on: 0 | 1 }
/** Which of SAM's three answers, by area; unset, the one it rates best. */
export type Size = 'small' | 'medium' | 'large'
export type Prompt = { label: string; size?: Size; points: Point[] }

/** A soft mask (0–255, whole image) and the model's own rating of it. */
export type Candidate = { mask: Uint8Array; score: number }

/** What segments an image: one embedding, then SAM's three candidate masks per prompt. */
export type Segmenter = {
  /** The image decoded as stored; `pixels` (rgb, row by row) draws check.png when given. */
  open(path: string): Promise<{ width: number; height: number; pixels?: Uint8Array }>
  /** Scores may stray a little past 0..1 (the model's own rating); they are clamped. */
  mask(points: readonly Point[]): Promise<Candidate[]>
  tool: Record<string, unknown>
}

const SIZES: readonly Size[] = ['small', 'medium', 'large']

/** `label[@size]=x,y+x,y-x,y` as a prompt, every point inside a width × height image. */
export const parsePrompt = (arg: string, width: number, height: number): Prompt => {
  const eq = arg.indexOf('=')
  if (eq < 1) throw new Error(`"${arg}" is not label=x,y`)
  const [label = '', size, ...rest] = arg.slice(0, eq).split('@')
  if (!label || rest.length > 0 || (size !== undefined && !SIZES.includes(size as Size)))
    throw new Error(
      `"${arg}": a size is @small, @medium or @large, as ${label || 'cat'}@small=120,80`,
    )
  const text = arg.slice(eq + 1)
  const points: Point[] = []
  const one = /([+-]?)(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)/y
  while (one.lastIndex < text.length) {
    const at = one.lastIndex
    const m = one.exec(text)
    if (!m || (at > 0 && m[1] === ''))
      throw new Error(
        `"${arg}": points are x,y joined by + (on the region) or - (not on it), as ${label}=120,80+140,95-60,40`,
      )
    const x = Number(m[2])
    const y = Number(m[3])
    if (x >= width || y >= height)
      throw new Error(`"${arg}": ${x},${y} is outside the ${width}×${height} image`)
    points.push({ x, y, on: m[1] === '-' ? 0 : 1 })
  }
  if (!points.some((p) => p.on === 1))
    throw new Error(`"${arg}" has no point on the region: give at least one x,y or +x,y`)
  return size ? { label, size: size as Size, points } : { label, points }
}

/** Pixels over half coverage. */
const area = (mask: Uint8Array) => mask.reduce((n, a) => n + (a > 127 ? 1 : 0), 0)

/** The candidate a prompt asks for: by its size among the three, or the best rated. */
export const choose = (candidates: readonly Candidate[], size?: Size): Candidate => {
  if (candidates.length === 0) throw new Error('The model gave no mask')
  if (!size) return candidates.reduce((best, c) => (c.score > best.score ? c : best))
  const bySize = [...candidates].sort((a, b) => area(a.mask) - area(b.mask))
  const at = Math.round((SIZES.indexOf(size) * (bySize.length - 1)) / 2)
  return bySize[at] as Candidate
}

/** Distinct tints for check.png, one per region in order. */
const TINTS = [
  [255, 64, 64],
  [64, 200, 255],
  [255, 210, 40],
  [120, 255, 90],
  [230, 90, 255],
  [255, 140, 40],
]

/**
 * check.png: the image darkened, with each region's mask tinted over it in its own colour, so a
 * person or an agent sees what each label caught before building on it.
 */
export const checkPicture = (
  pixels: Uint8Array,
  width: number,
  height: number,
  masks: readonly Masked[],
) => {
  const out = new Uint8Array(width * height * 3)
  for (let i = 0; i < width * height; i++)
    for (let c = 0; c < 3; c++) out[i * 3 + c] = (pixels[i * 3 + c] as number) * 0.45
  masks.forEach((m, k) => {
    const tint = TINTS[k % TINTS.length] as number[]
    for (let i = 0; i < width * height; i++) {
      const a = ((m.mask[i] as number) / 255) * 0.6
      if (a === 0) continue
      for (let c = 0; c < 3; c++)
        out[i * 3 + c] = Math.round((out[i * 3 + c] as number) * (1 - a) + (tint[c] as number) * a)
    }
  })
  return encode({ width, height, data: out, channels: 3 })
}

/**
 * The regions artifact for `image` from prompts: the image is embedded once, each prompt decoded
 * to SAM's three masks and one chosen, and the masks become regions as painted masks do, with
 * the model's score. Adds check.png when the segmenter gives the image's pixels.
 */
export const regionsFromPoints = async (
  image: { path: string; bytes: Uint8Array },
  args: readonly string[],
  segmenter: Segmenter,
): Promise<Written> => {
  if (args.length === 0) throw new Error('No points: give at least one label=x,y')
  const { width, height } = imageSize(image.bytes, image.path)
  const prompts = args.map((a) => parsePrompt(a, width, height))
  const read = await segmenter.open(image.path)
  if (read.width !== width || read.height !== height)
    throw new Error(
      `${image.path} decoded as ${read.width}×${read.height}, but its header says ${width}×${height}`,
    )
  const masks: Masked[] = []
  for (const p of prompts) {
    const { mask, score } = choose(await segmenter.mask(p.points), p.size)
    if (area(mask) === 0)
      throw new Error(`The points of ${p.label} found nothing: move them onto the thing`)
    const clamped = Math.round(Math.min(1, Math.max(0, score)) * 1000) / 1000
    masks.push({ label: p.label, mask, width, height, score: clamped })
  }
  const written = await regionsFromMasks(image, masks, segmenter.tool, { points: [...args] })
  if (read.pixels)
    written.files.push({
      name: 'check.png',
      bytes: checkPicture(read.pixels, width, height, masks),
    })
  return written
}

/** The few parts of transformers.js this tool calls. */
type Tensor = { data: Float32Array | Uint8Array; dims: number[] }
type Loader<T> = { from_pretrained(id: string, o: Record<string, unknown>): Promise<T> }
type SamInputs = Record<string, unknown> & {
  original_sizes: [number, number][]
  reshaped_input_sizes: [number, number][]
  input_points: unknown
  input_labels: unknown
}
type Transformers = {
  env: { cacheDir: string; version: string }
  RawImage: {
    read(path: string): Promise<{
      width: number
      height: number
      channels: number
      data: Uint8Array
      rgb(): { data: Uint8Array }
    }>
  }
  AutoProcessor: Loader<
    ((image: unknown, o: Record<string, unknown>) => Promise<SamInputs>) & {
      post_process_masks(
        masks: Tensor,
        original: [number, number][],
        reshaped: [number, number][],
        o: { binarize: boolean },
      ): Promise<Tensor[]>
    }
  >
  SamModel: Loader<
    ((inputs: Record<string, unknown>) => Promise<{ pred_masks: Tensor; iou_scores: Tensor }>) & {
      get_image_embeddings(inputs: SamInputs): Promise<Record<string, unknown>>
    }
  >
}

/** SlimSAM-77 on the CPU, from ~/.shaderera/models, its weights checked against their sha256. */
export const slimSam = async (): Promise<Segmenter> => {
  const { homedir } = await import('node:os')
  const { join } = await import('node:path')
  const { createReadStream, existsSync } = await import('node:fs')
  const { createHash } = await import('node:crypto')
  let t: Transformers
  try {
    t = (await import(TRANSFORMERS)) as Transformers
  } catch {
    throw new Error(
      `This analyser needs transformers.js in the project: npm i ${TRANSFORMERS}@4.3.2`,
    )
  }
  t.env.cacheDir = join(homedir(), '.shaderera', 'models')
  const pinned = { revision: MODEL.revision }
  const model = await t.SamModel.from_pretrained(MODEL.id, { ...pinned, dtype: MODEL.dtype })
  const processor = await t.AutoProcessor.from_pretrained(MODEL.id, pinned)
  for (const [file, want] of Object.entries(MODEL.weights)) {
    const path = join(t.env.cacheDir, MODEL.id, MODEL.revision, file)
    if (!existsSync(path)) throw new Error(`The weights are not at ${path} to check`)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
    const got = hash.digest('hex')
    if (got !== want)
      throw new Error(`${path} has sha256 ${got}, not ${want}: delete it and run again`)
  }
  let image: unknown
  let inputs: SamInputs | undefined
  let embeddings: Record<string, unknown> | undefined
  return {
    tool: {
      script: 'tools/regions-points.ts',
      model: MODEL.id,
      revision: MODEL.revision,
      dtype: MODEL.dtype,
      from: MODEL.from,
      licence: MODEL.licence,
      weights: MODEL.weights,
      transformers: t.env.version,
    },
    async open(path) {
      const raw = await t.RawImage.read(path)
      image = raw
      inputs = await processor(raw, { input_points: [[[0, 0]]], input_labels: [[1]] })
      embeddings = await model.get_image_embeddings(inputs)
      return { width: raw.width, height: raw.height, pixels: raw.rgb().data }
    },
    async mask(points) {
      if (!inputs || !embeddings) throw new Error('open() an image first')
      const prompt = await processor(image, {
        input_points: [points.map((p) => [p.x, p.y])],
        input_labels: [points.map((p) => p.on)],
      })
      const out = await model({
        ...embeddings,
        input_points: prompt.input_points,
        input_labels: prompt.input_labels,
      })
      const [logits] = await processor.post_process_masks(
        out.pred_masks,
        inputs.original_sizes,
        inputs.reshaped_input_sizes,
        { binarize: false },
      )
      // SAM answers with three masks of different sizes, each rated.
      const scores = Array.from(out.iou_scores.data as Float32Array)
      const [, n, h, w] = (logits as Tensor).dims as [number, number, number, number]
      return Array.from({ length: n }, (_, k) => {
        const plane = (logits as Tensor).data.subarray(k * w * h, (k + 1) * w * h)
        const mask = new Uint8Array(w * h)
        for (let i = 0; i < mask.length; i++)
          mask[i] = Math.round(255 / (1 + Math.exp(-(plane[i] as number))))
        return { mask, score: scores[k] as number }
      })
    },
  }
}

if (import.meta.main) {
  const { runAnalyser } = await import('./regions-from-masks.ts')
  await runAnalyser(
    process.argv.slice(2),
    'Usage: node tools/regions-points.ts <image> <label>[@small|@medium|@large]=x,y[+x,y|-x,y]... [--out regions/<name>]',
    async (image, pairs) => regionsFromPoints(image, pairs, await slimSam()),
  )
}
