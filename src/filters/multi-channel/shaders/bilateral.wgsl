/**
 * Compute shader for the multi-channel bilateral filter (WebGPU).
 * Pixels are packed as vec4<f32> (up to 3 channels; 4th lane unused).
 */
struct Params {
  dims: vec4<u32>,     // width, height, radius, unused
  coeffs: vec4<f32>,   // 1/(2*sigmaSpatial^2), 1/(2*sigmaRange^2), unused, unused
  weights: vec4<f32>,  // per-channel range weights (unused lanes = 0)
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> src: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> dst: array<vec4<f32>>;

// Edge-clamped fetch.
fn px(x: i32, y: i32) -> vec3<f32> {
  let cx = clamp(x, 0, i32(params.dims.x) - 1);
  let cy = clamp(y, 0, i32(params.dims.y) - 1);
  return src[u32(cy) * params.dims.x + u32(cx)].xyz;
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let width = params.dims.x;
  let height = params.dims.y;
  if (gid.x >= width || gid.y >= height) {
    return;
  }

  let r = i32(params.dims.z);
  let cx = i32(gid.x);
  let cy = i32(gid.y);
  let centre = px(cx, cy);

  var acc = vec3<f32>(0.0);
  var wSum = 0.0;

  for (var dy = -r; dy <= r; dy++) {
    for (var dx = -r; dx <= r; dx++) {
      let s = px(cx + dx, cy + dy);
      let d = s - centre;
      let d2 = dot(params.weights.xyz * d, d);
      let spatial2 = f32(dx * dx + dy * dy);
      let wt = exp(-(spatial2 * params.coeffs.x + d2 * params.coeffs.y));
      acc += wt * s;
      wSum += wt;
    }
  }

  // The centre sample has weight 1, so wSum >= 1.
  dst[gid.y * width + gid.x] = vec4<f32>(acc / wSum, 0.0);
}