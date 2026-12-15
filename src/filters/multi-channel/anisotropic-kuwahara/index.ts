import type {
  FlowField,
  MultiChannelFilterCore,
  MultiChannelFilterCtor,
} from '../../../interfaces/base.js';
import { ResilientEdgeAwareFilter } from '../../resilient-filter.js';
import { pickCandidates, type BackendOptions } from '../../filters.js';

import { CPUAnisotropicKuwaharaFilter } from './cpu.js';
import { WebGLAnisotropicKuwaharaFilter } from './webgl.js';
import { WebGPUAnisotropicKuwaharaFilter } from './webgpu.js';
import type {
  AnisotropicKuwaharaConfig,
  KuwaharaColorSpace,
  KuwaharaImage,
} from './shared.js';

type AnisotropicKuwaharaCore = MultiChannelFilterCore<AnisotropicKuwaharaConfig, KuwaharaColorSpace>;
type AnisotropicKuwaharaCtor = MultiChannelFilterCtor<AnisotropicKuwaharaConfig, KuwaharaColorSpace>;

/** Config accepted by create(): everything except the per-image flow field. */
export type AnisotropicKuwaharaCreateConfig = Omit<Partial<AnisotropicKuwaharaConfig>, 'flowField'>;

/** Options accepted by apply(): any config overrides, plus the required flow field. */
export type AnisotropicKuwaharaApplyOptions = Partial<AnisotropicKuwaharaConfig> & {
  flowField: FlowField;
};

/**
 * Multi-channel anisotropic Kuwahara filter that picks the best available
 * backend (WebGPU -> WebGL -> CPU) and falls back at runtime if one fails.
 *
 *   const etf = await etfComputer.computeMultiChannel(planesAsChannelImages);
 *   const akf = await AnisotropicKuwaharaFilter.create({ radius: 6, q: 8 });
 *   const out = await akf.apply(rgbImage, { flowField: etf });
 *
 *   // Hard-edged, flow-oriented "dabs" (classic Kuwahara selection on the
 *   // anisotropic ellipse) instead of the default smooth blend; can also be
 *   // set per call. q has no effect in this mode.
 *   const dabs = await akf.apply(rgbImage, { flowField: etf, selection: 'hard' });
 *
 * The flow field is required on every apply() call and checked at compile
 * time here (callers going through the generic EdgeAwareFilterCore type are
 * checked at runtime by the backends instead). On a runtime fallback the
 * same options, flow field included, are retried on the next backend; the
 * flow field lives in CPU memory, so nothing is lost.
 */
export class AnisotropicKuwaharaFilter extends ResilientEdgeAwareFilter<
  AnisotropicKuwaharaConfig,
  KuwaharaImage
> {
  private static readonly candidates = [
    WebGPUAnisotropicKuwaharaFilter,
    WebGLAnisotropicKuwaharaFilter,
    CPUAnisotropicKuwaharaFilter,
  ] satisfies AnisotropicKuwaharaCtor[];

  private constructor(
    resolved: { instance: AnisotropicKuwaharaCore; ctor: AnisotropicKuwaharaCtor },
    config: AnisotropicKuwaharaCreateConfig
  ) {
    super(AnisotropicKuwaharaFilter.candidates, resolved, config);
  }

  static async create(
    config: AnisotropicKuwaharaCreateConfig = {},
    options?: BackendOptions
  ): Promise<AnisotropicKuwaharaFilter> {
    // A flow field belongs to one image. The create() config is merged into
    // every apply(), so a flow field smuggled in here (e.g. via a cast) would
    // be silently reused for the wrong image. Drop it.
    const { flowField: _ignored, ...rest } = config as Partial<AnisotropicKuwaharaConfig>;
    const resolved = await ResilientEdgeAwareFilter.resolve<AnisotropicKuwaharaConfig, KuwaharaImage>(
      pickCandidates(AnisotropicKuwaharaFilter.candidates, options),
      rest
    );
    return new AnisotropicKuwaharaFilter(resolved, rest);
  }

  /** Same as the base apply(), but requires `flowField` at compile time. */
  override apply(input: KuwaharaImage, options: AnisotropicKuwaharaApplyOptions): Promise<KuwaharaImage> {
    return super.apply(input, options);
  }
}

export { CPUAnisotropicKuwaharaFilter, WebGLAnisotropicKuwaharaFilter, WebGPUAnisotropicKuwaharaFilter };
export {
  DEFAULT_ANISOTROPIC_KUWAHARA_CONFIG,
  DEFAULT_AKF_VARIANCE_SCALE,
} from './shared.js';
export type {
  AnisotropicKuwaharaConfig,
  AnisotropicKuwaharaSelection,
  KuwaharaColorSpace,
  KuwaharaImage,
} from './shared.js';