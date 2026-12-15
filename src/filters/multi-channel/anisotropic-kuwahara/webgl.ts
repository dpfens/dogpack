/**
 * WebGL2 multi-channel anisotropic Kuwahara filter.
 *
 * One fragment-shader program. Two RGBA32F inputs: the image (channels packed
 * into RGB, alpha in A) and the flow field ([tx, ty, anisotropy, magnitude]).
 * Requires EXT_color_buffer_float for the float render target.
 *
 * The image is drawn in horizontal bands: a scissored draw plus a readPixels
 * of just that band, per band. readPixels blocks until the band's draw has
 * finished, so each GPU job stays short enough to avoid the OS watchdog
 * (context loss / TDR) on large images, and the band height is adapted
 * toward TARGET_BAND_MS from the measured time of each band. Output is
 * identical to a single full-image draw.
 */

import type { MultiChannelFilterCore } from '../../../interfaces/base.js';
import { BaseWebGLStrategy } from '../../../base.js';
import ANISOTROPIC_KUWAHARA_FRAGMENT_SOURCE from '../shaders/anisotropic-kuwahara.glsl.js';
import {
  cloneImage,
  packFlowRGBA,
  packRGBA,
  resolveAnisotropicKuwaharaParams,
  unpackRGBA,
  type AnisotropicKuwaharaConfig,
  type KuwaharaColorSpace,
  type KuwaharaImage,
} from './shared.js';

// ============================================================================
// WebGL context + program management
//
// NOTE: module-private, same as the plain Kuwahara WebGL module, so this file
// owns its own GL context. Browsers cap live WebGL contexts (often ~16) and
// evict the oldest, so if/when you extract a shared context helper, swap
// getGL()/getProgram() for it here too.
// ============================================================================

/**
 * Upper bound on work in the FIRST band, in filter samples (pixels x
 * per-pixel loop area). Conservative because there is no timing for this
 * device yet; see webgpu.ts for the same scheme.
 */
const INITIAL_SAMPLE_BUDGET = 1 << 24;
/** Wall-clock target per band; band height is rescaled toward this. */
const TARGET_BAND_MS = 50;
/** Bands grow at most this much per step. */
const MAX_GROWTH = 2;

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
  if (!shader) throw new Error('AnisotropicKuwaharaWebGL: could not create shader.');
  ctx.shaderSource(shader, source);
  ctx.compileShader(shader);
  if (!ctx.getShaderParameter(shader, ctx.COMPILE_STATUS)) {
    const log = ctx.getShaderInfoLog(shader);
    ctx.deleteShader(shader);
    throw new Error(`AnisotropicKuwaharaWebGL: shader compile error: ${log}`);
  }
  return shader;
}

function getProgram(ctx: WebGL2RenderingContext): WebGLProgram {
  if (program) return program;

  const vs = compile(ctx, VERTEX_SHADER, ctx.VERTEX_SHADER);
  const fs = compile(ctx, ANISOTROPIC_KUWAHARA_FRAGMENT_SOURCE, ctx.FRAGMENT_SHADER);
  const prog = ctx.createProgram();
  if (!prog) throw new Error('AnisotropicKuwaharaWebGL: could not create program.');
  ctx.attachShader(prog, vs);
  ctx.attachShader(prog, fs);
  ctx.linkProgram(prog);
  ctx.deleteShader(vs);
  ctx.deleteShader(fs);

  if (!ctx.getProgramParameter(prog, ctx.LINK_STATUS)) {
    const log = ctx.getProgramInfoLog(prog);
    ctx.deleteProgram(prog);
    throw new Error(`AnisotropicKuwaharaWebGL: program link error: ${log}`);
  }
  program = prog;
  return prog;
}

function setupTexture(
  ctx: WebGL2RenderingContext,
  tex: WebGLTexture,
  width: number,
  height: number,
  data: Float32Array | null
): void {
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

export class WebGLAnisotropicKuwaharaFilter
  extends BaseWebGLStrategy
  implements MultiChannelFilterCore<AnisotropicKuwaharaConfig, KuwaharaColorSpace>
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
    input: KuwaharaImage,
    params: Partial<AnisotropicKuwaharaConfig>
  ): Promise<KuwaharaImage> {
    const p = resolveAnisotropicKuwaharaParams(input, params);
    if (p.radius <= 0) return cloneImage(input);

    const ctx = getGL();
    if (!ctx) {
      throw new Error('AnisotropicKuwaharaWebGL: WebGL 2.0 with EXT_color_buffer_float is not available.');
    }

    const { width, height } = input;
    const maxSize = ctx.getParameter(ctx.MAX_TEXTURE_SIZE) as number;
    if (width > maxSize || height > maxSize) {
      throw new Error(`AnisotropicKuwaharaWebGL: ${width}x${height} exceeds MAX_TEXTURE_SIZE (${maxSize}).`);
    }

    // Pack on the CPU before touching GL state, so a bad flow field throws
    // without anything to clean up.
    const packedImage = packRGBA(input);
    const packedFlow = packFlowRGBA(p.flowField);

    return this.runGuarded(ctx, () => {
      const prog = getProgram(ctx);

      const inputTex = ctx.createTexture();
      const flowTex = ctx.createTexture();
      const outputTex = ctx.createTexture();
      const fbo = ctx.createFramebuffer();
      if (!inputTex || !flowTex || !outputTex || !fbo) {
        if (inputTex) ctx.deleteTexture(inputTex);
        if (flowTex) ctx.deleteTexture(flowTex);
        if (outputTex) ctx.deleteTexture(outputTex);
        if (fbo) ctx.deleteFramebuffer(fbo);
        throw new Error('AnisotropicKuwaharaWebGL: failed to allocate texture/framebuffer.');
      }

      try {
        setupTexture(ctx, inputTex, width, height, packedImage);
        setupTexture(ctx, flowTex, width, height, packedFlow);
        setupTexture(ctx, outputTex, width, height, null);

        ctx.bindFramebuffer(ctx.FRAMEBUFFER, fbo);
        ctx.framebufferTexture2D(ctx.FRAMEBUFFER, ctx.COLOR_ATTACHMENT0, ctx.TEXTURE_2D, outputTex, 0);
        const status = ctx.checkFramebufferStatus(ctx.FRAMEBUFFER);
        if (status !== ctx.FRAMEBUFFER_COMPLETE) {
          throw new Error(`AnisotropicKuwaharaWebGL: framebuffer incomplete (0x${status.toString(16)}).`);
        }

        ctx.useProgram(prog);
        ctx.viewport(0, 0, width, height);

        ctx.activeTexture(ctx.TEXTURE0);
        ctx.bindTexture(ctx.TEXTURE_2D, inputTex);
        ctx.uniform1i(ctx.getUniformLocation(prog, 'u_image'), 0);
        ctx.activeTexture(ctx.TEXTURE1);
        ctx.bindTexture(ctx.TEXTURE_2D, flowTex);
        ctx.uniform1i(ctx.getUniformLocation(prog, 'u_flow'), 1);

        ctx.uniform1f(ctx.getUniformLocation(prog, 'u_radius'), p.radius);
        ctx.uniform1f(ctx.getUniformLocation(prog, 'u_alpha'), p.alpha);
        ctx.uniform1f(ctx.getUniformLocation(prog, 'u_halfQ'), p.halfQ);
        ctx.uniform1f(ctx.getUniformLocation(prog, 'u_zeta'), p.zeta);
        ctx.uniform1f(ctx.getUniformLocation(prog, 'u_eta'), p.eta);
        ctx.uniform1f(ctx.getUniformLocation(prog, 'u_varianceScale'), p.varianceScale);
        ctx.uniform3f(ctx.getUniformLocation(prog, 'u_weights'), p.weights[0], p.weights[1], p.weights[2]);
        ctx.uniform1i(ctx.getUniformLocation(prog, 'u_hard'), p.hard ? 1 : 0);

        // Band height: the per-pixel loop covers at most the ellipse's
        // bounding box, (2 * ceil(2r) + 1)^2 samples.
        const reach = Math.ceil(2 * p.radius);
        const footprint = (2 * reach + 1) ** 2;
        const initialRows = Math.max(1, Math.floor(INITIAL_SAMPLE_BUDGET / (width * footprint)));
        const maxRows = Math.min(height, initialRows * 8);
        let rows = Math.min(initialRows, maxRows);

        // Texture row y == framebuffer row y (texelFetch in data space), so
        // band rows map straight onto scissor/readPixels rows.
        const pixels = new Float32Array(width * height * 4);
        ctx.enable(ctx.SCISSOR_TEST);
        let y = 0;
        while (y < height) {
          const bandRows = Math.min(rows, height - y);
          const t0 = performance.now();
          ctx.scissor(0, y, width, bandRows);
          ctx.drawArrays(ctx.TRIANGLES, 0, 3);
          // Blocks until this band is drawn; dstOffset is in elements.
          ctx.readPixels(0, y, width, bandRows, ctx.RGBA, ctx.FLOAT, pixels, y * width * 4);
          const elapsed = performance.now() - t0;
          if (bandRows === rows && elapsed > 0) {
            const ideal = Math.round(rows * (TARGET_BAND_MS / elapsed));
            rows = Math.max(1, Math.min(maxRows, rows * MAX_GROWTH, ideal));
          }
          y += bandRows;
        }

        return unpackRGBA(pixels, input);
      } finally {
        ctx.disable(ctx.SCISSOR_TEST);
        ctx.bindFramebuffer(ctx.FRAMEBUFFER, null);
        ctx.activeTexture(ctx.TEXTURE1);
        ctx.bindTexture(ctx.TEXTURE_2D, null);
        ctx.activeTexture(ctx.TEXTURE0);
        ctx.bindTexture(ctx.TEXTURE_2D, null);
        ctx.deleteFramebuffer(fbo);
        ctx.deleteTexture(inputTex);
        ctx.deleteTexture(flowTex);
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