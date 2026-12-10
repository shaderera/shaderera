// The bloom passes. knee: the highlights of the scene-linear frame, above a threshold with a soft
// knee, into level 0 of a pyramid that post-blur's DOWN_WGSL halves level by level. bloom: the
// frame plus its levels, each read through post-blur's B-spline, weighted and tinted.

import { FULL_VS, PYRAMID_WGSL } from './blur.wgsl.ts'

// What of a pixel's light blooms: none below threshold − knee, all of what passes the threshold
// above threshold + knee, a quadratic between. Scaled by the brightest channel, so the hue holds.
const HIGHLIGHTS = /* wgsl */ `
fn highlights(c: vec3f, threshold: f32, knee: f32) -> vec3f {
  let peak = max(c.r, max(c.g, c.b));
  let soft = clamp(peak - threshold + knee, 0.0, 2.0 * knee);
  let curve = soft * soft / max(4.0 * knee, 0.000001);
  return c * (max(curve, peak - threshold) / max(peak, 0.000001));
}
`

export const KNEE_WGSL = /* wgsl */ `${FULL_VS}${HIGHLIGHTS}
struct Knee { a: vec4f }  // threshold, knee, 0, 0

@group(0) @binding(0) var<uniform> u: Knee;
@group(0) @binding(1) var src: texture_2d<f32>;

@fragment fn kneeFs(i: V) -> @location(0) vec4f {
  let c = max(textureLoad(src, vec2u(i.pos.xy), 0).rgb, vec3f(0.0));
  return vec4f(highlights(c, u.a.x, u.a.y), 0.0);
}
`

export const BLOOM_WGSL = /* wgsl */ `${FULL_VS}${PYRAMID_WGSL}
struct Bloom {
  a: vec4f,                 // the tint in linear light times the amount, pyramid levels
  weights: array<vec4f, 3>,  // each level's share of the glow, levels 0–11; they add up to 1
}

@group(0) @binding(0) var<uniform> u: Bloom;
@group(0) @binding(1) var work: texture_2d<f32>;
@group(0) @binding(2) var lin: sampler;
@group(0) @binding(3) var src: texture_2d<f32>;

@fragment fn bloomFs(i: V) -> @location(0) vec4f {
  let c = textureLoad(src, vec2u(i.pos.xy), 0);
  var glow = vec3f(0.0);
  for (var k = 1u; k < u32(u.a.w); k++) {
    let w = u.weights[k / 4u][k % 4u];
    if (w > 0.0) { glow += w * bspline(i.uv, k).rgb; }
  }
  return vec4f(c.rgb + u.a.rgb * glow, c.a);
}
`
