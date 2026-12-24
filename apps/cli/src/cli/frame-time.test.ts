import assert from 'node:assert/strict'
import { test } from 'node:test'
import { drawnOn, footageFix, frameTime, frameTimeHint, frameTimeLine } from './frame-time.ts'

test('a render whose own drawing takes each frame while the encoder waits gets the GPU footage hint', () => {
  // 100 frames in 4 s on one host: 40 ms a frame, 31 of them the host's render call (9 of those on
  // io.video), 7 the compositor, readback and hand-off.
  const t = frameTime({
    frames: 100,
    wallMs: 4000,
    writeMs: 40,
    hosts: [{ renders: 108, renderMs: 108 * 31, videoMs: 108 * 9, readMs: 0, composeMs: 108 * 7 }],
  })
  assert.deepEqual(t, {
    frames: 100,
    hosts: 1,
    frameMs: 40,
    renderMs: 31,
    videoMs: 9,
    readMs: 0,
    composeMs: 7,
    encoderMs: 0.4,
    encoderIdle: true,
    drawing: true,
    compositor: false,
    files: false,
  })
  assert.equal(
    frameTimeLine(t),
    'time: 40.0 ms a frame · on the host: drawing 22.0 ms, compositor and readback 7.0 ms, waiting on io.video 9.0 ms, waiting on files 0.0 ms · encoder idle (it took each frame in 0.4 ms and waited for the next)',
  )
  assert.match(
    frameTimeHint(t) ?? '',
    /own drawing.*guides\/speed\.md, "Footage and stills on the GPU"/,
  )
})

test('a render whose compositor and readback take each frame names them, not the drawing', () => {
  // The 1080p dither film of #497: 8 ms a frame, the film's render call 1 ms, the rest on the host
  // composing, reading back and handing the frame over while the encoder waits.
  const t = frameTime({
    frames: 100,
    wallMs: 800,
    writeMs: 50,
    hosts: [{ renders: 100, renderMs: 100, videoMs: 0, readMs: 0, composeMs: 600 }],
  })
  assert.equal(t.drawing, false)
  assert.equal(t.compositor, true)
  assert.equal(
    frameTimeLine(t),
    'time: 8.0 ms a frame · on the host: drawing 1.0 ms, compositor and readback 6.0 ms, waiting on io.video 0.0 ms, waiting on files 0.0 ms · encoder idle (it took each frame in 0.5 ms and waited for the next)',
  )
  assert.match(frameTimeHint(t) ?? '', /compositor and readback take most of each frame/)
  assert.doesNotMatch(frameTimeHint(t) ?? '', /drawing/)
})

test('no hint when the encoder, io.video or other hosts set the pace', () => {
  const hosts = [{ renders: 100, renderMs: 3100, videoMs: 900, readMs: 0, composeMs: 300 }]
  // Writes waited most of the time: the encoder is the slow part.
  const busy = frameTime({ frames: 100, wallMs: 4000, writeMs: 3000, hosts })
  assert.equal(busy.encoderIdle, false)
  assert.equal(busy.drawing, false)
  assert.equal(busy.compositor, false)
  assert.equal(frameTimeHint(busy), null)
  assert.match(frameTimeLine(busy), /encoder busy \(each frame waited 30\.0 ms for it\)$/)
  // Waiting on io.video is most of the render.
  const video = frameTime({
    frames: 100,
    wallMs: 4000,
    writeMs: 10,
    hosts: [{ renders: 100, renderMs: 3100, videoMs: 2500, readMs: 0, composeMs: 300 }],
  })
  assert.equal(video.drawing, false)
  assert.equal(video.compositor, false)
  assert.equal(frameTimeHint(video), null)
  // Two hosts: the drawing and the compositor of one are each under half its share of the time.
  const two = frameTime({
    frames: 100,
    wallMs: 4000,
    writeMs: 10,
    hosts: [
      { renders: 50, renderMs: 200, videoMs: 0, readMs: 0, composeMs: 1800 },
      { renders: 50, renderMs: 200, videoMs: 0, readMs: 0, composeMs: 1800 },
    ],
  })
  assert.equal(two.renderMs, 4)
  assert.equal(two.composeMs, 36)
  assert.equal(two.drawing, false)
  assert.equal(two.compositor, false)
  assert.match(
    frameTimeLine(two),
    /· on each of 2 hosts: drawing 4\.0 ms, compositor and readback 36\.0 ms,/,
  )
  // Nothing rendered (frames rendered elsewhere): no host time to say.
  const none = frameTime({ frames: 0, wallMs: 0, writeMs: 0, hosts: [] })
  assert.equal(none.renderMs, 0)
  assert.equal(none.composeMs, 0)
  assert.equal(frameTimeHint(none), null)
})

test('the hint names the fast way to draw footage when the film has clips or a canvas layer, and nothing on a film without (#508)', () => {
  const drawing = frameTime({
    frames: 100,
    wallMs: 4000,
    writeMs: 40,
    hosts: [{ renders: 100, renderMs: 3100, videoMs: 900, readMs: 0, composeMs: 700 }],
  })
  const compositor = frameTime({
    frames: 100,
    wallMs: 800,
    writeMs: 50,
    hosts: [{ renders: 100, renderMs: 100, videoMs: 0, readMs: 0, composeMs: 600 }],
  })
  const none = {
    clips: false,
    rgba: false,
    canvas: false,
    gpu: false,
    stills: false,
    unsized: false,
  }
  // RGBA footage put on a canvas and returned.
  const slow = { clips: true, rgba: true, canvas: true, gpu: false, stills: false, unsized: false }
  // yuv420p through videoTexture, a GPU layer.
  const fast = { clips: true, rgba: false, canvas: false, gpu: true, stills: false, unsized: false }
  const fix =
    /io\.video clips and returns a canvas layer.*'yuv420p'.*videoTexture.*"Footage and stills on the GPU"/
  assert.match(footageFix(slow) ?? '', fix)
  assert.equal(footageFix(fast), null)
  assert.equal(footageFix(none), null)
  // RGBA footage uploaded as it is, GPU layers returned.
  assert.match(
    footageFix({
      clips: true,
      rgba: true,
      canvas: false,
      gpu: true,
      stills: false,
      unsized: false,
    }) ?? '',
    /RGBA frames while it returns GPU layers: ask for 'yuv420p'/,
  )
  // A canvas of type and no footage: check says nothing, a render's pace names the canvas.
  assert.equal(footageFix({ ...none, canvas: true }), null)
  assert.match(frameTimeHint(drawing, { ...none, canvas: true }) ?? '', /returns a canvas layer/)
  assert.match(frameTimeHint(drawing, slow) ?? '', fix)
  // In the Node host the canvas is drawn on the CPU (#867); footage is not faster in the browser's.
  assert.match(
    frameTimeHint(drawing, { ...none, canvas: true }, true) ?? '',
    /on the CPU, so an idle GPU is expected\. --host browser .*returns a canvas layer/,
  )
  assert.match(frameTimeHint(drawing, slow, true) ?? '', /idle GPU is expected\. The film opens/)
  assert.doesNotMatch(frameTimeHint(drawing, { ...none, canvas: true }) ?? '', /CPU/)
  assert.equal(frameTimeHint(drawing, fast, true), frameTimeHint(drawing))
  assert.match(
    frameTimeHint(compositor, slow) ?? '',
    /fewer layers.*io\.video clips and returns a canvas layer/,
  )
  // The fast film, a film without footage, or no word from a host: the hint as before.
  for (const d of [fast, none, undefined]) {
    assert.equal(frameTimeHint(drawing, d), frameTimeHint(drawing))
    assert.equal(frameTimeHint(compositor, d), frameTimeHint(compositor))
  }
  // No pace set: no hint, whatever the film drew.
  const busy = frameTime({
    frames: 100,
    wallMs: 4000,
    writeMs: 3000,
    hosts: [{ renders: 100, renderMs: 3100, videoMs: 900, readMs: 0, composeMs: 300 }],
  })
  assert.equal(frameTimeHint(busy, slow), null)
})

test('with the encoder idle and no one part leading, footage drawn the slow way still gets its fix (#771)', () => {
  // #434's film: 4 hosts, 31.6 ms a frame; each host draws 36.3 ms, composites 29.3 and waits
  // 45.4 on io.video a frame, none of them half of a host's share.
  const t = frameTime({
    frames: 600,
    wallMs: 600 * 31.6,
    writeMs: 600 * 4.9,
    hosts: Array.from({ length: 4 }, () => ({
      renders: 150,
      renderMs: 150 * 81.7,
      videoMs: 150 * 45.4,
      readMs: 0,
      composeMs: 150 * 29.3,
    })),
  })
  assert.deepEqual([t.encoderIdle, t.drawing, t.compositor], [true, false, false])
  const none = {
    clips: false,
    rgba: false,
    canvas: false,
    gpu: false,
    stills: false,
    unsized: false,
  }
  const hint =
    frameTimeHint(t, {
      clips: true,
      rgba: true,
      canvas: true,
      gpu: false,
      stills: false,
      unsized: false,
    }) ?? ''
  assert.match(
    hint,
    /^The hosts take each frame while the encoder waits\. The film opens io\.video clips/,
  )
  assert.match(hint, /'yuv420p'.*videoTexture.*"Footage and stills on the GPU"/)
  assert.match(
    frameTimeHint(t, {
      clips: true,
      rgba: true,
      canvas: false,
      gpu: true,
      stills: false,
      unsized: false,
    }) ?? '',
    /RGBA frames while it returns GPU layers/,
  )
  // yuv420p through videoTexture already, a canvas without clips, or no word from a host: none.
  for (const d of [
    { clips: true, rgba: false, canvas: false, gpu: true, stills: false, unsized: false },
    { ...none, canvas: true },
    none,
    undefined,
  ])
    assert.equal(frameTimeHint(t, d), null)
  // A busy encoder sets the pace: no hint, however the film drew.
  const busy = frameTime({ frames: 600, wallMs: 600 * 31.6, writeMs: 600 * 20, hosts: [] })
  assert.equal(
    frameTimeHint(busy, {
      clips: true,
      rgba: true,
      canvas: true,
      gpu: false,
      stills: false,
      unsized: false,
    }),
    null,
  )
})

test("how the film drew is any host's, and unknown when a host could not say", () => {
  const d = (o: object) => ({
    drawn: {
      clips: false,
      rgba: false,
      canvas: false,
      gpu: false,
      stills: false,
      unsized: false,
      ...o,
    },
  })
  assert.deepEqual(drawnOn([d({ clips: true }), d({ canvas: true })]), {
    clips: true,
    rgba: false,
    canvas: true,
    gpu: false,
    stills: false,
    unsized: false,
  })
  assert.equal(drawnOn([d({}), {}]), undefined)
})

test('the fix names stills drawn on a canvas layer, and maxSize when one was asked without, and nothing for stills on the GPU (#773)', () => {
  const none = {
    clips: false,
    rgba: false,
    canvas: false,
    gpu: false,
    stills: false,
    unsized: false,
  }
  const stills =
    /io\.image stills and returns a canvas layer.*upload each still once to a GPU texture.*"Footage and stills on the GPU"/
  const size = /without a maxSize: give it the largest size the film draws the still/
  const sized = footageFix({ ...none, stills: true, canvas: true }) ?? ''
  assert.match(sized, /^The film opens io\.image stills/)
  assert.match(sized, stills)
  assert.doesNotMatch(sized, /maxSize|io\.video|yuv420p/)
  assert.match(footageFix({ ...none, stills: true, unsized: true, canvas: true }) ?? '', size)
  // #434's film: a clip and stills on one canvas layer, both named.
  const both =
    footageFix({ ...none, clips: true, rgba: true, stills: true, unsized: true, canvas: true }) ??
    ''
  assert.match(both, /opens io\.video clips and io\.image stills and returns a canvas layer/)
  assert.match(both, /'yuv420p'.*videoTexture.*upload each still once.*maxSize/)
  // Stills uploaded once to a texture, GPU layers returned: none, with a maxSize or without.
  assert.equal(footageFix({ ...none, stills: true, unsized: true, gpu: true }), null)
  const drawing = frameTime({
    frames: 100,
    wallMs: 4000,
    writeMs: 40,
    hosts: [{ renders: 100, renderMs: 3100, videoMs: 0, readMs: 0, composeMs: 700 }],
  })
  assert.match(
    frameTimeHint(drawing, { ...none, stills: true, unsized: true, canvas: true }) ?? '',
    size,
  )
  assert.equal(
    frameTimeHint(drawing, { ...none, stills: true, unsized: true, gpu: true }),
    frameTimeHint(drawing),
  )
  assert.deepEqual(
    drawnOn([{ drawn: { ...none, stills: true } }, { drawn: { ...none, unsized: true } }]),
    { ...none, stills: true, unsized: true },
  )
})

test('hosts closed for memory count only while they worked, so the parts still add up and the hint stays (#868)', () => {
  // Four hosts opened and three closed early on: 80 ms of drawing a frame, most of them on one host.
  const host = (renders: number) => ({
    renders,
    renderMs: renders * 80,
    videoMs: 0,
    readMs: 0,
    composeMs: renders * 2,
  })
  const render = { frames: 300, wallMs: 17700, writeMs: 90 }
  const t = frameTime({ ...render, hosts: [host(210), host(50), host(30), host(10)], closed: true })
  assert.ok(Math.abs(t.hosts - 300 / 210) < 1e-9)
  const sum = (t.renderMs + t.composeMs) / t.hosts + t.encoderMs
  assert.ok(Math.abs(sum - t.frameMs) < t.frameMs / 4, `${sum} of ${t.frameMs}`)
  assert.equal(t.drawing, true)
  assert.match(frameTimeLine(t), / · on each host, 1\.4 at work on average: drawing 80\.0 ms/)
  // None closed: the hosts opened, though their shares differ by a frame.
  const even = frameTime({ ...render, hosts: [host(76), host(75), host(75), host(74)] })
  assert.equal(even.hosts, 4)
  assert.match(frameTimeLine(even), / · on each of 4 hosts: /)
})

test('a film that waits on its files gets their hint, not the one for footage and stills (#874)', () => {
  // The issue's film: a still opened as each shot starts, and next to nothing drawn.
  const t = frameTime({
    frames: 100,
    wallMs: 1690,
    writeMs: 40,
    hosts: [{ renders: 100, renderMs: 1120, videoMs: 0, readMs: 1050, composeMs: 230 }],
  })
  assert.equal(t.readMs, 10.5)
  assert.deepEqual([t.drawing, t.compositor, t.files], [false, false, true])
  assert.match(
    frameTimeLine(t),
    /drawing 0\.7 ms, compositor and readback 2\.3 ms, waiting on io\.video 0\.0 ms, waiting on files 10\.5 ms ·/,
  )
  const stills = {
    clips: false,
    rgba: false,
    canvas: true,
    gpu: false,
    stills: true,
    unsized: true,
  }
  for (const drawn of [undefined, stills]) {
    const hint = frameTimeHint(t, drawn, true) ?? ''
    assert.match(
      hint,
      /^The film waits on its files .*\.shaderera\/cache.*faster disk.*maxSize.*ahead/,
    )
    assert.match(hint, /guides\/speed\.md, "Expensive films"/)
    assert.doesNotMatch(hint, /drawn on the CPU|canvas/)
  }
  // The largest of the parts leads: the drawing here, though the files take their share.
  const drawing = frameTime({
    frames: 100,
    wallMs: 4000,
    writeMs: 40,
    hosts: [{ renders: 100, renderMs: 3500, videoMs: 0, readMs: 1000, composeMs: 200 }],
  })
  assert.deepEqual([drawing.drawing, drawing.files], [true, false])
  // Less the file waits, this drawing no longer leads.
  const even = frameTime({
    frames: 100,
    wallMs: 4000,
    writeMs: 40,
    hosts: [{ renders: 100, renderMs: 3500, videoMs: 0, readMs: 1750, composeMs: 200 }],
  })
  assert.deepEqual([even.drawing, even.files], [false, false])
})
