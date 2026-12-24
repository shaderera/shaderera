# Speed: expensive films, footage and stills

For requests about a film whose frames take seconds, that is rendered partly outside the host,
or that puts footage and stills on screen. The reference is `docs/cli.md` (`render`) and
`docs/participants/webgpu.md`.

## Expensive films

A film whose frames take seconds, or that is rendered partly outside the host, needs a few flags
that already exist. Use them, and tell the person what is running and how far it is: a long
command that prints nothing looks frozen.

- **Keep `open` light.** `open` runs in every host: each `--workers` host of a render, each chunk,
  each `still`, `check` and `review`. Work only `audio()` needs (a music bed made in code, a mix)
  goes in `audio()`, which runs once and only when the sound is wanted: a 28-minute film that
  made its bed sample by sample in `open` paid 57 s in every host for frames that never used it.
  Derived bytes that are the same every run (a decoded pyramid, an analysis) go through
  `io.cache`, so they are made once, not once a host.
- **Close each clip when its shot ends.** A clip's decoder holds its buffers until `close()` or
  the end of the render, in every host: a film of about 60 clips that closed none grew to about
  3.5 GB a host and could not run more than three. `frame(i)` after `close()` opens it again, with
  the same bytes.
- **Work from the fastest disk.** The film's files and its decoded stills (`.shaderera/cache`) are
  read from inside the project. When `render`'s time line says the film waits on files, move the
  project to a faster disk, give `io.image` a `maxSize`, and ask for the next shot's stills before
  the shot starts.
- **Per-pixel work on the GPU.** A pass over every pixel in JavaScript (`getImageData`, a loop,
  `putImageData`) cost 51 ms a 1080p frame on a quiet machine and 127 ms on a loaded one; the
  same levels or grade in a WGSL pass over `host.gpu`, or a `post-*` plugin, costs well under one.
  Footage and stills go on the GPU the same way ([below](#footage-and-stills-on-the-gpu)).
- **A heavy Canvas2D film: try `--host browser`.** Canvas2D in the Node host draws on the CPU, and
  the GPU sits idle. Chrome draws it on the GPU: at 2560×1440 on one host, three large blurs took
  36 ms a frame, not 210. Its pixels differ slightly from Node's, so keep the whole film on one
  host (`"host": "browser"` in `shaderera.json`). Try a short window first: a film that drew a
  scaled still and 400 curves on one canvas was refused as not deterministic there, though either
  alone was not. When it is refused, or still slow, move the heavy part to `host.gpu`.
- **Call a heavy WGSL function from one site.** The browser inlines every call, so a large
  function called from several places compiles once per place and a pipeline can take seconds
  before the first frame (`guides/shader-compile.md`).
- **Measure before guessing.** `NODE_OPTIONS=--cpu-prof npx shaderera render --trusted --from 10
  --to 14` writes one `.cpuprofile` for the CLI and one for each host (without `--trusted` a host
  cannot write it): open them in Chrome DevTools, Performance, and see whether the time is in
  `open`, in the film's draw or waiting.
- **Few layers, on the GPU.** Each frame's layers are composited and the frame read back from the
  GPU and handed to the CLI in every host. When `render`'s time line says the compositor and
  readback take most of each frame, return fewer layers, return GPU textures rather than canvases
  (a canvas is uploaded every frame), and use more hosts (`--workers`, below).
- **Check with fewer frames.** `check` renders every timestamp twice; at 5 s a frame, the default
  50 take over eight minutes. `npx shaderera check --samples 4` still compares two orders.
- **Render in the background with progress:** `guides/review.md`.
- **Make a render of more than about half an hour as a plan, on one machine too.** A `render` that
  is stopped, or whose machine restarts, keeps nothing. In a plan the finished chunks stay, so a
  stop costs only the chunk in progress, and the file `assemble` writes is the one `render --job`
  gives:

  ```sh
  npx shaderera job --name film                 # freezes the film as it is now
  npx shaderera plan --job film --chunks 12     # out/film.plan
  npx shaderera render --job film --chunk 0     # then 1, 2, … 11, one after the other
  npx shaderera assemble --plan out/film.plan   # out/film.mp4, with the sound
  ```

  After a stop, `npx shaderera plan --status --plan out/film.plan` lists the chunks still missing,
  each with its command. It takes longer than one `render`: every chunk opens the film again, and
  `assemble` encodes at the end (a 60 s film with almost free frames took 59 s in 6 chunks, 25 s in
  one go). Chunks of a few minutes of rendering each keep that share small. A film with
  `"sequential": true` is different: each chunk first renders every frame before it again, from
  frame 0, so give it few chunks, or one plain `render`. The chunks are lossless and large: `plan`
  estimates them and refuses when the disk has no room. Later edits then render only what they
  changed (`render --reuse --changed`, `docs/delivery.md`), which a plain `render` cannot offer.
- **More hosts on a big machine.** `render` opens at most 4 hosts; when to give more
  (`--workers`) is in `docs/cli.md`, `render`.
- **Bake what the host cannot run.** When a frame needs a program project code may not start (a
  native denoiser that keeps history, a simulation in another tool), or minutes of work that
  another program does better, make those frames a bake: declare it in `shaderera.json` `bakes`
  (the command, its inputs, the folder, how the frames are named; `docs/protocol.md`, "Bakes"),
  run `npx shaderera bake <name>`, and read the frames with `io.bake(name)`. Every command that
  renders refuses a bake whose inputs or frames changed since it was made, and a job pins it.
  Never read such frames with `io.read` and a cache you clear by hand: nothing would tie them to
  the code that made them.
- **Compare a final with what was approved.** Before handing over a final, put it beside the
  approved variant: `npx shaderera still 4 16.9 --variant final --compare animatic --sheet`. It
  writes each pair side by side with PSNR and mean ΔE; it measures and never judges, so look at
  the pairs and say what differs.

## Footage and stills on the GPU

On a film with `host.gpu`, put footage and stills on textures and draw them with a WGSL pass.
Keep Canvas2D for type and small shapes. A footage frame put on a canvas and drawn scaled, or a
large still drawn with `drawImage`, costs time every frame: 10–24 ms to draw an 8000 px still into
1080p (21–51 ms with `'high'` smoothing). Measured at 1080p in Node on 4 hosts, a Canvas2D film
ran at 49 fps on a quiet machine and 22–27 when loaded; the same picture as textures and one WGSL
pass ran at 70 and 48. Type drawn in Canvas2D reaches a WGSL pass as a texture: the
`render-canvas-texture` plugin uploads a canvas or RGBA bytes, reusing one texture per size.

```ts
// in open: a still is written once
still.write(first, image.data as Uint8Array)

// in render(t): the footage frame (frames = videoTexture(device, clip), its Y'CbCr planes
// converted on the GPU), then one pass each into the output texture
const frame = await frames.frame(Math.min(clip.frames - 1, Math.floor(t * clip.fps)))
const encoder = device.createCommandEncoder()
footage.copy(encoder, frame) // copied into the picture, then its mip levels halved
const back = fit(footage, 'cover')
drawFootage(encoder, back.rect, back.lod + 5, 1) // cover, read 32× smaller: a blurred backdrop
const front = fit(still, 'contain', 0.6)
drawStill(encoder, front.rect, front.lod, 0, false) // the whole still, over it
device.queue.submit([encoder.finish()])
return { color: output, alpha: 'premultiplied' }
```

For footage drawn on the GPU, `videoTexture(host.gpu, clip)` from `@shaderera/core/gpu` asks
for the clip's Y'CbCr planes (1.5 bytes a pixel, not RGBA's 4: footage-heavy films render faster)
and converts them on the GPU, the same bytes in every host. Its `frame(i)` gives an `rgba8unorm`
texture of one level, to sample as it is, or to copy into a picture with mip levels as above when
the film scales or blurs it; it is valid until the next `frame()`, so a dissolve between two
frames uses two helpers. Never ask for RGBA frames to write a texture yourself: `check` notes
it. Its pixels are close to `clip.frame(i)`'s RGBA, not equal: switching a film changes its pixels
once. Footage of more than 8 bits (`clip.bits`: phone HEVC, camera log) bands when a grade lifts
or stretches it at 8: `videoTexture(host.gpu, clip, { bits: 10 })` asks for its 10-bit planes
(`yuv420p10`, 3 bytes a pixel) and gives an `rgba16float` texture of R'G'B' code values,
superwhites kept past 1 and no transfer curve, for the grade to read. Say what the file is where
the film opens it, as camera files often do not tag a log curve:
`io.video('assets/a7s.mp4', { transfer: 'slog3', gamut: 'sgamut3cine' })`.
The clip carries it as `clip.space` for the grade (`color-spaces`); the engine converts nothing.
Take it from the camera's settings or the file's tags (phone HDR is usually `hlg` or `pq` with
`rec2020`). `check` warns of a file of more than 8 bits with no `transfer` declared, or read
only at 8 bits. On a host with a GPU, `check` notes a film that opens clips or stills and returns
a canvas layer (with `io.image`'s `maxSize` when a still was asked without one), or asks for
clips' frames as RGBA while it returns GPU layers, and `render`'s time line names the same fix
when the hosts set the pace (the encoder waits on them).

A clip drawn smaller than the frame (a picture in picture, a wall of tiles, a corner insert) is
asked at that size: `io.video('assets/a.mp4', { maxSize: 480 })` decodes its frames with the
long side 480 and the aspect kept, in every format (`clip.width` and `clip.height` say the size),
so the decoder, the hand-over to each host and the upload all pay for 480 px, not 1080p. Pass the
largest size the film ever draws the clip, in output pixels (a push in needs more); a draft
scales it on top. ffmpeg scales it with its `area` filter in the conversion's pass, the same
bytes every time and in both hosts. Each size asked runs a decoder of its own, so ask one size a
clip. Measured on a 1080p clip drawn at 480×270 on a 1080p Canvas2D frame (one host): 45 ms a
frame became 25, the wait on `io.video` 21 ms became 6, and the CLI and host used about 190 MB
less.

`docs/participants/webgpu.md`, "Footage and stills", has the whole film: the WGSL pass, `picture`
(a texture with mip levels), `fit` (cover and contain as a uv rectangle) and `pass`. Never blur by
drawing a frame to a tiny canvas and back up: it is slow, and with `'high'` smoothing its pixels
can depend on what was drawn before.
