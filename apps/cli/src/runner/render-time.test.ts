import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  footageAsked,
  renderTime,
  resetRenderTime,
  timeFile,
  timeFrame,
  timeRender,
  timeVideo,
} from './render-time.ts'

// Relations, not wall-clock windows: the machine may be loaded (#482).
const timed = async (run: () => Promise<unknown>) => {
  const start = performance.now()
  await run()
  return performance.now() - start
}

test('io.video waits count as their union inside render: concurrent waits once, a prefetch outside render not at all', async () => {
  resetRenderTime()
  // The first render after a reset (its shaders compile) is left out.
  await timeRender(() => sleep(30))
  assert.deepEqual(renderTime(), { renders: 0, renderMs: 0, videoMs: 0, readMs: 0, composeMs: 0 })

  // Two clips' frames awaited at once count once: about half the two waits added, never both.
  const waits: number[] = []
  await timeRender(async () => {
    await Promise.all(
      [0, 1].map(async (i) => (waits[i] = await timed(() => timeVideo(() => sleep(60))))),
    )
  })
  const both = renderTime()
  assert.equal(both.renders, 1)
  assert.ok(
    both.videoMs > 0 && both.videoMs <= both.renderMs,
    `${both.videoMs} of ${both.renderMs}`,
  )
  assert.ok(both.videoMs < 0.75 * (waits[0]! + waits[1]!), `${both.videoMs} vs ${waits}`)

  // A frame asked ahead at the end of a render comes between renders: none of it is waiting.
  let come = () => {}
  let ahead: Promise<unknown> = Promise.resolve()
  await timeRender(async () => {
    await sleep(20)
    ahead = timeVideo(() => new Promise<void>((resolve) => (come = resolve)))
  })
  const between = await timed(async () => {
    await sleep(60)
    come()
    await ahead
  })
  await timeRender(async () => {
    await ahead
  })
  const after = renderTime()
  assert.equal(after.renders, 3)
  assert.ok(
    after.videoMs - both.videoMs < between / 2,
    `${after.videoMs - both.videoMs} of ${between}`,
  )

  // A wait outside render (open's) is not counted either.
  await timeVideo(() => sleep(20))
  assert.equal(renderTime().videoMs, after.videoMs)
})

test('file waits count apart from io.video waits: once where they overlap or nest, never what render did not wait for (#874)', async () => {
  resetRenderTime()
  await timeRender(async () => {})

  // A port inside another (io.cache reads its inputs), and two at once, count once.
  let inner = 0
  await timeRender(async () => {
    await Promise.all([
      timeFile(async () => {
        inner = await timed(() => timeFile(() => sleep(60)))
      }),
      timeFile(() => sleep(60)),
    ])
    // The film's own work after the wait is its drawing.
    await sleep(60)
  })
  const one = renderTime()
  assert.ok(one.readMs > 0 && one.readMs < 1.5 * inner, `${one.readMs} vs ${inner}`)
  assert.ok(one.readMs < one.renderMs, `${one.readMs} of ${one.renderMs}`)
  assert.equal(one.videoMs, 0)

  // Beside an io.video wait the time is the video's; the part past it is the file's.
  await timeRender(() =>
    Promise.all([
      timeVideo(() => sleep(60)),
      timeFile(() => sleep(120)),
      timeFile(() => sleep(20)),
    ]),
  )
  const both = renderTime()
  const [video, read] = [both.videoMs - one.videoMs, both.readMs - one.readMs]
  assert.ok(video > 0 && read > 0, `${video} and ${read}`)
  const spent = both.renderMs - one.renderMs
  assert.ok(video + read <= spent + 1e-6, `${video} + ${read} of ${spent}`)

  // The next shot's still, asked ahead: the renders that return without it did not wait for it,
  // and the one that awaits it counts only its own part.
  let come = () => {}
  let ahead: Promise<unknown> = Promise.resolve()
  await timeRender(async () => {
    ahead = timeFile(() => new Promise<void>((resolve) => (come = resolve)))
    await sleep(40)
  })
  await timeRender(() => sleep(40))
  // Only the asking itself, next to nothing of the 80 ms.
  assert.ok(renderTime().readMs - both.readMs < 20, `${renderTime().readMs - both.readMs}`)
  const before = renderTime().renderMs
  await timeRender(async () => {
    setTimeout(() => come(), 40)
    await ahead
  })
  const last = renderTime()
  assert.ok(last.readMs > both.readMs)
  assert.ok(last.readMs - both.readMs <= last.renderMs - before)

  // A read outside render (open's) is not counted.
  await timeFile(() => sleep(20))
  assert.equal(renderTime().readMs, last.readMs)
})

test('drawing while a file or frame asked ahead is on its way is drawing, not waiting (#874)', async () => {
  resetRenderTime()
  await timeRender(async () => {})
  const busy = (ms: number) => {
    const until = performance.now() + ms
    while (performance.now() < until);
  }
  for (const [wait, figure] of [
    [timeFile, 'readMs'],
    [timeVideo, 'videoMs'],
  ] as const) {
    const before = renderTime()
    const waited = () => renderTime()[figure] - before[figure]
    const drawn = () => renderTime().renderMs - before.renderMs - waited()
    // Asked, then drawn on the CPU: it comes once the thread is free.
    await timeRender(async () => {
      const ahead = wait(() => sleep(1))
      busy(100)
      await ahead
    })
    assert.ok(drawn() >= 95, `${drawn()} drawn, ${waited()} waited`)
    // Asked by the render before, and drawn before it is awaited.
    let ahead: Promise<unknown> = Promise.resolve()
    await timeRender(async () => {
      ahead = wait(() => sleep(1))
    })
    await timeRender(async () => {
      busy(100)
      await ahead
    })
    assert.ok(drawn() >= 190, `${drawn()} drawn, ${waited()} waited`)
    // What is left to wait for after the drawing still counts.
    const left = waited()
    await timeRender(async () => {
      const slow = wait(() => sleep(120))
      busy(20)
      await slow
    })
    assert.ok(waited() - left > 50, `${waited() - left}`)
  }
  // A font is read and registered on the thread itself: that is the file's time.
  const before = renderTime().readMs
  await timeRender(() => timeFile(async () => busy(50)))
  assert.ok(renderTime().readMs - before >= 45)
})

test('a frame counts its compositor, readback and hand-off apart from its render call, the first after a reset not at all', async () => {
  resetRenderTime()
  const first = timeFrame()
  await first.render(() => sleep(20))
  await sleep(20)
  first.done()
  assert.deepEqual(renderTime(), { renders: 0, renderMs: 0, videoMs: 0, readMs: 0, composeMs: 0 })

  const frame = timeFrame()
  const whole = await timed(async () => {
    await frame.render(() => sleep(20))
    await sleep(40)
    frame.done()
  })
  const t = renderTime()
  assert.equal(t.renders, 1)
  // The time after the render call is the compositor's, and the two never overlap.
  assert.ok(t.composeMs >= 35, `${t.composeMs}`)
  assert.ok(t.renderMs + t.composeMs <= whole, `${t.renderMs} + ${t.composeMs} of ${whole}`)
  // Done twice counts once.
  frame.done()
  assert.equal(renderTime().composeMs, t.composeMs)
})

test('footageAsked is the frames the latest render call asked for, not those asked outside one', async () => {
  await timeRender(async () => {
    await timeVideo(async () => {}, { path: 'a.mp4', index: 3 })
    await timeVideo(async () => {}, { path: 'b.mp4', index: 7 })
  })
  await timeVideo(async () => {}, { path: 'a.mp4', index: 4 })
  assert.deepEqual(footageAsked(), [
    { path: 'a.mp4', index: 3 },
    { path: 'b.mp4', index: 7 },
  ])
  await timeRender(async () => {})
  assert.deepEqual(footageAsked(), [])
})
