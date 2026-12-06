import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { alive } from '../deliver/claim.ts'
import { tempDir } from '../fixtures/temp.ts'
import {
  cacheLimit,
  clipDecoders,
  createServices,
  deepFootage,
  keyGaps,
  probeVideo,
  sampleBits,
  videoReader,
} from './services.ts'

const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0

test("a clip's bits are its pixel format's sample depth", () => {
  const of = (pix: string[]) => pix.map(sampleBits)
  assert.deepEqual(of(['yuv420p', 'yuvj420p', 'nv12', 'rgba', 'gray']), [8, 8, 8, 8, 8])
  assert.deepEqual(
    of(['yuv420p10le', 'p010le', 'yuv422p10be', 'gray10le', 'yuv420p9le']),
    [10, 10, 10, 10, 10],
  )
  assert.deepEqual(of(['yuv444p12le', 'yuva444p12le', 'gbrp12le']), [12, 12, 12])
  assert.deepEqual(
    of(['yuv420p16le', 'p016le', 'rgb48be', 'rgba64le', 'gray16le', 'gbrp14le']),
    [16, 16, 16, 16, 16, 16],
  )
})

const clip = () => {
  const root = tempDir('video')
  const args = ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=10', '-frames:v', '8']
  spawnSync('ffmpeg', [...args, '-pix_fmt', 'yuv420p', join(root, 'v.mp4')])
  return root
}
test('an HLS playlist naming a file outside the project is refused, naming the clip', {
  skip: !ffmpeg && 'no ffmpeg',
}, () => {
  const away = join(tempDir('away'), 'v.ts')
  const args = ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=10', '-frames:v', '8']
  spawnSync('ffmpeg', [...args, '-pix_fmt', 'yuv420p', away])
  const playlist = join(tempDir('video'), 'clip.m3u8')
  writeFileSync(
    playlist,
    `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:0.8,\n${away}\n#EXT-X-ENDLIST\n`,
  )
  assert.throws(() => probeVideo(playlist), /clip\.m3u8 is a playlist \(hls\)/)
})

test('a stream-copied trim counts the frames it shows, not the packets its edit list discards (#740)', {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const root = tempDir('trim')
  const film = join(root, 'film.mp4')
  const cut = join(root, 'cut.mp4')
  const src = ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=30', '-frames:v', '90']
  assert.equal(spawnSync('ffmpeg', [...src, '-pix_fmt', 'yuv420p', film]).status, 0)
  // The cut keeps the packets from the keyframe before 0.5 s, which its edit list discards.
  assert.equal(
    spawnSync('ffmpeg', ['-v', 'error', '-ss', '0.5', '-i', film, '-c', 'copy', cut]).status,
    0,
  )
  const info = probeVideo(cut)
  assert.equal(info.frames, 75)
  assert.equal(info.frames / info.fps, 2.5)
  const v = videoReader(cut)
  try {
    assert.equal((await v.frame(74)).length, 64 * 36 * 4)
  } finally {
    await v.close()
  }
})

test('two video frames asked at once both arrive, each the right one', {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const root = clip()
  const frames = async (s: ReturnType<typeof createServices>, ...at: number[]) =>
    Promise.all(at.map((index) => s.handle({ op: 'video-frame', path: 'v.mp4', index })))
  const together = createServices(root)
  const one = createServices(root)
  try {
    const [a, b] = await frames(together, 2, 4)
    assert.deepEqual(a, (await frames(one, 2))[0])
    assert.deepEqual(b, (await frames(one, 4))[0])
    assert.notDeepEqual(a, b)
  } finally {
    together.close()
    one.close()
  }
})

test('a closed clip has no decoder, and its frames after are the same bytes', {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const v = videoReader(join(clip(), 'v.mp4'))
  try {
    const before = await v.frame(5)
    const pid = v.pid as number
    assert.ok(alive(pid))
    await v.close()
    assert.equal(v.pid, undefined)
    assert.ok(!alive(pid))
    assert.deepEqual(await v.frame(5), before)
  } finally {
    await v.close()
  }
})

test("one decoder serves every host's frames of a clip, and keeps the last few it decoded", {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const root = clip()
  const frame = (s: ReturnType<typeof createServices>, index: number) =>
    s.handle({ op: 'video-frame', path: 'v.mp4', index }) as Promise<Uint8Array>
  const alone = videoReader(join(root, 'v.mp4'))
  const a = createServices(root)
  const b = createServices(root)
  try {
    // Two hosts in turn, as a render on two asks: one decoder, the frames one reader gives.
    assert.deepEqual(await frame(a, 2), await alone.frame(2))
    assert.deepEqual(await frame(b, 3), await alone.frame(3))
    const [pid] = clipDecoders()
    assert.equal(clipDecoders().length, 1)
    // A little out of order (a re-check's inspect after the next frame): kept, not decoded again.
    assert.deepEqual(await frame(a, 2), await alone.frame(2))
    assert.deepEqual(clipDecoders(), [pid])
    // One host closing the clip leaves it to the other; the last one ends it.
    await a.handle({ op: 'video-close', path: 'v.mp4' })
    assert.deepEqual(await frame(b, 4), await alone.frame(4))
    assert.deepEqual(clipDecoders(), [pid])
    await b.handle({ op: 'video-close', path: 'v.mp4' })
    assert.deepEqual(clipDecoders(), [])
  } finally {
    a.close()
    b.close()
    await alone.close()
  }
})

test('a jump far ahead starts a new decoder at the frame, a short one reads on; the bytes are the same', {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const root = tempDir('video')
  const args = ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=10', '-frames:v', '90']
  spawnSync('ffmpeg', [...args, '-pix_fmt', 'yuv420p', join(root, 'v.mp4')])
  const v = videoReader(join(root, 'v.mp4'))
  const fresh = videoReader(join(root, 'v.mp4'))
  try {
    await v.frame(2)
    const first = v.pid
    // 2 → 20: read on through the frames between.
    await v.frame(20)
    assert.equal(v.pid, first)
    // 20 → 80: past half of where it is, so ffmpeg skips the frames before 80 itself.
    const far = await v.frame(80)
    assert.notEqual(v.pid, first)
    assert.deepEqual(far, await fresh.frame(80))
    assert.deepEqual(await v.frame(81), await fresh.frame(81))
  } finally {
    await v.close()
    await fresh.close()
  }
})

test('a frame kept when one of two hosts let the clip go is still given, not decoded past', {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const root = tempDir('video')
  const args = ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=10', '-frames:v', '60']
  spawnSync('ffmpeg', [...args, '-pix_fmt', 'yuv420p', join(root, 'v.mp4')])
  const a = createServices(root)
  const b = createServices(root)
  const alone = videoReader(join(root, 'v.mp4'))
  const frame = (s: ReturnType<typeof createServices>, index: number) =>
    s.handle({ op: 'video-frame', path: 'v.mp4', index }) as Promise<Uint8Array>
  try {
    // Two hosts in turn keep 5 frames; then one closes the clip, and the other keeps 3.
    for (let i = 0; i <= 20; i++) await frame(i % 2 ? a : b, i)
    await b.handle({ op: 'video-close', path: 'v.mp4' })
    // 16 was kept under 5 and is not under 3: a new decoder reaches it (it never read on to the end).
    assert.deepEqual(await frame(a, 16), await alone.frame(16))
    assert.deepEqual(await frame(a, 21), await alone.frame(21))
  } finally {
    await a.close()
    await b.close()
    await alone.close()
  }
})

test('a decoder that cannot start fails each frame at once, and a gone thread fails the next request', {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  // The clip is probed here; its decoder thread has no ffmpeg on its PATH, so it cannot start. No
  // copy of ffprobe (227 MB here) and no clock margin, which a busy machine missed (#765).
  const noFfmpeg = new URL('./fixtures/no-ffmpeg-video-worker.ts', import.meta.url)
  const v = videoReader(join(clip(), 'v.mp4'), undefined, undefined, noFfmpeg)
  // Each frame fails with the decoder's failure, not a hang, and the thread lives on.
  await assert.rejects(v.frame(0), /could not decode/)
  await assert.rejects(v.frame(1), /could not decode/)
  assert.equal(v.dead, undefined)
  await v.dispose()
  await assert.rejects(v.frame(2), /has stopped/)
})

test('a decoder thread that dies while it is disposed fails nothing, and leaves nothing unhandled', {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const unhandled: unknown[] = []
  const note = (e: unknown) => unhandled.push(e)
  process.on('unhandledRejection', note)
  try {
    const dying = new URL('./fixtures/dying-video-worker.ts', import.meta.url)
    const v = videoReader(join(clip(), 'v.mp4'), undefined, undefined, dying)
    await v.frame(0)
    await v.dispose()
    assert.match(String(v.dead), /has stopped/)
    await new Promise((done) => setTimeout(done, 100))
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', note)
  }
})

test('a decoder thread that never answers its close is stopped, and the dispose ends (#799)', {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const silent = new URL('./fixtures/silent-video-worker.ts', import.meta.url)
  const v = videoReader(join(clip(), 'v.mp4'), undefined, undefined, silent)
  await v.frame(0)
  const warned: string[] = []
  const warn = console.warn
  console.warn = (m: string) => warned.push(m)
  try {
    const start = performance.now()
    await v.dispose()
    assert.ok(performance.now() - start < 15_000)
  } finally {
    console.warn = warn
  }
  assert.match(String(v.dead), /has stopped/)
  assert.match(warned.join(' '), /did not close in 5 s/)
})

const key = (c: string) => c.repeat(64)
const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill)

test('hosts putting the same entry at once all succeed, and it reads whole', async () => {
  const root = tempDir('cache')
  const s = createServices(root)
  const puts = Array.from({ length: 8 }, () =>
    s.handle({ op: 'cache-put', hash: key('c'), bytes: bytes(100_000, 7) }),
  )
  await Promise.all(puts)
  assert.deepEqual(await s.handle({ op: 'cache-get', hash: key('c') }), bytes(100_000, 7))
  assert.deepEqual(readdirSync(join(root, '.shaderera', 'cache')), [key('c')])
})

test('past its limit the cache drops the least recently used entries, a get counting as a use', async () => {
  const root = tempDir('cache')
  const s = createServices(root, {}, { cacheLimit: 3000 })
  const dir = join(root, '.shaderera', 'cache')
  const put = (c: string) => s.handle({ op: 'cache-put', hash: key(c), bytes: bytes(1000, 1) })
  const get = (c: string) => s.handle({ op: 'cache-get', hash: key(c) })
  // a, b and c put in that order, a minute apart: a is the oldest.
  for (const [i, c] of ['a', 'b', 'c'].entries()) {
    await put(c)
    const at = new Date(Date.now() - (3 - i) * 60_000)
    utimesSync(join(dir, key(c)), at, at)
  }
  // Another host is writing an entry: its temporary file is never counted or removed.
  writeFileSync(join(dir, `${key('e')}.99999`), bytes(5000, 2))
  // Using a makes b the least recently used.
  assert.deepEqual(await get('a'), bytes(1000, 1))
  await put('d')
  assert.equal(await get('b'), null)
  for (const c of ['a', 'c', 'd']) assert.deepEqual(await get(c), bytes(1000, 1), c)
  assert.ok(existsSync(join(dir, `${key('e')}.99999`)))
  // The film makes b again, and it is kept: the newest are kept, the total stays under the limit.
  await put('b')
  assert.deepEqual(await get('b'), bytes(1000, 1))
  const kept = readdirSync(dir).filter((n) => /^[0-9a-f]{64}$/.test(n))
  assert.equal(kept.length, 3)
})

test('a put removes a half-written file a killed host left over an hour ago, never a fresh one', async () => {
  const root = tempDir('cache')
  const s = createServices(root)
  const dir = join(root, '.shaderera', 'cache')
  await s.handle({ op: 'cache-put', hash: key('a'), bytes: bytes(1000, 1) })
  const old = join(dir, `${key('b')}.11111`)
  const fresh = join(dir, `${key('c')}.22222`)
  writeFileSync(old, bytes(5000, 2))
  writeFileSync(fresh, bytes(5000, 2))
  const at = new Date(Date.now() - 61 * 60_000)
  utimesSync(old, at, at)
  await s.handle({ op: 'cache-put', hash: key('d'), bytes: bytes(1000, 1) })
  assert.equal(existsSync(old), false)
  assert.equal(existsSync(fresh), true)
})

test('an entry larger than the limit is kept alone, and the limit comes from the environment', async () => {
  const root = tempDir('cache')
  const s = createServices(root, {}, { cacheLimit: 1500 })
  await s.handle({ op: 'cache-put', hash: key('a'), bytes: bytes(1000, 1) })
  await s.handle({ op: 'cache-put', hash: key('b'), bytes: bytes(2000, 1) })
  assert.equal(await s.handle({ op: 'cache-get', hash: key('a') }), null)
  assert.deepEqual(await s.handle({ op: 'cache-get', hash: key('b') }), bytes(2000, 1))
  assert.equal(cacheLimit({}), 1024 * 1024 * 1024)
  assert.equal(cacheLimit({ SHADERERA_FILM_CACHE_MB: '200' }), 200 * 1024 * 1024)
  assert.throws(() => cacheLimit({ SHADERERA_FILM_CACHE_MB: 'lots' }), /SHADERERA_FILM_CACHE_MB/)
})

test("a clip's longest keyframe gap is known once its decoder read the packets to seek", {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const root = tempDir('video')
  // x264's default GOP (250) on 90 frames at 10 fps: one keyframe, 8.9 s before the last frame.
  const args = ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=10', '-frames:v', '90']
  const file = join(root, 'v.mp4')
  spawnSync('ffmpeg', [...args, '-pix_fmt', 'yuv420p', file])
  const v = videoReader(file)
  try {
    // From frame 0 on, nothing is seeked.
    await v.frame(0)
    await v.frame(1)
    assert.equal(keyGaps.get(file), undefined)
    // A decoder started past frame 0 reads the packets.
    await v.frame(80)
    assert.ok(Math.abs((keyGaps.get(file) ?? 0) - 8.9) < 1e-6, String(keyGaps.get(file)))
  } finally {
    await v.dispose()
  }
})

test("a draft's clips come scaled as its frame is, from a decoder of their own", {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const root = clip()
  const full = createServices(root)
  const draft = createServices(root, {}, { videoScale: 0.5 })
  const mean = (px: Uint8Array) => px.reduce((n, v, i) => (i % 4 === 3 ? n : n + v), 0) / px.length
  try {
    const open = (s: ReturnType<typeof createServices>) =>
      s.handle({ op: 'video-open', path: 'v.mp4' })
    const colour = { matrix: 'bt601', range: 'limited', chroma: 'left' }
    assert.deepEqual(await open(full), {
      width: 64,
      height: 36,
      fps: 10,
      frames: 8,
      bits: 8,
      colour,
    })
    assert.deepEqual(await open(draft), {
      width: 32,
      height: 18,
      fps: 10,
      frames: 8,
      bits: 8,
      colour,
    })
    const frame = (s: ReturnType<typeof createServices>) =>
      s.handle({ op: 'video-frame', path: 'v.mp4', index: 3 }) as Promise<Uint8Array>
    const [big, small] = [await frame(full), await frame(draft)]
    assert.equal(big.length, 64 * 36 * 4)
    assert.equal(small.length, 32 * 18 * 4)
    // The same picture, scaled by the decoder: the colours on the whole are the same.
    assert.ok(Math.abs(mean(big) - mean(small)) < 4, `${mean(big)} vs ${mean(small)}`)
    // Two decoders, one a size: neither gives the other's frames.
    assert.equal(clipDecoders().length, 2)
    const planes = (await draft.handle({
      op: 'video-frame',
      path: 'v.mp4',
      index: 3,
      format: 'yuv420p',
    })) as Uint8Array
    assert.equal(planes.length, 32 * 18 * 1.5, 'yuv420p scaled too')
  } finally {
    await full.close()
    await draft.close()
  }
})

test('a clip asked at a maxSize comes at that size from a decoder of its own, as ffmpeg scales it, with a draft on top (#507)', {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const root = clip()
  const file = join(root, 'v.mp4')
  const hosts = [createServices(root), createServices(root)]
  const draft = createServices(root, {}, { videoScale: 0.5 })
  const [a, b] = hosts as [ReturnType<typeof createServices>, ReturnType<typeof createServices>]
  /** Frame 3 of v.mp4 straight from ffmpeg, scaled as the decoder scales (decoder.ts). */
  const direct = (w: number, h: number, format: 'rgba' | 'yuv420p') =>
    new Uint8Array(
      spawnSync(
        'ffmpeg',
        [
          ...['-v', 'error', '-i', file, '-vf'],
          `select=eq(n\\,3),scale=w=${w}:h=${h}:${
            format === 'rgba'
              ? 'flags=area+accurate_rnd+full_chroma_int:in_color_matrix=auto:in_range=auto:out_range=full,format=rgba'
              : 'flags=area:out_color_matrix=bt601:out_range=tv:out_chroma_loc=left,format=yuv420p'
          }`,
          ...['-fps_mode', 'passthrough', '-f', 'rawvideo', '-'],
        ],
        { maxBuffer: 1 << 24 },
      ).stdout,
    )
  try {
    const open = (s: typeof a, maxSize?: number) =>
      s.handle({ op: 'video-open', path: 'v.mp4', maxSize }) as Promise<{
        width: number
        height: number
      }>
    const frame = (s: typeof a, maxSize?: number, format?: 'rgba' | 'yuv420p') =>
      s.handle({
        op: 'video-frame',
        path: 'v.mp4',
        index: 3,
        maxSize,
        format,
      }) as Promise<Uint8Array>
    // 64×36 at 20: the long side 20, the short 11 (11.25 rounded); within 64, its own size.
    const small = await open(a, 20)
    assert.deepEqual([small.width, small.height], [20, 11])
    const own = await open(a, 64)
    assert.deepEqual([own.width, own.height], [64, 36])
    // A draft scales the asked size by its own on top: 10×6 (5.5 rounded up).
    const drafted = await open(draft, 20)
    assert.deepEqual([drafted.width, drafted.height], [10, 6])
    // The bytes ffmpeg's area scale gives, in both formats, the same from two hosts and again.
    const rgba = await frame(a, 20)
    assert.equal(rgba.length, 20 * 11 * 4)
    assert.deepEqual(rgba, direct(20, 11, 'rgba'))
    assert.deepEqual(await frame(b, 20), rgba, 'another host, the same bytes')
    const planes = await frame(a, 20, 'yuv420p')
    assert.equal(planes.length, 20 * 11 + 2 * 10 * 6)
    assert.deepEqual(planes, direct(20, 11, 'yuv420p'))
    assert.deepEqual((await frame(draft, 20)).length, 10 * 6 * 4)
    // Two sizes and two formats of one clip in this process: a decoder each, and the draft's.
    assert.equal((await frame(a)).length, 64 * 36 * 4)
    assert.equal(clipDecoders().length, 4)
    await a.close()
    await b.close()
    // Closed and opened again: the same bytes.
    assert.deepEqual(await frame(b, 20), rgba, 'again after close')
  } finally {
    for (const s of [...hosts, draft]) await s.close()
  }
})

test('footage of more than 8 bits is noted with whether every open declared its space, and the bits its frames were read at (#575)', {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const root = clip()
  spawnSync('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=10', '-frames:v', '2'],
    ...['-c:v', 'ffv1', '-pix_fmt', 'yuv420p10le', join(root, 'ten.mkv')],
  ])
  const s = createServices(root)
  const noted = () => [...deepFootage].filter(([file]) => file.startsWith(root)).map(([, f]) => f)
  try {
    await s.handle({ op: 'video-open', path: 'v.mp4' })
    await s.handle({ op: 'video-open', path: 'ten.mkv', declared: true })
    assert.deepEqual(noted(), [{ bits: 10, declared: true, at8: false, at10: false }])
    await s.handle({ op: 'video-frame', path: 'ten.mkv', index: 0, format: 'yuv420p10' })
    assert.deepEqual(noted(), [{ bits: 10, declared: true, at8: false, at10: true }])
    // Another host's open without a declaration, and an RGBA frame: both stay noted.
    await s.handle({ op: 'video-open', path: 'ten.mkv' })
    await s.handle({ op: 'video-frame', path: 'ten.mkv', index: 0 })
    await s.handle({ op: 'video-open', path: 'ten.mkv', declared: true })
    assert.deepEqual(noted(), [{ bits: 10, declared: false, at8: true, at10: true }])
  } finally {
    await s.close()
  }
})

test('a clip asked for in two formats runs a decoder for each, and one with alpha refuses yuv420p and yuv420p10', {
  skip: !ffmpeg && 'no ffmpeg',
  timeout: 30_000,
}, async () => {
  const root = clip()
  spawnSync('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=10', '-frames:v', '2'],
    ...['-c:v', 'png', '-pix_fmt', 'rgba', join(root, 'alpha.mov')],
  ])
  const s = createServices(root)
  try {
    const before = clipDecoders().length
    const rgba = (await s.handle({ op: 'video-frame', path: 'v.mp4', index: 1 })) as Uint8Array
    const yuv = (await s.handle({
      op: 'video-frame',
      path: 'v.mp4',
      index: 1,
      format: 'yuv420p',
    })) as Uint8Array
    const ten = (await s.handle({
      op: 'video-frame',
      path: 'v.mp4',
      index: 1,
      format: 'yuv420p10',
    })) as Uint8Array
    assert.deepEqual(
      [rgba.length, yuv.length, ten.length],
      [64 * 36 * 4, 64 * 36 * 1.5, 64 * 36 * 3],
    )
    assert.equal(clipDecoders().length - before, 3)
    await s.handle({ op: 'video-close', path: 'v.mp4' })
    assert.equal(clipDecoders().length, before, 'both closed')
    await assert.rejects(
      s.handle({ op: 'video-frame', path: 'alpha.mov', index: 0, format: 'yuv420p' }),
      /alpha.*rgba/,
    )
    await assert.rejects(
      s.handle({ op: 'video-frame', path: 'alpha.mov', index: 0, format: 'yuv420p10' }),
      /alpha.*yuv420p10.*rgba/,
    )
    assert.equal(
      ((await s.handle({ op: 'video-frame', path: 'alpha.mov', index: 0 })) as Uint8Array).length,
      64 * 36 * 4,
    )
  } finally {
    await s.close()
  }
})
