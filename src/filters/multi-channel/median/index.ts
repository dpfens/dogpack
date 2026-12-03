import type {
  MultiChannelFilterCore,
  MultiChannelFilterCtor,
} from '../../../interfaces/base.js';
import { ResilientEdgeAwareFilter } from '../../resilient-filter.js';
import { pickCandidates, type BackendOptions } from '../../filters.js';

import { CPUMedianFilter } from './cpu.js';
import { WebGLMedianFilter } from './webgl.js';
import { WebGPUMedianFilter } from './webgpu.js';
import type {
  MedianColorSpace,
  MedianImage,
  MultiChannelMedianConfig,
} from './shared.js';

type MedianCore = MultiChannelFilterCore<MultiChannelMedianConfig, MedianColorSpace>;
type MedianCtor = MultiChannelFilterCtor<MultiChannelMedianConfig, MedianColorSpace>;

/**
 * Multi-channel median filter that picks the best available backend
 * (WebGPU -> WebGL -> CPU) and falls back at runtime if one fails.
 */
export class MedianFilter extends ResilientEdgeAwareFilter<MultiChannelMedianConfig, MedianImage> {
  private static readonly candidates = [
    WebGPUMedianFilter,
    WebGLMedianFilter,
    CPUMedianFilter,
  ] satisfies MedianCtor[];

  private constructor(
    resolved: { instance: MedianCore; ctor: MedianCtor },
    config: Partial<MultiChannelMedianConfig>
  ) {
    super(MedianFilter.candidates, resolved, config);
  }

  static async create(
    config: Partial<MultiChannelMedianConfig>,
    options?: BackendOptions
  ): Promise<MedianFilter> {
    const resolved = await ResilientEdgeAwareFilter.resolve<MultiChannelMedianConfig, MedianImage>(
      pickCandidates(MedianFilter.candidates, options),
      config
    );
    return new MedianFilter(resolved, config);
  }
}

export { CPUMedianFilter, WebGLMedianFilter, WebGPUMedianFilter };
export type { MedianColorSpace, MedianImage, MultiChannelMedianConfig } from './shared.js';
