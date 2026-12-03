/**
 * WebGL2 multi-channel bilateral filter.
 *
 * One fragment-shader pass over an RGBA32F texture (channels packed into RGB).
 * Requires EXT_color_buffer_float for the float render target.
 */

import type { MultiChannelFilterCore } from '../../../interfaces/base.js';
import { BaseWebGLStrategy } from '../../../base.js';
import BILATERAL_FRAGMENT_SOURCE from '../shaders/bilateral.glsl.js';
import {
  cloneImage,
  packRGBA,
  resolveBilateralParams,
  unpackRGBA,
  type BilateralColorSpace,
  type BilateralImage,
  type MultiChannelBilateralConfig,
} from './shared.js';

// ============================================================================
// WebGL context + program management
//
// NOTE: module-private, like in the Kuwahara/Gaussian WebGL modules, so this
// file owns a separate GL context. If you have (or later extract) a shared
// context helper, swap getGL()/getProgram() for it.
// ============================================================================

let gl: WebGL2RenderingContext | null = null;
let program: WebGLProgram | null = null;

// Fullscreen triangle generated from gl_VertexID: no vertex buffers needed.
const VERTEX_SHADER = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

function getGL(): WebGL2RenderingContext | null {
  if (gl && !gl.isContextLost()) return gl;
  gl = null;
  program = null;

  try {
    const canvas: HTMLCanvasElement | OffscreenCanvas =
      typeof document === 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;

    const ctx = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    }) as WebGL2RenderingContext | null;

    if (!ctx) return null;
    // Without this, RGBA32F framebuffers are incomplete.
    if (!ctx.getExtension('EXT_color_buffer_float')) return null;

    gl = ctx;
    return gl;
  } catch (err) {
    console.error('WebGL initialization failed:', err);
    return null;
  }
}

function compile(ctx: WebGL2RenderingContext, source: string, type: number): WebGLShader {
  const shader = ctx.createShader(type);
  if (!shader) throw new Error('BilateralWebGL: could not create shader.');
  ctx.shaderSource(shader, source);
  ctx.compileShader(shader);
  if (!ctx.getShaderParameter(shader, ctx.COMPILE_STATUS)) {
    const log = ctx.getShaderInfoLog(shader);
    ctx.deleteShader(shader);
    throw new Error(`BilateralWebGL: shader compile error: ${log}`);
  }
  return shader;
}

function getProgram(ctx: WebGL2RenderingContext): WebGLProgram {
  if (program) return program;

  const vs = compile(ctx, VERTEX_SHADER, ctx.VERTEX_SHADER);
  const fs = compile(ctx, BILATERAL_FRAGMENT_SOURCE, ctx.FRAGMENT_SHADER);
  const prog = ctx.createProgram();
  if (!prog) throw new Error('BilateralWebGL: could not create program.');
  ctx.attachShader(prog, vs);
  ctx.attachShader(prog, fs);
  ctx.linkProgram(prog);
  ctx.deleteShader(vs);
  ctx.deleteShader(fs);

  if (!ctx.getProgramParameter(prog, ctx.LINK_STATUS)) {
    const log = ctx.getProgramInfoLog(prog);
    ctx.deleteProgram(prog);
    throw new Error(`BilateralWebGL: program link error: ${log}`);
  }
  program = prog;
  return prog;
}

function setupTexture(ctx: WebGL2RenderingContext, tex: WebGLTexture, width: number, height: number, data: Float32Array | null): void {
  ctx.bindTexture(ctx.TEXTURE_2D, tex);
  ctx.texImage2D(ctx.TEXTURE_2D, 0, ctx.RGBA32F, width, height, 0, ctx.RGBA, ctx.FLOAT, data);
  ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_WRAP_S, ctx.CLAMP_TO_EDGE);
  ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_WRAP_T, ctx.CLAMP_TO_EDGE);
  ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MIN_FILTER, ctx.NEAREST);
  ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MAG_FILTER, ctx.NEAREST);
}

// ============================================================================
// Filter
// ============================================================================

export class WebGLBilateralFilter
  extends BaseWebGLStrategy
  implements MultiChannelFilterCore<MultiChannelBilateralConfig, BilateralColorSpace>
{
  static async isSupported(): Promise<boolean> {
    return isWebGLAvailable();
  }

  static async getUnsupportedReason(): Promise<string | undefined> {
    return isWebGLAvailable()
      ? undefined
      : 'WebGL 2.0 with EXT_color_buffer_float is not available in this environment';
  }

  async apply(
    input: BilateralImage,
    params: Partial<MultiChannelBilateralConfig>
  ): Promise<BilateralImage> {
    const { radius, weights, invTwoSigmaS2, invTwoSigmaR2 } = resolveBilateralParams(input, params);
    if (radius < 1) return cloneImage(input);

    const ctx = getGL();
    if (!ctx) {
      throw new Error('BilateralWebGL: WebGL 2.0 with EXT_color_buffer_float is not available.');
    }

    const { width, height } = input;
    const maxSize = ctx.getParameter(ctx.MAX_TEXTURE_SIZE) as number;
    if (width > maxSize || height > maxSize) {
      throw new Error(`BilateralWebGL: ${width}x${height} exceeds MAX_TEXTURE_SIZE (${maxSize}).`);
    }

    return this.runGuarded(ctx, () => {
      const prog = getProgram(ctx);

      const inputTex = ctx.createTexture();
      const outputTex = ctx.createTexture();
      const fbo = ctx.createFramebuffer();
      if (!inputTex || !outputTex || !fbo) {
        if (inputTex) ctx.deleteTexture(inputTex);
        if (outputTex) ctx.deleteTexture(outputTex);
        if (fbo) ctx.deleteFramebuffer(fbo);
        throw new Error('BilateralWebGL: failed to allocate texture/framebuffer.');
      }

      try {
        setupTexture(ctx, inputTex, width, height, packRGBA(input));
        setupTexture(ctx, outputTex, width, height, null);

        ctx.bindFramebuffer(ctx.FRAMEBUFFER, fbo);
        ctx.framebufferTexture2D(ctx.FRAMEBUFFER, ctx.COLOR_ATTACHMENT0, ctx.TEXTURE_2D, outputTex, 0);
        const status = ctx.checkFramebufferStatus(ctx.FRAMEBUFFER);
        if (status !== ctx.FRAMEBUFFER_COMPLETE) {
          throw new Error(`BilateralWebGL: framebuffer incomplete (0x${status.toString(16)}).`);
        }

        ctx.useProgram(prog);
        ctx.viewport(0, 0, width, height);
        ctx.activeTexture(ctx.TEXTURE0);
        ctx.bindTexture(ctx.TEXTURE_2D, inputTex);
        ctx.uniform1i(ctx.getUniformLocation(prog, 'u_image'), 0);
        ctx.uniform1i(ctx.getUniformLocation(prog, 'u_radius'), radius);
        ctx.uniform1f(ctx.getUniformLocation(prog, 'u_invTwoSigmaS2'), invTwoSigmaS2);
        ctx.uniform1f(ctx.getUniformLocation(prog, 'u_invTwoSigmaR2'), invTwoSigmaR2);
        ctx.uniform3f(ctx.getUniformLocation(prog, 'u_weights'), weights[0], weights[1], weights[2]);
        ctx.drawArrays(ctx.TRIANGLES, 0, 3);

        const pixels = new Float32Array(width * height * 4);
        ctx.readPixels(0, 0, width, height, ctx.RGBA, ctx.FLOAT, pixels);

        return unpackRGBA(pixels, input);
      } finally {
        ctx.bindFramebuffer(ctx.FRAMEBUFFER, null);
        ctx.deleteFramebuffer(fbo);
        ctx.deleteTexture(inputTex);
        ctx.deleteTexture(outputTex);
      }
    });
  }
}

// ============================================================================
// Utility exports
// ============================================================================

export function isWebGLAvailable(): boolean {
  return getGL() !== null;
}
