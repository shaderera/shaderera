// What an export's hosts hold in memory (#868): each has its own copy of the film's pictures, so a
// film of large ones can fill the machine on several hosts, which then pages instead of failing.
import { freemem } from 'node:os'
import type { Child } from './child.ts'

/** A film whose largest host holds less than this never loses one, however little is free. */
const HEAVY = 1e9
/** How often the memory is looked at, at most, in ms. */
const EVERY_MS = 2000

/** Whether memory runs low: less is free than the largest host holds, and that host is heavy. */
export const lowMemory = (free: number, held: readonly number[]): boolean => {
  const largest = Math.max(0, ...held)
  return largest >= HEAVY && free < largest
}

// macOS counts the pages it can take back at any time as used: its figure is always low.
const freeMemory = () => (process.platform === 'darwin' ? Number.POSITIVE_INFINITY : freemem())

/** Bytes as `5.7 GB`. */
export const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`

/** Closes a host before the render's end, its figures kept for the summary. */
const retire = async (host: Child) => {
  const [profile, clock] = await Promise.all([host.profile(), host.clock()])
  Object.assign(host, { retired: true, profile: async () => profile, clock: async () => clock })
  await host.close()
}

/**
 * Watches an export's memory, from its first frames on. When it runs low (lowMemory) the last of
 * `hosts` gets no more frames, and is closed once the frames it was asked for are written; the next
 * look comes after its memory is back. The first host always stays. With `keep` (--workers n) all
 * stay, with one warning. exportFrames takes `active` as its `hosts`; `asked` and `written` say
 * each frame it asked a host for and each it wrote; `settled` is awaited after it.
 */
export const watchMemory = (
  hosts: readonly Child[],
  o: { keep?: boolean; free?: () => number } = {},
) => {
  const free = o.free ?? freeMemory
  let active = hosts.length
  /** The last frame each host was asked for, and the last one written, as times. */
  const last = hosts.map(() => Number.NEGATIVE_INFINITY)
  let wrote = Number.NEGATIVE_INFINITY
  let drained: (() => void) | undefined
  let over = false
  let warned = false
  let looked = Number.NEGATIVE_INFINITY
  let looking: Promise<void> | undefined
  const look = async () => {
    const profiles = await Promise.all(hosts.slice(0, active).map((h) => h.profile()))
    const held = profiles.map((p) => p.memory?.rss ?? 0)
    const left = free()
    // The last frame is written: the re-check goes round the hosts there are.
    if (over || !lowMemory(left, held)) return
    const low = `! Memory is running low (${gigabytes(left)} free, a host holds ${gigabytes(Math.max(...held))}):`
    const way = 'io.image with a maxSize makes a host hold less.'
    if (o.keep) {
      warned = true
      console.warn(`${low} --workers ${hosts.length} is kept; fewer need less, and ${way}`)
      return
    }
    active--
    console.warn(`${low} closing one host, ${active} left. ${way}`)
    if (wrote < (last[active] as number))
      await new Promise<void>((done) => {
        drained = done
      })
    await retire(hosts[active] as Child)
  }
  return {
    active: () => active,
    asked: (t: number, host: number) => {
      last[host] = t
    },
    written: (i: number, n: number, t: number) => {
      wrote = t
      over = i + 1 >= n
      if (active < hosts.length && t >= (last[active] as number)) drained?.()
      if (over || warned || active === 1 || looking || i + 1 < hosts.length * 2) return
      if (performance.now() - looked < EVERY_MS) return
      // Best effort: a host that cannot say never fails the render here.
      looking = look()
        .catch(() => {})
        .finally(() => {
          looked = performance.now()
          looking = undefined
        })
    },
    settled: async () => looking,
  }
}

/** The most a host of the export held, in bytes; undefined when none can say (the browser host). */
export const peakMemory = async (hosts: readonly Child[]): Promise<number | undefined> => {
  const profiles = await Promise.all(hosts.map((h) => h.profile().catch(() => undefined)))
  return Math.max(0, ...profiles.map((p) => p?.memory?.peak ?? 0)) || undefined
}

/** The summary's line for peakMemory. */
export const memoryLine = (peak: number) => `memory: ${gigabytes(peak)} a host at most`
