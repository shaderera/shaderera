The motion between two pictures, per pixel, measured on the GPU: how far each pixel of the second
picture moved since the first, and how sure the measurement is. What the film does with it
(motion blur from footage, a frame made between two, a smear, a CG element moved with the plate)
is the film's code.

```ts
import { createOpticalFlow } from './image/optical-flow.ts'

// in open
const flow = createOpticalFlow(host, { width: W, height: H })

// in render(t): the frame before and this one, at W×H
const v = flow.between(previous, frame) // rgba16float texture, reused on every call
// bind v in your own pass: rg = px moved since `previous`, b = confidence
```

**The texture.** An `rgba16float` texture of `host.gpu` on the flow grid, `flow.size` (half the
pictures' size by default). At each pixel of the second picture, `r` and `g` are how far its
content moved since the first, in px of the pictures, positive right and down; `b` is the
confidence, 0–1; `a` is 1. Sample it bilinearly at any size: the values stay in px of the
pictures. The texture is reused on every call, so read or use it before the next one.

**The pictures.** A canvas (straight alpha, as Canvas2D keeps it), or `{ color, alpha }` as a
protocol layer declares it: a `GPUTexture` of `host.gpu` with `TEXTURE_BINDING`, or a canvas,
with `'premultiplied'`, `'straight'` or `'opaque'`. Both at the size given to
`createOpticalFlow`; another size throws. The flow is measured on luma (Rec. 709 weights on the
values as given, over black where there is alpha).

**The confidence** is low where the motion cannot be known: a flat patch or a lone straight edge
has nothing to pin it down (a checkerboard is trusted at its corners only), and where the first
picture, moved, does not become the second (ground a subject uncovers, a cut, a flash) the
residual is high. It is the product of two terms: the window's corner strength (the smaller
eigenvalue of its luma gradients) against `corner`, and the residual after the fit against
`residual`. Threshold it, or weight by it.

**Options**, with RSMPS's tuning as the defaults:
- `scale` (0.5): the flow grid against the pictures, 0.05–1, never under 16 texels on the short
  side.
- `levels` (3): pyramid levels, coarse to fine; fewer when the coarsest would be under 6 texels.
- `iterations` (2): solver passes a level.
- `window` (3): the window's radius in texels of the level, 1–6 (3 is 7×7, Gaussian weighted).
- `corner` (0.00005, ours): the corner strength at which the confidence is one half, about a luma
  gradient of 2 of 255 a texel.
- `residual` (0.02, ours): the luma residual at which the confidence falls to 1/e, about 5 of 255.

**How it measures.** Pyramidal Lucas-Kanade in fragment passes: each picture's luma on the flow
grid (a 2×2 box, so it does not alias), halved for each level, then at each level from the
coarsest the motion is refined from the coarser estimate by solving the window's 2×2 system,
each step clamped to 2 texels. One command buffer a call, `2 + 2 × (levels − 1) + levels ×
iterations` passes (12 by default), every texture and bind group made once in
`createOpticalFlow`, nothing read back. The same two pictures give the same bytes on the same GPU.

**Limits.** One motion a window: at a subject's edge the flow blurs across it for about a window
at each level, and the confidence drops there. Motion faster than the pyramid follows is lost: at the
defaults a 16 px shift was measured exactly, 24 px only in half the picture, 32 px not at all.
Changes of light read as motion or lower the confidence. It measures between two pictures only, with no memory of the frames before.

Needs WebGPU (`host.gpu`). The solver in `src/image/optical-flow.wgsl.ts` is ported from
[RSMPS](https://github.com/GustafMos/rsmps)' optical flow (MIT, Copyright (c) 2026 PixelArtify
Studio contributors), and the file carries its notice. The confidence is ours.
