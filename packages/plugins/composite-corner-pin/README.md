A corner pin, as one WebGPU pass: one picture drawn into a four-cornered shape on the frame. A
photo on a phone screen, a view through a window, a print on a sheet of paper, a poster on a wall.

```ts
import { createCornerPin } from './composite/corner-pin.ts'

// in open
const pin = createCornerPin(host, { width: W, height: H })

// in render(t): the picture, and where its four corners land on the frame, in px
const color = pin.apply(screenshot, {
  corners: [[412, 180], [905, 214], [880, 1102], [396, 1060]], // TL, TR, BR, BL
})
return [{ color, alpha: 'premultiplied' }]
```

- `corners` (required): where the picture's top-left, top-right, bottom-right and bottom-left
  land, in frame px. `[0, 0]` is the frame's top-left edge and `[W, H]` its bottom-right edge, so
  the frame's own four corners with a picture of the frame's size give the picture back. The
  shape must be convex: one that folds over itself, or has three corners on a line, throws and
  names the corner. Corners in the other turning order draw the picture mirrored.
- `feather` (0): px of soft edge inside the shape. 0 is a hard edge, antialiased over one pixel.

Outside the shape is transparent. The output is the pinned picture only: put it over the plate
with an ordinary `over` (return it as a layer above), `composite-blend` or `composite-matte`.
Nothing is added: no reflections, glare or shadow, which are the film's own.

The 3×3 matrix is solved on the CPU on every call from the four corners, so corners can change
every frame by whatever the film gives them (`motion-keyframes`, or a tracker's numbers). The
solver is exported for mapping points yourself:

```ts
import { homography, mapPoint } from './composite/corner-pin.ts'

const m = homography([[0, 0], [w, 0], [w, h], [0, h]], corners) // picture px to frame px
const [x, y] = mapPoint(m, [w / 2, h / 2]) // where the picture's centre lands
```

The picture is read bilinearly on premultiplied values, so its edges have no dark or light halo.
There are no mipmaps: a picture squeezed to far fewer pixels than it has shimmers when it moves.
Draw it smaller first (`image-fit` into a smaller canvas) when that happens.

A picture is a canvas (straight alpha, as Canvas2D keeps it), or `{ color, alpha }` as a protocol
layer declares it: a `GPUTexture` of `host.gpu` with `TEXTURE_BINDING`, or a canvas, with
`'premultiplied'`, `'straight'` or `'opaque'`. Unlike the other `composite-*` plugins, the picture
may be any size. The output is premultiplied `rgba8unorm` at the frame's size, reused on every
call. Needs WebGPU (`host.gpu`).
