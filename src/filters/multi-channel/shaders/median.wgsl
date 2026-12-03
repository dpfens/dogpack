/**
 * Compute shader for the multi-channel median filter (WebGPU).
 * Pixels are packed as vec4<f32> (up to 3 channels; 4th lane unused).
 *
 * The per-channel median is found by bisection on the value rather than by
 * sorting a window-sized array (see median.glsl.ts for the full argument):
 * keep lo < median <= hi, halve until the interval is a pair of adjacent
 * floats, then the smallest sample strictly above lo is exactly the median.
 */
struct Params {
  dims: vec4<u32>, // width, height, radius, unused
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
  let n = (2 * r + 1) * (2 * r + 1);
  let k = f32(n / 2);

  // Value range of the window, per channel.
  var mn = vec3<f32>(3.4e38);
  var mx = vec3<f32>(-3.4e38);
  for (var dy = -r; dy <= r; dy++) {
    for (var dx = -r; dx <= r; dx++) {
      let v = px(cx + dx, cy + dy);
      mn = min(mn, v);
      mx = max(mx, v);
    }
  }

  // lo starts strictly below every sample (count(<= lo) = 0), hi at the max
  // (count(<= hi) = n).
  var lo = mn - (abs(mn) + vec3<f32>(1.0)) * 1e-6;
  var hi = mx;

  for (var it = 0; it < 40; it++) {
    let mid = 0.5 * (lo + hi);

    // Interval can't shrink further (adjacent floats) in every channel.
    if (all((mid <= lo) | (mid >= hi))) {
      break;
    }

    var cnt = vec3<f32>(0.0);
    for (var dy = -r; dy <= r; dy++) {
      for (var dx = -r; dx <= r; dx++) {
        let v = px(cx + dx, cy + dy);
        cnt += select(vec3<f32>(0.0), vec3<f32>(1.0), v <= mid);
      }
    }

    let up = cnt > vec3<f32>(k); // median <= mid
    hi = select(hi, mid, up);
    lo = select(mid, lo, up);
  }

  // The median is the smallest sample strictly above lo.
  var res = vec3<f32>(3.4e38);
  for (var dy = -r; dy <= r; dy++) {
    for (var dx = -r; dx <= r; dx++) {
      let v = px(cx + dx, cy + dy);
      res = select(res, min(res, v), v > lo);
    }
  }

  dst[gid.y * width + gid.x] = vec4<f32>(res, 0.0);
}