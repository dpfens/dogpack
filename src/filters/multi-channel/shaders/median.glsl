/**
 * Fragment shader for the multi-channel median filter (WebGL2).
 * Input/output: RGBA32F texture, up to 3 channels packed into RGB.
 *
 * GLSL has no cheap way to hold or sort a (2r+1)^2 window of arbitrary size,
 * so the per-channel median is found by bisection on the value instead:
 *
 *   find the smallest sample m with count(v <= m) > k,   k = n / 2
 *
 * Invariant during the search: count(v <= lo) <= k < count(v <= hi), i.e.
 * lo < median <= hi. Once the interval has shrunk to adjacent floats, the
 * smallest sample strictly greater than lo is exactly the median, so the
 * result is a real input value (same as sorting), not an approximation.
 * Cost is ~25-30 window passes regardless of radius; no arrays needed.
 * All three channels are searched together (vec3) so each pass is one fetch
 * per window sample.
 */
#version 300 es
precision highp float;
precision highp int;

uniform sampler2D u_image;
uniform int u_radius;

out vec4 outColor;

// texelFetch ignores wrap modes, so clamp-to-edge is done by hand.
vec3 fetchPx(ivec2 p, ivec2 maxP) {
  return texelFetch(u_image, clamp(p, ivec2(0), maxP), 0).rgb;
}

void main() {
  ivec2 maxP = textureSize(u_image, 0) - ivec2(1);
  ivec2 p = ivec2(gl_FragCoord.xy);
  int r = u_radius;
  int n = (2 * r + 1) * (2 * r + 1);
  float k = float(n / 2);

  // Value range of the window, per channel.
  vec3 mn = vec3(3.4e38);
  vec3 mx = vec3(-3.4e38);
  for (int dy = -r; dy <= r; dy++) {
    for (int dx = -r; dx <= r; dx++) {
      vec3 v = fetchPx(p + ivec2(dx, dy), maxP);
      mn = min(mn, v);
      mx = max(mx, v);
    }
  }

  // lo starts strictly below every sample (count(<= lo) = 0), hi at the max
  // (count(<= hi) = n).
  vec3 lo = mn - (abs(mn) + 1.0) * 1e-6;
  vec3 hi = mx;

  for (int it = 0; it < 40; it++) {
    vec3 mid = 0.5 * (lo + hi);

    // Interval can't shrink further (adjacent floats) in every channel.
    bvec3 stuck = bvec3(
      mid.x <= lo.x || mid.x >= hi.x,
      mid.y <= lo.y || mid.y >= hi.y,
      mid.z <= lo.z || mid.z >= hi.z
    );
    if (all(stuck)) break;

    vec3 cnt = vec3(0.0);
    for (int dy = -r; dy <= r; dy++) {
      for (int dx = -r; dx <= r; dx++) {
        vec3 v = fetchPx(p + ivec2(dx, dy), maxP);
        cnt += vec3(lessThanEqual(v, mid));
      }
    }

    bvec3 up = greaterThan(cnt, vec3(k)); // median <= mid
    hi = mix(hi, mid, up);
    lo = mix(lo, mid, not(up));
  }

  // The median is the smallest sample strictly above lo.
  vec3 res = vec3(3.4e38);
  for (int dy = -r; dy <= r; dy++) {
    for (int dx = -r; dx <= r; dx++) {
      vec3 v = fetchPx(p + ivec2(dx, dy), maxP);
      res = mix(res, min(res, v), greaterThan(v, lo));
    }
  }

  outColor = vec4(res, 0.0);
}