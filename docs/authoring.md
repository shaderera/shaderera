# Authoring a Shaderera film

For the person and the agent making or revising a film in this project. The project is ordinary
code: `render(t)` in `src/`, metadata in `shaderera.json`, and this project's
ids, params and requirements in its `README.md`. There is no scene format to fill in: the film is
the source. The reference is in `node_modules/shaderera/docs/` (below, `docs/`: the protocol,
determinism, the CLI, MCP, delivery, and `participants/` per renderer); the task checklists are in
`guides/`.

## The loop

1. **Read the brief and keep what it fixes.** Copy, duration, aspect ratio, brand colours, fonts,
   the real product, the renderer and any expert value ("70 mm", "title at 2.4 s") override every
   default here. Ask only for an input whose absence blocks the result, such as the product's
   model or photographs.
2. **Write the source the brief needs.** The project starts empty: `render(t)` in TypeScript,
   WGSL or any library the film calls for. How it looks comes from the brief and the person,
   never from a default of the engine.
3. **Resolve the assets.** Use the real model, images and fonts, with their licences recorded in
   `ASSETS.md` (source, licence, sha256). If the product is missing, say so and stop or design an
   original object openly. Never present a primitive placeholder as the product. Use footage,
   pictures or sounds from outside sources only when the brief or the person asks
   (`guides/footage.md`, `guides/audio.md`).
   A new project has no font: use the brand's font files from the person, otherwise ask (the
   order, and how `io.font` loads one, are in `guides/typography.md`).
4. **Write the direction down** in `DIRECTION.md`, in whatever form the film needs: it guides the
   work, and nothing parses it.
5. **Look early and often:** `npx shaderera still <t>... --sheet`, or MCP's `render_frame` with
   `image: true`.
6. **Revise narrowly** (`guides/revisions.md`), then **verify**: `npx shaderera check`, review
   (`guides/review.md`), then export. Export refuses a source whose frames change with history.

When the person reviews the film in the studio, their comments come at a moment of it: the
`shaderera` skill's `studio.md`, "Working with the person in the studio", is how to wait for
them, fix them and reply.

## Renderers and hosts

A frame is one layer or a stack of them: a canvas, RGBA bytes, or a `GPUTexture` of `host.gpu`
(composited with no copy). Anything that can produce one of those can draw the film, in any mix.

| Renderer | Hosts | Notes |
|---|---|---|
| WebGPU (WGSL) on `host.gpu` | Node (the project's `webgpu` package, Dawn) and the browser | the device is the source's own; return the frame as a texture (`docs/participants/webgpu.md`) |
| three.js `WebGPURenderer` | both | on `host.gpu`, with its frame clock advanced by `t`; the `render-three-host` plugin does this plumbing (`docs/participants/three.md`) |
| Canvas2D | both | `io.canvas`; text through `io.font`, loaded in `open` (`docs/participants/canvas.md`); for type and small shapes, not for footage or large stills (`guides/speed.md`) |
| HTML, CSS, React, GSAP | browser host only | name a `MountDom` module in `shaderera.json` `"dom"`, set `"host": "browser"`, and use `options.dom` as a layer or a texture (`docs/participants/dom.md`) |
| Images, footage, sound made in code | both | `io.image`, `io.video`, `AudioClip.pcm` (`docs/protocol.md`); give `io.image` and `io.video` a `maxSize`, the largest size the film shows the still or the clip, so an 8000 px photo or a 1080p clip drawn small is not decoded and drawn at full size; on `host.gpu`, upload a still once and a footage frame once a frame, and sample them in WGSL (`guides/speed.md`); a film with many clips calls a clip's `close()` when its shot ends, or each decoder holds memory to the end of the render; analysis by a model is decoded once to project files (`docs/analysis.md`) |

## Plugins

Plugins are code that earlier films proved. What you add is copied into the project and is its
own code from then on. The `shaderera-plugins` skill says how to search and add, and how to
recover when a `shaderera` command refuses a project whose `shaderera.json` requires a
package plugin that is not installed. The commands are in `docs/plugins.md`.

What is on the shelf:

- **Plumbing**, which carries no taste. An agent may add one of these instead of writing the same
  plumbing again, and says so, with the command that takes it out (`npx shaderera remove <name>`):
  - `audio-beat-clock`: measure a song (tempo, bars, onsets, bands), and a clock;
  - `audio-filters`: a one-pole low-pass, the RBJ cookbook biquads, a MIDI note's frequency and
    a fade to zero, for sound made in code;
  - `audio-pcm-mix`: sound made in code placed at film seconds with a gain and a constant-power pan,
    seeded noise, a peak, NaN and DC check, and core's `Pcm` for `audio()`;
  - `motion-eases`: eases, clamp, lerp, the progress of t through a span, an envelope over hits;
  - `motion-lottie-read`: a Lottie file's keyframes read as written, and a property's value at t with its own curves;
  - `motion-gltf-clips`: a glTF file's animation clips read as written, and a channel's value at t by the glTF spec;
  - `motion-random`: seeded random numbers, a hash of an integer (the same in WGSL) and a stream;
  - `audio-listen`: the takes of a recording that match a description, heard by CLAP, each
    landed by its peak on a hit point;
  - `audio-pcm-bake`: sound made in code baked once to an .m4a, refused in `open` when its code,
    inputs, seed or duration change;
  - `text-timed-cues`: lyrics and subtitles (LRC, SRT, VTT, Whisper or STT JSON), the line and word at t;
  - `text-fit`: the size that fits a width, word wrap (Thai too), a line's width at a tracking, the lines as text runs for review;
  - `motion-shot-list`: film time to shots, the transition's progress and the source frame at t;
  - `render-three-host`: three.js on the host's GPU;
  - `render-three-textures`: images from `io.image` as three.js textures and atlases;
  - `image-to-png`: WebP, AVIF, GIF and video frames converted to PNG once (ffmpeg);
  - `render-canvas-texture`: a Canvas2D canvas or RGBA bytes as a GPU texture for a WGSL pass;
  - `composite-blend`: a layer over a base by a W3C blend mode (multiply, screen, overlay, soft light…) or add, with an amount, WGSL and CPU;
  - `composite-matte`: a track matte, one picture's luma or alpha deciding where another shows;
  - `composite-displace`: a displacement map, one picture's channels moving another's pixels by up to an amount in px;
  - `composite-corner-pin`: a picture drawn into four corners on the frame (a projective homography), transparent outside;
  - `color-cdl-files`: ASC CDL files (.cc, .ccc, .cdl) read into the numbers `color-primary` takes, and written back;
  - `color-curves`: RGB curves and hue vs saturation and hue vs hue from points, a monotone cubic, WGSL and CPU;
  - `color-lut`: a person's own .cube LUT or HaldCLUT image read, applied (WGSL and CPU) and written back as .cube;
  - `color-primary`: the ASC CDL, exposure, contrast and white balance (Bradford, from Kelvin), WGSL and CPU;
  - `color-qualifier`: a hue, saturation and luma key to a soft matte, so a grade touches one colour only, WGSL and CPU;
  - `color-spaces`: ACEScct and ACEScc, the camera log curves (S-Log3, LogC3, LogC4, V-Log, Canon Log 3, F-Log2), DaVinci Intermediate and the matrices between gamuts, WGSL and CPU;
  - `analysis-camera-motion`: how the camera moved through a shot (centre, roll, size of view at every frame), measured once from a video as reference tracks;
  - `analysis-reference-tracks`: motion measured from a reference, each element's channels at source time, read with hold or linear;
  - `analysis-scopes`: a frame as scope numbers (levels, waveform, parade, balance, vectorscope) to grade from;
  - `analysis-web-capture`: a web page's motion captured once as reference tracks, on an injected clock, in the person's own Chrome, from the load or a click, hover, leave or scroll; or its style facts at one moment (boxes, computed styles, the fonts each text was drawn with, a screenshot);
  - `post-chain`: a film look's data applied in the right order in one call (decode, white balance and exposure, halation, bloom, tone map, `toSrgb`, a LUT at a strength, grain); the look's numbers are the person's;
  - `render-srgb`: the sRGB transfer functions, display values to linear light and back, WGSL and CPU;
  - `render-gltf-read`: glTF and GLB models read into plain arrays, matrices and materials;
  - `image-fill-holes`: a masked area of a picture filled smoothly from the pixels around it (push-pull), the rest kept bit for bit;
  - `image-fit`: a still into a box of a Canvas2D frame, cover or contain, drawn small the same every time;
  - `image-optical-flow`: the motion between two pictures, per pixel, on the GPU, as a texture of px moved and confidence;
  - `image-regions`: named regions of a photograph (mask, box, centre), from SAM 3.1 (words), SlimSAM in Node (points) or painted masks;
  - `render-gaussian-splats`: Gaussian splats on the host's GPU with a deterministic sort;
  - `render-bvh`: ray queries against a mesh's triangles on the GPU, closest hit and any hit;
  - `text-glyph-points` and `text-glyph-outlines`: text as a point set, or as contours and solids;
  - `review-av-timeline`: the sound and the picture's change on one timeline;
  - `review-shots`: any video measured shot by shot (cuts, camera move, levels, colour);
  - `review-picture-reuse`: the shots that show a picture again, a crop or zoom of it counting;
  - `format-placement-specs`: what placements accept, with sources, as requirements.json data;
  - `asset-provenance`: where each outside file came from, the ASSETS.md table and the credits.
- **Post passes, motion and sound design** are added only when the person asks: `post-blur`,
  `post-bloom`, `post-screen-passes`, `post-paper-edges`, `post-row-glitch`, `post-film-grain`,
  `post-halation`, `color-tonemap`, `post-vignette`, `text-scramble`, `text-glitch-titles`,
  `text-code-wall`, `text-glyph-morph`, `motion-keyframes`, `camera-keyframes`, `camera-shake`,
  `camera-ken-burns`, `format-safe-areas`, `format-broadcast-slate`, `audio-hall-ending`,
  `audio-voice-repace`.
- **Fonts:** `font-ibm-plex-mono`, `font-ibm-plex-sans`, `font-instrument-serif` and
  `font-stix-two-text`.

An agent never searches for plugins or suggests them on its own. The person's word wins: when they,
or the project's CLAUDE.md or AGENTS.md, say not to use plugins (or one of them), write that code
in the film and do not offer plugins again.

Some questions are answered better by a number than by looking at a still. Where a plumbing
plugin already measures it:

- where a face, an eye or a product's label is in a picture, to crop or push in on it:
  `image-regions` gives its box and centre in pixels, so you do not need to draw a grid over the
  picture and guess;
- a frame's levels, clipping, colour cast or skin hue: `analysis-scopes`, and which colour plugin
  does each grading job is in `guides/color.md`;
- whether a sound lands on the picture's change: `review-av-timeline`;
- whether a line fits its width: `text-fit`;
- the cuts, camera moves and pace of a reference video: `review-shots`.

## Make it editable

The CLI and MCP can only show and change what the source exposes.

- **Literals with an `id`.** With `"stamp": true` in `shaderera.json`, an object literal with an
  `id` gets a `source` stamp (`file:line:col`). Return it from `inspect(t)` spread
  (`{ ...headline, box }`), so the stamp survives. Do not spread such a literal into a constructor
  that rejects unknown keys (three.js materials warn `'source' is not a property`).
- **Keep editable values literal.** `at: 2.4` can be found and changed; `at: base + 0.4` cannot.
  Put timing and appearance in data objects and compute from them.
- **Camera keys** are literals in one array: `{ id, at, eye: [x, y, z], target: [x, y, z], fov }`,
  and `inspect(t).camera` reports the keys in effect at t.
- **Say which space** an object lives in when it matters: `space: 'screen'` or `space: 'world'`.
- **Expose timing**, not only content: return the groups that hold `enterAt`, `exitAt` or
  `stagger` so they can be selected and changed.
- **Report text** as runs, `{ id: 'title', text: 'Hello', box: [160, 236, 420, 84] }` (`box` is
  `[x, y, width, height]` in frame pixels), so review can read it. Any other shape is skipped with
  no warning (`docs/protocol.md`, "Text runs"). `still --object <id>` finds a run by its `box`;
  add a `bbox` (same form) to anything else that should be looked at closely.
- **Params** are a JSON Schema in `shaderera.json` with titles and good defaults, for the few
  controls a non-programmer wants. If a param overrides a literal, say so in the README.
- **Variants** (`16:9`, `9:16`, a cutdown) are outputs the film lays itself out for. The source
  is opened with the variant's size in `host.manifest` and its name in `host.variant`
  (`undefined` for the manifest's own output): lay out by the name, not by guessing from the
  width and height.
- **`pick(t, x, y)`** returns `{ id, point? }` through the camera in effect, so a click selects.

## Keep it deterministic

`render(t)` is a function of `t`, the params and `host.seed`: no clocks, no `Math.random()` in
`render` (a hash of the frame instead), every asset awaited in `open`. `npx shaderera check`
renders sampled frames in two orders and compares them; export repeats the check on one frame a
second of film (8 frames at most for a `sequential` source). `npx shaderera still --diff <t>`
renders one t again after a far-away frame, for a frame that depends on history. The causes and
fixes are in `docs/determinism.md`; each renderer's traps (three.js's frame clock, readback rows
padded to 256 bytes, multisampling with blending on Dawn) are in its `docs/participants/` page.
Canvas2D pixels differ slightly between the browser and Node: export a film from one host.
A canvas kept across frames and drawn on at `imageSmoothingQuality = 'high'` keeps a trace of
the previous frame: clear it first.

- **A GPU scatter** (many writes to one pixel or cell) with float blending depends on the order
  the GPU runs it: accumulate with integer atomics.
- **WGSL traps:** `target` is a reserved word. Keep TypeScript and WGSL struct sizes in step and
  write the stride down. Guard `normalize` of a zero vector and `pow` of a negative base.

## Speed and HDR10

A film whose frames take seconds, or that is rendered partly outside the host (a bake), or that
puts footage and stills on screen: `guides/speed.md`. HDR10 delivery: `docs/delivery.md`,
"HDR10".

## Before you finish

Three different questions, never one score:

- **Technical:** `npx shaderera check`, `npx shaderera review` (add `--json` for one envelope an
  agent reads), export, and any measure scripts written for the project.
- **Brief:** does it keep the brief's content, brand and constraints, and follow `DIRECTION.md`?
  Declare what is fixed in `requirements.json`: review judges only what it declares.
- **Visual:** people look at the principal frames, a contact sheet and the playback. A passing
  check never certifies beauty. `guides/review.md` has the loop.
