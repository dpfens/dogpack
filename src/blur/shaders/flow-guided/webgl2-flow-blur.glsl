#version 300 es
// Flow-guided blur using line integral convolution along edge tangents (WebGL2).
// #version must stay on the first line. Sampling matches webgpu-flow-blur.wgsl.
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D u_image;     // R32F, values are not limited to 0..1
uniform sampler2D u_flowField; // RG32F, unit tangents
uniform float u_kernel[128];
uniform int u_kernelSize;

out vec4 fragColor;

float fetchClamped(ivec2 p) {
  return texelFetch(u_image, clamp(p, ivec2(0), textureSize(u_image, 0) - 1), 0).r;
}

// Done by hand: LINEAR filtering of float textures needs an optional extension
float sampleBilinear(vec2 p) {
  ivec2 p0 = ivec2(floor(p));
  vec2 f = p - floor(p);
  float top = mix(fetchClamped(p0), fetchClamped(p0 + ivec2(1, 0)), f.x);
  float bottom = mix(fetchClamped(p0 + ivec2(0, 1)), fetchClamped(p0 + ivec2(1, 1)), f.x);
  return mix(top, bottom, f.y);
}

vec2 getTangent(vec2 p) {
  ivec2 nearest = ivec2(floor(p + 0.5));
  return texelFetch(u_flowField, clamp(nearest, ivec2(0), textureSize(u_flowField, 0) - 1), 0).rg;
}

void main() {
  vec2 start = floor(gl_FragCoord.xy);
  int halfSize = u_kernelSize / 2;
  float sum = 0.0;
  float weightSum = 0.0;

  // Sample along positive flow direction
  vec2 pos = start;
  for (int i = halfSize; i < u_kernelSize; i++) {
    sum += sampleBilinear(pos) * u_kernel[i];
    weightSum += u_kernel[i];
    pos += getTangent(pos);
  }

  // Sample along negative flow direction
  pos = start;
  for (int i = halfSize - 1; i >= 0; i--) {
    pos -= getTangent(pos);
    sum += sampleBilinear(pos) * u_kernel[i];
    weightSum += u_kernel[i];
  }

  fragColor = vec4(weightSum > 0.0 ? sum / weightSum : 0.0, 0.0, 0.0, 1.0);
}
