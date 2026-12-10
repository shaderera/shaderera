// The halation passes, on scene-linear light. over: the light over the threshold, through a soft
// knee, into level 0 of a pyramid that post-blur's DOWN_WGSL halves level by level. halation: each
// channel read from the pyramid as a Gaussian of its own σ (post-blur's B-spline), tinted, added.

import { FULL_VS, PYRAMID_WGSL } from './blur.wgsl.ts'

export const OVER_WGSL = /* wgsl */ `${FULL_VS}
struct Over { a: vec4f }  // threshold, knee, 0, 0

@group(0) @binding(0) var<uniform> u: Over;
@group(0) @binding(1) var src: texture_2d<f32>;

// None below threshold - knee, what passes the threshold above threshold + knee, a quadratic
// between; a pixel's brightest channel decides, so its hue holds.
@fragment fn overFs(i: V) -> @location(0) vec4f {
  let c = max(textureLoad(src, vec2u(i.pos.xy), 0).rgb, vec3f(0.0));
  let peak = max(c.r, max(c.g, c.b));
  let k = u.a.y;
  let soft = clamp(peak - u.a.x + k, 0.0, 2.0 * k);
  let curve = soft * soft / max(4.0 * k, 0.000001);
  return vec4f(c * (max(curve, peak - u.a.x) / max(peak, 0.000001)), 0.0);
}
`

export const HALATION_WGSL = /* wgsl */ `${FULL_VS}${PYRAMID_WGSL}
struct Halation {
  a: vec4f,  // the tint in linear light times the amount, pyramid levels
  b: vec4f,  // each channel's σ in px: red, green, blue; 0
}

@group(0) @binding(0) var<uniform> u: Halation;
@group(0) @binding(1) var work: texture_2d<f32>;
@group(0) @binding(2) var lin: sampler;
@group(0) @binding(3) var src: texture_2d<f32>;

// A Gaussian of sigma px: the two levels either side, mixed so their variances add up to sigma².
fn gaussian(uv: vec2f, sigma: f32) -> vec3f {
  let top = u32(u.a.w) - 1u;
  var k = 0u;
  loop {
    if (k >= top || sigmaOf(k + 1u) > sigma) { break; }
    k++;
  }
  if (k >= top || sigma <= sigmaOf(0u)) { return bspline(uv, k).rgb; }
  let a = sigmaOf(k);
  let b = sigmaOf(k + 1u);
  return mix(bspline(uv, k), bspline(uv, k + 1u), (sigma * sigma - a * a) / (b * b - a * a)).rgb;
}

@fragment fn halationFs(i: V) -> @location(0) vec4f {
  let c = textureLoad(src, vec2u(i.pos.xy), 0);
  let glow = vec3f(gaussian(i.uv, u.b.x).r, gaussian(i.uv, u.b.y).g, gaussian(i.uv, u.b.z).b);
  return vec4f(c.rgb + u.a.rgb * glow, c.a);
}
`
