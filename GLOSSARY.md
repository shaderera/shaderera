# Shaderera

Shaderera makes 2D/3D hybrid video in code. A film is `render(t)`; Shaderera does the production
work around it: checks, export, review, delivery and revisions.

## Language

### The film

**Project**:
A folder with a `shaderera.json` and the film's code. It is the whole film: there is no other
file that describes it.
_Avoid_: scene, template

**Forkable film**:
A film on shaderera.com whose source was shared with it, so its page shows the code and anyone
can fork it into an ordinary project ([0020](docs/adr/0020-films-not-templates.md)).
_Avoid_: template, starter, preset, open film

**Share** and **fork**:
`shaderera share` sends a project's files, as a revision holds them, and its web player to
shaderera.com as a new version of a film. `shaderera fork` copies a shared version's files into a
new folder as an ordinary project.
_Avoid_: publish (a plugin's verb), upload, deploy

**Site**:
The pages people see: shaderera.com, or another origin (`--site <origin>`, `SHADERERA_SITE`). A
film's page, the studio page and its relay, and the plugins at `<site>/r`.
_Avoid_: host (the Node or browser host), server

**Films API**:
Where `share`, `fork` and `login` send and fetch films: api.shaderera.com, or another origin
serving its routes under `/api/v1` (`--api <origin>`, `SHADERERA_API`). Its health names the
pages a shared film's player may be framed by.
_Avoid_: the site (the pages), server

**Studio**:
shaderera.com's page for making a film whose project is on the person's own machine. It drives
their local CLI, and the code stays there until they share the film
([0021](docs/adr/0021-studio-drives-the-local-cli.md)).
_Avoid_: editor, IDE, dev server

**Studio session**:
One pairing of a studio page with a local CLI, named by a one-time id in the page's address.
_Avoid_: room, connection

**Comment**:
What the person leaves on the film at a time or a range, on a variant, sometimes at a point or
box in the frame, and on the revision they were watching. The agent fixes it; only the person
resolves it ([0025](docs/adr/0025-comments-and-activity-in-the-studio.md)).
_Avoid_: review, note, annotation, feedback

**Activity**:
What the agent and the CLI did in a project, in order: commands, tool calls, edits, renders,
replies to comments and the agent's own lines. The studio shows it as a feed.
_Avoid_: log, history, audit

**Reference**:
What a film copies one to one: a clip, a live page, a Lottie file, a poster. It is measured into
frozen data and never reduced to a preset; comparing a film with it measures and never passes or
fails ([0032](docs/adr/0032-reference-copying.md)).
_Avoid_: inspiration, mood board (those are looser than a copy)

**Activity curve**:
How much a film or a reference clip changes from each sampled frame to the one before, over time:
its timing apart from its colour. `still --compare-file` aligns two of them. Not the activity
feed above.
_Avoid_: motion graph, energy

**render(t)**:
The one function every film has: it takes a time in seconds and returns the frame at that time.
The same `t` always gives the same frame.
_Avoid_: seek, play, tick

**Source**:
The object a project's entry returns: `render(t)` and any optional capabilities.
_Avoid_: scene, clip, renderer

**Participant**:
A source that draws with one technology (Canvas2D, three.js, raw WebGPU, a DOM page, footage).
A film mixes any number of them.
_Avoid_: adapter, plugin

**Composition**:
A source that calls other sources at offset times and returns their layers together. Nesting
and shot switches are ordinary code in it.
_Avoid_: timeline, sequence, layer tree

**Frame**:
What `render(t)` returns: one layer or a flat stack of layers, bottom to top.

**Layer**:
One picture in a frame (a canvas, RGBA bytes or a GPU texture), with its alpha and, optionally,
a depth per pixel.

**Capability**:
An optional member of a source (`inspect`, `pick`, `camera`, `audio`, `captions`, `checkpoint`)
that turns on more of the tools. It exists when the member exists.
_Avoid_: feature flag

**Inspect**:
The source's state at `t`, as any JSON the author chooses.

**Source stamp**:
A `source: "file:line:col"` key that the build adds to each object literal with an `id`, so a
value can be traced to the line that made it.
_Avoid_: source map

**Sequential source**:
A source that carries state from frame to frame and so must render its frames in order. It is
the one property a manifest declares.
_Avoid_: stateful source, simulation mode

**Motion blur**:
The picture averaged over several `t` inside a shutter, or over earlier frames a sequential
source keeps. A blur of one frame along a direction is a directional blur, not motion blur.
_Avoid_: temporal blur, shutter blur

**Lookback**:
How many frames before frame f a sequential source's frame f depends on. Opened fresh and
stepped through only those frames, the source gives the same frame f as stepped from frame 0.
_Avoid_: history, window, warm-up

**Checkpoint**:
A copy of a sequential source's state after a frame, so a jump back restores it instead of
replaying from frame 0.

**Manifest**:
`shaderera.json` (format `manifest/1`): the project's entry, size, fps, duration, params, seed,
variants and what it requires. Plain data the tools read without running code; nothing in it says
what a frame shows.
_Avoid_: config, scene file

**Params**:
The few values a person may change without editing code, declared as a JSON Schema in the
manifest.
_Avoid_: props, inputs

**Seed**:
The only randomness a source may use.

**Variant**:
A named output the film is designed for (a size, a length, params), laid out by the film's own
code from that manifest.
_Avoid_: crop, version

**Duration**:
A film's or a variant's length: a whole number of frames at its fps.
_Avoid_: a length in seconds that is not whole frames

### Hosts

**Host**:
What opens a project and calls its source. The **Node host** runs it in a child process, the
**browser host** in a headless Chrome. Both keep the same contract.
_Avoid_: runtime, engine

**Runner**:
The browser host's page and server: the project's own Vite, where the source runs in a Worker.

**Web player**:
The runner built as static files for one film, with what the CLI's process would answer (video
proxies, bake frames) made ahead. `share` builds it on the sender's machine; a site serves it in a
sandboxed frame. See docs/player.md.
_Avoid_: player build (the step, not the thing), bundle

**Execution boundary**:
What keeps project code away from the tools' own powers (Node's permission model, Chrome's CSP).
It is not a sandbox for hostile code.
_Avoid_: sandbox

**Determinism check**:
Rendering the same times in two orders and comparing the inspect JSON and the pixels. Export
runs it too and refuses a source that fails.

### Versions and output

**Revision**:
A saved copy of the project's files, named by their hash.
_Avoid_: commit, snapshot

**Frozen copy**:
A revision's files laid out for a job to render from. Nothing edits it; an edit found in it is put
back from the revision before it renders.
_Avoid_: checkout, snapshot

**Job**:
A frozen render: a revision, a variant, the full params, the seed, the time window, the delivery
settings and the packages the source runs with. The same job always renders the same file.
_Avoid_: render task, preset

**Requirements**:
`requirements.json`: what the person declared for the film (exact copy, format, craft rules,
timings, placements, locks). Review judges only what it declares.
_Avoid_: rules, spec

**Review**:
Principal frames, a contact sheet and technical checks of a film. It measures everything and
fails only errors and what the requirements declare.
_Avoid_: QA, lint, score

**Delivery**:
The files a job produces for someone else (an mp4, a ProRes mov, a finishing handoff), with
`delivery.json` describing them.
_Avoid_: export (an export is any render to a file)

**Placement**:
Where an output will run (Reels ads, a CTV network, a DOOH screen) and the rules its file must
meet, declared in the requirements.
_Avoid_: platform preset

**Batch**:
Every variant × locale of a film, rendered, reviewed and indexed together by `shaderera deliver`.
_Avoid_: campaign render

**Finishing handoff**:
A delivery as PNG frames, a WAV and `delivery.json`, for an editor or a colourist.
_Avoid_: image sequence export

**Caption**:
A line of text from a source's `captions`, shown from `start` to `end` and written as SRT and
WebVTT sidecars beside an export, never drawn into the frame. Text drawn into the frame is a
**title**.
_Avoid_: subtitle, lower third

**Mix**:
A film's sound: the audio clips it lists inside a job's window, each trimmed, delayed into place
and scaled by its gain, then summed without normalisation. A clip whose file has no sound is
silence.
_Avoid_: soundtrack, audio track

**Stem**:
The mix of the clips in one `group` (dialogue, music, fx). A film's stems sum to its mix.
_Avoid_: bus, track

**Handoff**:
A job frozen with its revision's files and `REPRODUCE.md`, so someone else can render it again.
_Avoid_: archive, bundle

**Plan** and **chunk**:
A plan splits a job into chunks of whole frames, each rendered anywhere and then assembled into
one file that equals a single render. A plan may take frames outside its changed spans from an
earlier plan of the same film, made on the same kind of host.

**Changed span**:
Whole frames that an edit between two revisions may have changed, carried forward by a sequential
source's lookback (or to the window's end without one). Frames outside every changed span are
taken to be unchanged and are checked by sampling.
_Avoid_: changed window (a window is a job's from–to), dirty range, margin

**Bake**:
Frames a film reads that were made outside the host by a command the manifest declares, from
declared inputs. `shaderera bake` makes and stamps them; every command that renders refuses a bake
whose inputs or frames changed since its stamp.
_Avoid_: cache (`io.cache` is derived bytes the host makes itself), render pass

**Preroll**:
Whole frames before a delivery's first frame (black, or the film at negative times), for a
broadcast slate. The film's `t = 0` does not move.

**Analysis artifact**:
Measurements of a footage, image or audio file (`shaderera.analysis/1`), made once by an
analyser and read by the film as data.

**Analyser**:
A script run apart from rendering that measures a file and writes an analysis artifact: ffmpeg,
a music analysis, a model the person downloads. Each one is optional; core runs none.
_Avoid_: adapter (the GPU's word), detector

**Region**:
A named area of an image in an analysis artifact: its mask, its box, its centre, and the region
that holds it (an eye's head).
_Avoid_: segment, selection, object, matte

**Reference tracks**:
Motion measured from a reference (a web page, a clip) in an analysis artifact: one track per
element and channel (x, opacity, rotate…), each a list of values at the source times they were
taken, beside what the source declared. A film copies the reference by reading them.
_Avoid_: keyframes (what a source declares, or what a film writes), curves, animation data

**Reference style**:
The still facts of a reference at one moment in an analysis artifact: each element's box and
computed styles, each text's line boxes and the fonts it was drawn with, and a screenshot. A film
copies the reference's look by reading them.
_Avoid_: design tokens, theme, style guide

**Cut**:
The first frame on which a new shot shows, in a video an analyser measures.
_Avoid_: scene change, edit point

**Transition**:
The frames from a cut until the old shot is gone: a dissolve, a dip or a flash. A hard cut has
none.
_Avoid_: effect, wipe (one kind of transition)

**Move**:
The apparent zoom and pan of the whole frame, as the viewer sees it, whoever made it: an editor's
push on a still or the camera in a clip. Things moving inside the frame are not a move.
_Avoid_: camera motion, Ken Burns (one way to make a move)

**Onset**:
Where a sound starts, as measured in the file that plays.
_Avoid_: hit (in `audio-beat-clock`, a strong onset), attack

**Hit point**:
A time in the film where a sound must land, declared by the film's code. A sound is in sync when
it lands on its hit point.
_Avoid_: cue (a timed line of text, in `text-timed-cues`), sync point, hit

**Trim**:
A stretch of a sound file that a clip plays (its `from` and `to`), as one take.
_Avoid_: region (an area of an image), slice, segment (the part of a source a provenance record
names)

**Provenance record**:
Where one file from outside the project came from (`shaderera.provenance/1`): its source page,
licence, author, the segment used, the credit shown on screen and the file's sha256. Written
when the file arrives, by the `asset-provenance` plugin; the film never reads it.
_Avoid_: source (what a project's entry returns), catalog, metadata

### Plugins

**Plugin**:
Code that earlier films proved, one mechanism per plugin, of one type: a **package plugin** (type
`extension`, an npm package the project imports), a **component** (code copied in), a **preset**
(data that carries no taste) or **media** (fonts, sound, models, images). Once copied in, it is
the project's own. Plugins come from a site's `/r`, a folder or the URL of one (`--site`,
`SHADERERA_SITE`), else Shaderera's own at `https://shaderera.com/r`, built from
`packages/plugins/` in this repository, MIT. The same `/r` serves **looks**, the other kind of
item. Not the Claude Code plugin, which installs the agent skills. Called _item_ in code.
_Avoid_: add-on, registry item, template, asset pack, library, catalog

**Label**:
`shaderera.item.json`: a plugin's name, type, tags, licence and `requires`. It is for finding
plugins and resolving requirements only; no host reads it to render.
_Avoid_: metadata, manifest

**Plumbing plugin**:
A plugin that carries no taste (music analysis, three.js on the host GPU, image decoding). An
agent may add one without being asked. Every other plugin is added only when the person asks.

**Technique plugin**:
A plugin that carries taste: a mechanism that changes how the film looks or moves (engraving,
bloom, a transition, a camera shake). Added only when the person asks. A new style of a technique
is a look, not another technique plugin.
_Avoid_: effect, style, look plugin

**Look**:
A finished appearance picked by eye: settings and data files (a LUT, a curve) for the plugins
it requires, with a preview, named by its result ("Warm negative", "Banknote", "Old monitor").
Adding a look adds the plugins it needs and changes nothing until the film calls them. Each look
names its own licence and source; looks come from `shaderera/looks`, public. A look may show the
film stock it resembles as words ("PORTRA 400 LOOK"), never the maker's logo. Looks may resemble
each other; plugins may not ([0026](docs/adr/0026-looks.md)).
_Avoid_: preset (a plugin of data that carries no taste), style, effect, template, filter
