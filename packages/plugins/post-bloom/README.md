Optical bloom on a scene-linear frame, before the tone map: the highlights glow out over several scales, neutral or tinted.

```ts
import { createBloom } from './post/bloom.ts'

// in open
const bloom = createBloom(host, { width: W, height: H })

// in render(t): your scene-linear frame (an rgba16float texture of host.gpu), with its bloom,
// then your tone map (color-tonemap) and encoding as usual
const light = bloom.apply(hdr, { amount: 0.2, radius: 96, threshold: 1, knee: 0.5 })
```

What it does: it takes the light above `threshold` from each pixel, with a soft `knee` so the start
has no edge, spreads it over several scales of a pyramid, and adds it back on top of the frame.
A bright light gets a glow that falls off about as 1/r² out to `radius`, as glare in a lens does.
The glow keeps each highlight's hue: white light glows white, a red lamp glows red.

- `amount` (0): how much of the highlights' light comes back as glow. 0 changes nothing, and `apply`
  returns the source itself. At 1 the glow carries as much light as passed the threshold; 0.05–0.5
  is the usual range.
- `radius` (96): how far the glow reaches, in px; the widest scale's σ is half of it. 4 or more; a
  larger radius costs the same.
- `threshold` (1): the linear light where blooming starts, judged on a pixel's brightest channel.
  1 is diffuse white, so only light brighter than white glows; lower it to make more of the frame
  glow.
- `knee` (0.5): half the width of the soft start around the threshold, in linear light. Nothing
  blooms below threshold − knee, and everything that passes the threshold does above threshold +
  knee. 0 is a hard edge.
- `tint` ([1, 1, 1]): the glow's colour, display values 0–1 (converted to linear light). White keeps
  it neutral.

`highlights(c, threshold, knee)` is the knee on the CPU, giving the same values as the shader. The
test checks the GPU against it.

Where it goes: on light, before the tone map. It needs values above 1 to tell a light from a white
wall, so give it the frame in linear light from your renderer (rgba16float or rgba32float; an
`-srgb` texture is read as linear), at the frame's size. The output is an rgba16float texture of
the same light, alpha as it came, for `color-tonemap` next. On a display-referred frame (sRGB, 0–1)
it does nothing useful: nothing passes a threshold of 1, and a lower threshold makes every white
glow alike.

How it differs from `post-halation`: halation is the film's own scatter, light bouncing off the
back of the film base into the red-sensitive layer, so it is red-orange and close around the edges
of bright things. Bloom is glare in the optics, neutral, and wide. A film look may use both, each
with its own settings.

Performance: everything is made once in `createBloom`: the pipelines, a pyramid of rgba16float
textures at the frame's size and below (about 22 MB at 1920×1080), and the output (17 MB). A frame
is one pass to take the highlights, one per pyramid level to halve them (post-blur's 13-tap
filter), and one to add the levels back, each read through a B-spline: about 0.5 ms at 1920×1080
on a desktop GPU, at any radius. Nothing is compiled or allocated per frame, and nothing carries
over from one frame to the next: the same frame and parameters give the same bytes.

`apply` writes into the same texture on every call. Needs WebGPU (`host.gpu`), in the browser or in
Node with `webgpu`, and `post-blur`'s passes, which `add` brings in.
