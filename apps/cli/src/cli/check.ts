import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { DeterminismReport, Manifest } from '@shaderera/core'
import { checkDeterminism, diffPixels, frameAt } from '@shaderera/core'
import { describeDiff, type LightLevels, type SeekStats, sampleTimes } from '@shaderera/core/host'
import { mostLight } from '../deliver/chunks.ts'
import type { Child, ClockReads } from '../node/child.ts'
import { outside } from '../node/inside.ts'
import { findProject } from '../node/project.ts'
import { deepFootage, keyGaps } from '../node/services.ts'
import { open, parseRendering } from './args.ts'
import { clockWarning } from './clock.ts'
import { EXIT, type Finding } from './findings.ts'
import { footageFix } from './frame-time.ts'
import { linkedWarning } from './linked.ts'
import { words16 } from './matte64.ts'
import { direct, eachVariant, type Output } from './variants.ts'

export type CheckResult = DeterminismReport & {
  times: number[]
  what: 'inspect + pixels' | 'pixels'
  msPerFrame: number
  /** In 8-bit RGBA bytes; in 10-bit codes for an hdr10 render's P010. */
  previewVsFinal: { mean: number; max: number; at: number[] }
  /**
   * An hdr10 render (decision 0023): the most light the checked frames reached, each under the
   * mastering display's peak (a frame above it fails the check, naming the frame and the cd/m²).
   */
  light?: LightLevels
  /** A sequential source: how its frames were reached (replays from 0, checkpoint restores). */
  seeks: SeekStats | null
  /** Wall-clock reads inside render (counted, never blocked). */
  clock: ClockReads
}

/** What usually makes a film differ at one t, and the fix (docs/determinism.md). */
export const CAUSES =
  'Usually Math.random, Date.now or state carried between frames: use host.seed and derive everything from t. See docs/determinism.md.'

/** One line on how a sequential source seeks, or none for a source that renders any t. */
export const describeSeeks = (
  s: SeekStats | null,
  sequential: Manifest['sequential'] = true,
): string | null => {
  if (s === null) return null
  const from = sequential === true ? 'frame 0' : `${sequential} frames back`
  return s.checkpoint
    ? `  sequential: stepped in order, seeks back restore checkpoints (${s.restored} restored, ${s.kept} kept, ${s.opened - 1} replays from ${from}, ${s.rendered} frames rendered)`
    : `  sequential, no checkpoint: every seek back replays from ${from} (${s.opened - 1} replays, ${s.rendered} frames rendered)`
}

/** The mean and largest difference of two P010 frames, in 10-bit codes. */
export const diffP010 = (a: Uint8Array, b: Uint8Array) => {
  const x = words16(a)
  const y = words16(b)
  if (x.length !== y.length)
    throw new Error(`Cannot compare ${a.length} bytes of P010 with ${b.length}.`)
  let sum = 0
  let max = 0
  for (let i = 0; i < x.length; i++) {
    const d = Math.abs(((x[i] as number) >> 6) - ((y[i] as number) >> 6))
    sum += d
    if (d > max) max = d
  }
  return { mean: x.length ? sum / x.length : 0, max }
}

/**
 * Renders sampled t twice in two orders and compares, plus preview against final at 3 t. A host
 * that renders hdr10 is checked on its P010 bytes (decision 0023), and every frame's light on the
 * way: past the mastering display's peak, or a layer that declares light it cannot carry, fails.
 */
export const checkChild = async (
  child: Child,
  manifest: Manifest,
  o: { samples?: number; seed?: number } = {},
): Promise<CheckResult> => {
  const seed = o.seed ?? 1
  const count = o.samples ?? 50
  // Fewer than two timestamps compare nothing in two orders: a check that cannot fail.
  if (!(Number.isInteger(count) && count >= 2))
    throw new Error(`--samples is a whole number of timestamps, 2 or more, not ${count}.`)
  if (!Number.isFinite(seed)) throw new Error(`--seed is a number, not ${o.seed}.`)
  const times = sampleTimes(manifest.fps, manifest.duration, count, seed)
  const hdr = child.has.p010 === true
  const light: LightLevels[] = []
  const render = async (t: number, intent: 'preview' | 'final') => {
    const r = await child.render(t, intent, hdr ? 'p010' : undefined)
    if (r.light) light.push(r.light)
    return r.pixels
  }
  const start = performance.now()
  const report = await checkDeterminism({
    times,
    seed,
    ...(hdr ? { values: 'u16' as const } : {}),
    render: (t) => render(t, 'final'),
    inspect: child.has.inspect ? (t) => child.inspect(t) : undefined,
  })
  const msPerFrame = (performance.now() - start) / (2 * times.length)
  const at = [...new Set([0, Math.floor(times.length / 2), times.length - 1])].map(
    (i) => times[i] as number,
  )
  let mean = 0
  let max = 0
  for (const t of at) {
    const [a, b] = [await render(t, 'preview'), await render(t, 'final')]
    const d = hdr ? diffP010(a, b) : diffPixels(a, b)
    mean = Math.max(mean, d.mean)
    max = Math.max(max, d.max)
  }
  const what = child.has.inspect ? 'inspect + pixels' : 'pixels'
  const seeks = await child.seeks()
  const clock = await child.clock()
  return {
    ...report,
    times,
    what,
    msPerFrame,
    previewVsFinal: { mean, max, at },
    seeks,
    clock,
    ...(hdr ? { light: mostLight(light) } : {}),
  }
}

/** Whether `file` is one of the project's own, not outside `root` nor an installed package's. */
const ours = (root: string, file: string) =>
  !outside(root, file) && !relative(root, file).split(sep).includes('node_modules')

/**
 * A note for each of the project's clips whose keyframes are more than 2 s apart (#450): every seek
 * in it decodes that much first. `gaps` are the files whose packets a decoder read to seek.
 */
export const keyframeNotes = (root: string, gaps: ReadonlyMap<string, number> = keyGaps) =>
  [...gaps].flatMap(([file, gap]) => {
    if (gap <= 2 || !ours(root, file)) return []
    const s = gap.toFixed(1)
    return [
      `${relative(root, file).split(sep).join('/')}: keyframes up to ${s} s apart, so every seek in it (check, still, the studio scrub, a chunk start) decodes up to ${s} s of frames first. Trim it with a short GOP (-g <fps>, docs/guides/footage.md).`,
    ]
  })

/**
 * A warning for each of the project's clips of more than 8 bits (#575) whose space a film did not
 * declare, and for each it read only at 8 bits. `deep` is what the hosts opened and read.
 */
export const footageNotes = (root: string, deep: typeof deepFootage = deepFootage) =>
  [...deep].flatMap(([file, f]) => {
    if (!ours(root, file)) return []
    const path = relative(root, file).split(sep).join('/')
    const notes: { code: string; message: string }[] = []
    if (!f.declared)
      notes.push({
        code: 'footage-space',
        message: `${path}: ${f.bits}-bit footage with no colour space declared, so a grade takes its codes for Rec.709 video. Say what it is where the film opens it, from the camera's settings or the file's tags: io.video(path, { transfer, gamut }).`,
      })
    if (f.at8 && !f.at10)
      notes.push({
        code: 'footage-bits',
        message: `${path}: ${f.bits}-bit footage read only at 8 bits, so a grade that lifts or stretches it bands. Ask for its 10-bit planes: videoTexture(device, clip, { bits: 10 }) or clip.frame(i, { format: 'yuv420p10' }).`,
      })
    return notes
  })

/**
 * The project's type errors: its own `tsc` on its own tsconfig.json, with no emit, each a `type`
 * finding with its file and line. The compiler runs as a command, not through its JS API, which
 * TypeScript 7 no longer has. Undefined when the project has no `typescript` it can import or no
 * tsconfig.json: nothing was checked.
 */
export const typeErrors = (root: string): { version: string; errors: Finding[] } | undefined => {
  const config = join(root, 'tsconfig.json')
  if (!existsSync(config)) return undefined
  let pkg: string
  try {
    pkg = createRequire(join(root, 'package.json')).resolve('typescript/package.json')
  } catch {
    return undefined
  }
  const { version, bin } = JSON.parse(readFileSync(pkg, 'utf8')) as {
    version: string
    bin: { tsc: string }
  }
  const tsc = spawnSync(
    process.execPath,
    [join(dirname(pkg), bin.tsc), '--noEmit', '--pretty', 'false', '-p', config],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  // `file(line,col): error TS2322: message` or `error TS5083: message`; a message's chain
  // continues on indented lines.
  const errors: Finding[] = []
  for (const line of tsc.stdout.split(/\r?\n/)) {
    const at = /^(.+)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line)
    const global = /^error (TS\d+): (.*)$/.exec(line)
    if (at) {
      const [, file = '', l = '', c = '', code, text] = at
      errors.push({
        code: 'type',
        severity: 'error',
        message: `${code}: ${text}`,
        file: relative(root, resolve(root, file)).split(sep).join('/'),
        line: Number(l),
        column: Number(c),
      })
    } else if (global)
      errors.push({ code: 'type', severity: 'error', message: `${global[1]}: ${global[2]}` })
    else if (/^\s+\S/.test(line) && errors.length > 0) {
      const last = errors.at(-1) as Finding
      last.message += ` ${line.trim()}`
    }
  }
  if (tsc.status !== 0 && errors.length === 0)
    errors.push({
      code: 'type',
      severity: 'error',
      message: `tsc failed: ${(tsc.stderr || tsc.stdout || String(tsc.error)).trim()}`,
    })
  return { version, errors }
}

/**
 * `shaderera check [--samples 50] [--seed 1] [--param k=v]... [--hdr10] [--no-types] [--variant a,b | --variants all]`.
 * First the project's types (typeErrors), once, unless --no-types: a type error fails the check
 * (exit 1) but the frames are still checked. --hdr10: checks the hdr10 render (decision 0023): its
 * P010 bytes, the peak and the layers' light. Several variants: each in its own host, at once
 * (eachVariant).
 */
export const run = async (argv: readonly string[]): Promise<number> => {
  const { values } = parseRendering(
    argv,
    {
      samples: { type: 'string' },
      seed: { type: 'string' },
      hdr10: { type: 'boolean' },
      variants: { type: 'string' },
      'no-types': { type: 'boolean' },
      json: { type: 'boolean' },
    },
    { command: 'check', times: false },
  )
  const say = values.json ? () => {} : direct.log
  // The clips are noted once, after every variant ran: their hosts share the decoders (and so
  // the gaps), and run at once.
  const { root } = await findProject(typeof values.root === 'string' ? values.root : process.cwd())
  let typed: number = EXIT.ok
  if (values['no-types'] !== true) {
    const types = typeErrors(root)
    if (!types) {
      const message = 'types not checked: the project has no typescript or no tsconfig.json'
      say(`  ${message}`)
      direct.found({ code: 'type', severity: 'info', message })
    } else if (types.errors.length === 0) say(`✓ types: no errors (TypeScript ${types.version})`)
    else {
      typed = EXIT.failed
      say(`✗ types: ${types.errors.length} error(s) (TypeScript ${types.version})`)
      for (const f of types.errors) {
        say(`  ✗ ${f.file ? `${f.file}:${f.line}:${f.column} ` : ''}${f.message}`)
        direct.found(f)
      }
    }
  }
  drawnNotes.clear()
  unheld.clear()
  for (const notes of [keyGaps, deepFootage])
    for (const file of notes.keys()) if (ours(root, file)) notes.delete(file)
  const exit = Math.max(typed, await eachVariant(values, checkOne, { json: values.json === true }))
  for (const note of keyframeNotes(root)) {
    if (!values.json) direct.log(`! ${note}`)
    direct.found({ code: 'keyframes', severity: 'info', message: note })
  }
  for (const message of drawnNotes) {
    if (!values.json) direct.log(`! ${message}`)
    direct.found({ code: 'footage-draw', severity: 'info', message })
  }
  for (const { code, message } of footageNotes(root)) {
    if (!values.json) direct.log(`! ${message}`)
    direct.found({ code, severity: 'warning', message })
  }
  const linked = linkedWarning(root, [...unheld].sort())
  if (linked) {
    if (!values.json) direct.log(`! ${linked}`)
    direct.found({ code: 'linked-source', severity: 'warning', message: linked })
  }
  return exit
}

/**
 * How each variant's film drew its footage the slow way (footageFix, #508), noted once after every
 * variant ran: an info, never a failure.
 */
const drawnNotes = new Set<string>()
/** The modules every variant's film used that a revision does not hold, named once after them. */
const unheld = new Set<string>()

/**
 * One variant's check. `--json`: its report as MCP `check` gives it, and no lines; the findings
 * are the same either way.
 */
const checkOne = async (
  v: Parameters<typeof open>[0] & { samples?: string; seed?: string; json?: boolean },
  given: Output,
): Promise<number> => {
  const { project, child } = await open(v)
  for (const file of child.unheld ?? []) unheld.add(file)
  const out = v.json ? { ...given, log: () => {} } : given
  try {
    const r = await checkChild(child, project.manifest, {
      samples: Number(v.samples ?? 50),
      seed: Number(v.seed ?? 1),
    })
    if (v.json) out.result(r)
    // Best effort: a host that cannot say how it drew leaves the note out, never the check. Only
    // on a host with a GPU compositor: without one a canvas is not uploaded, and there is no
    // videoTexture to name.
    const drawn = child.has.deep ? (await child.profile().catch(() => undefined))?.drawn : undefined
    const fix = drawn && footageFix(drawn)
    if (fix) drawnNotes.add(fix)
    const { mean, max, at } = r.previewVsFinal
    const compare = `  preview vs final: mean ${mean.toFixed(3)}, max ${max}${r.light ? ' 10-bit codes' : ''} over ${at.length} t`
    const peak = project.manifest.hdr10?.mastering.peak
    const hdr = r.light
      ? `  HDR10: P010 compared; at most ${Number(r.light.maxCll.toFixed(2))} cd/m² (MaxCLL) and a frame average of ${Number(r.light.maxFall.toFixed(2))} cd/m² (MaxFALL), within the mastering display's ${peak} cd/m²`
      : undefined
    if (r.failures.length === 0) {
      out.log(
        `✓ deterministic: ${r.times.length} timestamps, two orders, ${r.what} (${r.msPerFrame.toFixed(1)} ms/frame)`,
      )
      out.log(compare)
      if (hdr) out.log(hdr)
      const seeks = describeSeeks(r.seeks, project.manifest.sequential)
      if (seeks) out.log(seeks)
      const warning = clockWarning(r.clock)
      if (warning) {
        out.log(`! ${warning}`)
        out.found({ code: 'clock', severity: 'warning', message: warning })
      }
      return EXIT.ok
    }
    // To the millisecond: a t is a frame's, never finer.
    const ms = (t: number) => Math.round(t * 1000) / 1000
    const [first] = r.failures
    if (first)
      out.log(
        `✗ not deterministic: differs at t=${ms(first.t)} (frame ${frameAt(first.t, project.manifest.fps)}), the first difference found; check stops there`,
      )
    for (const f of r.failures) {
      const detail =
        f.kind === 'inspect'
          ? f.changes
              .slice(0, 5)
              .map((c) => c.path)
              .join(', ')
          : describeDiff(f.diff)
      const line = `t=${ms(f.t)} ${f.after === null ? 'rendered first' : `after t=${ms(f.after)}`}, ${f.kind}: ${detail}`
      out.log(`  ✗ ${line}`)
      out.found({ code: 'determinism', severity: 'error', message: line, t: [ms(f.t)] })
    }
    out.log(`  ${CAUSES}`)
    out.log(compare)
    const seeks = describeSeeks(r.seeks, project.manifest.sequential)
    if (seeks) out.log(seeks)
    const warning = clockWarning(r.clock)
    if (warning) {
      out.log(`! ${warning}`)
      out.found({ code: 'clock', severity: 'warning', message: warning })
    }
    return EXIT.failed
  } finally {
    await child.close()
  }
}
