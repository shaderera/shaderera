// Push-pull hole filling in fragment passes: the known pixels averaged down a pyramid (colour times
// how far each is known, and that weight), the coarsest level made whole, then each level pulled
// up from the one above where it is unknown and relaxed toward the harmonic fill of its edges.
// Ported from RSMPS (src/engine/lib/mask-pushpull.ts, https://github.com/GustafMos/rsmps):
//
//   MIT License
//   Copyright (c) 2026 PixelArtify Studio contributors
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software
//   and associated documentation files (the "Software"), to deal in the Software without
//   restriction, including without limitation the rights to use, copy, modify, merge, publish,
//   distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
//   Software is furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all copies or
//   substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
//   BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
//   NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
//   DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
//
// Ours: the mask as coverage to fill (luma or alpha of any picture), known pixels only where it is
// 0, and the last pass, which copies every pixel outside the mask from the source as it is and
// mixes the fill over the rest by the coverage.

export const FILL_WGSL = /* wgsl */ `
struct P {
  wh: f32,          // relaxation weight along x
  wv: f32,          // along y
  srcAlpha: u32,    // how the picture's alpha is stored: 0 straight, 1 premultiplied, 2 opaque
  maskAlpha: u32,   // how the mask's is
  channel: u32,     // what of the mask is coverage: 0 luma, 1 alpha
  pad0: u32, pad1: u32, pad2: u32,
}

@group(0) @binding(0) var<uniform> u: P;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var a: texture_2d<f32>;
@group(0) @binding(3) var b: texture_2d<f32>;
@group(0) @binding(4) var c: texture_2d<f32>;

struct V { @builtin(position) pos: vec4f }

@vertex fn fullVs(@builtin(vertex_index) i: u32) -> V {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: V;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  return o;
}

fn straight(c: vec4f, kind: u32) -> vec4f {
  if (kind == 2u) { return vec4f(c.rgb, 1.0); }
  if (kind == 1u) {
    if (c.a <= 0.0) { return vec4f(0.0); }
    return vec4f(c.rgb / c.a, c.a);
  }
  return c;
}

// How much of the pixel is to be filled, 0..1.
fn coverage(p: vec2i) -> f32 {
  let m = straight(textureLoad(b, p, 0), u.maskAlpha);
  if (u.channel == 1u) { return clamp(m.a, 0.0, 1.0); }
  return clamp(dot(m.rgb, vec3f(0.2126, 0.7152, 0.0722)) * m.a, 0.0, 1.0);
}

// The known pixels: straight colour times its weight, and the weight. Only a pixel the mask does
// not touch at all is known (so a feathered edge does not bleed what is being removed into the
// fill), as far as it is opaque (a transparent pixel gives no colour).
@fragment fn initFs(i: V) -> @location(0) vec4f {
  let p = vec2i(i.pos.xy);
  let s = straight(textureLoad(a, p, 0), u.srcAlpha);
  let w = select(0.0, s.a, coverage(p) <= 0.0);
  return vec4f(s.rgb * w, w);
}

@fragment fn pushFs(i: V) -> @location(0) vec4f {
  let m = vec2i(textureDimensions(a)) - vec2i(1);
  let q = vec2i(i.pos.xy) * 2;
  let a0 = textureLoad(a, min(q, m), 0);
  let a1 = textureLoad(a, min(q + vec2i(1, 0), m), 0);
  let a2 = textureLoad(a, min(q + vec2i(0, 1), m), 0);
  let a3 = textureLoad(a, min(q + vec2i(1, 1), m), 0);
  return (a0 + a1 + a2 + a3) * 0.25;
}

// The 1×1 top: the mean of everything known, or mid grey when nothing is.
@fragment fn topFs(i: V) -> @location(0) vec4f {
  let t = textureLoad(a, vec2i(0), 0);
  if (t.a < 1e-5) { return vec4f(0.5, 0.5, 0.5, 1.0); }
  return vec4f(t.rgb / t.a, 1.0);
}

// A level: what it knows, and the coarser fill, bilinearly, for the rest.
@fragment fn pullFs(i: V) -> @location(0) vec4f {
  let o = textureLoad(a, vec2i(i.pos.xy), 0);
  let cc = textureSampleLevel(b, smp, i.pos.xy / vec2f(textureDimensions(a)), 0.0).rgb;
  return vec4f(o.rgb + (1.0 - o.a) * cc, 1.0);
}

// One Jacobi step over the unknown part: toward the mean of the four neighbours.
@fragment fn relaxFs(i: V) -> @location(0) vec4f {
  let p = vec2i(i.pos.xy);
  let m = vec2i(textureDimensions(b)) - vec2i(1);
  let o = textureLoad(a, p, 0);
  if (o.a >= 0.999) { return vec4f(o.rgb, 1.0); }
  let l = textureLoad(b, clamp(p + vec2i(-1, 0), vec2i(0), m), 0).rgb;
  let r = textureLoad(b, clamp(p + vec2i(1, 0), vec2i(0), m), 0).rgb;
  let t = textureLoad(b, clamp(p + vec2i(0, -1), vec2i(0), m), 0).rgb;
  let d = textureLoad(b, clamp(p + vec2i(0, 1), vec2i(0), m), 0).rgb;
  let j = (u.wh * (l + r) + u.wv * (t + d)) / (2.0 * (u.wh + u.wv));
  return vec4f(o.rgb + (1.0 - o.a) * j, 1.0);
}

// The picture: outside the mask the source pixel as it is; inside, the fill, opaque, mixed over
// the source by the coverage, stored as the source stores its alpha.
@fragment fn finalFs(i: V) -> @location(0) vec4f {
  let p = vec2i(i.pos.xy);
  let src = textureLoad(a, p, 0);
  let k = coverage(p);
  if (k <= 0.0) { return src; }
  let s = straight(src, u.srcAlpha);
  let fill = textureLoad(c, p, 0).rgb;
  let pm = vec4f(s.rgb * s.a, s.a) * (1.0 - k) + vec4f(fill, 1.0) * k;
  if (u.srcAlpha == 1u) { return pm; }
  if (u.srcAlpha == 2u) { return vec4f(pm.rgb, 1.0); }
  if (pm.a <= 0.0) { return vec4f(0.0); }
  return vec4f(pm.rgb / pm.a, pm.a);
}
`
