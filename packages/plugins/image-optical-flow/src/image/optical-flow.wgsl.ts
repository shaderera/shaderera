// Pyramidal Lucas-Kanade optical flow in fragment passes: a luma pass per picture, 2× box
// downsamples, then solver passes coarse to fine. The solver is ported from RSMPS
// (src/engine/lib/optical-flow.ts, https://github.com/GustafMos/rsmps):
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
// Ours: the confidence in the last pass (how well the window pins the motion down, and how well
// the moved first picture matches the second), and the output in px of the input.

export const FLOW_WGSL = /* wgsl */ `
struct P {
  size: vec2f,    // the pass's target, texels
  gscale: f32,    // 2 when the estimate comes from the coarser level, else 1
  rad: f32,       // window radius, texels of the level
  toPx: vec2f,    // texels of the flow grid -> px of the input
  last: u32,      // 1 on the final pass: write the output encoding
  hasEst: u32,    // 0 on the very first solver pass: start from no motion
  alpha: u32,     // the input's alpha (luma pass): 0 straight, 1 premultiplied, 2 opaque
  kappa: f32,     // confidence: the corner strength at which it is one half
  tau: f32,       // confidence: the residual (luma) at which it falls to 1/e
  pad: f32,
}

@group(0) @binding(0) var<uniform> u: P;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var a: texture_2d<f32>;
@group(0) @binding(3) var b: texture_2d<f32>;
@group(0) @binding(4) var est: texture_2d<f32>;

struct V { @builtin(position) pos: vec4f }

@vertex fn fullVs(@builtin(vertex_index) i: u32) -> V {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: V;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  return o;
}

// Luma of the picture as it shows over black, Rec. 709 weights on its values.
fn lumaOf(c: vec4f) -> f32 {
  var rgb = c.rgb;
  if (u.alpha == 0u) { rgb = rgb * c.a; }
  return dot(rgb, vec3f(0.2126, 0.7152, 0.0722));
}

// The input resampled to the flow grid, luma in .b: a 2×2 box in source space, so it does not alias.
@fragment fn lumaFs(i: V) -> @location(0) vec4f {
  let uv = i.pos.xy / u.size;
  let d = 0.25 / u.size;
  var l = 0.0;
  l += lumaOf(textureSampleLevel(a, smp, uv + vec2f(-d.x, -d.y), 0.0));
  l += lumaOf(textureSampleLevel(a, smp, uv + vec2f( d.x, -d.y), 0.0));
  l += lumaOf(textureSampleLevel(a, smp, uv + vec2f(-d.x,  d.y), 0.0));
  l += lumaOf(textureSampleLevel(a, smp, uv + vec2f( d.x,  d.y), 0.0));
  return vec4f(0.0, 0.0, l * 0.25, 1.0);
}

// Half size: the bilinear tap at a coarse texel's centre is the box of the four fine ones.
@fragment fn downFs(i: V) -> @location(0) vec4f {
  return vec4f(0.0, 0.0, textureSampleLevel(a, smp, i.pos.xy / u.size, 0.0).b, 1.0);
}

fn tap(t: texture_2d<f32>, q: vec2f) -> f32 {
  return textureSampleLevel(t, smp, q / vec2f(textureDimensions(t)), 0.0).b;
}

// One Lucas-Kanade step: a is the second picture's level, b the first's. v is the backward vector
// (the second's pixel came from the first's at px + v), refined from the estimate.
@fragment fn lkFs(i: V) -> @location(0) vec4f {
  let px = i.pos.xy;
  var v0 = vec2f(0.0);
  if (u.hasEst == 1u) { v0 = textureSampleLevel(est, smp, px / u.size, 0.0).rg * u.gscale; }
  let n = i32(u.rad);
  let sig = max(1.0, u.rad * 0.6);
  var sw = 0.0; var gxx = 0.0; var gxy = 0.0; var gyy = 0.0; var bx = 0.0; var by = 0.0; var rr = 0.0;
  for (var j = -n; j <= n; j++) {
    for (var k = -n; k <= n; k++) {
      let o = vec2f(f32(k), f32(j));
      let w = exp(-dot(o, o) / (2.0 * sig * sig));
      let q = px + o;
      let pw = q + v0;
      let ix = (tap(b, pw + vec2f(1.0, 0.0)) - tap(b, pw - vec2f(1.0, 0.0))) * 0.5;
      let iy = (tap(b, pw + vec2f(0.0, 1.0)) - tap(b, pw - vec2f(0.0, 1.0))) * 0.5;
      let r = tap(b, pw) - tap(a, q);
      sw += w; gxx += w * ix * ix; gxy += w * ix * iy; gyy += w * iy * iy;
      bx += w * ix * r; by += w * iy * r; rr += w * r * r;
    }
  }
  gxx = gxx / sw; gyy = gyy / sw; gxy = gxy / sw; bx = bx / sw; by = by / sw; rr = rr / sw;
  let hx = gxx + 0.0001;
  let hy = gyy + 0.0001;
  let det = hx * hy - gxy * gxy;
  var d = vec2f(-(hy * bx - gxy * by), -(hx * by - gxy * bx)) / det;
  d = clamp(d, vec2f(-2.0), vec2f(2.0));
  let v = v0 + d;
  if (u.last == 0u) { return vec4f(v, 0.0, 1.0); }
  // The smaller eigenvalue of the structure tensor: near zero on a flat patch or a lone edge,
  // where the window cannot pin the motion down.
  let half = (gxx + gyy) * 0.5;
  let lmin = max(0.0, half - sqrt(0.25 * (gxx - gyy) * (gxx - gyy) + gxy * gxy));
  // The residual after the step, to first order: high where the first picture, moved, does not
  // become the second (an occlusion, a cut, a change of light).
  let res2 = max(0.0, rr + 2.0 * (d.x * bx + d.y * by) + d.x * d.x * gxx + 2.0 * d.x * d.y * gxy + d.y * d.y * gyy);
  let conf = lmin / (lmin + u.kappa) * exp(-res2 / (u.tau * u.tau));
  // Forward motion (first picture to second), at the second's pixel, in px of the input.
  return vec4f(-v * u.toPx, conf, 1.0);
}
`
