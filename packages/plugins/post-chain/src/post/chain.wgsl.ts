// A film look's colour stages in two passes, from the other plugins' WGSL functions. primaryFs:
// the input decoded (a transfer, then one matrix that holds the gamut, the white balance and the
// exposure) into scene-linear Rec.709, for halation and bloom to work on. finishFs: the same
// decode when no pass ran before it, the tone map, toSrgb, the display LUT mixed in by its
// strength (or a log-to-display LUT in place of the tone map and toSrgb), out as display values.
// chain.ts picks every stage with the uniforms, so one pipeline each serves every look.

import { LUT_WGSL } from '../color/lut.wgsl.ts'
import { SPACES_WGSL } from '../color/spaces.wgsl.ts'
import { TONEMAP_WGSL } from '../color/tonemap.wgsl.ts'
import { SRGB_WGSL } from '../render/srgb.wgsl.ts'

export const CHAIN_WGSL = /* wgsl */ `${SRGB_WGSL}${SPACES_WGSL}${TONEMAP_WGSL}${LUT_WGSL}
struct Chain {
  toLight: mat3x3f,  // the input's gamut to Rec.709, the white balance, 2^exposure
  toLut: mat3x3f,    // Rec.709 to a log LUT's gamut
  // the input's transfer, 1 for 10-bit limited-range codes, the tone map, the LUT's kind
  a: vec4u,
  // the decode here (1) or done by primaryFs (0), a log LUT's transfer (0 for a display LUT), 1
  // when that LUT takes limited-range values
  b: vec4u,
  lutMin: vec4f,     // the 3D table's domain; w: the strength
  lutMax: vec4f,
  shaperMin: vec4f,  // the 1D table's (a shaper, or a 1D LUT on its own)
  shaperMax: vec4f,
}

@group(0) @binding(0) var<uniform> u: Chain;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var lut: texture_3d<f32>;
@group(0) @binding(3) var shaper: texture_2d<f32>;

@vertex fn fullVs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

// The transfers, by number: 0 linear, 1 sRGB, 2 ACEScct, 3 S-Log3, 4 LogC3, 5 LogC4, 6 V-Log,
// 7 Canon Log 3, 8 F-Log2, 9 DaVinci Intermediate.
fn chainToLinear(c: vec3f, t: u32) -> vec3f {
  switch t {
    case 1u: { return toLinear(c); }
    case 2u: { return acescctToLinear(c); }
    case 3u: { return slog3ToLinear(c); }
    case 4u: { return logc3ToLinear(c); }
    case 5u: { return logc4ToLinear(c); }
    case 6u: { return vlogToLinear(c); }
    case 7u: { return clog3ToLinear(c); }
    case 8u: { return flog2ToLinear(c); }
    case 9u: { return davinciToLinear(c); }
    default: { return c; }
  }
}

fn chainFromLinear(c: vec3f, t: u32) -> vec3f {
  switch t {
    case 1u: { return toSrgb(c); }
    case 2u: { return linearToAcescct(c); }
    case 3u: { return linearToSlog3(c); }
    case 4u: { return linearToLogc3(c); }
    case 5u: { return linearToLogc4(c); }
    case 6u: { return linearToVlog(c); }
    case 7u: { return linearToClog3(c); }
    case 8u: { return linearToFlog2(c); }
    case 9u: { return linearToDavinci(c); }
    default: { return c; }
  }
}

// The input to scene-linear Rec.709: limited-range values to 10-bit codes, the curve, the matrix.
fn decode(v: vec3f) -> vec3f {
  let code = select(v, (876.0 * v + 64.0) / 1023.0, u.a.y == 1u);
  return u.toLight * chainToLinear(code, u.a.x);
}

@fragment fn primaryFs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let c = textureLoad(src, vec2u(pos.xy), 0);
  return vec4f(decode(c.rgb), c.a);
}

@fragment fn finishFs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  var light = textureLoad(src, vec2u(pos.xy), 0).rgb;
  if (u.b.x == 1u) { light = decode(light); }
  var c = max(light, vec3f(0.0));
  if (u.a.z == 1u) { c = pbrNeutral(c); }
  if (u.a.z == 2u) { c = agx(c); }
  let shown = toSrgb(c);
  if (u.a.w == 0u) { return vec4f(shown, 1.0); }
  // A display LUT takes the display values; a log LUT the light, encoded as its author made it.
  var x = shown;
  if (u.b.y != 0u) {
    x = chainFromLinear(u.toLut * light, u.b.y);
    if (u.b.z == 1u) { x = (x * 1023.0 - 64.0) / 876.0; }
  }
  var graded: vec3f;
  switch u.a.w {
    case 1u: { graded = lut3d(lut, x, u.lutMin.xyz, u.lutMax.xyz); }
    case 2u: { graded = lut1d(shaper, x, u.shaperMin.xyz, u.shaperMax.xyz); }
    default: {
      graded = lut3dShaped(shaper, u.shaperMin.xyz, u.shaperMax.xyz, lut, x, u.lutMin.xyz, u.lutMax.xyz);
    }
  }
  return vec4f(mix(shown, graded, u.lutMin.w), 1.0);
}
`
