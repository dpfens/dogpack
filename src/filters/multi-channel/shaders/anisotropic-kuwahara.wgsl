/**
 * WebGPU compute shader: multi-channel anisotropic Kuwahara filter.
 * Mirrors anisotropic-kuwahara/cpu.ts; see shared.ts for the algorithm,
 * including the two selection modes (params.mode: 0 = blend, 1 = hard).
 *
 * Runs on one horizontal BAND of the image per dispatch (see webgpu.ts), so
 * no single GPU submission runs long enough to trip the OS watchdog
 * (VK_ERROR_DEVICE_LOST / TDR), and no buffer has to hold the whole image.
 *
 * Buffers hold only part of the image:
 *   src:  rows [sliceY0, sliceY0 + sliceRows) -- the output band plus a halo
 *         of ceil(2 * radius) + 1 rows above and below (clamped to the image).
 *   flow: rows [outY0, outY0 + outRows) only.
 *   dst:  rows [outY0, outY0 + outRows) only.
 * Coordinates x/y below are always FULL-IMAGE coordinates.
 *
 * Performance notes (why this is written the way it is):
 *   - No per-thread arrays indexed by a loop variable. Arrays like
 *     `var m: array<vec4<f32>, 8>` indexed with `m[k]` usually can't live in
 *     registers, so drivers put them in slow scratch memory. Here the 8
 *     sectors are split into two groups of 4 -- A = sectors (0,2,4,6),
 *     B = (1,3,5,7) -- and every accumulator is a plain vec4 lane-per-sector.
 *     In hard mode the 4 quadrants use the A lanes and B stays empty.
 *   - Variance is accumulated as one weighted scalar per sector,
 *     sum_c weights[c] * c^2, using sigma2 = sum_c w_c E[c^2] - sum_c w_c E[c]^2.
 *   - Each row only scans the x-range that the ellipse covers on that row.
 *     The rr > 0.25 test is kept so the sampled set is exactly the same.
 *
 * src:  vec4<f32> per pixel, channels in .xyz, .w passed through untouched.
 * flow: vec4<f32> per pixel, [tx, ty, anisotropy, magnitude].
 * Params layout must match PARAMS_BYTES / writeParams() in webgpu.ts.
 */
struct Params {
  width: u32,      // full image width
  height: u32,     // full image height
  sliceY0: u32,    // first image row stored in `src`
  sliceRows: u32,  // number of rows stored in `src`
  outY0: u32,      // first image row of this band (row 0 of `flow` / `dst`)
  outRows: u32,    // rows in this band
  mode: u32,       // 0 = blend, 1 = hard
  _pad1: u32,
  weights: vec4<f32>,
  radius: f32,
  alpha: f32,
  halfQ: f32,
  zeta: f32,
  eta: f32,
  varianceScale: f32,
  _pad2: f32,
  _pad3: f32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> src: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> flow: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> dst: array<vec4<f32>>;

fn sq0(v: vec4<f32>) -> vec4<f32> {
  let z = max(vec4<f32>(0.0), v);
  return z * z;
}

/** Clamp-to-edge fetch in full-image coordinates, read from the src slice. */
fn fetch(x: i32, y: i32) -> vec3<f32> {
  let cx = clamp(x, 0, i32(params.width) - 1);
  let cy = clamp(y, 0, i32(params.height) - 1) - i32(params.sliceY0);
  let ly = clamp(cy, 0, i32(params.sliceRows) - 1);
  return src[u32(ly) * params.width + u32(cx)].xyz;
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.width || gid.y >= params.outRows) {
    return;
  }
  let x = i32(gid.x);
  let y = i32(params.outY0 + gid.y);
  let bandIdx = gid.y * params.width + gid.x;
  let srcIdx = (params.outY0 + gid.y - params.sliceY0) * params.width + gid.x;
  let hard = params.mode == 1u;

  let f = flow[bandIdx];
  var t = f.xy;
  var A = clamp(f.z, 0.0, 1.0);
  let len = length(t);
  if (len > 1e-6) {
    t = t / len;
  } else {
    t = vec2<f32>(1.0, 0.0);
    A = 0.0;
  }

  let a = params.radius * clamp((params.alpha + A) / params.alpha, 0.1, 2.0);
  let b = params.radius * clamp(params.alpha / (params.alpha + A), 0.1, 2.0);
  let maxX = i32(floor(sqrt(a * a * t.x * t.x + b * b * t.y * t.y)));
  let maxY = i32(floor(sqrt(a * a * t.y * t.y + b * b * t.x * t.x)));
  let scale = vec2<f32>(0.5 / a, 0.5 / b);

  // Ellipse membership as a quadratic in i for fixed j:
  //   qa*i^2 + (qbk*j)*i + (qck*j^2 - 1) <= 0
  let ia2 = 1.0 / (a * a);
  let ib2 = 1.0 / (b * b);
  let qa = t.x * t.x * ia2 + t.y * t.y * ib2;
  let qbk = 2.0 * t.x * t.y * (ia2 - ib2);
  let qck = t.y * t.y * ia2 + t.x * t.x * ib2;
  let inv2qa = 0.5 / qa;

  // Accumulate relative to the centre pixel (keeps f32 variance sane).
  let srcCenter = src[srcIdx];
  let center = srcCenter.xyz;
  let cw = params.weights.xyz;
  let zeta = params.zeta;
  let eta = params.eta;
  let zero = vec4<f32>(0.0);

  // One lane per sector. A = sectors (0,2,4,6), B = sectors (1,3,5,7).
  // Hard mode: A = quadrants (0,1,2,3), B unused.
  var wsA = zero; var wsB = zero;  // sum of weights
  var rA = zero;  var rB = zero;   // sum of w * c.x
  var gA = zero;  var gB = zero;   // sum of w * c.y
  var bA = zero;  var bB = zero;   // sum of w * c.z
  var sA = zero;  var sB = zero;   // sum of w * dot(cw, c*c)

  for (var j = -maxY; j <= maxY; j++) {
    let fj = f32(j);
    let qb = qbk * fj;
    let qc = qck * fj * fj - 1.0;
    let sq = sqrt(max(qb * qb - 4.0 * qa * qc, 0.0));
    // +-1 slack; the rr test below decides exact membership.
    let i0 = max(-maxX, i32(floor((-qb - sq) * inv2qa)) - 1);
    let i1 = min(maxX, i32(ceil((-qb + sq) * inv2qa)) + 1);

    for (var i = i0; i <= i1; i++) {
      let fi = f32(i);
      let v = vec2<f32>(fi * t.x + fj * t.y, fj * t.x - fi * t.y) * scale;
      let rr = dot(v, v);
      if (rr > 0.25) {
        continue;
      }

      var kA: vec4<f32>;
      var kB: vec4<f32>;
      if (hard) {
        // Flat weights in 4 hard quadrants of the ellipse's own frame.
        // Boundary samples go to both neighbours; the centre (v = 0) to all 4.
        let px = select(0.0, 1.0, v.x >= 0.0);
        let nx = select(0.0, 1.0, v.x <= 0.0);
        let py = select(0.0, 1.0, v.y >= 0.0);
        let ny = select(0.0, 1.0, v.y <= 0.0);
        kA = vec4<f32>(px * py, nx * py, nx * ny, px * ny);
        kB = zero;
      } else {
        let vxx = zeta - eta * v.x * v.x;
        let vyy = zeta - eta * v.y * v.y;
        let wA = sq0(vec4<f32>(v.y + vxx, -v.x + vyy, -v.y + vxx, v.x + vyy));
        let r = 0.70710678118654752 * vec2<f32>(v.x - v.y, v.x + v.y);
        let rxx = zeta - eta * r.x * r.x;
        let ryy = zeta - eta * r.y * r.y;
        let wB = sq0(vec4<f32>(r.y + rxx, -r.x + ryy, -r.y + rxx, r.x + ryy));

        let sum = dot(wA + wB, vec4<f32>(1.0));
        if (!(sum > 0.0)) {
          continue;
        }
        let g = exp(-3.125 * rr) / sum;
        kA = wA * g;
        kB = wB * g;
      }

      let c = fetch(x + i, y + j) - center;
      let e = dot(cw, c * c);
      wsA += kA;      wsB += kB;
      rA += kA * c.x; rB += kB * c.x;
      gA += kA * c.y; gB += kB * c.y;
      bA += kA * c.z; bB += kB * c.z;
      sA += kA * e;   sB += kB * e;
    }
  }

  let okA = wsA > zero;
  let okB = wsB > zero;
  let invA = select(zero, 1.0 / wsA, okA);
  let invB = select(zero, 1.0 / wsB, okB);

  let mrA = rA * invA; let mgA = gA * invA; let mbA = bA * invA;
  let mrB = rB * invB; let mgB = gB * invB; let mbB = bB * invB;
  let varA = max(sA * invA - (cw.x * mrA * mrA + cw.y * mgA * mgA + cw.z * mbA * mbA), zero);
  let varB = max(sB * invB - (cw.x * mrB * mrB + cw.y * mgB * mgB + cw.z * mbB * mbB), zero);

  var result = center;
  if (hard) {
    // Classic Kuwahara: the single lowest-variance quadrant wins.
    let vA = select(vec4<f32>(3.4e38), varA, okA);
    var best = 3.4e38;
    var mean = vec3<f32>(0.0);
    if (vA.x < best) { best = vA.x; mean = vec3<f32>(mrA.x, mgA.x, mbA.x); }
    if (vA.y < best) { best = vA.y; mean = vec3<f32>(mrA.y, mgA.y, mbA.y); }
    if (vA.z < best) { best = vA.z; mean = vec3<f32>(mrA.z, mgA.z, mbA.z); }
    if (vA.w < best) { best = vA.w; mean = vec3<f32>(mrA.w, mgA.w, mbA.w); }
    result = center + mean;
  } else {
    let hQ = vec4<f32>(params.halfQ);
    let kwA = select(zero, 1.0 / (1.0 + pow(params.varianceScale * varA, hQ)), okA);
    let kwB = select(zero, 1.0 / (1.0 + pow(params.varianceScale * varB, hQ)), okB);
    let total = dot(kwA + kwB, vec4<f32>(1.0));
    if (total > 0.0) {
      let acc = vec3<f32>(
        dot(mrA, kwA) + dot(mrB, kwB),
        dot(mgA, kwA) + dot(mgB, kwB),
        dot(mbA, kwA) + dot(mbB, kwB),
      );
      result = center + acc / total;
    }
  }
  // Pass .w through: packRGBA may carry alpha there.
  dst[bandIdx] = vec4<f32>(result, srcCenter.w);
}