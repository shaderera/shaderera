import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exportFrames } from '@shaderera/core'
import type { Child } from './child.ts'
import { memoryChild } from './fixtures/memory-child.ts'
import { lowMemory, peakMemory, watchMemory } from './host-memory.ts'

const GB = 1e9

test('memory is low when less is free than the largest host holds, and never for a light film (#868)', () => {
  assert.equal(lowMemory(4 * GB, [2 * GB, 5 * GB, 3 * GB]), true)
  assert.equal(lowMemory(6 * GB, [2 * GB, 5 * GB, 3 * GB]), false)
  // Under 1 GB a host, however little is free.
  assert.equal(lowMemory(0, [0.9 * GB, 0.3 * GB]), false)
  assert.equal(lowMemory(0.5 * GB, [GB]), true)
  // The browser host gives no figure.
  assert.equal(lowMemory(0, [0, 0]), false)
  assert.equal(lowMemory(0, []), false)
})

/** Three hosts that hold 2 GB each, and an export of `frames` over them, watched. */
const run = async (o: { frames: number; free: number; keep?: boolean }) => {
  const open = [true, true, true]
  const hosts = open.map((_, h): Child => {
    const child = memoryChild({
      size: { width: 2, height: 2 },
      frame: (t) => new Uint8Array(16).fill(Math.round(t * 10)),
      clock: { date: 1, performance: 0 },
      profile: {
        time: { renders: 5, renderMs: 5, videoMs: 0, readMs: 0, composeMs: 0 },
        memory: { rss: 2 * GB, peak: (3 + h) * GB },
      },
    })
    const close = async () => {
      open[h] = false
      await child.close()
    }
    return { ...child, close }
  })
  const memory = watchMemory(hosts, { free: () => o.free, ...(o.keep ? { keep: true } : {}) })
  const said: string[] = []
  const { warn } = console
  console.warn = (s: string) => void said.push(s)
  const written: number[] = []
  try {
    await exportFrames({
      fps: 10,
      from: 0,
      to: o.frames / 10,
      hosts: memory.active,
      ahead: 6,
      // A closed host's render throws: a frame sent to one fails the export.
      render: async (t, host) => {
        memory.asked(t, host)
        return (await (hosts[host] as Child).render(t, 'final')).pixels
      },
      sink: { write: async (p) => void written.push(p[0] as number), end: async () => {} },
      onFrame: memory.written,
    })
    await memory.settled()
  } finally {
    console.warn = warn
  }
  assert.deepEqual(
    written,
    Array.from({ length: o.frames }, (_, i) => i),
  )
  return { hosts, open, said, active: memory.active() }
}

test('when memory runs low the last host gets no more frames, and is closed with its figures kept', async () => {
  const r = await run({ frames: 60, free: GB })
  assert.deepEqual(r.open, [true, true, false])
  assert.equal(r.active, 2)
  assert.equal(r.said.length, 1)
  assert.match(
    r.said[0] as string,
    /^! Memory is running low \(1\.0 GB free, a host holds 2\.0 GB\): closing one host, 2 left\. .*maxSize/,
  )
  const gone = r.hosts[2] as Child
  assert.equal(gone.retired, true)
  assert.equal((await gone.profile()).time.renders, 5)
  assert.deepEqual(await gone.clock(), { date: 1, performance: 0 })
  assert.equal(await peakMemory(r.hosts), 5 * GB)
  // The command closes every host it opened: again is harmless.
  await gone.close()
})

test('with --workers n every host stays, with one warning; with memory to spare nothing is said', async () => {
  const kept = await run({ frames: 60, free: GB, keep: true })
  assert.deepEqual(kept.open, [true, true, true])
  assert.equal(kept.said.length, 1)
  assert.match(kept.said[0] as string, /--workers 3 is kept/)
  const spare = await run({ frames: 60, free: 3 * GB })
  assert.deepEqual([spare.open, spare.said], [[true, true, true], []])
})

test('the peak is left out when no host can say it', async () => {
  const child = memoryChild({ size: { width: 2, height: 2 } })
  assert.equal(await peakMemory([child]), undefined)
})
