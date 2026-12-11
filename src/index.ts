/// <reference types="@webgpu/types" />
/**
 * XDoG/FDoG Line Drawing Library
 * 
 * A TypeScript implementation of Extended Difference-of-Gaussians (XDoG)
 * and Flow-based Difference-of-Gaussians (FDoG) for artistic line drawing
 * and edge stylization.
 * 
 * Based on: "XDoG: An eXtended difference-of-Gaussians compendium including 
 * advanced image stylization" by Winnemöller et al. (2012)
 * 
 * Key differences from a naive implementation:
 * 
 * 1. Uses the reparameterized sharpening formulation (Equation 7):
 *    S_sigma,k,p(x) = (1 + p) · G_sigma(x) - p · G_ksigma(x)
 *    This decouples edge sharpening strength from threshold parameters.
 * 
 * 2. FDoG uses three separate sigma parameters:
 *    - sigmaC: Structure tensor smoothing
 *    - sigmaE: Edge detection (gradient-aligned DoG)
 *    - sigmaM: Flow-aligned smoothing
 * 
 * 3. Includes anti-aliasing pass (sigmaA) for FDoG
 * 
 * 4. Structure tensor is smoothed with Gaussian (not box filter)
 * 
 * @example Basic XDoG usage
 * ```typescript
 * import { XDoG } from 'xdog';
 * 
 * const xdog = new XDoG({ sigma: 1.0, p: 20, phi: 10 });
 * const result = await xdog.processImageData(canvasImageData);
 * ctx.putImageData(result, 0, 0);
 * ```
 * 
 * @example Using a style preset
 * ```typescript
 * import { XDoG, STYLE_PRESETS } from 'xdog';
 * 
 * // Use pencil shading preset
 * const xdog = new XDoG(STYLE_PRESETS.pencilShading);
 * 
 * // Or use the static factory method
 * const xdog2 = XDoG.withPreset('threshold');
 * ```
 * 
 * @example FDoG for coherent line drawing
 * ```typescript
 * import { FDoG } from 'xdog';
 * 
 * const fdog = new FDoG({
 *   sigma: 1.4,      // Edge detection sigma (sigmaE)
 *   sigmaC: 2.5,     // Structure tensor smoothing (sigmaC)
 *   sigmaM: 4.0,     // Flow-aligned smoothing (sigmaM)
 *   sigmaA: 1.0,     // Anti-aliasing (sigmaA)
 *   p: 20,
 *   phi: 10
 * });
 * const result = await fdog.processImageData(canvasImageData);
 * ```
 * 
 * @example Custom blur strategy
 * ```typescript
 * import { DoGProcessor, IsotropicBlur } from 'xdog';
 * 
 * const blur = new IsotropicBlur({ kernelSizeMultiplier: 8 });
 * const processor = new DoGProcessor(blur, { sigma: 2.0, p: 30, phi: 5 });
 * const result = await processor.process(grayscaleImage);
 * ```
 * 
 * @example With preprocessing for noisy images
 * ```typescript
 * import { XDoG, Preprocessor, imageDataToLuminance, grayscaleToImageData } from 'xdog';
 * 
 * const preprocessor = new Preprocessor()
 *   .bilateral({ sigmaSpatial: 4, sigmaRange: 0.1 });
 * 
 * const gray = imageDataToLuminance(imageData);
 * const cleaned = preprocessor.apply(gray);
 * 
 * const xdog = new XDoG({ p: 20, phi: 100 });
 * const result = await xdog.process(cleaned);
 * ```
 */

// High-level API
export * as dog from './dog/index.js';
export type {
  DoGConfig,
  DoGImplementation,
  DogConfigParamType,
  XDoGConfig,
  XDoGPreset,
  StylePresetName,
  FDoGConfig,
  FDogConfigParamType,
  FDogConfidenceWeightConfigParamType,
  FDoGConfidenceWeightingConfig,
  FDoGPresetName,
  FDoGPreset,
  ADoGConfig,
  ADogConfigParamType,
  ADoGPresetName,
  ADoGPreset,
  HDoGConfig,
  HDogConfigParamType,
  HDoGPresetName,
  HDoGPreset,
  ADoGProcessingResult,
  HDoGProcessingResult,
  ParamRange
} from './interfaces/dog.js';

// Core processor (for advanced usage)
export { DoGProcessor, ThresholdModes, applyCustomThreshold } from './processor.js';

// Blur strategies (for custom configurations)
export * as blur from './blur/index.js';
export type {  
  FlowGuidedBlurConfig
} from './blur/index.js';

// Edge Tangent Flow (for visualization or custom pipelines)
export { EdgeTangentFlowComputer } from './etf/index.js';

export * as filters from './filters/index.js'

// Preprocessing
export * as preprocess from './preprocess/index.js'
export type { BackendOptions } from './preprocess/index.js'

export type {
  ThresholdConfig,
  ThresholdStrategy
} from './threshold.js';
export * as threshold from './threshold.js'

// Types
export type {
  BlurStrategy,
  LocalBaselineOptions,
  ToneAdaptiveAutoOptions,
  ToneAdaptiveOptions,
  MagnitudeAdaptiveOptions,
  VarianceAdaptiveOptions,
  Vec2,
  ChannelImage,
  RGBImage,
  FlowField,
  ETFConfig,
  ContrastEnhancementConfig,
  IsotropicBlurConfig,
  QuantizerConfig,
  BilateralFilterConfig,
  GradientAlignedBlurConfig,
  LocalVarianceConfig,
  MedianFilterConfig,
  KuwaharaFilterConfig,
  Preprocessor
} from './interfaces/base.js';

export {
  DEFAULT_ETF_CONFIG,
  DEFAULT_BILATERAL_CONFIG,
  DEFAULT_CONTRAST_ENHANCEMENT_CONFIG,
  DEFAULT_GAUSSIAN_CONFIG,
  DEFAULT_GRADIENT_ALIGNED_BLUR_CONFIG,
  DEFAULT_ISOTROPIC_BLUR_CONFIG,
  DEFAULT_KUWAHARA_CONFIG,
  DEFAULT_MEDIAN_CONFIG,
  DEFAULT_QUANTIZER_CONFIG
} from './interfaces/base.js';

// Utilities
export * as utilities from './utils/index.js';
export * as extensions from './extensions/index.js';
export type {
  ExtensionStrategy,
  DoGResult,
  AntiAliasingConfig,
  ColorRetentionConfig,
  ColorTransformFn,
  MaskTransformFn,
  PostProcessFn,
  BlendFunction,
  MultiScaleLayer,
  MultiScaleConfig,
  NaturalMediaConfig,
  NaturalMediaStyle,
  HatchingConfig,
  HatchTexture
} from './extensions/index.js';
