/**
 * WebGL2 fragment shader: multi-channel anisotropic Kuwahara filter.
 * Mirrors anisotropic-kuwahara/cpu.ts; see shared.ts for the algorithm,
 * including the two selection modes (u_hard: 0 = blend, 1 = hard).
 *
 * u_image: RGBA32F, channels packed into .rgb; .a is passed through untouched.
 * u_flow:  RGBA32F, [tx, ty, anisotropy, magnitude] per pixel.
 * Both are read with texelFetch in data space, so no y-flip is involved.
 *
 * webgl.ts draws this in horizontal bands (scissor + readPixels per band) so
 * no single GPU job runs long enough to trip the OS watchdog. The shader
 * itself always works in full-image coordinates and needs no band uniforms.
 *
 * Performance notes (same structure as anisotropic-kuwahara.wgsl):
 *   - No per-fragment arrays indexed by a loop variable (they tend to spill
 *     to slow memory). The 8 sectors are two vec4s, one lane per sector:
 *     A = sectors (0,2,4,6), B = (1,3,5,7). Hard mode uses A as quadrants
 *     (0,1,2,3) and leaves B empty.
 *   - Variance is accumulated as one weighted scalar per sector.
 *   - Each row only scans the x-range the ellipse covers on that row; the
 *     rr > 0.25 test is kept so the sampled set is exactly the same.
 */
#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D u_image;
uniform sampler2D u_flow;
uniform float u_radius;
uniform float u_alpha;
uniform float u_halfQ;
uniform float u_zeta;
uniform float u_eta;
uniform float u_varianceScale;
uniform vec3 u_weights;
uniform int u_hard;

out vec4 outColor;

vec4 sq0(vec4 v) { vec4 z = max(vec4(0.0), v); return z * z; }

void main() {
  ivec2 size = textureSize(u_image, 0);
  ivec2 maxP = size - 1;
  ivec2 p = ivec2(gl_FragCoord.xy);
  bool hard = u_hard == 1;

  vec4 f = texelFetch(u_flow, p, 0);
  vec2 t = f.xy;
  float A = clamp(f.z, 0.0, 1.0);
  float len = length(t);
  if (len > 1e-6) {
    t /= len;
  } else {
    t = vec2(1.0, 0.0);
    A = 0.0;
  }

  float a = u_radius * clamp((u_alpha + A) / u_alpha, 0.1, 2.0);
  float b = u_radius * clamp(u_alpha / (u_alpha + A), 0.1, 2.0);
  int maxX = int(floor(sqrt(a * a * t.x * t.x + b * b * t.y * t.y)));
  int maxY = int(floor(sqrt(a * a * t.y * t.y + b * b * t.x * t.x)));
  vec2 scale = vec2(0.5 / a, 0.5 / b);

  // Ellipse membership as a quadratic in i for fixed j:
  //   qa*i^2 + (qbk*j)*i + (qck*j^2 - 1) <= 0
  float ia2 = 1.0 / (a * a);
  float ib2 = 1.0 / (b * b);
  float qa = t.x * t.x * ia2 + t.y * t.y * ib2;
  float qbk = 2.0 * t.x * t.y * (ia2 - ib2);
  float qck = t.y * t.y * ia2 + t.x * t.x * ib2;
  float inv2qa = 0.5 / qa;

  // Accumulate relative to the centre pixel (keeps float32 variance sane).
  vec4 srcCenter = texelFetch(u_image, p, 0);
  vec3 center = srcCenter.rgb;
  vec3 cw = u_weights;
  vec4 zero = vec4(0.0);

  vec4 wsA = zero, wsB = zero;  // sum of weights
  vec4 rA = zero,  rB = zero;   // sum of w * c.r
  vec4 gA = zero,  gB = zero;   // sum of w * c.g
  vec4 bA = zero,  bB = zero;   // sum of w * c.b
  vec4 sA = zero,  sB = zero;   // sum of w * dot(cw, c*c)

  for (int j = -maxY; j <= maxY; ++j) {
    float fj = float(j);
    float qb = qbk * fj;
    float qc = qck * fj * fj - 1.0;
    float sq = sqrt(max(qb * qb - 4.0 * qa * qc, 0.0));
    // +-1 slack; the rr test below decides exact membership.
    int i0 = max(-maxX, int(floor((-qb - sq) * inv2qa)) - 1);
    int i1 = min(maxX, int(ceil((-qb + sq) * inv2qa)) + 1);

    for (int i = i0; i <= i1; ++i) {
      float fi = float(i);
      vec2 v = vec2(fi * t.x + fj * t.y, fj * t.x - fi * t.y) * scale;
      float rr = dot(v, v);
      if (rr > 0.25) continue;

      vec4 kA, kB;
      if (hard) {
        // Flat weights in 4 hard quadrants of the ellipse's own frame.
        // Boundary samples go to both neighbours; the centre (v = 0) to all 4.
        float px = v.x >= 0.0 ? 1.0 : 0.0;
        float nx = v.x <= 0.0 ? 1.0 : 0.0;
        float py = v.y >= 0.0 ? 1.0 : 0.0;
        float ny = v.y <= 0.0 ? 1.0 : 0.0;
        kA = vec4(px * py, nx * py, nx * ny, px * ny);
        kB = zero;
      } else {
        float vxx = u_zeta - u_eta * v.x * v.x;
        float vyy = u_zeta - u_eta * v.y * v.y;
        vec4 wA = sq0(vec4(v.y + vxx, -v.x + vyy, -v.y + vxx, v.x + vyy));
        vec2 r = 0.70710678118654752 * vec2(v.x - v.y, v.x + v.y);
        float rxx = u_zeta - u_eta * r.x * r.x;
        float ryy = u_zeta - u_eta * r.y * r.y;
        vec4 wB = sq0(vec4(r.y + rxx, -r.x + ryy, -r.y + rxx, r.x + ryy));

        float sum = dot(wA + wB, vec4(1.0));
        if (!(sum > 0.0)) continue;
        float g = exp(-3.125 * rr) / sum;
        kA = wA * g;
        kB = wB * g;
      }

      vec3 c = texelFetch(u_image, clamp(p + ivec2(i, j), ivec2(0), maxP), 0).rgb - center;
      float e = dot(cw, c * c);
      wsA += kA;      wsB += kB;
      rA += kA * c.r; rB += kB * c.r;
      gA += kA * c.g; gB += kB * c.g;
      bA += kA * c.b; bB += kB * c.b;
      sA += kA * e;   sB += kB * e;
    }
  }

  bvec4 okA = greaterThan(wsA, zero);
  bvec4 okB = greaterThan(wsB, zero);
  // mix(x, y, bvec) picks y where true; the unused 1/0 lanes are discarded.
  vec4 invA = mix(zero, 1.0 / max(wsA, vec4(1e-30)), okA);
  vec4 invB = mix(zero, 1.0 / max(wsB, vec4(1e-30)), okB);

  vec4 mrA = rA * invA, mgA = gA * invA, mbA = bA * invA;
  vec4 mrB = rB * invB, mgB = gB * invB, mbB = bB * invB;
  vec4 varA = max(sA * invA - (cw.x * mrA * mrA + cw.y * mgA * mgA + cw.z * mbA * mbA), zero);
  vec4 varB = max(sB * invB - (cw.x * mrB * mrB + cw.y * mgB * mgB + cw.z * mbB * mbB), zero);

  vec3 result = center;
  if (hard) {
    // Classic Kuwahara: the single lowest-variance quadrant wins.
    vec4 vA = mix(vec4(3.4e38), varA, okA);
    float best = 3.4e38;
    vec3 mean = vec3(0.0);
    if (vA.x < best) { best = vA.x; mean = vec3(mrA.x, mgA.x, mbA.x); }
    if (vA.y < best) { best = vA.y; mean = vec3(mrA.y, mgA.y, mbA.y); }
    if (vA.z < best) { best = vA.z; mean = vec3(mrA.z, mgA.z, mbA.z); }
    if (vA.w < best) { best = vA.w; mean = vec3(mrA.w, mgA.w, mbA.w); }
    result = center + mean;
  } else {
    vec4 kwA = mix(zero, 1.0 / (1.0 + pow(u_varianceScale * varA, vec4(u_halfQ))), okA);
    vec4 kwB = mix(zero, 1.0 / (1.0 + pow(u_varianceScale * varB, vec4(u_halfQ))), okB);
    float total = dot(kwA + kwB, vec4(1.0));
    if (total > 0.0) {
      vec3 acc = vec3(
        dot(mrA, kwA) + dot(mrB, kwB),
        dot(mgA, kwA) + dot(mgB, kwB),
        dot(mbA, kwA) + dot(mbB, kwB)
      );
      result = center + acc / total;
    }
  }
  // Pass .a through: packRGBA may carry alpha there.
  outColor = vec4(result, srcCenter.a);
}