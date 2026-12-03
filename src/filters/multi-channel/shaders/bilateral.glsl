/**
 * Fragment shader for the multi-channel bilateral filter (WebGL2).
 * Input/output: RGBA32F texture, up to 3 channels packed into RGB.
 */
#version 300 es
precision highp float;
precision highp int;

uniform sampler2D u_image;
uniform int u_radius;
uniform float u_invTwoSigmaS2;
uniform float u_invTwoSigmaR2;
uniform vec3 u_weights;

out vec4 outColor;

void main() {
  ivec2 maxP = textureSize(u_image, 0) - ivec2(1);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 centre = texelFetch(u_image, p, 0).rgb;

  vec3 acc = vec3(0.0);
  float wSum = 0.0;

  for (int dy = -u_radius; dy <= u_radius; dy++) {
    for (int dx = -u_radius; dx <= u_radius; dx++) {
      // texelFetch ignores wrap modes, so clamp-to-edge is done by hand.
      vec3 s = texelFetch(u_image, clamp(p + ivec2(dx, dy), ivec2(0), maxP), 0).rgb;
      vec3 d = s - centre;
      float d2 = dot(u_weights * d, d);
      float spatial2 = float(dx * dx + dy * dy);
      float wt = exp(-(spatial2 * u_invTwoSigmaS2 + d2 * u_invTwoSigmaR2));
      acc += wt * s;
      wSum += wt;
    }
  }

  // The centre sample has weight 1, so wSum >= 1.
  outColor = vec4(acc / wSum, 0.0);
}
