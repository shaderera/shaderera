A film look's data applied in the right order, in one call: the input decoded, white balance and exposure, halation, bloom, the tone map, `toSrgb`, a display LUT at a strength, grain.

```ts
import { createChain, type Look } from './post/chain.ts'

// the look: plain data, every stage optional (a look item's settings, or your own)
const look: Look = {
  input: { transfer: 'logc3', gamut: 'awg3', range: 'limited' },
  whiteBalance: 4300,
  exposure: 0.3,
  halation: { amount: 0.3, threshold: 1, knee: 0.5, radius: 24, spread: [1, 0.55, 0.3], tint: [1, 0.45, 0.2] },
  tonemap: 'agx',
  lut: { path: 'luts/print.cube', strength: 0.8 },
  grain: { amount: 0.04, size: 1.5, color: 0.2, midtones: 0.7 },
}

// in open
const chain = createChain(host, { width: W, height: H })
await chain.load(look) // checks the look and reads its LUT now, so a bad one fails here

// in render(t): your frame (a texture of host.gpu at the frame's size), finished
const color = await chain.apply(frame, look, { frame: options.frame })
return { color, alpha: 'opaque' }
```

It carries no taste and holds no settings of its own: every number that changes the picture is in
the look, and a stage the look leaves out is skipped. It is plumbing, so an agent may add it
unasked; the look it applies is the person's.

When to use it: a film that uses a look (an item of type `look`, or a look the person wrote out as
data) and wants it applied as one call, in the order a colourist would. When not: a film whose
own output shader already does some of these stages, or wants another order, a CDL, curves or a
qualifier in between. Call the plugins it composes in your own shader then; each README says
where it goes.

## The order, and why

1. **Input**: the source's transfer decoded to linear light, and its gamut to Rec.709
   (`color-spaces`, `render-srgb` for sRGB). Everything after works on scene-linear Rec.709.
2. **White balance and exposure** (`color-primary`): on scene-linear light, before anything clips;
   a clipped highlight turns cyan once it is balanced.
3. **Halation** (`post-halation`), then **bloom** (`post-bloom`): they need light over white to
   tell a lamp from a white wall, so they go before the tone map rolls the highlights off.
4. **Tone map** (`color-tonemap`), then **`toSrgb`** (`render-srgb`): light to display values.
5. **Display LUT** (`color-lut`): most creative LUTs and the open film-emulation Halds are
   display values in and out, so it takes the encoded frame, and nothing encodes again after it.
6. **Grain** (`post-film-grain`): on the finished display frame, last, so nothing grades it.

Stages 1 and 2 are one matrix and a curve in a pass of this plugin's own; so are 4 and 5. With
no halation and no bloom, all four colour stages are one pass.

## The look

`Look`, every field optional:

| Field | What | Range |
|---|---|---|
| `input` | the source's space: `{ transfer, gamut, range? }`. Left out: the source is scene-linear Rec.709 already (a float texture from your renderer) | |
| `input.transfer` | `linear`, `srgb`, `acescct`, or a log curve `color-spaces` decodes: `slog3`, `logc3`, `logc4`, `vlog`, `clog3`, `flog2`, `davinci` | |
| `input.gamut` | a name of `color-spaces`' `GAMUTS` (`rec709`, `rec2020`, `p3d65`, `ap0`, `ap1`, `sgamut3`, `sgamut3cine`, `awg3`, `awg4`, `vgamut`, `cinemagamut`, `fgamut`, `dwg`), or `{ red, green, blue, white }` in xy | |
| `input.range` | for the camera curves only, and then required: `clip.colour.range`. `limited` turns the 0–1 values back into 10-bit codes, (876 v + 64) / 1023, as the curves take them | `full`, `limited` |
| `whiteBalance` | the white the scene was lit by, shown as D65 (Bradford): a Kelvin number or an xy pair | 1667–25000 K |
| `exposure` | stops: the light times 2^stops | any |
| `halation` | `post-halation`'s settings, every one given: `amount`, `threshold`, `knee`, `radius`, `spread`, `tint` | its README |
| `bloom` | `post-bloom`'s settings, every one given: `amount`, `radius`, `threshold`, `knee`, `tint` | its README |
| `tonemap` | `pbrNeutral` or `agx`. Left out: no tone map, and `toSrgb` clips the light at white | |
| `lut.path` | a `.cube` file (1D, 3D, or a shaper before a 3D table) read with `host.io.read`, or a HaldCLUT image (`.png`, `.jpg`) decoded with `host.io.image` at full size | |
| `lut.strength` | how much of the LUT shows, required | 0–1 |
| `lut.input` | left out: a display LUT. Given (`{ transfer, gamut, range? }`): a log-to-display LUT that takes the light encoded in that space (`range` as for `input`: how the LUT takes a camera curve's codes), in place of the tone map and `toSrgb`; a look with it has no `tonemap` | |
| `grain` | `post-film-grain`'s settings, every one given: `amount`, `size`, `color`, `midtones`; `seed` optional | its README |

**A look item's JSON.** A look item ships its settings as a JSON file. Read it with `readLook`,
which checks it with the errors `load` gives and returns it as a `Look` (a JSON import widens
`spread` and `tint` to `number[]`, so a cast does not typecheck):

```ts
import { readLook } from './post/chain.ts'
import warmNegative from '../looks/warm-negative.json' with { type: 'json' }

const look = readLook(warmNegative)
```

The stages that come from other plugins take all their settings from the look: the chain never
falls back on their defaults. A stage with a setting missing throws and names it.

**Strength.** The LUT's output mixed with what the chain shows without the LUT, in display values
(sRGB-encoded, 0–1): `shown × (1 − strength) + lut(x) × strength`, where `x` is `shown` for a
display LUT and the light encoded in `lut.input` for a log one. 0 is the frame without the LUT,
byte for byte (the LUT is still read, so a bad file still fails); 1 is the LUT alone. It covers
the LUT only: the other stages have their own amounts (`halation.amount`, `bloom.amount`,
`grain.amount`, `exposure`), and a mix across the tone map has no one right space.

**Grain's seed.** `grain.seed` when the look gives one (grain that holds), else
`options.frame` (grain that lives). With neither, `apply` throws.

**The empty look** gives `toSrgb` of the source alone: no tone map, so light past white clips. A
tone map is a choice of look, so the chain makes none for you.

## Which LUT goes where

- A **display LUT** (Rec.709 or sRGB in and out: most creative LUTs, the open film Halds) goes
  after the tone map and `toSrgb`, as here. Give the look a `tonemap` when the source has light
  over white; without one the LUT sees it clipped.
- A **log-to-display LUT** (a film print LUT made for LogC3, ACEScct and so on) replaces the tone
  map and `toSrgb`: set `lut.input` to the space it was made for. Its strength mixes it with the
  clipped `toSrgb` of the light.
- A LUT made for SDR clamps at its domain, so it clips an `hdr10` film's highlights: use the chain
  on the `sdr` range only. Its output is display values, sRGB-encoded.

## What it gives and needs

`apply(source, look, { frame })` returns an opaque `rgba8unorm` texture of display values 0–1 at
the frame's size, the same texture on every call: return it as `{ color, alpha: 'opaque' }`. The
source is a texture of `host.gpu` at the frame's size with `TEXTURE_BINDING`, read in the space
`look.input` names; its alpha is dropped. A look that names something unknown (a transfer, a
gamut, a tone map), a LUT file that is missing or not a LUT, a Hald of the wrong size, or a
strength out of 0–1 makes `apply` (and `load`) throw with what went wrong: never an ungraded frame.

`chainColor(rgb, look, lut?)` is the colour stages on the CPU (not halation, bloom or grain, which
work on neighbours), the same values as the GPU within an 8-bit step, for a swatch; pass the LUT
read with `readCube` or `readHald`.

## Performance

`createChain` makes the two pipelines, the textures and `post-halation`'s, `post-bloom`'s and
`post-film-grain`'s once. A LUT file is read, parsed and uploaded once per path, on `load` or the
first `apply` that names it; a failed read is tried again on the next call. A frame writes
uniforms and draws: one pass for the colour stages, plus one before halation and bloom when the
look has them, plus their passes and grain's. Measured on Dawn (D3D12, an RTX 5070 Ti) at
1920×1080: about 0.3 ms a frame for the colour stages and a LUT, about 1.4 ms for a whole look
with halation, bloom and grain. The textures it holds at 1920×1080: about 25 MB of its own, plus
halation's and bloom's pyramids.

Needs WebGPU (`host.gpu`), in the browser or in Node with `webgpu`, and the plugins above, which
`add` brings in.
