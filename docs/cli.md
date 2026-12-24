# CLI

```
shaderera <command> [--root <dir>] [--variant <name>] [--host node|browser] [--trusted] [--timeout <s>] [options]
```

| Command | What it does |
|---|---|
| [`inspect`](#inspect) | the source's state at t, a value at every frame, or element tracks against reference tracks |
| [`check`](#check) | render each t twice in two orders and compare |
| [`still`](#still) | stills of any moment, a close look, a contact sheet |
| [`render`](#render) | export an mp4 or a ProRes mov (a png job: frames, `audio.wav`, `delivery.json`) |
| [`save`, `versions`, `undo`, `restore`, `diff`, `prune`, `job`](#versions-and-jobs) | revisions and frozen render jobs |
| [`comments`](#comments) | the comments the person leaves on the film: read, add, reply, resolve, wait for the next |
| [`deliver`](#deliver) | a batch of every variant × locale into `out/deliveries/<batch>/` |
| [`plan`, `assemble`](#plan-render---chunk-assemble) | render a job in chunks: on several machines, or a long render that must survive a stop |
| [`reexport`](#reexport) | a job's sound on a delivered file's own picture, or its caption sidecars, with no frame rendered |
| [`handoff`](#handoff) | a frozen project, its job and `REPRODUCE.md` in `out/handoff/<job>/` |
| [`review`](#review) | principal frames, a contact sheet and technical checks |
| [`bake`](#bake) | run a bake's command and stamp the frames it made outside the host |
| [`doctor`](#doctor) | what this machine and project have and lack |
| [`activity`](#activity) | what the CLI, the agent and the studio did in this project, and a note of your own |
| [`search`, `info`, `add`, `remove`, `publish`](#plugins) | find, copy in, remove and publish plugins |
| [`login`, `whoami`, `logout`, `share`, `fork`](#shadereracom-login-whoami-logout-share-fork) | send a film to shaderera.com, and fork one from there |
| [`studio`, `telemetry`](#studio-telemetry) | the local bridge of the studio page on shaderera.com, and its telemetry switch |
| [`mcp`](#mcp) | serve the CLI as MCP tools over stdio |

`shaderera` alone prints the commands a person starts with (`check`, `still`, `render`, `studio`)
and where the rest are. `shaderera help` or `shaderera --help` prints the whole usage; `shaderera help <command>`
or `shaderera <command> --help` (or `-h`) prints that command's lines of it (`comments`: its own
usage, every form). A name that is no command exits 2 with `shaderera: Unknown command: <name>.` on
stderr, and the nearest command when one is within two letters (`Did you mean still?`). A flag the
command does not take exits 2 the same way, with the nearest flag its help names: `Unknown flag
--sheeet for still. Did you mean --sheet? (shaderera still --help)`; a negative time (`still -1`)
says that times start at 0.

## Common flags

- **`--root <dir>`**: where to start looking for `shaderera.json`. Default: the working
  directory. The CLI walks up to the nearest directory that has one, so it works from `src/`.
  None up to the root says how to start one (`npx create-shaderera@latest <dir>`). A
  `shaderera.json` or `requirements.json` that starts with a BOM (PowerShell's `Set-Content
  -Encoding utf8` writes one) is read as if it did not.
- **`--variant <name>`**: open the project as one of its `variants`. An unknown name is refused,
  naming the declared one it most likely meant: the one with the same numbers (`16:9`, `Did you
  mean cover-16x9?`), else one within two letters.
  In the files named after it (`out/<project>-<variant>.mp4`, `out/stills/<variant>-<t>.png`,
  `out/review/<variant>/`), what a file name cannot hold becomes `_`: `16:9` is `16_9`.
  `main` names the manifest's own output, as in `deliver`. The source gets the name as
  `host.variant` ([protocol.md](protocol.md#shadererajson)). One film made in 16:9 and 9:16 at
  once: [guides/formats.md](guides/formats.md#one-film-in-169-and-916-at-once).
- **Several variants** (`check`, `still`, `review`): `--variant 16:9,9:16`, or `--variants
  16:9,9:16`, or `--variants all` (`main` and every variant the manifest declares; main is left out when a variant has its
  width, height, fps, duration and params, and `main = <variant>` is printed once, `main` in
  `--json`). Each variant
  opens its own host and they run at once. The lines are printed under each variant's name, in
  the order given; with `--json` the result is `{ "variants": [{ "variant": "16:9", ... }] }`, each
  entry the command's own result (or `error`), and each finding names its variant as `output`. One
  that fails to run is reported and the others finish; the exit code is the worst of them. A
  `review --out <dir>` puts each variant in `<dir>/<variant>/`.
- **`--host node|browser`**: overrides the manifest's `host` for this run. A project with `dom`
  cannot be run with `--host node`. The browser host is not faster for footage: decoding 1080p
  alone ran at 42 fps in it and 70 in Node. It is often faster for a film drawn in Canvas2D, which
  Chrome draws on the GPU and Node on the CPU ([Expensive films](guides/speed.md#expensive-films)).
- **`--trusted`**: run the project without Node's permission model
  ([where project code runs](determinism.md#where-project-code-runs)). Given by the person running
  the command; a project cannot declare it.
- **`--timeout <s>`**: how long a call to the source may go without a sign of work before its
  process is stopped, the error naming the call and its t (`took longer than 60000 ms on render at
  t = 1 s without a sign of work`). By default the source's open may take 600 s, and a call after
  it 60 s of silence: the clock starts again at each frame a sequential source steps through and
  each request the source makes (a video or bake frame, the cache), so a frame that never settles
  fails in a minute and one that keeps working does not. A call that makes a pipeline (a first
  frame, often: Dawn's compile can take minutes, a path tracer's took about 165 s), the reopen
  after a lost GPU device and every call on a software adapter have the 600 s, and every call at
  least 10 times the host's slowest so far. The browser host sees no work inside the page: its
  first call, a sequential source's calls and a software adapter's have 600 s, and the others a
  minute or 10 times the slowest. With `--timeout`, the open and every call have that long. In the
  browser host it bounds every DevTools call.

The commands that render the source (`check`, `inspect`, `still`, `render`, `review`) also take:

- **`--param k=v`** (repeatable): a param over the defaults and the variant's; the value is JSON
  when it parses (`--param count=4096`, `--param look=ascii`). A name the manifest's `params`
  schema does not declare is refused: `Unknown params: x. shaderera.json declares a, b.` So is a
  name it lists in `required` that has no value (`Missing params: title. …`), and a value whose
  JSON type is not its property's `type` (`Param speed is a number, not "fast".`); no other
  keyword is checked. `render --job` refuses it: a job froze its params.
- **`<t>...`** or **`--time <s>`** (repeatable): times in seconds, inside the film: from 0 up to
  but not including the duration (the last frame is at duration − 1/fps). `inspect` takes one,
  `still` any number; the others take none and refuse them.

The project's own console output goes to stderr, so stdout carries only the command's result. An
error in the film's code says where in its source: a throw as `render(3) threw: boom
(src/composition.ts:26)` or `open() threw: …`, a syntax error with Vite's `─[ file:line:col ]`, a
missing default export as `src/composition.ts has no default export: end it with export default
open.`; its finding carries `file`, `line` and, for a render, `t`. Set `SHADERERA_DEBUG=1` to print
a full error with its stack, mapped to the source.

While `render`, `render --chunk` or `assemble` hands frames to ffmpeg, an ffmpeg that exits
before the last frame (even with 0, as it does when it runs out of memory reading its input) fails
the command with its last lines, and one that reads nothing for 300 seconds while a frame waits
fails it as stalled. `SHADERERA_FFMPEG_STALL` sets those seconds.

A film's `io.cache` keeps its bytes in the project's `.shaderera/cache/`, at most 1 GiB:
`SHADERERA_FILM_CACHE_MB` sets another limit, in megabytes. Past the limit the least recently used
entries are removed, and a film makes an entry again when it asks for it, so deleting
`.shaderera/cache/` is always safe ([protocol.md](protocol.md)).

## Required plugins

Every command that finds a project reads the `requires` in its `shaderera.json`. When the
project requires a `shaderera` range this is not in, or a package plugin that is not installed or
installed in the wrong version, the command refuses the project before anything renders and names
the two ways out:

```
shaderera: This project needs what is not installed (shaderera.json requires):
  - @shaderera/music ^0.1 (not installed)
Fix it one of two ways:
  npx shaderera add @shaderera/music@^0.1   install it
  npx shaderera remove @shaderera/music   stop requiring it, and write your own
```

There is no silent fallback. `npx shaderera doctor` lists the same problem as its `requires` item.

## `inspect`

| Flag | Default | |
|---|---|---|
| `<t>` or `--time <s>` | required | one time, see [the common flags](#common-flags) |
| `--path <p>` | the whole JSON | `a.b`, `a[2]`, `a[id=k5]`, `a["x y"]` |
| `--json` | off | pretty JSON instead of lines (ignores `--path`) |
| `--compare-tracks <file>` | none | instead of a time: the film measured against reference tracks, [below](#measuring-against-reference-tracks) |

One leaf per line, `path value`; arrays of objects with string `id`s are keyed by id. Numbers are
shown to 4 decimals. A source without `inspect` fails with `This source has no inspect(t).`

```
$ shaderera inspect 4.1 --path camera
camera.source src/composition.ts:37:10
camera.id "camera"
camera.eye [3.77, 1.6, 1.337]
camera.target [0, 0.5, 0]
camera.fov 44
camera.between[0] "k4"
camera.between[1] "k5"
```

**A curve.** `inspect --track <path> [--from s] [--to s] [--json]` reads the value at every frame
and, for a number or an array of numbers, its speed per second against the frame before: easing,
holds, overshoot and a stop that comes a frame late read off it without a picture. Below, the
lens changes pace after 4.1 s, as the camera passes keyframes k4 and k5.

```
$ shaderera inspect --track camera.fov --from 4 --to 4.2
4.000  44.1818  speed 1.8182/s
4.033  44.1212  speed 1.8182/s
4.067  44.0606  speed 1.8182/s
4.100  44  speed 1.8182/s
4.133  43.9697  speed 0.9091/s
4.167  43.8939  speed 2.2727/s
```

### Measuring against reference tracks

When a film copies a reference's motion one to one, `inspect --compare-tracks <file> --pairs
<file.json>` measures how far each element is from it. The file is a `reference-tracks` artifact,
as [analysis.md](analysis.md#reference-tracks) defines it; whatever analyser wrote it. It measures
and never judges: there is no pass or fail, and it exits 0 unless an input is bad (2). It has no
gate yet: one would be declared in `requirements.json` when it is built.

| Flag | Default | |
|---|---|---|
| `--compare-tracks <file>` | none | the `reference-tracks` file. Not with times, `--track` or `--path` |
| `--pairs <file.json>` | required with it | what is compared with what, below |
| `--offset <s>` | 0 | the film is measured at each reference sample's source time minus this. A negative one is written `--offset=-0.2` |
| `--max-shift <n>` | one second of steps | how many steps of the reference's sample interval either way the alignment searches |
| `--floor <change>` | 0 | the change, in the channel's unit, a motion window counts as still |
| `--json` | off | the report below |

- **The file** is refused, naming why, when its `format` or `kind` is another, when a track is
  malformed, and when its source is a file whose sha256 is not the one recorded (its path is read
  from the project's root): motion measured from other bytes. A live page's source has no file to
  check. Fields it does not know are ignored.
- **Pairs are given, never guessed:** a JSON list, each naming a reference track by its `element`
  and `channel`, and what of the film it is compared with, `film`:
  - `{ "path": "objects[id=card].x" }`: the value at an [inspect](#inspect) path, as `--track`
    reads it;
  - `{ "id": "card", "channel": "x" }`: the DOM element with that `data-id`, in the browser host:
    its box as drawn (`x`, `y`, `width`, `height`: the bounding box after transforms, in frame
    pixels from the top-left) or its `opacity` (its own times its parents', 0 when hidden).

  A pair whose track, inspect path or element is not there is refused, naming it. A value that is
  `null` (or missing at a time) on either side is not compared.

  ```json
  [
    { "element": ".card", "channel": "x", "film": { "id": "card", "channel": "x" } },
    { "element": ".dot", "channel": "x", "film": { "path": "objects[id=dot].x" } }
  ]
  ```
- **Times:** the film is measured at each sample's source time minus `--offset`, so no fill
  between samples is chosen. A time within 1 µs of a film frame's time k / fps (the film's fps) is
  read at exactly that frame's time: times are written to 6 decimals, and a jump on frame 40 at
  30 fps, written 1.333333, is read on frame 40, not just before it. Other times are read as
  written. A sample with no film time (before 0, or at or after the film's
  duration) is left out, and each pair says how many and the first and last one's source time: a
  capture includes its end frame while a film's time stops before its duration, and an offset
  moves samples past either end, so the printed `Aligned: --offset=…` can be passed back. A pair
  with no sample in the film's time is refused.
- **Units:** values are compared in the reference's unit. A `css-px` or `source-px` value of the
  film is multiplied by the reference's `frame.width` over the film's width (`x`, `width`,
  `translateX`, `scrollX`) or its height (`y`, `height`, `translateY`, `scrollY`), since `frame`
  is in the tracks' unit; any other channel in those units needs `"axis": "x"` or `"y"` in its
  pair. The report says so in `scaled`. `deg`, `ratio` and any other unit are compared as
  written.
- **Per pair:** the largest and mean |film − reference| over the samples both have; the offset
  that best aligns the two, found as `still --compare-file` finds it, on each side's change from
  the sample before (Pearson correlation within `--max-shift` steps, with the film measured up to
  that many steps past the first and last samples where it has time), or `null` with `why` when
  the samples are not evenly spaced; and each side's motion window (the first and last change
  above `--floor`, and the peak), on the film's times. As with `--compare-file`, a positive shift
  means the reference moves later, and `--offset` plus the shift's seconds reads them aligned: a
  film that moves 2 frames late shows -2. A best shift at the edge of the search, ±`--max-shift`
  steps, is printed with `at the edge of the search, ±N steps: a wider --max-shift may align
  better` in place of `searched ±N`, and a side that never changes more than `--floor` still
  prints its peak and the time of it, `reference still above 30 (peak 23.68 at 0.900 s)`, as
  `--compare-file` does.

With `--json`: `reference` (`kind`, `file`, `source`, `frame`), `film` (`width`, `height`,
`duration`), `offset`, `floor`, and `pairs`, each with `element`, `channel`, `unit`, `film` (the
pair's), `scaled` (null, or `factor`, `axis`, `from` (the film's frame), `to` (the reference's)),
`step` (seconds between samples; null when not evenly spaced), `compared` (samples both have),
`left` (the samples with no film time: `count`, and the `first` and `last` one's source time; null
when none), `difference` (`max` and `mean`, or null), `offset` (`found`: `steps`, `seconds` and
`correlation`, or null with `why`; `maxShift`; `atEdge`, true when the shift found is
±`maxShift` (false when `maxShift` is 0: nothing was searched); `scores`, each shift's
`correlation` and `overlap`), `window` (`film` and `reference`: `first`, `last`, and `peak` with
its `t` and `change`; `first` and `last` null when nothing changes more than `floor`, the peak
still given; null with no change measured) and `samples` (those with film time, each `t` (film), `at`
(source), `reference`, `film` and `difference`).

```
$ shaderera inspect --compare-tracks references/hero.tracks.json --pairs pairs.json --max-shift 4
reference: /work/hero/references/hero.tracks.json, frame 128×72 at pixel ratio 2; film 64×36, 2 s; measured at source time − 0 s
.card x (css-px) vs data-id card x
  scaled: the film's value × 2 (x: 64×36 film to 128×72 reference)
  difference: max 43.52, mean 10.6667 css-px over 15 samples
  film moves 0.900–1.300 s, peak 1.100 s (23.68); reference moves 0.700–1.100 s, peak 0.900 s (23.68)
  offset: aligns best at -2 steps of 0.1 s (-0.2 s, the film 2 steps later, correlation 1.000), searched ±4. Aligned: --offset=-0.2
.dot x (css-px) vs objects[id=dot].x
  scaled: the film's value × 2 (x: 64×36 film to 128×72 reference)
  difference: max 0, mean 0 css-px over 15 samples
  film moves 0.700–1.100 s, peak 0.900 s (23.68); reference moves 0.700–1.100 s, peak 0.900 s (23.68)
  offset: aligns best at 0 steps of 0.1 s (0 s, in step, correlation 1.000), searched ±4
```

The card starts 0.2 s after the reference; the dot is in step.

## `check`

| Flag | Default |
|---|---|
| `--samples <n>` | 50 |
| `--seed <n>` | 1 |
| `--hdr10` | off. Checks the film's HDR10 render ([HDR10](delivery.md#hdr10)): its P010 bytes in two orders, every frame within the mastering display's peak, every layer's `light` one it can carry. Prints the most light it saw |
| `--variant a,b`, `--variants all` | one: each variant in its own host, at once ([several variants](#common-flags)) |
| `--no-types` | off: the types are checked first |

```
$ shaderera check --samples 5
✓ types: no errors (TypeScript 7.0.2)
✓ deterministic: 5 timestamps, two orders, inspect + pixels (49.0 ms/frame)
  preview vs final: mean 0.000, max 0 over 3 t
```

First, once, the project's types: its own `typescript`'s `tsc --noEmit` on its own `tsconfig.json`
(TypeScript 6 or 7; about 1 s on a new project). Each type error is printed with its file and
line and is a `type` finding (`error`, with `file`, `line` and `column`); the frames are still
checked. A project with no `typescript` or no `tsconfig.json` gets one `info` line saying its
types were not checked.

Exit 1 when the types have an error or any timestamp differs. What it does:
[determinism.md](determinism.md#how-check-measures-it).

A clip `io.video` reads whose keyframes are more than 2 s apart gets a note (finding
`keyframes`, `info`): every seek into it decodes from the keyframe before, so `check`, `still`,
the studio scrub and each chunk start pay for the gap. Trim it with a short GOP (`-g <fps>`,
[footage](guides/footage.md)). Only the project's own clips that `check` seeked in are measured,
from the packets it read to seek; with several variants, each clip is noted once, after them.

```
! assets/footage/surf.mp4: keyframes up to 8.3 s apart, so every seek in it (check, still, the studio scrub, a chunk start) decodes up to 8.3 s of frames first. Trim it with a short GOP (-g <fps>, docs/guides/footage.md).
```

A clip of more than 8 bits (`clip.bits`) gets a warning (finding `footage-space`) when the film
opened it without saying its curve (`io.video(path, { transfer, gamut })` with a `transfer`,
[protocol](protocol.md#open-host-and-io)), and another (`footage-bits`) when the film read it
only at 8 bits, so a grade bands. Neither fails the check.

```
! assets/footage/a7s.mp4: 10-bit footage with no colour space declared, so a grade takes its codes for Rec.709 video. Say what it is where the film opens it, from the camera's settings or the file's tags: io.video(path, { transfer, gamut }).
```

On a host with a GPU, a film that draws its footage or stills the slow way gets a note (finding
`footage-draw`, `info`, never a failure) naming the fast way and the speed guide's
[Footage and stills on the GPU](guides/speed.md#footage-and-stills-on-the-gpu): one that opens
`io.video` clips or `io.image` stills and returns a canvas layer (uploaded every frame), or one
that asks for clips' frames as RGBA while it returns GPU layers (`yuv420p` with `videoTexture`
is 1.5 bytes a pixel, not 4). When it asked `io.image` for a still without a `maxSize`, the note
names `maxSize` too. A film without footage or stills, or with them on textures, gets none. With
several variants, each note is given once, after them. `render`'s frame-time advice names the
same fix ([Where the time went](#where-the-time-went)).

```
! The film opens io.video clips and returns a canvas layer, which is uploaded every frame: ask for the clips' frames as 'yuv420p', draw them with videoTexture (@shaderera/core/gpu) on host.gpu, and return GPU textures. See guides/speed.md, "Footage and stills on the GPU".
```

A shader that does not compile fails `check`, `still`, `render` and every other command that
renders, with the compiler's own message, line and column, and the project file and line it found
the code in:

```
shaderera: 1 shader error(s) during this call, so its result is not trusted:
WGSL error in shader "field" at 3:7 (src/field.wgsl:3): 'set' is a reserved keyword
    let set = total + 1.0;
        ^
```

## `still`

Stills of any moment straight from the source, rendered by the same host as `check` and export
(so the same errors fail them), for looking while you work. With `--file`, of a rendered file
instead: the frames as they were encoded.

| Flag | Default |
|---|---|
| `<t>...`, `--time <s>` (repeatable) | the times, see [the common flags](#common-flags): `still 6` fails on a 6 s film |
| `--file <video>` | none: render the source. A rendered file (`out/x.mp4`) instead: each t is the file's frame shown at t, read as `io.video` reads a clip, written as `<name>-<t>.png` beside it in `stills/` (`--out` as below), and the sheet `<name>-sheet.png`. Not with `--variant`, `--compare`, `--region`, `--object`, `--diff` or `--param`, which render the source |
| `--every <s>` | also a frame every s seconds from 0 |
| `--count <n>`, `--from <s>`, `--to <s>` | also n frames evenly from `--from` (0) up to before `--to` (the end): `--from 2 --to 8 --count 12` is every 0.5 s from 2 to 7.5. With `--compare-file` and no `--count`, the span of the clip's frames |
| `--sheet` | also a contact sheet, `<variant>-sheet.png`. With several variants, one sheet of them side by side instead, `<a>-<b>-sheet.png`: a row per t, each variant's frame at the same height (at most 720 px), labelled with its name, t and size, and the safe area requirements.json declares for it drawn as a dashed line. Only the sheet is scaled and drawn on: each still is the same bytes as a still of that variant alone |
| `--columns <n>` | 4 (1 with `--compare-file`): how many frames across the `--sheet` (not the side-by-side one of several variants) |
| `--diff` | render each t again after a far-away frame and count the channels that differ; exit 1 if any does |
| `--out <dir>` | `out/stills/` |
| `--region x,y,w,h` | none. Also writes that part of each still (frame pixels), `<variant>-<t>-<x>_<y>_<w>x<h>@<scale>.png`. With `--compare-file`, the part measured and shown instead (at least 11×11, SSIM's window) |
| `--object <id>` | none. The same, for the inspected object with that id: its `bbox` (`[x, y, width, height]` in frame pixels), which a source reports for what it wants looked at closely, else a text run's `box` |
| `--scale <n>` | 1. Enlarges the part by whole pixels (1 to 16), so each source pixel shows as a block |
| `--compare <variant>` | none. With one `--variant` only. Also renders each t in that variant, with the same `--param`s, and writes the pair side by side, `<variant>-vs-<other>-<t>.png` (the sheet too), with what was measured between them: PSNR over R, G and B (`identical` when the frames are the same) and the mean and largest ΔE (CIEDE2000; about 1 is what an eye can just tell), on frames matted over black as an mp4 shows them. It measures and never judges: no pass or fail. Both variants need one frame size |
| `--compare-file <video\|image>` | none. Measures the film against a reference clip, [below](#measuring-against-a-reference-clip), or a PNG or JPEG at each t, [below that](#measuring-against-a-reference-image). With one `--variant` only; not with `--file`, `--compare`, `--object`, `--diff` or `--scale` |
| `--regions <file>` | none. With `--compare-file`: a regions artifact of the image or clip, or boxes with names ([analysis.md](analysis.md#regions-still-image)); each region is scored apart, at every time. Not with `--region` |
| `--fit stretch\|contain\|cover` | none. With `--compare-file` of another shape than the film's frame (needed then: one of another shape is refused without it): how the reference (and its regions) is fitted to the frame, [below](#measuring-against-a-reference-image) |
| `--heat-map` | off. With `--compare-file <video>`: each time shows the SSIM heat map in place of the difference, as an image's does. It measures nothing more |
| `--offset <s>` | 0. With `--compare-file`: the clip is read at t + offset. A negative one is written `--offset=-0.2`, or it reads as a flag |
| `--max-shift <n>` | one second of steps. With `--compare-file`: how many steps (the time between two times) either way the alignment searches |
| `--floor <level>` | 0. With `--compare-file`: the change a motion window counts as still, in levels (0–255), such as a clip's codec noise |
| `--json` | off. One object: `stills`, each with `t`, `file`, `ms` and what was asked (`part`, `differing`, `compare`: `psnr` (null when identical), `deltaE`, `maxDeltaE`, `differing` pixels), and `sheet`. Several variants: `variants`, one entry each, and the side-by-side `sheet`. With `--compare-file`, the report below |

```
$ shaderera still 1 --variant 16:9,9:16 --sheet
16:9:
  out/stills/16_9-1.000.png  41 ms
9:16:
  out/stills/9_16-1.000.png  39 ms
out/stills/16_9-9_16-sheet.png
```

```
$ shaderera still 0 2.5 --sheet --diff
out/stills/main-0.000.png  13 ms  differing channels after a jump: 0
out/stills/main-2.500.png  10 ms  differing channels after a jump: 0
out/stills/main-sheet.png
```

Before handing over a final, compare it with the variant that was approved:

```
$ shaderera still 4 16.9 --variant final --compare animatic
out/stills/final-4.000.png  212 ms
out/stills/final-vs-animatic-4.000.png  vs animatic: PSNR 38.41 dB, mean ΔE 0.412 (max 6.80), 18342 pixels differ
```

### Measuring against a reference clip

When a film copies a reference one to one, `--compare-file <video>` measures how far it is. It
renders the film's final frames and reads the clip's frames at the same times, as `--file` reads
a file. It measures and never judges: there is no pass or fail, and it exits 0 unless an input is
bad (2). It has no gate yet: one would be declared in `requirements.json` when it is built.
A PNG or JPEG is measured as a still, [below](#measuring-against-a-reference-image); a clip of
one frame in another format is refused: save it as a PNG once.
A clip of constant rate has its frame i read as the frame at i / fps (its `r_frame_rate`). A clip
with a frame more than half a frame from that, such as a screen recording that held a frame, is
read at a variable rate: each frame at its own time from its packets, from the first frame's, and
held until the next frame's (sample and hold, as [analysis.md](analysis.md#time) says). It ends
when its last packet does (the sum of its packets' durations), or at its last frame's time when
the packets have none. A clip with a frame without a time is refused.

- **The times:** those asked for (`<t>...`, `--every`, `--count`), sorted. With none, the clip's
  frames at its own rate (a variable-rate clip's at their own times, so not evenly spaced: give
  `--every` or `--count` to search the offset) from `--from` (the first time the clip has, at or
  after 0) to before `--to` (the end of whichever side ends first). Every time needs a frame of the clip at
  t + `--offset`; one without is refused. The clip's frame at a time is the last at or before it,
  where a time up to 10 µs before a frame's is that frame's: times are written to 6 decimals,
  and 1/30 s written 0.033333 is frame 1.
- **Frame sizes may differ:** each clip frame is matted over black and scaled to the film's frame
  once, with one triangle filter (bilinear, widened when shrinking), the same for every frame.
  The report says so in `scaled`. A clip of another shape than the frame (more than 0.5 %
  apart, `aspect: "stretched"`) is refused unless `--fit stretch`, `contain` or `cover` says
  how to fit it, as an image is fitted, [below](#measuring-against-a-reference-image), and
  recorded the same way in `scaled.fit`; with `contain` or `cover` the film's pixels the clip
  does not cover are masked out of every score, the activity curves too.
- **`--region x,y,w,h`** (the film's frame pixels): only that part of both is measured and shown.
  It must be at least 11×11, SSIM's window.
- **Per time:** PSNR and the mean and largest ΔE, as `--compare` measures them; SSIM on luma and
  the edge score, measured as an image's are ([below](#measuring-against-a-reference-image): the
  same code, window and constants); and each side's **activity**: the mean change from the time
  before (|ΔR|, |ΔG| and |ΔB| in levels, 0–255), which shows timing apart from colour.
- **`--regions <file>`** scores each part apart at every time, as an image's parts are scored:
  boxes with names in the clip's pixels or the film's, or a regions artifact of the clip (its
  `source.sha256` the clip file's, its `width` and `height` the clip's frame), in the form
  [analysis.md](analysis.md#regions-still-image) defines. The same regions at every time: a part
  that moves is not followed.
- **The offset:** the shift of whole steps that best aligns the two activity curves (Pearson
  correlation, searched within `--max-shift`), beside the one applied. A positive shift means the
  clip moves later: `--offset` plus the shift's seconds reads it aligned, and the human output
  prints that as `Aligned: --offset=<s>`. The clip is also read up to `--max-shift` steps beyond
  the first and last times, where it has frames, so each shift is measured over all of them. The times must be evenly spaced for it.
  A best shift at the edge of the search, ±`--max-shift` steps, is printed with `at the edge of
  the search, ±N steps: a wider --max-shift may align better` in place of `searched ±N`: the
  curves may align better further out.
- **The motion window** of each side: the first and last time that changes more than `--floor`,
  and the peak. A rendered film is still at exactly 0; a decoded clip has codec noise, so its
  window at `--floor 0` can be wider than its motion. A side that never changes more than
  `--floor` still prints its peak and the time of it, `reference still above 2 (peak 0.80 at
  1.200 s)`: a floor above the peak shows.
- **Files:** each time's film, clip and difference side by side, `<variant>-vs-<clip>-<t>.png`
  (the difference is |film − clip| per channel, black where they match; with `--heat-map` the
  SSIM heat map in its place, as an image's), and with `--sheet` a
  sheet of them, one a row (`--columns` 1), at most 64 rows spread evenly from the first time to
  the last; every time still has its own PNG.

With `--json`: `reference` (`kind: "clip"`, `file`, `width`, `height`, `fps`, `duration`, `bits` and `colour` as
the decoder read it, `timing`: `constant`, frame i at i / fps, checked, or `variable`, each frame
at its own time, and with `variable` `intervals`: the `smallest` and `largest` time between two
frames, in seconds),
`scaled` (null, or
`from`, `to`, `filter` and `aspect`, and with `--fit` as an image's), `region` (null or the part
measured), `method` and `regions` as an image's, `step` (seconds
between the times; null when not evenly spaced), `floor`, `offset` (`applied` seconds; `found`:
`steps`, `seconds` and `correlation`, or null with `why`; `maxShift`; `atEdge`, true when the
shift found is ±`maxShift` (false when `maxShift` is 0: nothing was searched); `scores`, each shift's `correlation` and `overlap`), `window` (`film` and `reference`: `first`, `last` and `peak` with
its `t` and `change`, on the film's times; `first` and `last` null when nothing changes more
than `floor`, the peak still given; null with one time), `frames` (each `t`, `at` (the
clip's time asked for, t + offset), `frame` (the clip's frame read for it, from 0), `read` (that frame's time on the clip, from its
first frame), `ms`, `psnr` (null when identical), `deltaE`, `maxDeltaE`, `differing`, `ssim`,
`edges` (`agreement`, `film`, `reference`), `regions` (each `id`, `ssim`, `edges`, `deltaE`,
`maxDeltaE`), `activity` with `film` and `reference`, and `file`) and `sheet`.

```
$ shaderera still --compare-file reference/hero.mp4 --sheet
out/stills/main-vs-hero-0.000.png  14 ms  PSNR 30.73 dB, mean ΔE 1.494 (max 32.48), 2248 pixels differ; SSIM 1.000, edges 0.987; change – vs –
…
out/stills/main-vs-hero-1.200.png  1 ms  PSNR 12.70 dB, mean ΔE 12.018 (max 85.33), 2269 pixels differ; SSIM 0.542, edges 0.004; change 3.44 vs 14.84
…
out/stills/main-vs-hero-sheet.png
reference: 64×36 at 10 fps, 2 s
film moves 0.600–1.200 s, peak 0.900 s (13.19); reference moves 0.100–1.800 s, peak 1.200 s (14.84)
offset: applied 0 s; the curves align best at +3 steps of 0.1 s (0.3 s, correlation 0.999), searched ±10. Aligned: --offset=0.3
```

The clip moves 0.3 s late here, and its window at `--floor 0` takes in its codec noise. Read
aligned, `--offset 0.3 --floor 2`, its window is the film's: 0.600–1.200 s. The 2 is this clip's
own measurement, the largest `activity.reference` it shows where it holds still, not a value to
reuse: measure it on each clip.

### Measuring against a reference image

A poster, a screenshot or a website's hero is one image. `--compare-file <png|jpg>` measures the
film's final frame at each time asked for against it. PSNR and ΔE are not enough for a still: a
different font fallback changes every pixel of a line, so the structure and each part are
measured too. It measures and never judges, as with a clip: no pass or fail, exit 0 unless an
input is bad (2).

- **The times:** those asked for (`<t>...`, `--every`, `--count`), at least one: an image has no
  times of its own. `--offset`, `--max-shift`, `--floor` and `--from`/`--to` without `--count`
  read a clip over time and are refused.
- **The image** is decoded as `io.image` decodes it (a JPEG's EXIF orientation is not applied,
  and `reference.orientation` records one that is not upright; a 16-bit PNG is read to 8 bits),
  matted over black (`reference.alpha` says whether that changed any pixel), and scaled to the
  film's frame once as a clip's frames are (`scaled` says so). The report keeps its `sha256`. An
  image of another shape than the frame (more than 0.5 % apart) is refused unless `--fit` says how
  to fit it, and `scaled.fit` records the fit:
  - `stretch` scales it to the frame, its regions too.
  - `contain` scales it by one factor, the largest that fits it whole in the frame, and centres
    it; `cover` by the smallest that fills the frame, centred, so its sides run off it. The
    film's pixels the image does not cover are masked out of every score (PSNR, ΔE, SSIM, the
    edge score and each region's): only the part it covers is measured and shown. `scaled.scale`
    records the factor, `scaled.placed` the part of the frame it covers and `scaled.masked` the
    film's pixels outside it (0 with `cover`). Regions in the image's pixels are placed as the
    image is; every region, and `--region`, is cut to the part it covers.
- **Per time, for the whole frame:** PSNR and ΔE as `--compare` measures them, and:
  - **SSIM** (Wang et al. 2004) on luma (BT.709 weights on the sRGB values, 0–255): a Gaussian
    window of 11 with σ 1.5, K1 0.01, K2 0.03 and L 255, reflected at the frame's edge. The
    frame's score is the SSIM map's mean less a border of 5 pixels, the same number as
    scikit-image's `structural_similarity(gaussian_weights=True, sigma=1.5,
    use_sample_covariance=False, data_range=255)`. 1 is the same structure; SSIM sees light and
    shape, not hue, which ΔE measures.
  - **The edge score:** the Sobel gradient magnitude of each side's luma, and how much of it both
    have: Σ 2·min(film, image) / Σ (film + image). 1 when the edges are the same, 0 when no edge
    of one is where the other has one, and null when neither has an edge there. `film` and
    `reference` are each side's mean magnitude, in levels: a softer line has less.
- **`--regions <file>`** scores each part apart. The file is one of the two forms
  [analysis.md](analysis.md#regions-still-image) defines:
  - a regions artifact of this image (its folder or its `regions.json`, `shaderera.analysis/1`
    of kind `regions`): each region's u8 mask. One of another image (its `source.sha256` or
    size) is refused;
  - or boxes with names (`shaderera.boxes/1`), in the image's pixels or the film's, which
    `width` and `height` say: `{ "width": 1080, "height": 1350, "boxes": [{ "name": "title",
    "x": 80, "y": 120, "width": 900, "height": 200 }] }`.

  Through MCP, `regions.json` and each mask must be in the project: one linked from outside it is
  refused.

  A mask in the image's pixels is scaled to the film's frame with the image's filter, so a mask's
  edge can soften by a pixel. Each region's SSIM is the SSIM map's mean weighted by its coverage
  (every pixel of the mask, near the frame's edge too); its edge score and its mean ΔE are
  weighted the same way, and its largest ΔE is over the pixels it covers. A window near a
  region's edge also sees what is outside it. Not with `--region`.
- **`--region x,y,w,h`** (the film's frame pixels): only that part of both is measured and shown.
  It must be at least 11×11, the window's size.
- **Files:** each time's film, image and SSIM heat map side by side,
  `<variant>-vs-<image>-<t>.png`, and with `--sheet` a sheet of them. The heat map is 1 − SSIM on
  matplotlib's inferno ramp, a fixed scale: black where the structure is the same, pale yellow at
  SSIM 0 or below.

With `--json`: `reference` (`kind: "image"`, `file`, `width`, `height`, `bits`, `sha256`,
`alpha` (whether any pixel is less than opaque, so the matte decided it) and `orientation` (a
JPEG's EXIF orientation when not 1, not applied)), `scaled` (with `fit` when given, and with
`contain` or `cover` `scale`, `placed` and `masked`), `region`,
`method` (how SSIM and the edge score were measured, by name and constant, and `matte: "black"`,
what a pixel less than opaque is matted over), `regions`
(null, or `file`, `kind` (`regions` or `boxes`), `in` (the pixels the file is written in) and
`list`, each region's `id`, `label` (an artifact's), `box` and `area` in the film's frame pixels),
and `frames` (each `t`, `ms`, `psnr` (null when identical), `deltaE`, `maxDeltaE`, `differing`,
`ssim`, `edges` (`agreement`, `film`, `reference`), `regions` (each `id`, `ssim`, `edges`,
`deltaE`, `maxDeltaE`) and `file`) and `sheet`.

```
$ shaderera still 0.9 1.2 --compare-file poster.png --regions poster-boxes.json
out/stills/main-vs-poster-0.900.png  1 ms  PSNR 12.64 dB, mean ΔE 10.684 (max 84.31), 312 pixels differ; SSIM 0.543, edges 0.000
  box: SSIM 0.026, edges 0.000, mean ΔE 73.172 (max 84.31)
  top: SSIM 1.000, no edges, mean ΔE 0.000 (max 0.00)
out/stills/main-vs-poster-1.200.png  0 ms  identical, mean ΔE 0.000 (max 0.00), 0 pixels differ; SSIM 1.000, edges 1.000
  box: SSIM 1.000, edges 1.000, mean ΔE 0.000 (max 0.00)
  top: SSIM 1.000, no edges, mean ΔE 0.000 (max 0.00)
reference: 64×36 image
regions: box, top (boxes in 64×36)
```

The poster is the film's frame at 1.2 s: at 0.9 s the box is not yet where the poster has it.

## `render`

Renders every frame `i / fps` in `[from, to)` at `intent: 'final'`, spread over the workers and
written in order. Every worker opens at once with the first, so a render pays the source's `open`
about once, not once a worker. What each format is, and what was measured:
[delivery.md](delivery.md).

The CLI's process takes every host's frames, hands each to ffmpeg from a thread of its own and
decodes each `io.video` clip once for all hosts in another, so more hosts keep the machine busier.
The default is at most 4: when the host processes sit far below a core each and the machine has
idle cores, `--workers` up to its cores less two renders faster (on a 16-core machine, a 1080p
Canvas2D film with a video: 31 fps on 4, 35 on 12). Chunks on one machine (`plan`, several
`render --chunk`) are not faster than that: each pays its hosts' `open` and the chunks are
assembled after; they are for several machines, or for a long render that must survive a stop: the
finished chunks stay ([delivery.md](delivery.md#rendering-a-job-on-several-machines)).

**Memory.** Each host holds its own copy of the film's pictures, so a film with many large ones can
take several GB a host. When it does, give `io.image` a `maxSize` first: the largest size the film
draws the still. In the Node host a render on the default number of workers looks at the free memory
after its first frames, then at most every 2 s. When less is free than its largest host holds, and
that host holds at least 1 GB, it closes one host once the frames sent to it are written, says so on
stderr, and goes on with the rest; the first host always stays, and the file is the same. With
`--workers <n>` every host stays, and one line on stderr warns. This holds for `render --chunk`,
`render --reuse` and `deliver` too. The browser host gives no figure and macOS does not say how much
is really free, so nothing is closed there. At its end a render prints the most memory a host held
(`memory: 5.7 GB a host at most`; `peakMemory`, in bytes, with `--json`), to plan how many renders
fit at once.

The file is written as `<out>.<pid>.partial` (the render's process id, so two renders to one
`<out>` never share it) and renamed to `<out>` only when it is complete: while a render runs,
`<out>` is the previous film or nothing, never half a film. A render that fails or is
stopped (Ctrl-C, or `render --stop`) leaves no `.partial` and `<out>` as it was, its stems included. When the film is
finished but `<out>` cannot be replaced (on Windows, a player holding it open), the new film is
kept as `<out>.<pid>.partial` and the error says so. A render killed outright (the process ended,
the power cut) cannot clean up: the next render of the same `<out>` removes the `.partial` files
of processes of this machine that no longer run and that ffprobe cannot read (half written); a
finished film kept that way stays, and the render names it. A host error fails the render with
its frame (`Frame 214 (t 7.133 s) failed: …`). With several hosts, a GPU device error (lost,
removed, out of memory) or a host process that crashed in native code, at a frame or while the
hosts open, names the `--workers` used and says to render with fewer: each host holds its own GPU
memory. This holds for `render`, `render --chunk` and `deliver`.

**`render --stop`**, run in the project (or with `--root`), stops every video render,
`render --audio-only` and `render --chunk` running there, as Ctrl-C does: each closes its hosts, leaves no `.partial`, and
fails with `Stopped by render --stop`. It waits for them to end and exits 0, or 1 when one is
still ending after a minute; with none running it exits 0 and says so. A render that runs keeps
`.shaderera/render/<pid>.json` (its pid, a port on 127.0.0.1 and a stop token, readable by the
user only), as `studio --stop` reaches the studio. A png job's handoff and `--reuse` are not
reached; stop those with Ctrl-C.

Nothing is retried unless asked. With `--retries <n>`, `render` (and `render --chunk`) retries a
frame whose host failed in a way a fresh host may not repeat: the host process crashed or exited,
it took longer than `--timeout`, its Chrome closed, or its GPU device was lost or out of memory.
The host is closed, another opened, and the frame rendered again, up to n times a frame. A source's
own error or a shader that does not compile is not retried. `render` and `assemble` also encode
again from the first frame, up to n times, when ffmpeg stalls, runs out of memory or crashes (an
`AVERROR(ENOMEM)` exit, an exit with 0 while frames were still coming, a Windows crash code or a
signal); a bad option or a missing file is not retried. Each retry waits 0.5 s, then twice as long each time, and says why on stderr
(`! Frame 214 (t 7.133 s) failed: … Retry 1/2, on a reopened host, in 0.5 s.`); after the last,
the first error is the one shown. A source gives the same bytes at a time on any host
([determinism.md](determinism.md)), so a retried frame is the frame an uninterrupted render gives.
A png job is the exception: a run that fails keeps its finished frames in `<dir>.partial`, and
`render --job` again continues from the first missing one
([the finishing handoff](delivery.md#the-finishing-handoff-png--wav)).
The file must hold every frame rendered; one ffmpeg finished short is refused.

Every file says which revision made it. `render` saves the project first, as `job` does (the same
files give the same id, so nothing new is saved when nothing changed); `render --job` uses the
job's revision and saves nothing. The id is printed (`revision: <id>`) and written into the file
as its `shaderera_revision` tag, which `ffprobe -show_entries format_tags` shows; `deliver` tags
its files with their job's revision too. A save hashes again only the files whose size,
modification time or inode changed since the last one (`.shaderera/hashes.json`, as git's index
does), and always a file modified within 2 s of when it was last hashed: on a project of several GB
of footage it takes a moment, not the time to read all of it.

A revision holds the project's own files only. A module the film imports through a link (a symlink
or junction, a package linked into `node_modules` from a workspace), from outside the project
(`../../shared/colour.ts`) or from `out/` is drawn but is not part of the revision: two films that
differ only there carry the same id, and neither can be made again from it. `render` and `check`
give a warning (finding `linked-source`) that names those modules, and still pass. Copy them into
the project to keep them. Two cases are not named: a link that leads to another folder of the same
project, and a job rendered in the browser host.

| Flag | Default |
|---|---|
| `--from <s>`, `--to <s>` | 0, `duration`. A window outside the film, or `--to` before `--from`, is refused before anything renders |
| `--out <file>` | `<root>/out/<root folder name>.mp4` (`.mov` for ProRes); a window that is not the whole film adds its seconds, `out/<name>-4.0-6.5.mp4` for `--from 4 --to 6.5`, so it never replaces the full film; a given path is relative to the working directory, and inside the project it must be under `out/` (anything else in the project is saved into each revision). It ends in `.mp4`, `.m4v`, `.mov` or `.mkv` for H.264 (no `.mkv` with `--hdr10` or `--no-edit-list`), in `.mov` or `.mkv` for ProRes; any other name is refused before anything renders, and so it is in `assemble` and `reexport audio`. A png job's is its folder |
| `--format <f>` | `mp4` (H.264); `prores-hq` or `prores-4444` ([ProRes](delivery.md#prores)). A png handoff is a job's: `shaderera job --png` |
| `--master` | off: review quality (crf 16, preset veryfast). On: crf 10, preset veryfast ([quality](delivery.md#quality-and-encoders)) |
| `--crf <n>` | the quality's. A whole number 0–51, lower is better; anything else is refused before anything renders |
| `--bitrate <rate>` \| `--maxrate <rate>` | none: crf. A constant rate such as `15M`, or the crf capped at a rate ([rate control](delivery.md#rate-control)) |
| `--no-edit-list` | off. An mp4 without edit lists ([edit lists](delivery.md#edit-lists)) |
| `--stems` | off. One WAV per clip `group` beside the file ([stems](delivery.md#stems-and-captions)) |
| `--no-audio` | off. No audio stream (a png job: no `audio.wav`) |
| `--audio-only` | off. The mix alone, to `out/<name>.wav`, with no frame drawn ([below](#the-sound-alone)) |
| `--loudness=<LUFS>` | none. Move the mix to a target by one constant gain ([loudness](delivery.md#loudness)). Write it with `=`, since the value starts with a dash |
| `--encoder <name>` | `x264`, `nvenc`, `qsv`, `amf` or `videotoolbox`. A review: the first GPU encoder of those that takes the frame size with this ffmpeg on this machine (with `--bitrate` or `--maxrate`, `nvenc` only), else `x264`; a master: `x264` ([encoders](delivery.md#quality-and-encoders)). `--crf n` gives a GPU encoder cq n + 1 (NVENC: constant QP n + 1). With `--hdr10`: `x265`, `nvenc` or `videotoolbox` (HEVC), `x265` for a master |
| `--draft [height]` | off. 360 px high (or the height given, never above the film's) at the film's full fps, to `out/<name>-draft.mp4` ([below](#a-draft)); refused with a job |
| `--hdr10` | off. An HDR10 mp4 (HEVC Main 10), or with `--format prores-hq\|prores-4444` an HDR10 ProRes mov, of a film whose shaderera.json has `hdr10`, through one lossless chunk ([HDR10](delivery.md#hdr10)); refused without `hdr10`, on ffmpeg before 9.0, on a host without a GPUDevice, and with a job (it froze its range: `job --hdr10`) |
| `--workers <n>` | up to 4, two cores left free, at least 30 frames each; always 1 for a `sequential` source; fewer while it runs when memory runs low ([Memory](#render)), where `--workers <n>` keeps n and warns. Each is its own process, or its own Chrome, with its own copy of the film's pictures: when they do not fit, `io.image`'s `maxSize` is the first thing to try. Each open `io.video` clip holds `2n + 1` frames kept plus `min(2n + 1, 128 MiB / frame)` (at least 1) decoded ahead, a frame being width × height × 4 bytes (1.5 for `yuv420p`, 3 for `yuv420p10`, each a decoder of its own): 9 kept and 9 ahead, about 149 MB, for 1080p on 4 hosts; 9 and 4, about 431 MB, for 4K on 4 hosts |
| `--progress` | off: a terminal gets the progress line at every frame, a pipe (a background run, `--json`) one line every 10 s; on, a pipe gets it at every frame too. Each says the frame, the fps so far and the time left at that pace: `frame 120/600  23.4 fps  0:20 left`; after the last frame, the determinism re-check's frames: `re-checking 12/20` |
| `--job <name\|file>` | none: render the working tree. With a job, its frozen revision, variant, params, seed, window and delivery; `--format`, `--bitrate` and the other delivery flags are then refused |
| `--chunk <i>`, `--plan <dir>` | with `--job`: one chunk of a [plan](#plan-render---chunk-assemble) |
| `--reuse <plan>`, `--changed <from>-<to>[,…]`, `--fix` | with `--job`: a plan that renders only the changed spans and takes every other frame from an earlier plan of the film ([below](#plan-render---chunk-assemble)) |
| `--software-gpu` | off: a host on a software GPU is refused ([below](#a-software-gpu)). On: it renders, and says so on stderr |
| `--retries <n>` | 0: a transient host or encoder failure fails the render. n: retried up to n times with backoff ([above](#render)) |
| `--stop` | renders nothing: stops the renders running in the project ([above](#render)) |

Progress goes to stderr, the result to stdout. Every render prints the file as ffprobe reads it
and, with audio, its loudness measured on the file:

```
$ shaderera render --from 0 --to 0.2 --out out/x.mp4
frame 6/6  24.3 fps
/path/to/project/out/x.mp4
6 frames in 0.3 s on 1 host(s), x264
file: h264 High yuv420p 1920×1080 30 fps, 8.40 Mb/s, aac 48 kHz 2 ch, edit list
audio: -23.0 LUFS, true peak -20.4 dBTP, range 0.0 LU
```

### Where the time went

At its end a render says where each frame's time went: the wall time a frame; on the host, the
film's own drawing (the source's `render` call less its waits on `io.video` frames and on files;
in the Node host also drawing its canvas layers, which Canvas2D there does on the CPU and puts off
until the canvas is read, so an idle GPU is expected for such a film; in the browser host Chrome
draws them later, so that part counts with the compositor), the compositor and readback (from the
end of the render call until the frame's bytes are handed to the CLI: the layers composited, the
frame read back from the GPU and sent over the pipe or POSTed), the `io.video` waits, and the
waits on files; and whether the encoder kept up (it took each frame in at most a quarter of the
time: idle) or set the pace (busy). The waits on files are `io.read`, `io.font`, and what
`io.image`, `io.cache` and `io.bake` read and write, a still the CLI decodes for the hosts
included; a still or a bake frame the host decodes itself (a still too large for the cache) and
`io.cache`'s `make` count as drawing. Waits at the same time count once, as `io.video`'s when one
of its frames is among them. What was asked for ahead counts only in the `render` call it comes in,
and only from when the film's own work first leaves the host free to wait. With several hosts the
host's figures are each host's, so they count once over the hosts (over how many were at work on
average, when some were closed for [memory](#render)). While the encoder is idle, the host's four
over the hosts plus the time each frame waited on the encoder add up to the wall time a frame within
a quarter of it: the rest is the CLI's own work on each frame and, in the browser host, laying out
the film's `dom`, which none of them
counts. A busy encoder sets the pace, and the hosts' work on the next frames overlaps its wait, so
the sum can then be more than the frame. When the encoder is idle and one of the host's parts is
its largest and fills at least half of each host's share of the time, a second line names it: the
film's own drawing points to the speed guide's [Footage and stills on the
GPU](guides/speed.md#footage-and-stills-on-the-gpu), the compositor and readback to [Expensive
films](guides/speed.md#expensive-films) (more hosts, fewer layers), and so do the waits on files
(a faster disk, `io.image`'s `maxSize`, the next shot's stills asked for ahead). On a host with a
GPU, when the film opens `io.video` clips or `io.image` stills, or returns a canvas layer, the
line names the fix `check`'s `footage-draw` note gives (or, for a canvas layer alone, drawing on
`host.gpu` and returning a GPU texture) in place of the drawing's general cause, or after the
compositor's; while the encoder is idle and neither leads (the `io.video` waits are the largest,
or the parts are even), a film that draws its footage that slow way still gets the fix, after "The
hosts take each frame while the encoder waits." The figures start at the first frame written: the
preroll, what the hosts rendered before and the first frame (which compiles the shaders) are left
out. The wall time does include the determinism re-check at the end and ffmpeg's flush. A host
that cannot give its figures leaves them out, never the render:

```
time: 27.1 ms a frame · on the host: drawing 0.9 ms, compositor and readback 22.7 ms, waiting on io.video 0.0 ms, waiting on files 0.0 ms · encoder idle (it took each frame in 3.3 ms and waited for the next)
The compositor and readback take most of each frame while the encoder waits: every frame's layers are composited, read back and handed to the CLI on its host, so more hosts (--workers) on idle cores, fewer layers, and layers as GPU textures rather than canvases make it faster. See guides/speed.md, "Expensive films".
```

With `--json` it is the `frame-time` finding (`info`), whose `measured` holds the figures as JSON:
`frames`, `hosts` (a fraction when some were closed for memory: how many were at work on average),
`frameMs`, `renderMs` (the render call, its waits included), `videoMs`, `readMs`
(the waits on files), `composeMs` (the compositor and readback), `encoderMs`, `encoderIdle`, and
`drawing`, `compositor` and `files` (the part a second line names).
A render of frames made before the encode (`--hdr10`, `assemble`) has none.

A source with `captions()` gets `<name>.srt` and `<name>.vtt` beside the file. A source that is
not deterministic is not exported: `render` deletes the file and exits 1 with the frames that
changed ([determinism.md](determinism.md#export-refuses-a-source-that-fails)). The frames it
renders again are the film's frames 0, n, 2n … (n its frames a second, rounded: one a second of
film) inside the window, the same rule for `render`, `render --from/--to`, each `render --chunk`
and `deliver`. So the whole film and the chunk that hold a window re-check every frame the
window re-checks, and a window shorter than a second may hold none of them. They are split
between the hosts (`--workers`), each re-checking frames another host rendered first in its own
shuffled order, all at once, and the first frame that changed stops them all. A `sequential`
source re-checks 8 frames of that grid at most, spread over the window, so a longer range may not
re-check a frame its window does
([determinism.md](determinism.md#export-refuses-a-source-that-fails)). ffmpeg must be on the PATH:

```
shaderera: render needs ffmpeg on the PATH: install it from https://ffmpeg.org/download.html
```

### A draft

A cut is judged many times before the final. `render --draft` renders it 360 px high (a 1080p
film's pixels cut about 9×), as wide as the film's aspect makes it, at the film's full fps, so
flow, timing and transitions are judged at the speed they will play. `--draft <height>` takes
another height (`--draft 540`); a height at or above the film's own renders at the film's size,
never above it. Each side is rounded to an even number.

```
$ shaderera render --draft
frame 180/180  draft (640×360)  36.7 fps  0:00 left
/path/to/project/out/project-draft.mp4
180 frames in 4.9 s on 4 host(s), nvenc, draft (640×360)
file: h264 High yuv420p 640×360 30 fps, 1.72 Mb/s, no audio, edit list, revision 2c4bbb0ae27e
```

A draft is for flow, timing and transitions. Type sharpness, thin lines, fine texture and colour
banding are checked with a full-size `still` at those moments, never in the draft; the full-size
film is rendered once the cut is approved.

- The source is opened at that size, as a variant of that size would open it: `host.manifest`
  and `options` give the draft's size, and a source that lays itself out from them (as a variant
  needs) draws the same picture, smaller. A source that draws at a size of its own is refused at
  its first frame in the Node host (`A layer's canvas is 1920x1080, but this render (render
  --draft, or review's readback) opened the source at 640x360: …`); the browser host draws such
  a canvas to the frame's size, as it does in any render.
  Nothing is scaled after the render, which would save nothing.
- `io.video` clips come from the decoder scaled as the frame is (`width` and `height` say so), so
  their frames cross to the hosts at the draft's share of the bytes. The decode itself is still
  the file's full size.
- The file is `out/<name>-draft.mp4` (`out/<name>-<variant>-draft.mp4` with `--variant`,
  `out/<name>-draft-4.0-6.5.mp4` for a window), beside the review file and the final, never over
  them.
- It works with `--from`, `--to`, `--variant` and the encode flags. It is never a job: `--job`
  with `--draft` is refused.

Measured on one machine (16 cores, RTX 5070 Ti, other work running on it at the same time), 6 s
1080p films at 30 fps on 4 hosts, the median of three renders: the three.js fixture
`3d-product` rendered its frames in 3.1 s, 1.3 s as a draft (the whole command 10.4 s and 6.6 s,
its build and open the same); a Canvas2D film over a 1080p `testsrc2` clip in 9.0 s, 5.1 s as a
draft (10.1 s and 6.1 s), where decoding the clip at full size is most of what is left.

### The sound alone

While the music, the voice and their levels are being set, the picture is not needed.
`render --audio-only` opens the film, calls its `audio()` and writes the mix as a 48 kHz 24-bit
WAV, the file a png job's `audio.wav` is. It draws no frame, opens one host and saves no revision.

```
$ shaderera render --audio-only --stems --from 60 --to 90 --loudness=-14 --out out/mix.wav
/path/to/project/out/mix.wav
the sound alone in 1.7 s, no frames rendered
/path/to/project/out/mix.stems/dialogue.wav
/path/to/project/out/mix.stems/music.wav
audio: -14.0 LUFS, true peak -11.9 dBTP, range 0.2 LU (gain 27.50 dB for -14 LUFS)
```

- `--stems` writes the stems into `<out without its extension>.stems/`: the same bytes as
  `render --stems` gives for the same window, the preroll included.
- It works with `--from`, `--to`, `--variant`, `--param`, `--loudness` and `--json`. With `--job` it
  is the job's frozen film, window and stems, to `out/<job>.wav`; a png job too.
- `--out` ends in `.wav`. `--no-audio`, and the flags of the picture (`--format`, `--crf`,
  `--draft`, `--hdr10`, `--workers` and the like) or of a plan's chunks are refused.
- A window with no sound in it fails, and a run that fails or is stopped leaves the previous WAV
  and stems as they were.

### A software GPU

Without a GPU its WebGPU can reach (a container or a cloud machine the driver is not passed to, a
Linux machine without the GPU's Vulkan driver, Chrome with its GPU turned off), Dawn or Chrome
hands the film a software renderer: SwiftShader, llvmpipe or lavapipe (Mesa), or WARP (Microsoft
Basic Render Driver). It draws the same film 10–100× slower. `render` and `deliver` ask the host's
adapter before the first frame and refuse it, before saving anything:

```
shaderera: The browser host's WebGPU adapter is software, SwiftShader (google swiftshader): a render runs 10–100× slower than on a GPU. Pass --software-gpu to render on it anyway, or give the host a GPU: npx shaderera doctor says what to check.
```

`--software-gpu` renders on it all the same, with that line on stderr. The MCP `render` tool
refuses it the same way, unless `softwareGpu: true` ([mcp.md](mcp.md)). `render --job`, `--chunk`
and `--reuse` are checked as `render` is; `handoff --verify` (a few frames to compare) and
`assemble` (it encodes frames already rendered) are not. The adapter is software
when its vendor, architecture, device or description names one of those renderers, or when it
says it is the fallback adapter (`isFallbackAdapter`). `doctor` warns on it as its `gpu` item.

## Versions and jobs

A project's saved revisions and render jobs live in `versions/` (keep it with the project). A
revision is named by its 16-character id or by a prefix of at least 4 characters that only it
starts with (`restore 8d61`); a prefix several start with is refused, naming them:

| Command | What it does |
|---|---|
| `save [--label text] [--note text]` | saves the project's files as a revision; the same files always get the same id, and saving them again says so (`same files as revision <id>; label added`). Links (symlinks, junctions) are never followed or stored: `save` names the ones it left out on stderr (`links` with `--json`). Files that hold secrets are never stored: `.env`, `.env.*`, `.envrc`, `.dev.vars`, `.dev.vars.*`, `.npmrc`, `.netrc`, `*.pem`, `*.key`, `*.p12` and `*.pfx`, and any `.mcp.json` other than a new project's, at any depth, each in any case (`.ENV`, `ID.PEM`). A `.mcp.json` is stored only when it parses and every server in it is exactly `npx -y shaderera mcp` (or `shaderera@<version>`), with no other fields but an empty `env` or `headers` |
| `versions [--json]` | the log of saves, restores and undos, newest last, and the jobs |
| `undo` | returns to the previous revision; unsaved edits are saved first, so nothing is lost |
| `restore <revision>` | makes the project that revision (the current state is saved first) |
| `diff <a> [<b>] [--stat]` | files added, removed and changed from revision a to b (or the working tree), with a unified diff of text files |
| `job [--variant v] [--params json] [--revision id] [--name n] [--label l] [--from s] [--to s] [--host h] [--format f] [--png] [--master] [--bitrate r \| --maxrate r] [--no-edit-list] [--stems] [--bits 16] [--hdr10] [--replace]` | freezes a render job (`job/3`) in `versions/jobs/<name>.json`: the revision (the project is saved first unless one is given), the host, the variant, the complete params (an unknown name is refused), the seed, the window, the delivery settings and the installed packages the source and its DOM import, by content, and the stamp of every bake it reads ([what a job pins](delivery.md#handoff)). Its `id` hashes all of that. The same inputs return the job already there; a `--name` that holds different inputs is refused unless `--replace`. A file the film uses through a link or from outside the project is not in the revision. When the entry or an import cannot be found without it, the job is refused, saying so. An `import.meta.glob` only matches fewer files, so a `job` that saves the project names the links left out on stderr, as `save` does. A package linked into `node_modules` is drawn as it is when the job renders: `job` names its modules in the same warning as `render` (finding `linked-source`). `--hdr10`: the job renders in an `hdr10` range to an HDR10 mp4 (`range: "hdr10"`, `delivery.color: "hdr10-bt2020-pq"`), or an HDR10 ProRes mov with `--format prores-hq\|prores-4444`; a png or a bitrate is refused for it |
| `prune [--dry-run] [--keep n]` | removes the revisions nobody names and the objects only they held ([pruning](#pruning)) |
| `render --job <name>` | renders exactly that job in its host, from the revision's frozen copy, whatever the project became; refuses another `--host`, a package the job executes that changed, or another Shaderera version |

```
$ shaderera save --label "client round 1"
3ff052ac48653666  14 files  client round 1
$ shaderera job --variant portrait --params '{"headline":"Ripe on the day it ships."}'
saved versions/jobs/portrait-3ff052ac-91d0be.json — render it with: shaderera render --job portrait-3ff052ac-91d0be
$ shaderera render --job portrait-3ff052ac-91d0be
shaderera: Job portrait-3ff052ac-91d0be cannot render as it was frozen: three@0.186.1 has different
contents than when the job was made. Reinstall what it was made with, or make a new job from
revision 3ff052ac48653666 to render with what is installed now.
```

A job holds execution inputs and references, never the film.

A revision's frozen copy (`.shaderera/revisions/<id>/`, a whole copy of the project) is made when
a job is made or rendered, and kept for the next render, which then rewrites only what differs.
Each process using one marks it in `.shaderera/revisions/<id>.using/`; the folder goes with its
last user, and one whose users have all died goes when the next use ends. When a render ends, of
the copies no live process uses only the most recently used is kept; older ones are removed, and
`shaderera prune` removes every unused one. `render --job` makes a removed copy again from
`versions/`.

### Pruning

`versions/` only grows: every `render`, `job` and studio render saves first, and each change to a
large file (footage, audio, a model) stores it whole again. `shaderera prune [--dry-run] [--keep n]`
removes the revisions nobody needs and every object no remaining revision names. It keeps:

- the head (the revision the project was last saved as or restored to);
- every revision with a label (`save --label`);
- every revision a job in `versions/jobs/` names;
- every revision whose files a bake stamp (`versions/bakes/`) was made from;
- every revision `versions/comments.jsonl` names;
- every revision whose frozen copy a live process is using (a render may be running from it);
- an unlisted revision (a tree the studio page framed, never in the log) stored in the last 10
  minutes;
- the last `n` saves (`--keep`, 10 by default), which never count an unlisted revision.

`--dry-run` prints what it would remove and the bytes it would free, and removes nothing; without
it, prune prints the same and removes them. Removing is for good: run `--dry-run` first. A pruned
revision's lines stay in the log, which `versions` marks `(pruned)` (`versions/pruned.jsonl` lists
them), and `restore`, `diff` or `job --revision` with it says it was pruned. An object a save used
in the last 10 minutes is never removed, so a save running beside the prune keeps its files. When a
job, a bake stamp or a revision cannot be read, prune removes nothing. It also removes every
frozen copy no live process uses and nobody used in the last 10 minutes (made again when a render
needs it). It never touches the working tree, `out/` or the rest of `.shaderera/`.

```
$ shaderera prune --dry-run --keep 0
keep    3ff052ac48653666  the head, a label
keep    9a1e07c25b3d4f10  job portrait-9a1e07c2-91d0be
would remove 51c0d2e8a7b64913
would remove frozen copy 9a1e07c25b3d4f10
would remove 1 revision(s), 2 object(s) and 1 frozen copy(ies): 1073.9 MB (dry run: nothing was removed)
```

## `comments`

What the person leaves on the film at a moment of it is a **comment**; the agent reads and answers
it. Comments live in the project, in `versions/comments.jsonl` (one operation a line, only ever
appended, so the studio, the CLI and MCP can all write at once), and travel with it: a copied
folder, a git push. `share`, `fork` and `handoff` never send them.

| Command | Does |
|---|---|
| `comments [list] [--state open\|fixed\|resolved\|all] [--json]` | the comments in that state (`open` by default) |
| `comments show <id> [--json]` | one comment, with its replies; a comment the person deleted says `deleted`, and is in no list |
| `comments add --at <t>[-<t2>] [--variant v] [--point x,y \| --box x,y,w,h] <text>` | files a comment at t (or the range t to t2) on the tree as it is, which it saves as a revision. `--point` and `--box` are in that variant's frame pixels |
| `comments reply <id> [--fixed] <text>` | replies. `--fixed` saves the tree as a revision labelled `fix <id>: <text>` (cut to 60 characters) and marks the comment fixed in it; when nothing changed since the revision the comment was made on, it refuses (exit 2) |
| `comments reopen <id>` | opens it again. `comments resolve <id>` exits 2: "Resolve it in the studio: only the person resolves" |
| `comments --wait [--json]` | waits until the person leaves a comment, or reopens one (their reply to a fixed one), prints it and exits 0. The agent's own comments and replies never wake it. While it waits it keeps `.shaderera/comments.wait/<pid>` (`{pid, started}`) fresh, touched every second; the studio says the agent is listening while one is under 5 s old |

A comment is `open`, then `fixed` (an agent's `reply --fixed`), then `resolved` by the person,
in the studio. The person's reply to a fixed comment opens it again. Text is at most 4000
characters. Only the studio page writes as the person (`by: person`); the CLI writes `cli` and MCP
`agent`, so a fix on a resolved comment, or a resolve from either, changes nothing.

`--json` prints what MCP `comments` gives, `{revision, head, comments}`: `revision` is the working
tree's id now, and each comment has `id` (6 characters), `state`, `revision` (the tree it was made
on), `t` and `frame` (the frame that shows at t: floor(t·fps + 1e-6)), `to` and `toFrame` for a
range, `variant`, `point` or `box` with the frame's `size`, `object`, `params` (those that differ
from the defaults), `text`, `by`, `at`, `replies`, `fixedIn` (the fix's revision), `updated`, and
`stale` (true when the tree is no longer the one it was made on). `point` and `box` go straight into MCP `pick` and `render_frame`'s `region`.

```
$ shaderera comments
k7m2qa  open     2.4 s (frame 72)  at 812,214  person: the logo comes in too early
$ shaderera comments reply k7m2qa --fixed "the logo enters at 2.8 s now"
```

## `deliver`

`shaderera deliver [--variants main,a,b] [--locales en,th] [--format f] [--png] [--master]
[--bitrate r | --maxrate r] [--no-edit-list] [--stems] [--bits 16] [--no-audio] [--loudness=LUFS]
[--hdr10 [--sdr]] [--name batch] [--job a --job b] [--replace] [--software-gpu] [--force]` saves the project once, makes one job per variant ×
locale (named `<batch>-<variant>[-<locale>]`), renders and reviews each, and writes
`out/deliveries/<batch>/`. `--hdr10` makes each an HDR10 job of a film with `hdr10`, and `--sdr`
adds the film's own SDR render beside each (`<job>-sdr`, checked against the placement
`<variant>:sdr`); never with `--job`, whose jobs froze their range ([HDR10](delivery.md#hdr10)). A batch name that holds other inputs is refused unless `--replace`.
Exit 1 when any output fails, after rendering the rest. See [delivery.md](delivery.md#batch).
Before the first output renders, the batch must fit on the disk ([disk space](#disk-space)).
An output whose host is on a software GPU fails unless `--software-gpu`, as in
[`render`](#a-software-gpu).

## `plan`, `render --chunk`, `assemble`

`shaderera plan --job <name> [--chunks 4] [--out dir] [--force]`, then `shaderera render --job <name>
--chunk <i> [--plan dir] [--force]` on any machine, then `shaderera assemble --plan <dir> [--out file]
[--mixed-hosts] [--no-audio] [--loudness=LUFS] [--crf n] [--job name] [--retries n]`: the same
file as one `render --job` (`--retries` as in [`render`](#render)). See
[delivery.md](delivery.md#rendering-a-job-on-several-machines). A chunk's
frames go round `--workers` hosts on its machine (the same default as `render`), and its file
holds the same frames however many. `--crf` is `render`'s. `--job` encodes another job's delivery
(another format, quality, rate or edit list) from the same chunks: a job of the same revision,
host, variant, params, seed, window and packages whose frames are handed over in the plan's format
([another delivery](delivery.md#another-delivery-from-the-same-chunks)). `plan` refuses a
folder that holds another job's plan or chunks, naming that job and a fresh `--out`; planning the
same job again in its folder replaces its plan.

`shaderera plan --status --plan <dir> [--verify] [--json]` (or `--job <name>` for its default
folder) lists each chunk as `done` (its record and file are there), `verified` (with `--verify`,
the file's sha256 checked again), `changed` (with `--verify`, the file differs from its record),
`stale` (rendered for another job or plan), `partial` (a render of it stopped part way),
`claimed` (a live render holds it, named) or `missing`, with the `render --chunk` command for each that is not done, then the frames done of
the total and the time left at the pace the rendered chunks recorded (on one machine). `--json`
gives the same as `result`: `frames` {done, total}, `eta` in seconds (null before any chunk is
rendered) and `chunks`. `assemble` lists every problem it finds before it starts, each with the
command that fixes it.

`render --chunk` claims the chunk first with `<chunk>.claim` in the plan folder (host, pid and
time; touched every minute while it renders) and removes it when done, failed or stopped (Ctrl-C,
which also removes its partial). A chunk another live render holds is refused, naming its host
and pid. A claim is stale, and taken over, when its pid no longer runs on this machine, or when
nobody has touched it for 10 minutes (a render on another machine that died); taking it over
removes the partials earlier renders of the chunk left. The chunk's record is written to a temp
file and renamed, after the old record is removed, so a chunk file is never paired with another
render's record: a file without its record is not rendered.

### Disk space

`plan`, `render --chunk`, a png job (`render --job`) and `deliver` estimate the bytes they will
write and check them against the free space on the volume they write to before they start. Not
enough is refused, naming the estimate, the free space and `--force`, which goes ahead anyway;
less than a quarter of the estimate (at least 1 GB) left over is a warning. The estimate is a
`disk` finding in the [`--json`](#--json-one-envelope) envelope either way.

- `plan`: every chunk it plans, as FFV1 (an hdr10 job's from its P010 or 10-bit R'G'B' frames), plus the file `assemble` writes, in the plan folder.
- `render --chunk`: that chunk's FFV1 file, in the plan folder.
- a png job: its PNG frames and `audio.wav`, in its folder.
- `deliver`: every output, in `out/deliveries/<batch>/`; an `--hdr10` output also its one
  lossless chunk (P010, or 10-bit R'G'B' for ProRes), the largest counted once.

FFV1 and PNG frames are estimated from three frames the host renders and encodes (spread over the
window), and at the raw-pixel ceiling (width × height × 4 bytes, 8 at 16 bits, 3 for P010) for a sequential
source or when a sample fails. A lossless frame varies a lot with what it shows: about 150 KB at
720p for a flat Canvas2D film, up to 4.7 MB at 1080p with grain. `deliver` checks before any host
opens, so its png outputs count at the ceiling. A final mp4 or mov counts by its `--bitrate` or
`--maxrate`, else roughly (H.264, or HDR10's HEVC, at 0.5 bits a pixel, 1 for `--master`; ProRes HQ at 3.6 and 4444
at 5.4), plus its sound.

```
$ shaderera plan --status --plan out/spot.plan
/path/to/project/out/spot.plan/plan.json: job spot, 3 chunks
  chunk   0  done      4 frames in 12.0 s
  chunk   1  missing   3 frames  → shaderera render --job spot --chunk 1 --plan /path/to/project/out/spot.plan
  chunk   2  partial   3 frames  → shaderera render --job spot --chunk 2 --plan /path/to/project/out/spot.plan
4/10 frames done, about 18 s of rendering left at the recorded pace
```

After a small edit, `shaderera render --job <new> --reuse <earlier plan> --changed <from>-<to>[,…]
[--fix] [--plan dir]` writes a plan of the new job (by default `out/<new>.plan`) that renders only
the changed spans, in seconds, and takes every other frame from the earlier plan's chunks; then
`assemble --plan <dir>` as usual. Before rendering, it renders a sample of the reused frames again
and compares them with the earlier ones, and refuses a frame that differs, naming it and its span.
`--fix` renders around such a frame instead. See
[delivery.md](delivery.md#re-rendering-only-what-an-edit-changed).

```
$ shaderera render --job b5 --reuse out/a5.plan --changed 330-331
chunk 1: 25 frames from 330 s in 3.2 s on 1 host(s)
/path/to/project/out/b5.plan/plan.json: 25 frames rendered, 7475 reused from /path/to/project/out/a5.plan; 34 reused frames rendered again matched
then: npx shaderera assemble --plan /path/to/project/out/b5.plan
```

## `reexport`

`shaderera reexport audio --job <name> [--onto file] [--out file] [--no-audio] [--loudness=LUFS]`
writes the job's mix again onto a delivered file's own video packets (`ffmpeg -c:v copy`): no
frame is rendered or encoded. `--onto` is the file whose picture is kept (by default
`out/<job>.mp4`, or `.mov`), `--out` the file written (by default `out/<job>.mp4`; the same file
is replaced only once the new one is whole). The stems are written again for a job with
`--stems`. A png job is refused. `shaderera reexport captions --job <name> [--out file]` writes the
job's `<name>.srt` and `<name>.vtt` beside `--out`, as `render` does, without rendering. See
[delivery.md](delivery.md#changing-only-the-sound-or-the-captions).

```
$ shaderera reexport audio --job spot-v2 --onto out/spot.mp4
/path/to/project/out/spot-v2.mp4
the video of /path/to/project/out/spot.mp4 (job spot), no frames rendered or encoded
file: h264 High yuv420p 1920×1080 25 fps, 8.12 Mb/s, aac 48 kHz 2 ch, edit list
revision: 5d1f0c2a9b7e4f13
audio: -22.1 LUFS, true peak -3.4 dBTP, range 4.8 LU
```

## `handoff`

`shaderera handoff <job> [--verify] [--clean-install] [--trusted]` writes `out/handoff/<job>/`.
Exit 1 if `--verify` finds a frame that differs. See [delivery.md](delivery.md#handoff).

## `review`

`shaderera review [--variant name | --variant a,b | --variants all] [--out dir] [--requirements file] [--quick] [--json]` renders
the principal frames, writes them with a contact sheet, and runs the technical checks. The CLI and
the `review` MCP tool run the same code (`src/review/review.ts`).

- **Frames:** the source's `shots` (inspect, top level) and the last frame; without shots, 7
  evenly spaced frames and the last. A shot is a moment `{ id, at }` or a span
  `{ id, start, end }` (on screen from `start` up to `end`; other fields are ignored, so
  `motion-shot-list`'s `list.shots` can be returned as is). A moment's frame is `at`, and the
  `transition` frame between two moments is their midpoint. A span's frame is the middle of the
  part no neighbouring shot overlaps, and the `transition` frame is the middle of the overlap
  with the next span; spans that meet at a hard cut have none.
  Each is a full-size PNG plus a thumb at most 1600 px long, in `<root>/out/review/` (a variant:
  `out/review/<variant>/`), with `contact-sheet.png`, labelled `t` and shot.
- **Requirements:** `requirements.json` in the root, or `--requirements file` (below).
- **Checks:** each prints `✓` (pass), `✗` (fail), `?` (unknown: could not be measured, or
  nothing to check against) or `·` (info: measured, with nothing in requirements.json to judge it
  against), its title and what it measured. A check that cannot be measured is never a pass. With
  `--json`, a `?` check is an `info` finding, as a `·` one is: only a `✗` is not (`error`).
- **Only what is declared is judged.** Errors fail always: determinism, readback, missing glyphs,
  failed assets. Craft rules fail only when requirements.json sets them: `endHold`,
  `readingTime`, `textOverlap`, `noBlankFrames`, `loop`, `footageHolds`, `safeArea`, `captions` (and exact `copy`, which
  must be inside the frame). Without them those checks report what they measured as info. There are no defaults.

| Check | How it measures |
|---|---|
| `format` | manifest width, height, fps, duration against `requirements.format`; unknown without one |
| `determinism` | `check` on 6 sampled t (two orders, inspect + pixels); `--quick` skips it |
| `blank-frames` | a preview frame every 0.25 s; luma std-dev < 1 outside the first and last 0.3 s, listing the t; fails only with `noBlankFrames: true` |
| `footage-hold` | for a film that asks `io.video` for frames: the frames each preview sample's render asked for (the frame indices, not pixels); one clip asked for the same frames over consecutive samples spanning more than 0.3 s is a hold, named with its clip and shot (`footage holds one frame for 1.2 s at t=98.8 (assets/talk.mp4, interview)`). Samples are 0.25 s apart, so a hold shorter than 0.5 s may pass unseen. Fails an unmarked hold only when `requirements.footageHolds` is set |
| `loop` | the last frame and frame 0, and the 4 frames after frame 0 and before the last, at the film's own frame times (preview): the wrap step (mean abs diff per channel, last frame to frame 0) against the median step between neighbouring frames at both ends. Passes when the wrap is below 0.5 (as still as an end hold) or at most `maxSeam` ordinary steps (2 with `loop: true`); fails a film that never moves. Unset, the ratio is info. A seamless loop draws at t = duration what it draws at 0, and its last frame is the one before |
| `end-hold` | final frames at 10 fps over the last 3 s; the trailing span where the mean abs diff per channel to the previous sample is < 0.5; fails below `requirements.endHold` s |
| `text-fit` | every [text run](protocol.md#text-runs) (`{ text, box: [x, y, w, h] }` anywhere in inspect) at the sampled t: inside `requirements.safeArea` margins, or the frame when `requirements.copy` is set; reports the minimum margin |
| `text-overlap` | two runs at the same t overlapping more than `requirements.textOverlap` of the smaller box; without it, how many pairs overlap and the largest overlap |
| `reading` | the longest visible stretch of each text (0.25 s samples, opacity ≥ 0.5); fails a text shown for less than `requirements.readingTime` (max(min, characters / charsPerSecond)); without it, the shortest |
| `glyphs` | each run's characters in the cmap (formats 4 and 12) of the fonts registered through `io.font` for its family; a family not registered there is unknown |
| `copy` | each `requirements.copy` text appears verbatim (whitespace normalised) in some run at some sampled t |
| `assets` | `io.read` / `io.font` calls that failed in the host |
| `readback` | when `width * 4` is not a multiple of 256: the hero shot at W×H and at ceil(W/64)·64×H, mean luma difference on a common grid (limit 4); `--quick` skips it |
| `alpha` | % non-opaque pixels in the principal frames; non-opaque is unknown (diagnostic) |
| `timing` | each declared `timing` at its frames; none without a declaration |
| `captions` | the subtitle sidecar (`captions()`): each caption's characters per second, duration, gap to the next, line count, longest line (characters are grapheme clusters, so a Thai syllable with its marks counts once) and overlaps; fails a caption over a declared `requirements.captions` limit; without one, the highest cps, most lines, longest line, shortest duration, smallest gap and overlapping pairs as info. A caption every export refuses (no finite end, such as an LRC cue's last line at `Infinity`) fails it always ([delivery.md](delivery.md#stems-and-captions)) |
| `textless` | for a `textless` variant: text shown in inspect or the DOM fails it; text drawn without either cannot be seen, and the check says so |

`requirements.json` (`"version": 1`) holds what the person declared, never the film:

| Key | What review or deliver does with it |
|---|---|
| `copy` | `[{ text, id?, variants? }]`: each text must appear verbatim in the outputs it names (all by default; `main` is the manifest's own format) |
| `format` | `{ width, height, fps, duration }` the main output must have |
| `variants` | the variants that must be delivered, each checked like the main output |
| `safeArea` | `{ top, right, bottom, left }` margins as fractions: what `text-fit` judges |
| `endHold`, `readingTime`, `textOverlap`, `noBlankFrames` | the craft rules above; unset, they are info |
| `loop` | `true` or `{ maxSeam }`: the film loops, judged by the `loop` check (at most 2 ordinary steps with `true`); unset, the seam is info |
| `footageHolds` | `[{ at, clip?, note? }]`: the footage holds the film means (an intended freeze), each the hold on screen at `at` s of `clip` (any clip when absent). Set, even to `[]`, `footage-hold` fails every other hold; unset, holds are info |
| `captions` | `{ maxCps?, maxLineChars?, maxLines?, minDuration?, minGap? }`: limits on the subtitle sidecar, in grapheme clusters and seconds (an overlap is a negative gap); only the keys set are judged |
| `timing` | `[{ path, at \| from + to, equals + tolerance \| min \| max \| changes }]`: values at inspect paths, at a time or over a window (every frame). `{ "path": "objects[id=logo].x", "at": 1, "equals": 100 }` lands the logo on the downbeat; `{ …, "from": 1, "to": 3, "changes": false }` holds it |
| `placements` | the placement each output is delivered to, by variant ([placements](delivery.md#placements)) |
| `locks` | what must not change: a file, an id, a time (`{ kind: 'time', at, id? }`) or an approved frame (`{ kind: 'frame', at }`). Nothing enforces it: an agent reads it before a change |
| `brief`, `items` | the brief as given, and each requirement with its kind and status, for people and agents |

The report (`--json`) also carries diagnostics, never verdicts: exposure per frame (mean luma, %
clipped ≥ 250, % crushed ≤ 5), text contrast per run (WCAG ratio from the 10th and 90th luminance
percentiles in its box), motion (% static samples), audio (clips and their coverage) and captions
(each caption's `start`, `end`, `duration`, `cps`, `gap`, `lines`, `longestLine`, `overlaps`; null
without `captions()`).

```
✓ blank frames · 0 of 49 samples (every 0.25 s) flat (luma std-dev < 1) outside the first and last 0.3 s
· end hold · 2 s held at the end: pixels still 2 s
? copy · no copy in requirements
✓ readback · mean luma diff 1.43 on a 108×135 grid, 1080 vs 1088 px wide at t=6 (limit 4) @ 6
/path/to/project/out/review/contact-sheet.png
8 frames in 4.4 s
```

## `bake`

`shaderera bake [name...]` runs each named [bake](protocol.md#bakes)'s command (every declared
bake when none is named) in the project folder, with your rights, and when it exits 0 stamps the
frames it made in `versions/bakes/<name>.json`: the inputs' hash, and each frame's size and hash.

```
$ shaderera bake beauty
beauty: 360 frames, 412.6 MB in D:\beauty, 1843.2 s; stamped
```

A command that fails, writes no frames, or leaves a gap in their numbers stamps nothing, and an
input that changed while it ran is refused. So is an input that holds a link (a symlink or
junction) or is behind one: links are never followed, so a change to a linked file would go unseen.
`check`, `inspect`, `still`, `render` and `review` refuse the same link, and a bake that is not made
or stale, before anything renders:

```
shaderera: Bake beauty is stale: scene/sofa.json changed since it was made. Run shaderera bake beauty.
```

## `doctor`

`shaderera doctor [--json]` lists what this machine has and lacks: Node, Shaderera, ffmpeg and
ffprobe, the encoders and filters deliveries use (libx264, aac, libx265, prores_ks, pcm_s24le,
ebur128, amultiply), the GPU's H.264 encoder at 1920×1080 (`nvenc`, `qsv`, `amf` or
`videotoolbox`, tested again, not the render's kept answers), Chrome. Its `ffmpeg` item is
ffmpeg's version line, and `ffmpeg:hdr10` says whether this ffmpeg can make an HDR10 film: that
needs ffmpeg 9.0 or later (SDR is tested on 8.1.1), and NVIDIA's HEVC encoder, when it works
here, makes its reviews. Inside a project: its host, `webgpu`'s version, the adapter with every
feature and its limits (asked in a child process; for the browser host, the adapter Chrome's
WebGPU gets, asked in a throwaway headless Chrome), and more than one `webgpu`
installed, which crashes a host, and a package plugin the project requires and lacks (`requires`,
[above](#required-plugins)). Each lack says how to fix it. It also says whether this machine is
signed in to the films API (`sign-in`: as whom, which API, until when; `SHADERERA_API` names
another), whether the default browser shows the [studio](studio.md) (`studio`: Chrome and Edge
reach 127.0.0.1; Safari and Brave block it, so the studio works through the relay with no
preview; Firefox is untested; the fix is Chrome) and whether the project can be shared (`share`:
the licence it declares). None of these is needed, so none fails `doctor`.

Inside a project it also says what takes its disk space, in binary units (1 MiB is 2²⁰ bytes;
`prune` prints decimal MB), one line per kind that has any: the working tree (the files a save
stores), `versions/` (revisions and their objects), `.shaderera/revisions/` (`disk:frozen`, the
frozen copies jobs render from), the rest of `.shaderera/` (`disk:cache`), `out/` by kind (files
in `out/`, `*.plan` folders, a PNG job's `out/<job>/`, `review/`, `stills/`, the studio's exports
in `studio/`, other folders), `node_modules/` and `.git/`. Then what `prune --dry-run` would free
([pruning](#pruning), `--keep 10`), and the 3 biggest objects the revisions prune keeps name, each
with why it is kept: the head, a label (by name, or a count when several), a job, a bake, a
comment, a frozen copy, the last saves. It removes nothing. `--json` carries each one's `bytes`.

```
✓ disk               761.6 MiB in all
✓ disk:working-tree  5.7 MiB (the files a save stores)
✓ disk:versions      14.7 MiB (versions/: saved revisions and their objects)
✓ disk:cache         439.3 MiB (.shaderera/, the rest)
✓ disk:out:renders   27.5 MiB (files in out/)
✓ disk:out:stills    11.9 MiB (out/stills/)
✓ disk:node_modules  262.4 MiB (node_modules/)
✓ disk:prune         prune --dry-run would free 0 B: 0 revision(s), 0 object(s), 0 frozen copy(ies)
✓ disk:kept          regions/falcon/check.png 1.3 MiB: 3 labels, one of the last 10 saves, the head
✓ disk:kept          assets/footage/plume.mp4 757.8 KiB: 5 labels, one of the last 10 saves
✓ disk:kept          assets/footage/falcon.mp4 609.5 KiB: 2 labels, one of the last 10 saves
```

A software adapter (SwiftShader, llvmpipe, lavapipe, WARP, or the fallback adapter) is a `gpu`
warning, not `ok`: the fix says what to check, the GPU driver, that a container is given the GPU
(`--gpus all`, `/dev/dri`), a Vulkan ICD on Linux, and nothing turning off Chrome's GPU.
`render` and `deliver` refuse it without `--software-gpu` ([a software GPU](#a-software-gpu)).

The limits are the ones films run into, as the Node host's device gets them (it asks for the
adapter's maximum). They come from the GPU and its backend, not from Shaderera: Dawn on D3D12 caps
a buffer at 2 GB. `--json` carries them as `limits` on the `gpu` item.

| Limit | What it bounds |
|---|---|
| `maxBufferSize` | one buffer, in bytes: a particle pool or a scene's triangles must fit, or be split |
| `maxStorageBufferBindingSize` | how much of a buffer one storage binding reads, in bytes |
| `maxTextureDimension2D` | a 2D texture's width and height, in pixels: the frame and every render target |
| `maxTextureArrayLayers` | the layers of one texture array, such as a stack of baked frames |

## `activity`

The project's activity is what the CLI, the agent (MCP) and the studio did in it, for the studio
to show ([decision 0025](adr/0025-comments-and-activity-in-the-studio.md)). It fills itself:

- **Every command run in a project that changes, checks or renders** adds one entry:
  `{kind: "command", command, args, exitCode, ok, summary}`, `by: "cli"`. `summary` is its findings
  counted by severity and the first three messages: `{error, warning, info, messages}`.
  `still --sheet` keeps its contact sheet as the entry's `image`. The ones that only read add
  none: `versions`, `diff`, `doctor`, `help` and `activity`; nor do `mcp`, `studio` (they record
  their own) and `--help`. The `comments` that write (`add`, `reply`, `resolve`, `reopen`) add one
  only when they fail: done, the comment is the record. The `comments` reads (`list`, `show`, and
  `--wait` when it returns) add one when they succeed, as MCP's `comments` tool does, so the studio
  can show that the agent read them. Nothing is written outside a project.
- **Every MCP tool call** adds one (`comment_add`, `comment_reply` and `comment_resolve` only
  when they fail): `{kind: "tool", tool, ok, ms, summary}`, `by: "agent"`
  ([mcp.md](mcp.md#tools)).
- **Every entry** has an `id` (it sorts by time) and `at` (ISO 8601).

| Command | What it does |
|---|---|
| `activity [--last 20] [--json]` | the last entries, oldest first: time, who, what, the image. `--json`: the entries as a list |
| `activity add [--comment id] <text>` | adds `{kind: "note", text, comment?}`, `by: "agent"`, at most 4000 characters, and prints its id. It is the agent's channel: for what you mean to do; what you did is recorded already |

```
$ shaderera activity
2026-10-25 10:42:07  cli    check --samples 4: exit 0
2026-10-25 10:42:31  agent  render_frame: ok in 48 ms  .shaderera/activity/mh6x2k8q0007-3fa1c2d9.png
2026-10-25 10:43:02  agent  Making the logo bigger (comment c7)
```

- **Where it is kept.** `.shaderera/activity.jsonl`, one line an entry, only ever appended. Past
  1 MB it becomes `activity.1.jsonl` (the one before is dropped), so the two hold at most 2 MB.
  Images are copies under `.shaderera/activity/<id>.png`, not links: a later still written over
  the same file would change a linked one. An image over 2 MB is left out and at most 50 are
  kept, so they take 100 MB at most; the ones of dropped entries go with them. Deleting
  `.shaderera/activity/`, or the whole log, is safe: an entry whose image is gone shows without it.
- **It never gets in the way.** A write that fails (a full disk, a folder it cannot write)
  changes nothing about the command: its output and exit code are the same.
- **No secrets.** `login` and `logout` are never recorded, and the value of any flag whose name
  holds `token`, `secret`, `key`, `pass`, `auth`, `bearer` or `credential` (any case: `--token`,
  `--api-key=…`, `--password`) is written as `***`, and so is a URL's user and password
  (`https://***@host`).
- **It stays on this machine.** `.shaderera/` is never in a revision, so `share`, `fork` and
  `handoff` never carry it, and telemetry never reads it.

## Plugins

Plugins come from the site's `/r`: `--site <origin>`, else `SHADERERA_SITE`, else
`https://shaderera.com/r`; or from a folder of plugins, `--site <dir>`. All of it is in
[plugins.md](plugins.md).

| Command | What it does |
|---|---|
| `search <words> [--type t] [--category c] [--tag x] [--json]` | full-text over names, descriptions and code |
| `info <name>[@range] [--json]` | what it is, its licence, what it copies and is built on, its README |
| `add <name>[@range]... [--force]` | copies plugins and what they are built on into the project; a package plugin is installed and recorded in `shaderera.json` `requires`; a media plugin (a font, say) is recorded in `ASSETS.md` with its licence and source. All of them resolve first: one that does not, or a version outside a range another requires, stops them all |
| `remove <name>...` | uninstalls package plugins and stops requiring them; each must be a package plugin the project uses, never a plain npm dependency, or none is removed |
| `publish [dir]... --site <folder> [--force]` | puts plugins into a folder of plugins, each in turn; the end names any that failed |

`add` never replaces a file the project already has; `--force` replaces only the plugin named. A
copied plugin's files are the project's own code: to stop using one, delete them. `info` takes one
name. `--site <dir>` wants a folder of published plugins: a folder of plugin sources is refused,
with the publish step to run first.

## shaderera.com: `login`, `whoami`, `logout`, `share`, `fork`

A film can be shared on shaderera.com, where it plays in the viewer's browser, and anyone can fork
a shared film into a project of their own. These five commands and [`studio`](#studio-telemetry)
are the only ones that talk to the films API, and `studio` and the [plugin commands](#plugins)
(the site's `/r`) the only others that reach the site. They run only when called: nothing runs in
the background, and the CLI sends no telemetry.

They talk to two origins, each reached over https (plain http only on this machine: `localhost`,
`127.0.0.1`):

- **The films API**, `--api <origin>`, else `SHADERERA_API`, else `https://api.shaderera.com`:
  where films are shared to and forked from, and what `login` signs in to (`/api/v1`). Another
  films API serves the same routes.
- **The site**, `--site <origin>`, else `SHADERERA_SITE`, else `https://shaderera.com`: the pages
  people see, a film's page and the studio page, and the plugins at `<site>/r`.

| Command | What it does |
|---|---|
| `login [--api origin] [--no-open]` | signs in with GitHub and keeps this machine's token for that API in `~/.shaderera/tokens.json` (readable by you only). It never prints a token |
| `login --token <token> [--api origin]` | keeps a token given by hand, in the same file |
| `whoami [--api origin] [--json]` | who this machine is signed in as, the name the API knows it by, and until when; exits 1 when it is not signed in |
| `logout [--api origin] [--all]` | signs this machine out (`--all`: every machine of yours) and forgets its token |
| `share [--film id] [--title t] [--no-media] [--dry-run] [--host h] [--trusted] [--timeout s] [--yes] [--api origin] [--site origin] [--json]` | builds the project's web player, and sends the project, the player, a poster and a loop as a new film, or as a new version of the film it shared to before |
| `fork <film\|url>[@version] [dir] [--api origin] [--site origin] [--json]` | copies a shared version into a new folder (`./<film>` by default), as an ordinary project |

**`login`** signs in with GitHub's device flow:

1. It prints a code and opens `https://github.com/login/device` in your browser (`--no-open`
   only prints the address).
2. You enter the code and approve. GitHub asks for no permissions: the API sees your public
   profile only.
3. `login` sends GitHub's token once to the API (`POST /api/v1/auth/github`) with this machine's
   name (its host name). The API answers with a token for this machine, your handle (your GitHub
   login) and when the token stops working (90 days). `login` keeps that token, and never keeps
   GitHub's.

```
$ npx shaderera login
Enter the code WDJB-MJHT at https://github.com/login/device
opening https://github.com/login/device
Signed in as ana: this machine as "studio-mac", until 2027-01-19
```

Each machine has its own token: signing in on a second one keeps the first signed in, and
signing in again on the same one replaces its token. `logout` signs this machine out at the API
(`--all` signs out every machine, say for a lost laptop) and then forgets the token; a token the
API no longer takes is forgotten too, and one the API cannot be reached for is kept, to sign out
later. `whoami` asks the API whose the token is (`GET /api/v1/auth/me`).

The sign-in uses the client id of Shaderera's GitHub OAuth App, built into `shaderera`, or
`SHADERERA_GITHUB_CLIENT_ID` when it is set. An API without its GitHub App set up answers `503`,
and `login` says so: `--token` is the way in then.

**What `share` sends** is the project's files as a revision holds them (`save`,
[above](#versions-and-jobs)), and nothing else:
- never `out/`, `versions/`, `.shaderera/` or `.claude/` at the root, `node_modules/` or `.git/`
  anywhere, or a link (symlink, junction), each name in any case (`OUT/`, `.GIT/`);
- never a file that holds secrets, which a revision never holds (`save`, above): `.env` and
  `.env.*`, `.envrc`, `.dev.vars`, `.npmrc`, `.netrc`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, and a
  `.mcp.json` unless every server in it is Shaderera's own (`npx -y shaderera mcp`, as a new
  project's is). It names the ones it leaves out;
- besides the files, the licence (package.json's `license`), the title of a new film and the
  version of `shaderera` that sent it.

**A version is played from its web player**, which `share` builds on your machine into
`.shaderera/player/` and sends beside the source as `player` ([player.md](player.md)): the
runner page and worker with the film bundled, the film's files, an H.264 proxy of each video in
them (made with ffmpeg) and the bakes' frames. The site stores and serves it and builds nothing.
Only the pages the player lists as its parents may frame it and get its port: the origins the
API names (`parents` in its `GET /api/v1/films/health`, read without the token before the build:
its films app and the site that shows its films), else the site alone. A player that does not
build (a bake not made or stale, a video ffmpeg cannot read, a bundling error) stops the share
before anything is sent.

**A poster and a loop** go with each version, for the site to show the film by: the main
variant's frame at the film's middle, a webp at most 1280 px wide and 500 KB; and its first
min(4 s, duration), a silent H.264 mp4 480 px wide and at most 4 MB. `share` renders them with
the CLI's own host and ffmpeg into `.shaderera/media/`, after you confirm; `--host`, `--trusted`
and `--timeout` apply to that render, as to a `render`'s. A film that does not render (it
throws, or its host does not open or errors) stops the share before anything is sent, with
`The film did not render: <what failed>`, and exits 2: the site would play the error. One that
ffmpeg cannot make (no ffmpeg, too large) is left out with a warning, and the film is shared
without it. `--no-media` renders and sends neither, on purpose.

Before sending, it prints how many files and bytes it will send, the player's, to which API and
film, the pages the player plays on, the secrets it leaves out, and asks.
Off a terminal, or with `--json`, it needs `--yes`, or it sends nothing and exits 2. Declining
sends nothing and exits 1. Only the files the API does not already have are uploaded, each one
checked against its sha256 as it is read.

**The API's limits** come with its health (`limits`: bytes a file and a version, files a
version, hashes an ask, a poster's and a loop's bytes). After the poster and loop, and before
anything is uploaded, `share` checks the version against them: one over a limit is refused with
each limit it breaks, and nothing is sent. An API that names none is not checked here; its
routes still refuse what is over. An API whose health does not answer in 10 s, answers an error,
or answers something other than JSON (a proxy's page) stops the share before the build, with
`couldn't read the films API's limits at <api>: <why>`.

**`--dry-run`** does everything a share does on this machine and sends nothing: it needs no
token (it says whether you are signed in), builds the player, renders the poster and loop
(unless `--no-media`), and names each limit the version would break. A film that does not
render fails it, as it fails a share (exit 2). When it cannot read the
limits it warns with the same line and goes on, unchecked (`limitsChecked: false`). It exits 0
when a share would go through, 1 when it is over a limit. With `--json` its result is `dryRun`,
`api`, `signedIn`, `film` (null for a new one), `title`, `licence`, `files`, `bytes`, `player`,
`parents`, `notSent`, `poster`, `loop`, `warnings`, `limits`, `limitsChecked` and `over`.

`--to`, `--from` and `--parent` are gone from these commands and the plugin commands: each
says what to use instead (`--api <origin>`, `--site <origin|folder>`). `render`'s and `job`'s
`--from` and `--to` are times, as before.

- **The licence** is package.json's `license`: an SPDX id such as `MIT`, or `UNLICENSED` for all
  rights reserved, which a new project starts with. A project without one is refused before
  anything is sent, and before the token is looked for.
- **The film** a project shares to is noted per API in `.shaderera/share.json`, which is never
  sent or forked. The first share makes a new film titled `--title`, else package.json's `name`,
  else the folder's name; later shares make new versions of it. `--film <id>` shares to a film
  you own, and is noted for next time.
- **The token** is the one `login` kept for that API. It goes only in the request's
  `Authorization` header. Without one, or when the API refuses it, the error ends
  `Sign in: npx shaderera login`.
- **An error** names the call, the API, the status and the API's own sentence. An answer that is
  not the API's JSON (a proxy's or a site's page) shows only its first line.

```
$ npx shaderera share
share: 14 files, 2.1 MB, and a player of 31 files, 3.4 MB, to https://api.shaderera.com as a new film "neon-rain" (licence MIT)
  the player plays on https://api.shaderera.com, https://shaderera.com
  not sent: .env
Send? [y/N] y
  with a poster of 48 KB and a loop of 612 KB
shared film k3x9q2mfa7 version 3ff052ac4865: 33 of 33 files were new
  https://shaderera.com/film/k3x9q2mfa7
```

The address it prints is the film's page, the canvas with the film open, as the API answers it
(else `<site>/film/<film>`).

**`fork`** takes a film's id, `<id>@<version>` (a version may be the start of one) or the address
of its page on the site (`https://shaderera.com/film/<id>`), which it looks up on the API (a page
of any other origin is refused); without a version it takes the latest. It needs no
token and sends none. It downloads 8 files at a time. Every path is checked as a revision's is,
every file against its sha256, and nothing is written until all of them match; the folder must be
new or empty. The new project's first `share` makes a new film, marked as forked from that version.

- **Where it came from** is written into the new project's source, so a share sends it on:
  package.json gets `forkedFrom` (`film`, `title`, `owner`, `version`, `licence` and `page`, the
  film's page on the site), and README.md (made when the film has none) ends with a line such as
  `Forked from "neon-rain" by ana (https://shaderera.com/film/k3x9q2mfa7), version <its id>, licence MIT.`
- **The licence** stays the film's: package.json's `license` is what the owner chose. A film that
  is `All rights reserved` (`UNLICENSED`) is still forked, with a warning that the owner keeps
  every right, so ask them before sharing, publishing or reusing any of it.

```
$ npx shaderera fork https://shaderera.com/film/k3x9q2mfa7 my-rain
forked "neon-rain" (k3x9q2mfa7) version 3ff052ac4865 into /work/my-rain: 14 files, 2.1 MB, licence MIT
```

With `--json`, `share`'s result is `api`, `film`, `created`, `version`, `url`, `files`, `bytes`,
`player` (`{ files, bytes }`), `parents`, `uploaded`, `notSent`, `poster` and `loop` (their bytes,
or null when not sent) and `warnings`; `fork`'s is `api`, `dir`, `film`, `title`, `owner`,
`version`, `licence`, `files`, `bytes`, `forkedFrom` and `warnings`.

## `studio`, `telemetry`

| Command | What it does |
|---|---|
| `studio [--connect id] [--site origin] [--api origin] [--origin dev-origin]... [--no-open] [--json]` | serves the project to the studio page on the site until stopped: `studio --stop`, Ctrl-C, SIGTERM, or (stdin a pipe) stdin closing or `{"stop":true}` |
| `studio --stop` | stops the studio running for this project cleanly, and waits for it to end; one studio runs a project at a time |
| `telemetry off\|on\|status` | whether the studio page reports usage counts |

`studio` is the local bridge of the studio, a page on shaderera.com that drives the project on your
machine. It makes a studio session id (20 characters), or takes the one a studio page made with `--connect <id>`,
and opens `<site>/studio/<id>#<nonce>` in your browser (`--no-open` prints the address instead): it
pairs only with the page that holds that nonce. The site is
`--site <origin>`, else `SHADERERA_SITE`, else `https://shaderera.com`. Share sends films to the
films API, `--api <origin>`, as `share --api` and with the same default. It also takes `--root`, `--host`, `--trusted` and `--timeout`, for the renders the page
asks for.

- **The bridge.** It listens on 127.0.0.1 only and answers only the site's origin (and
  `--origin` ones) with the session's secret, which reaches the page end to end through the site's
  relay.
- **What the page does through it.** The page previews the project with its runner, hears its
  edits, renders into `out/studio/` with the CLI's own hosts, and shares with `share`, as you.
  Each export replaces the older one of its variant and format there; a file renamed or moved
  out of `out/studio/` stays ([studio.md](studio.md)).
- **What leaves the machine.** The page reads the code and renders from the bridge, so they stay
  here until you share. The relay pairs the page and the bridge with a key it never sees, and
  carries the page's requests sealed when the browser blocks 127.0.0.1 (a file in chunks).
- **Another protocol.** A page and a CLI that speak different studio protocols never pair, and
  the CLI says which to update in one line, for example `The studio page speaks protocol v3 and
  this CLI v2: update the CLI (npm i shaderera@latest) and run shaderera studio again.` (it then
  ends, exit 2), or, for an older page, to reload it.
- **`--json`**, for an agent that runs it in the background: one JSON line per event (`url`,
  `paired`, `page-closed`, `resumed`, `mismatch`, `relay`, `job`, `share`, `comment`, `agent`,
  `ended`, …), listed
  in [studio.md](studio.md). A render's `job` progress comes about every 10 %, not every frame.
- **The protocol** is [studio.md](studio.md).

The studio page reports usage counts to shaderera.com, which stores them in PostHog: never code,
file names, params, frames or titles. The CLI sends nothing itself. `shaderera telemetry off`
(kept in `~/.shaderera/config.json`) or `SHADERERA_TELEMETRY=0` turns it off. `studio` says so the
first time it runs.

```
$ npx shaderera studio
project  /work/neon-rain
bridge   http://127.0.0.1:52144 (for https://shaderera.com only)
share to https://api.shaderera.com
opening  https://shaderera.com/studio/k3x9q2mfa7bcd4e8hn5r#q0V1eY8m3sTzK2pXc9aLbw
paired: the studio page drives this project. Ctrl-C stops.
```

## `mcp`

Serves the operations above as MCP tools over stdio. It starts in any folder: each tool call
finds its project from its `root`, or from `--root` (default: the current folder) and above.
Accepts `--variant` and `--host` (every call's defaults), `--trusted` and `--timeout`. See
[mcp.md](mcp.md). The CLI hosts no agent: the person's own agent drives these
commands and the MCP server.

## Exit codes

| Code | When |
|---|---|
| 0 | the command ran and nothing failed; or it printed the usage |
| 1 | it ran and found a failure: `check` found a difference; `review` or `deliver` has a failing check; `still --diff` found a frame that depends on history; `handoff --verify` found a different frame; `doctor` is missing something needed; `share` was declined; `share --dry-run` is over a limit; `whoami` is not signed in |
| 2 | it could not run: an unknown command or flag, a missing tool, a project that does not build or open, a shader that does not compile, a render that threw; printed as `shaderera: <message>` |

## `--json`: one envelope

Every command but `mcp` and `studio` takes `--json`: stdout is then one JSON object, the exit code
unchanged. `studio --json` prints one JSON line per event instead ([studio.md](studio.md)).

```json
{
  "shaderera": "result/1",
  "command": "review",
  "ok": false,
  "exitCode": 1,
  "findings": [
    {
      "code": "text-fit",
      "severity": "error",
      "message": "text inside safe area: title (bottom)",
      "t": [1.5],
      "bbox": [96, 1700, 888, 120]
    }
  ],
  "result": { "checks": [] }
}
```

- `findings`: `code` (a review check's id, `determinism`, `history`, `clock`, `keyframes`,
  `footage-space`, `footage-bits`, `footage-draw`, `linked-source`, `shader`, `build`, `type`,
  `gpu`, `usage`, `environment`, `doctor:<item>`, `error`), `severity` (`error` fails; `warning` and
  `info` never do), `message`, and when known `t`, `file` and `line` (a shader, a build error, a type error, a
  throw in the film's code), `bbox` (frame
  pixels: the text run or the overlap), `output` (a batch's job), `measured`.
- `result`: the command's own JSON (`inspect`, `check`, `still`, `render`, `review`, `save`,
  `job`, `diff`, `undo`, `restore`, `versions`, `doctor`, `search`, `info`, `share`, `fork`); `log`:
  the lines any other command printed. `render`, `save`, `job`, `diff`, `check`, `undo` and
  `restore` give the object their [MCP tool](mcp.md) returns: `render` its `out`, `frames`,
  `seconds`, `encoder`, `probe`, `peakMemory` (the most a Node host held, in bytes) and the rest,
  with its `revision` and `host` (a chunk, a png job and `--reuse` still print lines, in `log`;
  `--audio-only` gives `out`, `seconds`, `loudness`, `gainDb`, `stems` and, for a job, `revision`);
  `save`, `undo` and `restore` the revision (`id`, `label`, `files` as a count; `save` also the
  `links` it left out); `job` the job; `diff` `added`, `removed`, `changed` and `patch`; `check` its
  report (`failures`, `times`, `previewVsFinal`…). `inspect --path a.b` gives only the
  value there.
