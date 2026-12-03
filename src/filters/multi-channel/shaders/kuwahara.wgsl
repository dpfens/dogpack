struct Params {
  width: u32,
  height: u32,
  radius: u32,
  _pad: u32,
  weights: vec4<f32>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> inputPixels: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> outputPixels: array<vec4<f32>>;

fn fetchClamped(x: i32, y: i32) -> vec4<f32> {
  let cx = clamp(x, 0, i32(params.width) - 1);
  let cy = clamp(y, 0, i32(params.height) - 1);
  return inputPixels[u32(cy) * params.width + u32(cx)];
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.width || gid.y >= params.height) {
    return;
  }

  let px = i32(gid.x);
  let py = i32(gid.y);
  let r = i32(params.radius);
  let area = f32((r + 1) * (r + 1));

  var bestVar = 3.4e38;
  var bestMean = vec4<f32>(0.0);

  for (var q = 0; q < 4; q++) {
    let dx = select(-1, 1, (q & 1) == 1);
    let dy = select(-1, 1, (q & 2) == 2);

    var sum = vec4<f32>(0.0);
    var sumSq = vec4<f32>(0.0);

    for (var j = 0; j <= r; j++) {
      for (var i = 0; i <= r; i++) {
        let v = fetchClamped(px + i * dx, py + j * dy);
        sum += v;
        sumSq += v * v;
      }
    }

    let mean = sum / area;
    let variance = max(sumSq / area - mean * mean, vec4<f32>(0.0));
    let score = dot(params.weights, variance);

    // Strict '<' keeps the first quadrant on ties (matches CPU / WebGL).
    if (score < bestVar) {
      bestVar = score;
      bestMean = mean;
    }
  }

  outputPixels[u32(py) * params.width + u32(px)] = vec4<f32>(bestMean.xyz, 1.0);
}