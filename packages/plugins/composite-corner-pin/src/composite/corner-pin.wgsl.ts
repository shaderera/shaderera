// A corner pin: each pixel of the output reads the picture through the inverse homography, bilinear
// on premultiplied values, and is covered by how far inside the four-cornered shape it sits.

export const CORNER_PIN_WGSL = /* wgsl */ `
struct Pin {
  toSource: mat3x3f,  // frame px (column vector x, y, 1) to picture px
  edges: array<vec4f, 4>, // per side: a, b, c with a·x + b·y + c = px inside that side
  feather: f32,       // px of soft edge inside; 0: one pixel of antialiasing
  alpha: u32,         // 0 straight, 1 premultiplied, 2 opaque
  pad: vec2u,
}

@group(0) @binding(0) var<uniform> u: Pin;
@group(0) @binding(1) var source: texture_2d<f32>;

struct V { @builtin(position) pos: vec4f }

@vertex fn fullVs(@builtin(vertex_index) i: u32) -> V {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: V;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  return o;
}

fn tap(q: vec2i, size: vec2i) -> vec4f {
  let c = textureLoad(source, vec2u(clamp(q, vec2i(0), size - 1)), 0);
  if (u.alpha == 0u) { return vec4f(c.rgb * c.a, c.a); }
  if (u.alpha == 2u) { return vec4f(c.rgb, 1.0); }
  return c;
}

@fragment fn pinFs(i: V) -> @location(0) vec4f {
  let p = i.pos.xy;
  var inside = 1e9;
  for (var k = 0; k < 4; k++) {
    let e = u.edges[k];
    inside = min(inside, e.x * p.x + e.y * p.y + e.z);
  }
  var cover = clamp(inside + 0.5, 0.0, 1.0);
  if (u.feather > 0.0) { cover = clamp(inside / u.feather, 0.0, 1.0); }
  if (cover <= 0.0) { return vec4f(0.0); }
  let h = u.toSource * vec3f(p, 1.0);
  let at = h.xy / h.z - 0.5;
  let size = vec2i(textureDimensions(source));
  let f = floor(at);
  let t = at - f;
  let q = vec2i(f);
  let a = mix(tap(q, size), tap(q + vec2i(1, 0), size), t.x);
  let b = mix(tap(q + vec2i(0, 1), size), tap(q + vec2i(1, 1), size), t.x);
  return mix(a, b, t.y) * cover;
}
`
