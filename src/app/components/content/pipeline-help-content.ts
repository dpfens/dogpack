/**
 * pipeline-help-content.ts
 *
 * Single source of truth for end-user-facing help text in the pipeline
 * builder.
 */

export interface ParamHint {
  label: string;
  hint: string;
}

interface RangeLike {
  recommendedMin: number;
  recommendedMax: number;
}

/** Appends "Recommended X–Y." to a description, matching the existing
 * `∞` handling in DogComponent.hint(). Shared so every component's hint()
 * formats the range suffix identically. */
export function withRange(description: string, r: RangeLike): string {
  const max = r.recommendedMax === Infinity ? '∞' : r.recommendedMax;
  return `${description} Recommended ${r.recommendedMin}–${max}.`;
}

// ---------------------------------------------------------------------------
// Base DoG params (DogConfigParamType) rendered by <dog>, embedded inside
// xdog.html / fdog.html / adog.html alike.
// ---------------------------------------------------------------------------

export const DOG_PARAM_HINTS: Record<'sigma' | 'k' | 'p' | 'epsilon' | 'phi', ParamHint> = {
  sigma: {
    label: 'Line thickness',
    hint: 'Lower picks up fine detail. Higher gives thicker, bolder lines.',
  },
  k: {
    label: 'Line spread',
    hint: 'How much wider the second blur is than the first. Higher gives bolder, more spread-out lines.',
  },
  p: {
    label: 'Line strength',
    hint: 'Higher makes lines punchier and more graphic. 0 turns the boost off.',
  },
  epsilon: {
    label: 'Ink amount',
    hint: 'Higher turns more of the picture dark. Lower keeps only the strongest edges. In Shading (ADoG), Dots in light areas limits how high this can go.',
  },
  phi: {
    label: 'Edge hardness',
    hint: 'Low fades softly, like pencil. High snaps to black or white, like marker. Only used by the Soft edge style.',
  },
};

// ---------------------------------------------------------------------------
// Threshold strategy — dog.ts's strategyOptions ('Soft' | 'Hard' | 'Hysteresis')
// ---------------------------------------------------------------------------

export interface ThresholdStrategyInfo {
  key: 'Soft' | 'Hard' | 'Hysteresis';
  label: string;
  hint: string;
}

export const THRESHOLD_STRATEGIES: ThresholdStrategyInfo[] = [
  {
    key: 'Soft',
    label: 'Soft',
    hint: 'Fades smoothly from black to white. Edge hardness sets how gradual the fade is. A good default for an inked look.',
  },
  {
    key: 'Hard',
    label: 'Hard',
    hint: 'Every pixel is fully black or fully white, for a clean, poster-like look. Edge hardness has no effect.',
  },
  {
    key: 'Hysteresis',
    label: 'Connected lines',
    hint: 'Keeps clear lines, plus faint parts that touch them. This cuts stray specks without breaking up lines. Edge hardness has no effect.',
  },
];

export function findThresholdStrategy(key: string): ThresholdStrategyInfo | undefined {
  return THRESHOLD_STRATEGIES.find((s) => s.key === key);
}

export const HYSTERESIS_PARAM_HINTS: Record<'highOffset' | 'lowOffset', ParamHint> = {
  highOffset: {
    label: 'Clear line cutoff',
    hint: 'How far past the Ink amount cutoff a mark must be to count as a line by itself. Lower it to find more lines.',
  },
  lowOffset: {
    label: 'Faint line allowance',
    hint: 'How far short of the Ink amount cutoff a mark can be and still join a clear line it touches. Raise it to keep more faint pieces.',
  },
};

// ---------------------------------------------------------------------------
// XDoG extras (XDogConfigParamType: kernelSizeMultiplier) + blur strategy
// ---------------------------------------------------------------------------

export const XDOG_EXTRA_PARAM_HINTS: Record<'kernelSizeMultiplier', ParamHint> = {
  kernelSizeMultiplier: {
    label: 'Blur accuracy',
    hint: 'Higher is more accurate but slower. Lower is faster, but very thick lines can look slightly boxy.',
  },
};

/** Keyed by BlurType ('Isotropic' for now — extend alongside blurOptions in xdog.ts). */
export const BLUR_STRATEGY_HINTS: Record<string, string> = {
  Isotropic: 'Blurs evenly in every direction. The standard, predictable choice and the fastest blur strategy.',
};

// ---------------------------------------------------------------------------
// ADoG extras (ADogConfigParamType: tau, s, noiseScaleC, kernelSizeMultiplier)
// ---------------------------------------------------------------------------

export const ADOG_EXTRA_PARAM_HINTS: Record<'tau' | 's' | 'noiseScaleC' | 'kernelSizeMultiplier', ParamHint> = {
  tau: {
    label: 'Dots in light areas',
    hint: 'Higher adds more dots to bright areas. Lower keeps highlights cleaner. Also caps Ink amount at 1 minus this value, so raising it can pull Ink amount down.',
  },
  s: {
    label: 'Keep shading to shadows',
    hint: 'Higher limits shading to the darkest areas. Lower spreads it into mid-tones. Also controls where Shadow grain is added.',
  },
  noiseScaleC: {
    label: 'Shadow grain',
    hint: 'Adds grain that creates the dotted screentone texture, mostly in dark areas. 0 turns the added grain off. Keep shading to shadows also affects where it appears.',
  },
  kernelSizeMultiplier: XDOG_EXTRA_PARAM_HINTS.kernelSizeMultiplier,
};

// ---------------------------------------------------------------------------
// FDoG extras (FDogConfigParamType: sigmaC, sigmaM, sigmaA)
// ---------------------------------------------------------------------------

export const FDOG_EXTRA_PARAM_HINTS: Record<'sigmaC' | 'sigmaM' | 'sigmaA' | 'epsilonMargin', ParamHint> = {
  sigmaC: {
    label: 'Flow smoothness',
    hint: 'Higher gives calmer, more sweeping strokes. Lower follows fine texture more closely.',
  },
  sigmaM: {
    label: 'Stroke length',
    hint: 'Higher joins broken pieces into longer, smoother lines. 0 turns this off.',
  },
  sigmaA: {
    label: 'Jagged edge smoothing',
    hint: 'A final pass that softens stair-step edges. 0 turns it off.',
  },
  epsilonMargin: {
    label: 'Stray mark cleanup',
    hint: 'Higher values remove more stray marks in flat or grainy areas. 0 turns this off.',
  },
};

// ---------------------------------------------------------------------------
// HDoG extras (HDogConfigParamType: adogSecondaryScaleFactor)
// ---------------------------------------------------------------------------

export const HDOG_EXTRA_PARAM_HINTS: Record<'adogSecondaryScaleFactor', ParamHint> = {
  adogSecondaryScaleFactor: {
    label: 'Deep shadow focus',
    hint: 'Adds a second shading pass to fill in dark areas. This multiplies Keep shading to shadows for that pass: higher keeps it to the very darkest spots, lower spreads it further. At 1, both passes use the same value.',
  },
};

// TODO / gap: DoG style presets
export const DOG_STYLE_PRESET_HINTS: Record<string, string> = {
  // e.g. manga: 'Bold, high-contrast lines with heavy screentone shading.',
};

export function dogPresetHint(name: string): string | undefined {
  return DOG_STYLE_PRESET_HINTS[name];
}

// ---------------------------------------------------------------------------
// Node types — layer.ts's `nodeTypes` ('layer' | 'xdog' | 'fdog' | 'adog' | 'hdog')
// ---------------------------------------------------------------------------

export type DogNodeKind = 'layer' | 'xdog' | 'fdog' | 'adog' | 'hdog';

export interface NodeTypeInfo extends ParamHint {
  /** One line, fits a dropdown item without inflating menu height. Use this
   * in layer.html's "Add node" dropdown; use `hint` (the long form) for the
   * badge [title] tooltip instead. */
  shortHint: string;
}

export const NODE_TYPE_INFO: Record<DogNodeKind, NodeTypeInfo> = {
  layer: {
    label: 'Layer',
    shortHint: 'A group that blends into the layer around it.',
    hint: 'A group of effects that is blended into its parent using the blend mode you choose. Use it to combine looks, such as crisp lines over soft shading.',
  },
  xdog: {
    label: 'XDoG',
    shortHint: 'Fast, all-purpose line drawing.',
    hint: 'Fast and predictable line drawing. A good first choice for most photos and illustrations.',
  },
  fdog: {
    label: 'FDoG',
    shortHint: 'Smooth lines that look hand-drawn.',
    hint: 'Lines follow the direction of edges, giving smooth, hand-drawn-looking strokes. Slower than XDoG.',
  },
  adog: {
    label: 'ADoG',
    shortHint: 'Manga-style dot shading.',
    hint: 'Dot shading like manga screentone. Darker areas get more dots.',
  },
  hdog: {
    label: 'HDoG',
    shortHint: 'Lines and shading in one.',
    hint: 'Combines smooth lines with two shading passes for a comic or manga look. The slowest option.',
  },
};

// ---------------------------------------------------------------------------
// Preprocessing pipeline steps — reuses PIPELINE_STEP_LABELS already exported
// by models/preprocessing.ts rather than redefining labels here.
// ---------------------------------------------------------------------------

export type PipelineStepType =
  | 'bilateral'
  | 'median'
  | 'kuwahara'
  | 'gaussian'
  | 'contrast'
  | 'quantize'
  | 'preset';

export interface PipelineStepInfo {
  summary: string;
  params?: Record<string, ParamHint>;
}

export const PIPELINE_STEP_HINTS: Record<PipelineStepType, PipelineStepInfo> = {
  preset: {
    summary: 'A ready-made combination of steps tuned for a common scenario.',
  },
  bilateral: {
    summary: 'Smooths flat areas (skin, sky, walls) while keeping edges sharp. The safest general "clean up before tracing" filter.',
    params: {
      sigmaSpatial: {
        label: 'Smoothing area',
        hint: 'Higher smooths over larger areas but can blur real detail.',
      },
      sigmaRange: {
        label: 'Tone tolerance',
        hint: 'Lower keeps more edges. Higher blends more tones together and can lose soft edges.',
      },
    },
  },
  median: {
    summary: 'Removes speckle / salt-and-pepper noise by replacing each pixel with the middle value of its neighborhood, without blurring the whole image.',
    params: {
      radius: {
        label: 'Radius',
        hint: 'Neighborhood size. Bigger removes more noise but can erase small details like eyelashes or fine hair strands.',
      },
    },
  },
  kuwahara: {
    summary: 'Edge-aware smoothing that produces a painterly, posterized look.  This is good for when you want the source image itself to look more illustrated before edge detection.',
    params: {
      radius: {
        label: 'Radius',
        hint: 'Size of the region considered at each pixel. Bigger gives bolder, more abstracted regions.',
      },
    },
  },
  gaussian: {
    summary: 'A plain, even blur with no edge-awareness. Useful for gently softening an image before edge detection, but it softens real edges along with noise.',
    params: {
      sigma: {
        label: 'Blur amount',
        hint: 'Higher is blurrier.',
      },
    },
  },
  contrast: {
    summary: 'Stretches contrast by pushing shadows darker and highlights lighter. Helps flat, low-contrast photos produce more decisive edges.',
    params: {
      blackPoint: { label: 'Black point', hint: 'Tones below this become pure black.' },
      whitePoint: { label: 'White point', hint: 'Tones above this become pure white.' },
    },
  },
  quantize: {
    summary: 'Collapses smooth gradients into a handful of flat tone bands.  Useful before ADoG/HDoG if you want discrete tone regions rather than continuous shading.',
    params: {
      levels: { label: 'Levels', hint: 'How many distinct tones to keep. Lower gives fewer, bolder bands.' },
    },
  },
};

// ---------------------------------------------------------------------------
// Preprocessing presets (light/standard/heavy/artistic/nature
// ---------------------------------------------------------------------------

export type PreprocessingPresetName = 'light' | 'standard' | 'heavy' | 'artistic' | 'nature';

export const PREPROCESSING_PRESET_HINTS: Record<PreprocessingPresetName, string> = {
  light: 'Minimal smoothing. Best for clean studio photos and illustrations that are already fairly noise-free.',
  standard: 'Balanced, general-purpose smoothing. Good default for most outdoor photos and portraits.',
  heavy: 'Two aggressive smoothing passes back-to-back. Best for very textured images (grass, foliage, fabric) that would otherwise produce noisy line art.',
  artistic: 'Painterly Kuwahara pass followed by a light bilateral cleanup. Best for a stylized, illustrated look rather than a photographic one.',
  nature: 'Two-pass smoothing tuned for landscapes and outdoor scenes with lots of fine natural texture.',
};