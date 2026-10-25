# Decisions

One file per decision, in the order they were made.

- [0002](0002-webgpu-in-node-is-the-projects-dependency.md): WebGPU in Node comes from the
  project's own `webgpu` package, not from `shaderera`.
- [0003](0003-variants-revisions-and-jobs.md): variants in the manifest; saved revisions and
  frozen render jobs above the protocol.
- [0006](0006-browser-host-and-dom.md): a browser host beside the Node host, the project's DOM,
  and depth.
- [0007](0007-gpu-first-host.md): the host composites on the GPU, and export runs on several
  hosts at once.
- [0008](0008-core-extensions-and-catalog.md): core, extensions and the catalog of registry
  items.
- [0009](0009-no-camera-model-in-core.md): core has no camera model, only a matrices hook.
- [0010](0010-engine-licence-and-public-history.md): the engine's licence, and a fresh history in
  public (its licence part is superseded by 0013).
- [0011](0011-experts-and-agents-no-taste-lock.md): for experts and their agents, with no house
  style.
- [0012](0012-delivery-and-agent-tooling.md): delivery and agent tooling for professionals.
- [0013](0013-the-engine-is-mit.md): the engine is MIT, and the name stays the project's.
- [0014](0014-plugins-in-one-cli.md): plugins, one word and one CLI (supersedes 0008's
  `shaderera-registry` CLI and its words).
- [0015](0015-sequential-lookback.md): a sequential source may declare its lookback.
- [0016](0016-bakes.md): bakes, frames made outside the host, declared, stamped and refused
  when stale; and what was decided not to build yet.
- [0017](0017-outside-media.md): outside media, a provenance record per file and a guide to
  finding them, not a skill.
- [0018](0018-hearing-with-clap.md): hearing with CLAP in Node, and `audio-listen` built
  before a film proved it.
- [0019](0019-templates-on-shaderera-com.md): templates on shaderera.com, each showing its source,
  while the engine stays for experts; forking is a command of the one CLI.
- [0020](0020-films-not-templates.md): films, not templates, on shaderera.com; a forkable film
  is one shared with its source (amends 0019).
- [0021](0021-studio-drives-the-local-cli.md): the studio is a page on shaderera.com that drives
  the person's local CLI; code reaches the site only when they share.
- [0022](0022-chunks-on-a-rented-gpu.md): a plan's chunks on a rented GPU machine
  (`render --on runpod`), RunPod first behind a provider seam, always deleted, and resumable.
- [0023](0023-hdr10-delivery.md): HDR10 delivery, opted into by a film, with its own tone
  mapping and SDR render, HEVC Main 10 masters measured on the GPU.
- [0024](0024-a-player-origin-per-version.md): a version's web player on its own origin,
  `<label>.shadererausercontent.com`, so Chrome keeps its WebGPU shaders; the domain on the Public
  Suffix List against a cookie bomb, and the deploy waiting on the owner.
- [0025](0025-comments-and-activity-in-the-studio.md): comments on the film in the project's
  `versions/`, the agent's activity recorded by the CLI and MCP, compare from the revisions
  comments name, and studio protocol v2 (amends 0003 and 0021).
- [0026](0026-looks.md): looks, a finished appearance picked by eye, its own item type in a public
  `shaderera/looks`, each with its own licence; film, look and plugin as three nouns; `look-*`
  plugins renamed (amends 0014).
- [0027](0027-video-frames-as-ycbcr.md): `io.video` frames as Y'CbCr 4:2:0 planes on request, and
  core's `videoTexture` converting them in integer WGSL so both hosts give the same bytes; RGBA
  stays the default (amends 0007).
- [0028](0028-stills-decoded-once-in-the-cli.md): `io.image` decoded once in the CLI for every
  host by one Rust→WASM module (zune-jpeg, zune-png), shrunk to `maxSize` with one fixed
  area-average filter, and cached at the decoded size; GPU mips deferred (amends 0007).
- [0029](0029-large-files-stored-once.md): a stored file placed once, by clone, then read-only
  link, then copy, for frozen copies (never a link into the working tree); footage still stored
  whole in the project, with no shared store and no external references (amends 0003).
- [0030](0030-footage-frames-decoded-ahead.md): footage frames, in steps: the CLI's one decoder
  decodes on several threads and further ahead, over the same pipe (step 1); a ring in shared
  memory only if the pipe hop is still over a third of the wait (step 2, deferred, needs a native
  module); the same bytes; hardware decode allowed but not the default yet (amends 0007).
- [0031](0031-footage-at-ten-bits.md): footage at 10 bits, as `yuv420p10` Y'CbCr planes a film
  asks for per call, converted by core's `videoTexture` to exact half float; RGBA and 8-bit
  planes unchanged (amends 0027).
- [0032](0032-reference-copying.md): reference copying, measured into frozen data and never
  reduced to named easings; web capture is a plugin with an injected clock, comparing is core
  and measures only.

0001, 0004 and 0005 were withdrawn before 0.1.0: they described things that no longer exist.
