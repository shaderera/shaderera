import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkDeterminism, frameDiff, heldFrames, sampleTimes } from './determinism.ts'

test('checkDeterminism passes a pure source', async () => {
  const report = await checkDeterminism({
    times: [0.5, 0, 1],
    render: async (t) => new Uint8Array([t * 100, 0, 0, 255]),
    inspect: async (t) => ({ t }),
  })
  assert.deepEqual(report, { times: [0, 0.5, 1], failures: [] })
})

test('checkDeterminism catches state carried between frames', async () => {
  let last = 0
  let calls = 0
  const report = await checkDeterminism({
    times: [0, 1],
    render: async (t) => {
      const out = new Uint8Array([last * 100, 0, 0, 255])
      last = t
      return out
    },
    inspect: async () => ({ calls: calls++ }),
  })
  assert.ok(report.failures.some((f) => f.kind === 'pixels'))
  assert.ok(report.failures.some((f) => f.kind === 'inspect' && f.changes[0]?.path === 'calls'))
  assert.equal(report.failures[0]?.after, null)
})

test('frameDiff passes what no one sees, in every way a frame stores its values, and says how far the rest is', () => {
  const u8 = (...v: number[]) => new Uint8Array(v)
  assert.equal(frameDiff(u8(10, 20, 30, 255), u8(10, 20, 30, 255)), null)
  assert.equal(frameDiff(u8(10, 20, 30, 255), u8(11, 18, 30, 255)), null)
  assert.deepEqual(frameDiff(u8(10, 20, 30, 255), u8(11, 17, 30, 255)), {
    values: 2,
    of: 4,
    max: 3,
  })
  assert.equal(frameDiff(u8(1), u8(1, 2))?.max, 255)
  // 16-bit words: 2 steps of 255 are 514; the low byte alone never decides.
  const u16 = (...v: number[]) => new Uint8Array(new Uint16Array(v).buffer)
  assert.equal(frameDiff(u16(256, 40_000), u16(255, 40_514), 'u16'), null)
  assert.deepEqual(frameDiff(u16(0, 40_000), u16(0, 40_771), 'u16'), { values: 1, of: 2, max: 3 })
  // Three 10-bit values in a word: a carry into the next one is not a jump.
  const rgb10 = (r: number, g: number, b: number) =>
    new Uint8Array(new Uint32Array([r | (g << 10) | (b << 20)]).buffer)
  assert.equal(frameDiff(rgb10(1023, 511, 0), rgb10(1016, 512, 1), 'rgb10'), null)
  assert.equal(frameDiff(rgb10(0, 100, 0), rgb10(0, 140, 0), 'rgb10')?.values, 1)
  // A frame inside a larger message, at an odd offset.
  const inside = new Uint8Array([9, ...u16(256, 40_000)]).subarray(1)
  assert.equal(frameDiff(inside, u16(256, 40_000), 'u16'), null)
})

test('checkDeterminism passes a renderer that rounds differently each time', async () => {
  let call = 0
  const report = await checkDeterminism({
    times: [0, 1, 2],
    render: async (t) => new Uint8Array([t * 50 + (call++ % 2), 80, 90, 255]),
  })
  assert.deepEqual(report.failures, [])
})

test('frames too large to hold at once are checked in turns, every time twice', async () => {
  assert.equal(heldFrames(1), 256 * 2 ** 20)
  assert.equal(heldFrames(2 ** 30), 8)
  const times = Array.from({ length: 20 }, (_, i) => i)
  // 32 MiB a frame: 8 are held at once. One buffer, as only its first value counts.
  const big = new Uint8Array(32 * 2 ** 20)
  const rendered: number[] = []
  const report = await checkDeterminism({
    times,
    render: async (t) => {
      rendered.push(t)
      return big
    },
  })
  assert.deepEqual(report.failures, [])
  assert.deepEqual(
    rendered.toSorted((a, b) => a - b),
    times.flatMap((t) => [t, t]),
  )
  // The first turn spans the film.
  assert.deepEqual(rendered.slice(0, 7), [0, 3, 6, 9, 12, 15, 18])
})

test('sampleTimes keeps the ends and draws distinct frames', () => {
  const times = sampleTimes(10, 1, 4)
  assert.equal(times.length, 4)
  assert.equal(times[0], 0)
  assert.equal(times[3], 0.9)
  assert.deepEqual(sampleTimes(10, 0.3, 9), [0, 0.1, 0.2])
  assert.deepEqual(sampleTimes(10, 1, 4), times)
})
