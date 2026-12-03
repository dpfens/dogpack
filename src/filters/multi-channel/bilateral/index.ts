import type {
  MultiChannelFilterCore,
  MultiChannelFilterCtor,
} from '../../../interfaces/base.js';
import { ResilientEdgeAwareFilter } from '../../resilient-filter.js';
import { pickCandidates, type BackendOptions } from '../../filters.js';

import { CPUBilateralFilter } from './cpu.js';
import { WebGLBilateralFilter } from './webgl.js';
import { WebGPUBilateralFilter } from './webgpu.js';
import type {
  BilateralColorSpace,
  BilateralImage,
  MultiChannelBilateralConfig,
} from './shared.js';

type BilateralCore = MultiChannelFilterCore<MultiChannelBilateralConfig, BilateralColorSpace>;
type BilateralCtor = MultiChannelFilterCtor<MultiChannelBilateralConfig, BilateralColorSpace>;

/**
 * Multi-channel bilateral filter that picks the best available backend
 * (WebGPU -> WebGL -> CPU) and falls back at runtime if one fails.
 */
export class BilateralFilter extends ResilientEdgeAwareFilter<MultiChannelBilateralConfig, BilateralImage> {
  private static readonly candidates = [
    WebGPUBilateralFilter,
    WebGLBilateralFilter,
    CPUBilateralFilter,
  ] satisfies BilateralCtor[];

  private constructor(
    resolved: { instance: BilateralCore; ctor: BilateralCtor },
    config: Partial<MultiChannelBilateralConfig>
  ) {
    super(BilateralFilter.candidates, resolved, config);
  }

  static async create(
    config: Partial<MultiChannelBilateralConfig>,
    options?: BackendOptions
  ): Promise<BilateralFilter> {
    const resolved = await ResilientEdgeAwareFilter.resolve<MultiChannelBilateralConfig, BilateralImage>(
      pickCandidates(BilateralFilter.candidates, options),
      config
    );
    return new BilateralFilter(resolved, config);
  }
}

export { CPUBilateralFilter, WebGLBilateralFilter, WebGPUBilateralFilter };
export type { BilateralColorSpace, BilateralImage, MultiChannelBilateralConfig } from './shared.js';
