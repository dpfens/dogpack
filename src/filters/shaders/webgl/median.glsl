#version 300 es
// Exact median for any radius. Holding and sorting a large window is not
// practical in GLSL, so bisect on the value: find the smallest sample m with
// count(v <= m) > n / 2. Same method as multi-channel/shaders/median.glsl.
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D u_image;
uniform int u_radius;

out vec4 fragColor;

// texelFetch ignores wrap modes, so clamp-to-edge is done by hand
float fetchClamped(ivec2 p) {
  return texelFetch(u_image, clamp(p, ivec2(0), textureSize(u_image, 0) - 1), 0).r;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int n = (2 * u_radius + 1) * (2 * u_radius + 1);
  float k = float(n / 2);

  float mn = 3.4e38;
  float mx = -3.4e38;
  for (int dy = -u_radius; dy <= u_radius; dy++) {
    for (int dx = -u_radius; dx <= u_radius; dx++) {
      float v = fetchClamped(p + ivec2(dx, dy));
      mn = min(mn, v);
      mx = max(mx, v);
    }
  }

  // Invariant: count(v <= lo) <= k < count(v <= hi)
  float lo = mn - (abs(mn) + 1.0) * 1e-6;
  float hi = mx;
  for (int it = 0; it < 40; it++) {
    float mid = 0.5 * (lo + hi);
    if (mid <= lo || mid >= hi) break; // adjacent floats

    float count = 0.0;
    for (int dy = -u_radius; dy <= u_radius; dy++) {
      for (int dx = -u_radius; dx <= u_radius; dx++) {
        count += float(fetchClamped(p + ivec2(dx, dy)) <= mid);
      }
    }
    if (count > k) hi = mid;
    else lo = mid;
  }

  // The median is the smallest sample strictly above lo
  float median = 3.4e38;
  for (int dy = -u_radius; dy <= u_radius; dy++) {
    for (int dx = -u_radius; dx <= u_radius; dx++) {
      float v = fetchClamped(p + ivec2(dx, dy));
      if (v > lo) median = min(median, v);
    }
  }

  fragColor = vec4(median, 0.0, 0.0, 1.0);
}
