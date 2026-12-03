import { BaseWebGPUStrategy } from '../../../base.js';
import type { MultiChannelFilterCore } from '../../../interfaces/base.js';
import { isWebGPUSupported } from '../../../utils/device.js';
import BILATERAL_WGSL_SOURCE from '../shaders/bilateral.wgsl.js';
import {
  cloneImage,
  packRGBA,
  resolveBilateralParams,
  unpackRGBA,
  type BilateralColorSpace,
  type BilateralImage,
  type MultiChannelBilateralConfig,
} from './shared.js';

interface WebGPUResources {
  device: GPUDevice;
  pipeline: GPUComputePipeline;
  bindGroupLayout: GPUBindGroupLayout;
}

/**
 * Params uniform: vec4<u32> (width, height, radius, pad)
 *               + vec4<f32> (invTwoSigmaS2, invTwoSigmaR2, pad, pad)
 *               + vec4<f32> (range weights, pad) = 48 bytes.
 */
const PARAMS_BYTES = 48;

/**
 * WebGPU multi-channel bilateral filter.
 *
 * Single compute pass; pixels are packed as vec4<f32> (up to 3 channels).
 * Buffers are allocated per call, so concurrent apply() calls on the same
 * instance never share mutable GPU state.
 */
export class WebGPUBilateralFilter
  extends BaseWebGPUStrategy
  implements MultiChannelFilterCore<MultiChannelBilateralConfig, BilateralColorSpace>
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
      const device = await WebGPUBilateralFilter.getWebGPUDevice();
      if (!device) {
        throw new Error('WebGPU device not available');
      }

      const bindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });

      const pipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] }),
        compute: {
          module: device.createShaderModule({ code: BILATERAL_WGSL_SOURCE }),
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
    input: BilateralImage,
    params: Partial<MultiChannelBilateralConfig>
  ): Promise<BilateralImage> {
    const { radius, weights, invTwoSigmaS2, invTwoSigmaR2 } = resolveBilateralParams(input, params);
    if (radius < 1) return cloneImage(input);

    const { device, pipeline, bindGroupLayout } = await this.initResources();
    const { width, height } = input;
    const bufferSize = width * height * 16; // vec4<f32> per pixel

    if (bufferSize > device.limits.maxStorageBufferBindingSize) {
      throw new Error(
        `BilateralWebGPU: ${width}x${height} needs ${bufferSize} bytes, over maxStorageBufferBindingSize ` +
          `(${device.limits.maxStorageBufferBindingSize}).`
      );
    }

    const paramsBuffer = device.createBuffer({
      size: PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const inputBuffer = device.createBuffer({
      size: bufferSize,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const outputBuffer = device.createBuffer({
      size: bufferSize,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const stagingBuffer = device.createBuffer({
      size: bufferSize,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    try {
      const paramsData = new ArrayBuffer(PARAMS_BYTES);
      new Uint32Array(paramsData, 0, 4).set([width, height, radius, 0]);
      new Float32Array(paramsData, 16, 4).set([invTwoSigmaS2, invTwoSigmaR2, 0, 0]);
      new Float32Array(paramsData, 32, 4).set([weights[0], weights[1], weights[2], 0]);
      device.queue.writeBuffer(paramsBuffer, 0, paramsData);
      device.queue.writeBuffer(inputBuffer, 0, packRGBA(input));

      const bindGroup = device.createBindGroup({
        layout: bindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 1, resource: { buffer: inputBuffer } },
          { binding: 2, resource: { buffer: outputBuffer } },
        ],
      });

      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(Math.ceil(width / 16), Math.ceil(height / 16));
      pass.end();
      encoder.copyBufferToBuffer(outputBuffer, 0, stagingBuffer, 0, bufferSize);
      device.queue.submit([encoder.finish()]);

      await stagingBuffer.mapAsync(GPUMapMode.READ);
      const packed = new Float32Array(stagingBuffer.getMappedRange().slice(0));
      stagingBuffer.unmap();

      return unpackRGBA(packed, input);
    } finally {
      // Always release per-call resources, even if a pass or readback throws.
      paramsBuffer.destroy();
      inputBuffer.destroy();
      outputBuffer.destroy();
      stagingBuffer.destroy();
    }
  }

  /** Only cached pipeline/layout resources remain; there are no per-instance buffers to free. */
  dispose(): void {
    this.resources = null;
  }
}
