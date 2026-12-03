import type {
  MultiChannelFilterCore,
  MultiChannelFilterCtor,
} from '../../../interfaces/base.js';
import { ResilientEdgeAwareFilter } from '../../resilient-filter.js';
import { pickCandidates, type BackendOptions } from '../../filters.js';

import { CPUKuwaharaFilter } from './cpu.js';
import { WebGLKuwaharaFilter } from './webgl.js';
import { WebGPUKuwaharaFilter } from './webgpu.js';
import type {
  KuwaharaColorSpace,
  KuwaharaImage,
  MultiChannelKuwaharaConfig,
} from './shared.js';

type KuwaharaCore = MultiChannelFilterCore<MultiChannelKuwaharaConfig, KuwaharaColorSpace>;
type KuwaharaCtor = MultiChannelFilterCtor<MultiChannelKuwaharaConfig, KuwaharaColorSpace>;

/**
 * Multi-channel Kuwahara filter that picks the best available backend
 * (WebGPU -> WebGL -> CPU) and falls back at runtime if one fails.
 */
export class KuwaharaFilter extends ResilientEdgeAwareFilter<MultiChannelKuwaharaConfig, KuwaharaImage> {
  private static readonly candidates = [
    WebGPUKuwaharaFilter,
    WebGLKuwaharaFilter,
    CPUKuwaharaFilter,
  ] satisfies KuwaharaCtor[];

  private constructor(
    resolved: { instance: KuwaharaCore; ctor: KuwaharaCtor },
    config: Partial<MultiChannelKuwaharaConfig>
  ) {
    super(KuwaharaFilter.candidates, resolved, config);
  }

  static async create(
    config: Partial<MultiChannelKuwaharaConfig>,
    options?: BackendOptions
  ): Promise<KuwaharaFilter> {
    const resolved = await ResilientEdgeAwareFilter.resolve<MultiChannelKuwaharaConfig, KuwaharaImage>(
      pickCandidates(KuwaharaFilter.candidates, options),
      config
    );
    return new KuwaharaFilter(resolved, config);
  }
}

export { CPUKuwaharaFilter, WebGLKuwaharaFilter, WebGPUKuwaharaFilter };
export type { KuwaharaColorSpace, KuwaharaImage, MultiChannelKuwaharaConfig } from './shared.js';