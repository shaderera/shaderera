Fill where a mask says from the pixels around it, on the GPU: a post removed from a plate, a clean
plate behind a cut-out, a picture extended past its edge. Every pixel outside the mask comes out
as it went in, bit for bit.

```ts
import { createFillHoles } from './image/fill-holes.ts'

// in open
const fill = createFillHoles(host, { width: W, height: H })

// in render(t): the picture, and a mask where white (or opaque) is to be filled
const plate = fill.apply(photo, { mask: holeMask, channel: 'luma' })
return [{ color: plate, alpha: 'opaque' }]
```

**It is not a generative inpaint.** It gives smooth colour carried in from the edges: a hole
across a gradient continues the gradient, and a hole across detail, grain or a hard line comes
back soft. Texture or grain over the fill is the film's.

**The call.** `fill.apply(picture, { mask, channel })`:
- `picture` and `mask` are each a canvas (straight alpha, as Canvas2D keeps it), or
  `{ color, alpha }` as a protocol layer declares it: a `GPUTexture` of `host.gpu` with
  `TEXTURE_BINDING`, or a canvas, with `'premultiplied'`, `'straight'` or `'opaque'`. Both at
  the size given to `createFillHoles`; another size throws.
- `channel` (required): what of the mask is the coverage to fill. `'luma'` is its Rec. 709 luma
  times its alpha, so white fills and black keeps; `'alpha'` is its alpha alone.
- The coverage is 0–1: 0 keeps the pixel as it is, 1 replaces it with the fill, and between
  mixes the fill over it, so a feathered mask gives a feathered patch.

**The texture.** At the picture's size, in its format (`rgba8unorm` for a canvas), its alpha
stored as it was given; reused on every call. Inside the mask the fill is opaque, so the
transparent part of a canvas, masked, is filled from the drawn part: that is how a picture is
extended past its edge.

**Which pixels feed the fill.** Only those the mask does not touch at all, as far as they are
opaque: a feathered edge does not bleed what is being removed into the fill, and a transparent
pixel gives no colour. Mask the thing a little wider than it is, so its edge and any shadow or
halo go too. With nothing known, the fill is mid grey.

**Options**, with RSMPS's tuning as the defaults:
- `relax` (2): Jacobi passes a level, which take the fill toward the smooth (harmonic)
  interpolation of its edges; 0 is pure push-pull, with the pyramid's steps.
- `fineRelax` (4): extra passes on the two finest levels.
- `direction` (none): `{ angle, amount }`, radians and 0–1, to carry the fill along a direction
  more than across it (stripes, a horizon).

**How it fills.** Push-pull: the known pixels, weighted, are averaged 2×2 down a pyramid to 1×1;
then from the top down each level keeps what it knows and takes the rest from the level above,
bilinearly, and relaxes it. One command buffer a call, every pyramid texture and bind group made
once in `createFillHoles`. On a horizontal gradient a 36 px hole came back within 2 of 255 at
worst (0.5 on average). The same call gives the same bytes on the same GPU.

Needs WebGPU (`host.gpu`). The push-pull in `src/image/fill-holes.wgsl.ts` is ported from
[RSMPS](https://github.com/GustafMos/rsmps)' `mask-pushpull.ts` (MIT, Copyright (c) 2026
PixelArtify Studio contributors), and the file carries its notice. The mask as coverage, the known
pixels only where it is 0, and the pass that keeps the rest bit for bit are ours.
