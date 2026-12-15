import { BaseWebGPUStrategy } from '../../../base.js';
import type { MultiChannelFilterCore } from '../../../interfaces/base.js';
import { isWebGPUSupported } from '../../../utils/device.js';
import ANISOTROPIC_KUWAHARA_WGSL_SOURCE from '../shaders/anisotropic-kuwahara.wgsl.js';
import {
  cloneImage,
  packFlowRGBA,
  packRGBA,
  resolveAnisotropicKuwaharaParams,
  unpackRGBA,
  type AnisotropicKuwaharaConfig,
  type KuwaharaColorSpace,
  type KuwaharaImage,
  type ResolvedAnisotropicKuwaharaParams,
} from './shared.js';

interface WebGPUResources {
  device: GPUDevice;
  pipeline: GPUComputePipeline;
  bindGroupLayout: GPUBindGroupLayout;
}

/** One horizontal band of work; all values are full-image row numbers/counts. */
interface Band {
  /** First image row uploaded to the src buffer (band start minus halo, clamped). */
  sliceY0: number;
  /** Rows uploaded to the src buffer (band plus halo on both sides, clamped). */
  sliceRows: number;
  /** First image row this band writes. */
  outY0: number;
  /** Rows this band writes. */
  outRows: number;
}

/**
 * Params uniform, matching `struct Params` in the WGSL:
 *   offset  0: width, height, sliceY0, sliceRows          (4 x u32)
 *   offset 16: outY0, outRows, mode (0 blend, 1 hard), pad (4 x u32)
 *   offset 32: weights                                    (vec4<f32>)
 *   offset 48: radius, alpha, halfQ, zeta                 (4 x f32)
 *   offset 64: eta, varianceScale, pad, pad               (4 x f32)
 */
const PARAMS_BYTES = 80;

/** Bytes per pixel in every GPU buffer (vec4<f32>). */
const BYTES_PER_PIXEL = 16;

/**
 * Upper bound on work in the FIRST band, in filter samples
 * (pixels x per-pixel loop area). Deliberately conservative: the first band
 * runs before we have any timing for this device, and one band that is too
 * long loses the whole device (VK_ERROR_DEVICE_LOST / Windows TDR, ~2 s).
 */
const INITIAL_SAMPLE_BUDGET = 1 << 24;

/**
 * Wall-clock target per band. After each band the row count is rescaled
 * toward this, so fast GPUs quickly move to big bands (low overhead) and slow
 * ones stay well under the watchdog.
 */
const TARGET_BAND_MS = 50;

/** Bands grow at most this much per step, so one fast band can't overshoot. */
const MAX_GROWTH = 2;

function writeParams(
  width: number,
  height: number,
  band: Band,
  p: ResolvedAnisotropicKuwaharaParams
): ArrayBuffer {
  const buf = new ArrayBuffer(PARAMS_BYTES);
  new Uint32Array(buf, 0, 8).set([
    width, height, band.sliceY0, band.sliceRows,
    band.outY0, band.outRows, p.hard ? 1 : 0, 0,
  ]);
  new Float32Array(buf, 32, 12).set([
    p.weights[0], p.weights[1], p.weights[2], 0,
    p.radius, p.alpha, p.halfQ, p.zeta,
    p.eta, p.varianceScale, 0, 0,
  ]);
  return buf;
}

/**
 * WebGPU multi-channel anisotropic Kuwahara filter.
 *
 * The image is processed in horizontal bands, ONE SUBMIT PER BAND, each
 * awaited before the next. This keeps every submission short enough to stay
 * under the OS GPU watchdog: a single whole-image dispatch costs
 * O(pixels * (4r+1)^2) and on large images runs long enough to get the
 * device reset (VK_ERROR_DEVICE_LOST). Several dispatches in one command
 * buffer would NOT help, as the watchdog times the submission, not the
 * dispatch.
 *
 * Each band uploads only its own rows plus a halo of ceil(2r)+1 rows (the
 * ellipse's semi-axes are at most 2r), so GPU memory is bounded by the band
 * size rather than the image size, and images larger than
 * maxStorageBufferBindingSize work too. Output is bit-identical to a single
 * whole-image dispatch.
 *
 * Buffers are allocated per apply() call and reused across that call's
 * bands, so concurrent apply() calls on one instance never share GPU state.
 */
export class WebGPUAnisotropicKuwaharaFilter
  extends BaseWebGPUStrategy
  implements MultiChannelFilterCore<AnisotropicKuwaharaConfig, KuwaharaColorSpace>
{
  private resources: Promise<WebGPUResources> | null = null;

  /** Confirms an adapter is actually obtainable, not just that `navigator.gpu` exists. */
  static async isSupported(): Promise<boolean> {
    return isWebGPUSupported();
  }

  /**
   * Cached as a promise (not the resolved value) so concurrent first calls
   * share one initialization instead of each building their own pipeline.
   */
  private initResources(): Promise<WebGPUResources> {
    this.resources ??= (async () => {
      const device = await WebGPUAnisotropicKuwaharaFilter.getWebGPUDevice();
      if (!device) {
        throw new Error('WebGPU device not available');
      }

      const bindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });

      const pipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] }),
        compute: {
          module: device.createShaderModule({ code: ANISOTROPIC_KUWAHARA_WGSL_SOURCE }),
          entryPoint: 'main',
        },
      });

      return { device, pipeline, bindGroupLayout };
    })();

    // Don't cache a failed initialization forever.
    this.resources.catch(() => {
      this.resources = null;
    });
    return this.resources;
  }

  async apply(
    input: KuwaharaImage,
    params: Partial<AnisotropicKuwaharaConfig>
  ): Promise<KuwaharaImage> {
    const p = resolveAnisotropicKuwaharaParams(input, params);
    if (p.radius <= 0) return cloneImage(input);

    const { device, pipeline, bindGroupLayout } = await this.initResources();
    const { width, height } = input;
    const rowBytes = width * BYTES_PER_PIXEL;
    const rowFloats = width * 4;

    // The shader's loop reaches at most floor(max(a, b)) <= floor(2r) rows
    // away; +1 is slack for float rounding in that bound.
    const reach = Math.ceil(2 * p.radius);
    const halo = reach + 1;
    // Upper bound on the per-pixel loop area (bounding box of the ellipse).
    const footprint = (2 * reach + 1) ** 2;

    // Memory cap: the src slice (band + 2 halos) is the largest buffer.
    const maxBytes = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
    const memRows = Math.floor(maxBytes / rowBytes) - 2 * halo;
    if (memRows < 1) {
      throw new Error(
        `AnisotropicKuwaharaWebGPU: a ${width}px-wide row band with a ${halo}-row halo ` +
          `does not fit in maxStorageBufferBindingSize (${maxBytes} bytes).`
      );
    }

    const initialRows = Math.max(1, Math.floor(INITIAL_SAMPLE_BUDGET / (width * footprint)));
    // Buffers are sized once for the largest band we allow in this call.
    const maxRows = Math.min(height, memRows, initialRows * 8);
    let rows = Math.min(initialRows, maxRows);

    // Pack on the CPU before allocating GPU buffers, so a bad flow field
    // throws without anything to clean up.
    const packedImage = packRGBA(input);
    const packedFlow = packFlowRGBA(p.flowField);
    const packedOut = new Float32Array(width * height * 4);

    const maxSliceRows = Math.min(height, maxRows + 2 * halo);
    const bandBytes = maxRows * rowBytes;

    const paramsBuffer = device.createBuffer({
      size: PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const srcBuffer = device.createBuffer({
      size: maxSliceRows * rowBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const flowBuffer = device.createBuffer({
      size: bandBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const outputBuffer = device.createBuffer({
      size: bandBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const stagingBuffer = device.createBuffer({
      size: bandBytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    try {
      // Buffers are reused for every band, so one bind group serves them all.
      const bindGroup = device.createBindGroup({
        layout: bindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 1, resource: { buffer: srcBuffer } },
          { binding: 2, resource: { buffer: flowBuffer } },
          { binding: 3, resource: { buffer: outputBuffer } },
        ],
      });

      let y = 0;
      while (y < height) {
        const outRows = Math.min(rows, height - y);
        const sliceY0 = Math.max(0, y - halo);
        const sliceEnd = Math.min(height, y + outRows + halo);
        const band: Band = { sliceY0, sliceRows: sliceEnd - sliceY0, outY0: y, outRows };
        const outBytes = outRows * rowBytes;

        const t0 = performance.now();

        // runGuarded turns async WebGPU validation / OOM errors into a
        // rejection; without it a failed band reads back zeros (black) and
        // ResilientEdgeAwareFilter never falls back to WebGL/CPU.
        await this.runGuarded(device, async () => {
          device.queue.writeBuffer(paramsBuffer, 0, writeParams(width, height, band, p));
          // TypedArray offsets/sizes here are in ELEMENTS, not bytes.
          device.queue.writeBuffer(srcBuffer, 0, packedImage, sliceY0 * rowFloats, band.sliceRows * rowFloats);
          device.queue.writeBuffer(flowBuffer, 0, packedFlow, y * rowFloats, outRows * rowFloats);

          const encoder = device.createCommandEncoder();
          const pass = encoder.beginComputePass();
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, bindGroup);
          pass.dispatchWorkgroups(Math.ceil(width / 16), Math.ceil(outRows / 16));
          pass.end();
          encoder.copyBufferToBuffer(outputBuffer, 0, stagingBuffer, 0, outBytes);
          device.queue.submit([encoder.finish()]);

          // Awaiting the readback also serializes bands: the next submit
          // isn't queued until this one has finished on the GPU.
          await stagingBuffer.mapAsync(GPUMapMode.READ, 0, outBytes);
          packedOut.set(new Float32Array(stagingBuffer.getMappedRange(0, outBytes)), y * rowFloats);
          stagingBuffer.unmap();
        });

        // Rescale the band height toward TARGET_BAND_MS. Only full bands are
        // representative; the last, short band says nothing about speed.
        const elapsed = performance.now() - t0;
        if (outRows === rows && elapsed > 0) {
          const ideal = Math.round(rows * (TARGET_BAND_MS / elapsed));
          rows = Math.max(1, Math.min(maxRows, rows * MAX_GROWTH, ideal));
        }

        y += outRows;
      }

      return unpackRGBA(packedOut, input);
    } finally {
      // Always release per-call resources, even if a band or readback throws.
      paramsBuffer.destroy();
      srcBuffer.destroy();
      flowBuffer.destroy();
      outputBuffer.destroy();
      stagingBuffer.destroy();
    }
  }

  /** Only cached pipeline/layout resources remain; there are no per-instance buffers to free. */
  dispose(): void {
    this.resources = null;
  }
}