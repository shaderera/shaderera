import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DeterminismFailure } from './determinism.ts'
import { exportFrames, NotDeterministic } from './export.ts'

const recorder = () => {
  const log: string[] = []
  return {
    log,
    sink: {
      write: async (p: Uint8Array) => void log.push(`w${p[0]}`),
      end: async () => void log.push('end'),
    },
  }
}

test('exportFrames writes each frame in order and ends', async () => {
  const { log, sink } = recorder()
  const seen: number[] = []
  const result = await exportFrames({
    fps: 2,
    from: 0,
    to: 1.5,
    render: async (t) => new Uint8Array([t * 10]),
    sink,
    onFrame: (i, total) => seen.push(i, total),
  })
  assert.deepEqual(result, { frames: 3 })
  assert.deepEqual(log, ['w0', 'w5', 'w10', 'end'])
  assert.deepEqual(seen, [0, 3, 1, 3, 2, 3])
})

test('exportFrames stops on abort without ending', async () => {
  const { log, sink } = recorder()
  const controller = new AbortController()
  const reason = new Error('stop')
  await assert.rejects(
    exportFrames({
      fps: 1,
      from: 0,
      to: 5,
      render: async () => new Uint8Array([1]),
      sink,
      signal: controller.signal,
      onFrame: () => controller.abort(reason),
    }),
    reason,
  )
  assert.deepEqual(log, ['w1'])
})

test('exportFrames refuses a source whose frames depend on what came before, and aborts the sink', async () => {
  const { log, sink } = recorder()
  let last = 0
  await assert.rejects(
    exportFrames({
      fps: 10,
      from: 0,
      to: 1,
      render: async (t) => {
        const out = new Uint8Array([last * 10])
        last = t
        return out
      },
      sink: { ...sink, abort: async () => void log.push('abort') },
    }),
    (error: unknown) => {
      // A typed error, so a caller never has to read the message to know what failed.
      assert.ok(error instanceof NotDeterministic)
      assert.ok(error.failures.length > 0)
      assert.match(error.message, /not deterministic \(t=[\d.]+ after t=[\d.]+: pixels/)
      return true
    },
  )
  assert.equal(log.length, 11)
  assert.equal(log.at(-1), 'abort')
})

test('exportFrames passes frames that differ by less than anyone sees, though the sink took their buffers', async () => {
  let call = 0
  const { log, sink } = recorder()
  await exportFrames({
    fps: 1,
    from: 0,
    to: 4,
    render: async (t) => new Uint8Array([100 + t + (call++ > 3 ? 1 : 0)]),
    sink: {
      ...sink,
      write: async (p) => {
        await sink.write(p as Uint8Array)
        structuredClone(p.buffer, { transfer: [p.buffer as ArrayBuffer] })
      },
    },
  })
  assert.deepEqual(log, ['w100', 'w101', 'w102', 'w103', 'end'])
})

test('exportFrames re-checks as many frames as it can hold, spread over the film', async () => {
  const big = new Uint8Array(32 * 2 ** 20)
  const rendered: number[] = []
  await exportFrames({
    fps: 1,
    from: 0,
    to: 15,
    render: async (t) => {
      rendered.push(t)
      return big
    },
    sink: { write: async () => {}, end: async () => {} },
  })
  assert.deepEqual(
    rendered.slice(15).sort((a, b) => a - b),
    [0, 2, 4, 6, 8, 10, 12, 14],
  )
})

test('exportFrames compares inspect on the frames it renders again', async () => {
  const { log, sink } = recorder()
  let calls = 0
  await assert.rejects(
    exportFrames({
      fps: 1,
      from: 0,
      to: 3,
      render: async () => new Uint8Array([1]),
      inspect: async () => ({ calls: calls++ }),
      sink,
    }),
    /: calls\)/,
  )
  assert.ok(!log.includes('end'))
})

test('exportFrames with frames ahead asks in order and writes in order, however they finish', async () => {
  const { log, sink } = recorder()
  const asked: number[] = []
  let inFlight = 0
  let most = 0
  await exportFrames({
    fps: 1,
    from: 0,
    to: 6,
    ahead: 3,
    render: async (t) => {
      asked.push(t)
      most = Math.max(most, ++inFlight)
      // Later frames finish first.
      await new Promise((done) => setTimeout(done, (6 - t) * 3))
      inFlight--
      return new Uint8Array([t])
    },
    sink,
  })
  assert.deepEqual(asked.slice(0, 6), [0, 1, 2, 3, 4, 5])
  assert.deepEqual(log.slice(0, 6), ['w0', 'w1', 'w2', 'w3', 'w4', 'w5'])
  assert.equal(most, 3)
})

test('exportFrames with skip writes from the first frame the sink lacks, and re-checks the skipped ones', async () => {
  const { log, sink } = recorder()
  const rendered: number[] = []
  const seen: number[] = []
  await exportFrames({
    fps: 10,
    from: 0,
    to: 2,
    render: async (t) => {
      rendered.push(Math.round(t * 10))
      return new Uint8Array([Math.round(t * 10)])
    },
    sink,
    skip: 12,
    onFrame: (i) => seen.push(i),
  })
  assert.deepEqual(log, [...Array.from({ length: 8 }, (_, i) => `w${12 + i}`), 'end'])
  assert.deepEqual(seen, [12, 13, 14, 15, 16, 17, 18, 19])
  // Frame 0 is always re-checked: rendered once on the way and once more in the re-check.
  assert.equal(rendered.filter((i) => i === 0).length, 2)
  // Only the re-checked skipped frames were rendered: 0 and 10 (one a second), twice each.
  assert.deepEqual(
    rendered.filter((i) => i < 12).sort((a, b) => a - b),
    [0, 0, 10, 10],
  )
})

test('exportFrames re-checks one frame each second of the film, so a window it refuses is refused inside any longer range', async () => {
  // Pixels that depend on the frame rendered before, only in a half-second shot at 10 s (a canvas
  // drawn over at 'high' without clearing, #447): the rest of the film is pure.
  const film = () => {
    let last = -1
    let rendered = 0
    return {
      count: () => rendered,
      render: async (t: number) => {
        rendered++
        const out = new Uint8Array([Math.round(t * 30) % 256, t >= 10 && t < 10.5 ? last % 256 : 0])
        last = Math.round(t * 30)
        return out
      },
    }
  }
  const sink = { write: async () => {}, end: async () => {}, abort: async () => {} }
  const verdict = async (from: number, to: number) => {
    const f = film()
    try {
      await exportFrames({ fps: 30, from, to, render: f.render, sink })
      return { accepted: true, rendered: f.count() }
    } catch (error) {
      assert.ok(error instanceof NotDeterministic)
      return { accepted: false, rendered: f.count() }
    }
  }
  const window = await verdict(9.8, 10.6)
  assert.equal(window.accepted, false)
  // The whole film and its chunks that hold the shot refuse too, as `render --from/--to` does.
  for (const [from, to] of [
    [0, 20],
    [5, 15],
    [0, 10.2],
    [10, 20],
  ] as const)
    assert.equal((await verdict(from, to)).accepted, false, `${from}–${to}`)
  // The re-check costs one render each second of the window: frames 0, 30, 60 … rendered again.
  assert.equal((await verdict(11, 20)).rendered, 270 + 9)
})

test('exportFrames spreads the re-check over its hosts, each shuffling its own share', async () => {
  const visits: { t: number; host: number; again: boolean }[] = []
  const rechecks: [number, number][] = []
  let written = 0
  let inFlight = 0
  let most = 0
  await exportFrames({
    fps: 1,
    from: 0,
    to: 12,
    hosts: 3,
    ahead: 6,
    render: async (t, host) => {
      const again = written === 12
      visits.push({ t, host, again })
      if (again) most = Math.max(most, ++inFlight)
      await new Promise((done) => setTimeout(done, 2))
      if (again) inFlight--
      return new Uint8Array([t])
    },
    sink: { write: async () => void written++, end: async () => {} },
    onRecheck: (i, n) => rechecks.push([i, n]),
  })
  // The first pass goes round the hosts in frame order.
  const first = visits.filter((v) => !v.again)
  assert.deepEqual(
    first.map((v) => v.host),
    first.map((_, i) => i % 3),
  )
  // The re-check: every frame once, a share on each host, the hosts at once.
  const again = visits.filter((v) => v.again)
  assert.deepEqual(
    again.map((v) => v.t).sort((a, b) => a - b),
    Array.from({ length: 12 }, (_, i) => i),
  )
  for (const host of [0, 1, 2]) {
    const share = again.filter((v) => v.host === host).map((v) => v.t)
    assert.equal(share.length, 4)
    // Never in frame order, and never the frames this host rendered first: the hosts must agree.
    assert.notDeepEqual(
      share,
      [...share].sort((a, b) => a - b),
    )
    for (const t of share) assert.notEqual(first.find((v) => v.t === t)?.host, host)
  }
  assert.equal(most, 3)
  assert.deepEqual(
    rechecks,
    Array.from({ length: 12 }, (_, i) => [i, 12]),
  )
})

test('exportFrames catches pixels a host carries from frame to frame, naming the frame before on that host', async () => {
  const last = [-1, -1]
  let failures: readonly DeterminismFailure[] = []
  await assert.rejects(
    exportFrames({
      fps: 1,
      from: 0,
      to: 8,
      hosts: 2,
      ahead: 4,
      render: async (t, host) => {
        const out = new Uint8Array([((last[host] as number) + 1) * 20])
        last[host] = t
        return out
      },
      sink: { write: async () => {}, end: async () => {}, abort: async () => {} },
    }),
    (error: unknown) => {
      assert.ok(error instanceof NotDeterministic)
      failures = error.failures
      return true
    },
  )
  assert.ok(failures.length > 0)
  // Each `after` is the frame the same host rendered just before: the one its pixels carried.
  for (const f of failures) {
    assert.equal(f.kind, 'pixels')
    // The first pass went round the 2 hosts, so a frame came after the one 2 before it, or none.
    const was = Math.max(0, f.t - 1) * 20
    if (f.kind === 'pixels')
      assert.equal(f.diff.max, Math.abs(((f.after ?? -1) + 1) * 20 - (f.t < 2 ? 0 : was)))
  }
})

test('exportFrames shares the re-check evenly, whichever hosts rendered the frames first', async () => {
  // At 30 fps the re-checked frames 0, 30, 60 … all went to hosts 0 and 2 of 4 the first time,
  // and to host 0 of 2: a host takes frames it rendered itself rather than leave another idle.
  for (const hosts of [4, 2]) {
    let written = 0
    const shares = Array.from({ length: hosts }, () => 0)
    await exportFrames({
      fps: 30,
      from: 0,
      to: 20,
      hosts,
      ahead: hosts * 2,
      render: async (_t, host) => {
        if (written === 600) shares[host] = (shares[host] as number) + 1
        return new Uint8Array([1])
      },
      sink: { write: async () => void written++, end: async () => {} },
    })
    assert.deepEqual(
      shares,
      Array.from({ length: hosts }, () => 20 / hosts),
      `${hosts} hosts`,
    )
  }
})

test('exportFrames inspects a frame on the host that rendered it', async () => {
  const pairs: string[] = []
  let written = 0
  await exportFrames({
    fps: 1,
    from: 0,
    to: 6,
    hosts: 3,
    ahead: 6,
    render: async (t, host) => {
      pairs.push(`r${t}@${host}${written === 6 ? '+' : ''}`)
      return new Uint8Array([t])
    },
    inspect: async (t, host) => {
      pairs.push(`i${t}@${host}${written === 6 ? '+' : ''}`)
      return { t }
    },
    sink: { write: async () => void written++, end: async () => {} },
  })
  // Every inspect, in both passes, on the host that rendered that t in the same pass.
  const inspected = pairs.filter((p) => p.startsWith('i'))
  assert.equal(inspected.length, 12)
  for (const i of inspected) assert.ok(pairs.includes(`r${i.slice(1)}`), i)
})

test('exportFrames stops every host at the first change, and says nothing after it', async () => {
  let written = 0
  let rechecked = 0
  const late: string[] = []
  let failed = false
  await assert.rejects(
    exportFrames({
      fps: 1,
      from: 0,
      to: 40,
      hosts: 4,
      ahead: 8,
      render: async (t, host) => {
        if (written < 40) return new Uint8Array([t])
        if (failed) late.push(`render ${t}`)
        // Host 1 changes its first frame at once; the others are slow.
        if (host === 1) return new Uint8Array([255])
        await new Promise((done) => setTimeout(done, 5))
        return new Uint8Array([t])
      },
      inspect: async (t, host) => {
        if (written < 40) return {}
        if (failed) late.push(`inspect ${t}`)
        if (host === 1) failed = true
        return {}
      },
      sink: { write: async () => void written++, end: async () => {}, abort: async () => {} },
      onRecheck: () => void rechecked++,
    }),
    NotDeterministic,
  )
  await new Promise((done) => setTimeout(done, 20))
  // The other hosts drop the render they had asked for, and go no further.
  assert.deepEqual(late, [])
  assert.equal(rechecked, 0)
})

test('exportFrames re-checks a sequential source at 8 frames at most, so its cost stays fixed', async () => {
  // A source that only steps forward: reaching an earlier frame replays from frame 0.
  const fps = 30
  let at = -1
  let steps = 0
  let rechecks = 0
  let written = 0
  const frames = 60 * fps
  await exportFrames({
    fps,
    from: 0,
    to: 60,
    sequential: true,
    render: async (t) => {
      const f = Math.round(t * fps)
      if (written === frames) rechecks++
      steps += f > at ? f - at : f + 1
      at = f
      return new Uint8Array([f % 256])
    },
    sink: { write: async () => void written++, end: async () => {} },
  })
  assert.equal(rechecks, 8)
  // One step a frame for the export, at most one replay of the film for each re-checked frame.
  assert.ok(steps <= frames * 9, `${steps} steps for ${frames} frames`)
})

test('exportFrames asks how many hosts are left: a host that goes gets no later frame, nor a share of the re-check (#868)', async () => {
  for (const left of [2, 1]) {
    const first: number[] = []
    const again: number[] = []
    const sent: number[] = []
    const inspected: { t: number; host: number }[] = []
    let active = 4
    await exportFrames({
      fps: 1,
      from: 0,
      to: 24,
      hosts: () => active,
      ahead: 8,
      render: async (t, host) => {
        assert.ok(host < active, `host ${host} of ${active}`)
        ;(sent.length === 24 ? again : first).push(host)
        return new Uint8Array([t])
      },
      inspect: async (t, host) => {
        inspected.push({ t, host })
        return { t }
      },
      sink: { write: async (p) => void sent.push(p[0] as number), end: async () => {} },
      onFrame: (i) => {
        if (i === 5) active = left
      },
    })
    // Every frame once and in order, the frames asked before it went on the hosts they went to.
    assert.deepEqual(
      sent,
      Array.from({ length: 24 }, (_, i) => i),
    )
    assert.equal(first.length, 24)
    assert.deepEqual(
      [...new Set(first.slice(14))].sort(),
      Array.from({ length: left }, (_, i) => i),
    )
    // The re-check: shared by the hosts left, each frame on another host than its first where
    // there are two.
    assert.equal(again.length, 24)
    for (let h = 0; h < left; h++) assert.equal(again.filter((x) => x === h).length, 24 / left)
    if (left === 2)
      for (const { t, host } of inspected.slice(24)) assert.notEqual(first[t], host, `frame ${t}`)
  }
})
