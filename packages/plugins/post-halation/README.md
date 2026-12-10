Film halation on scene-linear light, before the tone map: the red-orange glow film gets around bright highlights.

```ts
import { createHalation } from './post/halation.ts'

// in open
const halation = createHalation(host, { width: W, height: H })

// in render(t): your frame in scene-linear light (an rgba16float texture of host.gpu), with
// halation, then your tone map
const light = halation.apply(hdr, { amount: 0.3, threshold: 1, radius: 30 })
```

On film, bright light passes through the emulsion, reflects off the back of the base and exposes
the red-sensitive layer again from behind, so lamps, windows and specular glints get a warm halo.
This pass imitates that: it takes the light over a threshold into `post-blur`'s pyramid, reads it
back as a Gaussian of a different reach for each channel (red widest, blue least), tints it and
adds it to the frame.

- `amount` (0): how much of the light over the threshold comes back as glow. At 0 the frame is
  left as it was: `apply` returns the source texture itself and runs nothing. 0.2 to 1 is a usual
  range.
- `threshold` (1): the scene-linear light a pixel's brightest channel must pass to glow, after
  exposure. 1 is diffuse white; raise it so only lamps and glints glow.
- `knee` (0.5): half the width of the soft start around the threshold, in linear light. Nothing
  glows below `threshold − knee`, all that passes the threshold does above `threshold + knee`, and
  a quadratic eases between. 0 is a hard edge. The same knee as `post-bloom`'s.
- `radius` (24): how far red's glow reaches, in px of the frame; a Gaussian of σ half of it.
  Give it in proportion to the frame: 24 at 1080 is 48 at 2160.
- `spread` ([1, 0.55, 0.3]): each channel's reach as a share of `radius`. Red goes farthest, as on
  film. Near the highlight the narrower glows are the brighter, so the halo is warm white close in
  and red at its edge.
- `tint` ([1, 0.45, 0.2]): the glow's colour as display values 0–1, multiplied in. [1, 1, 1] keeps
  the colour of the light itself.

The glow is linear in the light: a lamp at 40 sends out ten times what one at 5 does. Lower the
exposure or raise the threshold if the brightest lights flood the frame.

Where it goes: on scene-linear light (Rec.709 primaries), after exposure and white balance
(`color-primary`) and before the tone map (`color-tonemap`). On display values there is nothing
over white to glow, and after the tone map the highlights have already been rolled off. The
output is an `rgba16float` texture of scene-linear light with the source's alpha, for the shader
that tone maps and encodes the frame. The source must be at the frame's size with
`TEXTURE_BINDING`: a float texture (`rgba16float`, `rgba32float`), or an `-srgb` one read as linear.

What it is not: bloom. Bloom is a wide, colourless glow from lens and eye scatter (a separate
plugin, `post-bloom`). Halation is tight, warm and comes from the film itself. It is also not grain
or a vignette; those go after the tone map. One frame in, one frame out, with no state between
frames, so the same frame always gives the same picture.

Cost: one pass for the light over the threshold, the pyramid's halvings (post-blur's) and one
pass that reads each channel's Gaussian from it and adds it back, so any radius costs the same.
Pipelines, textures and bind groups are made once; a frame writes two small uniform buffers and
draws. Measured on Dawn (D3D12): about 0.3 ms a frame at 1920×1080 and 0.8 ms at 3840×2160. The
pyramid and the output are `rgba16float`, so light far over white keeps its value and a faint
glow its smooth fall-off. The pyramid is as deep as the frame's shorter side allows, so a radius
much past that side comes out narrower.

`apply` writes into the same texture on every call. Needs WebGPU (`host.gpu`), in the browser or
in Node with `webgpu`.
