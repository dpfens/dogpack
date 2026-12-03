#version 300 es
precision highp float;
precision highp int;

uniform sampler2D u_image;
uniform int u_radius;
uniform vec3 u_weights;

out vec4 outColor;

void main() {
  ivec2 size = textureSize(u_image, 0);
  ivec2 maxCoord = size - ivec2(1);
  ivec2 p = ivec2(gl_FragCoord.xy);
  float area = float((u_radius + 1) * (u_radius + 1));

  float bestVar = 3.4e38;
  vec3 bestMean = vec3(0.0);

  for (int q = 0; q < 4; q++) {
    ivec2 dir = ivec2((q & 1) == 1 ? 1 : -1, (q & 2) == 2 ? 1 : -1);
    vec3 sum = vec3(0.0);
    vec3 sumSq = vec3(0.0);

    for (int j = 0; j <= u_radius; j++) {
      for (int i = 0; i <= u_radius; i++) {
        ivec2 s = clamp(p + ivec2(i, j) * dir, ivec2(0), maxCoord);
        vec3 v = texelFetch(u_image, s, 0).rgb;
        sum += v;
        sumSq += v * v;
      }
    }

    vec3 mean = sum / area;
    vec3 variance = max(sumSq / area - mean * mean, vec3(0.0));
    float score = dot(u_weights, variance);

    // Strict '<' keeps the first quadrant on ties (matches CPU / WebGPU).
    if (score < bestVar) {
      bestVar = score;
      bestMean = mean;
    }
  }

  outColor = vec4(bestMean, 1.0);
}