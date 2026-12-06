# DoGPack Advanced Guide

This guide covers what goes beyond the basics in the [README](./README.md): threshold strategies, spatially varying parameters, FDoG controls, color-aware stylization, preprocessing, ADoG and HDoG in depth, extending the library, and performance. For the math behind the algorithms, see [How it works](./docs/HOW_IT_WORKS.md).

**Contents**

- [Threshold Strategies](#threshold-strategies)
- [Spatially Varying Parameters](#spatially-varying-parameters)
- [FDoG Controls](#fdog-controls)
- [Color-Aware Stylization](#color-aware-stylization)
- [Preprocessing](#preprocessing)
- [Architecture and Extensibility](#architecture-and-extensibility)
- [Working with Grayscale Images](#working-with-grayscale-images)
- [Advanced FDoG Usage](#advanced-fdog-usage)
- [ADoG (Adaptive Difference of Gaussians)](#adog-adaptive-difference-of-gaussians)
- [HDoG (Hybrid Difference of Gaussians)](#hdog-hybrid-difference-of-gaussians)
- [Performance Considerations](#performance-considerations)

## Threshold Strategies

The last step of the pipeline turns the sharpened response into the final image. You choose how with the `thresholdStrategy` option. Each strategy receives your `epsilon` and `phi`.

```typescript
import { dog, threshold } from 'dogpack';

const soft = new dog.XDoG({ thresholdStrategy: new threshold.SoftThresholdStrategy() });
const hard = new dog.XDoG({ thresholdStrategy: new threshold.HardThresholdStrategy() });
const linked = new dog.XDoG({
  epsilon: 0.6,
  thresholdStrategy: new threshold.HysteresisThresholdStrategy(0.15, 0.2),
});
```

| Strategy | Behavior | Use when |
|----------|----------|----------|
| `SoftThresholdStrategy` | A smooth tanh transition controlled by `phi`. This is the XDoG default. | You want anything from soft pencil and pastel to hard edges, depending on `phi`. |
| `HardThresholdStrategy` | A binary step at `epsilon`. `phi` is ignored. | You want strictly black and white output. ADoG uses this by default. |
| `HysteresisThresholdStrategy` | Canny-style double threshold. `phi` is ignored. | You want connected edge traces without isolated specks. |

### Hysteresis

`HysteresisThresholdStrategy(highOffset = 0.2, lowOffset = 0.2)` derives its two bounds from `epsilon`:

- Pixels at or above `epsilon + highOffset` are strong edges.
- Pixels at or above `epsilon - lowOffset` but below the strong bound are weak edges. They survive only if they connect (8-neighborhood) to a strong edge.
- Everything else is background.

Continuous lines that briefly dip below the main threshold stay intact, and isolated noise pixels disappear. The cost is one full-image connectivity pass.

### Writing Your Own

A strategy is any object with a `threshold(sharpened, config)` method. `epsilon` and `phi` may be numbers or per-pixel maps, so read them with `utilities.at()`:

```typescript
import { dog, utilities } from 'dogpack';
import type { ChannelImage, threshold } from 'dogpack';

class ThreeToneStrategy implements threshold.ThresholdStrategy {
  threshold(sharpened: ChannelImage, config: threshold.ThresholdConfig): ChannelImage {
    const out = utilities.createChannelImage(sharpened.width, sharpened.height);
    for (let i = 0; i < out.data.length; i++) {
      const eps = utilities.at(config.epsilon, i);
      const v = sharpened.data[i];
      out.data[i] = v >= eps ? 1 : v >= eps - 0.2 ? 0.5 : 0;
    }
    return out;
  }
}

const xdog = new dog.XDoG({ epsilon: 0.7, thresholdStrategy: new ThreeToneStrategy() });
```

## Spatially Varying Parameters

`p`, `epsilon` and `phi` each accept either a number (applied everywhere) or a `ChannelImage` with the same width and height as the input, which sets the value per pixel. Nothing else about the calls changes:

```typescript
import { dog } from 'dogpack';
import type { ChannelImage } from 'dogpack';

async function run(gray: ChannelImage, epsilonMap: ChannelImage) {
  const xdog = new dog.XDoG({ sigma: 1.0, k: 1.6, phi: 10 });
  const result = await xdog.process(gray, { epsilon: epsilonMap });
  xdog.dispose();
  return result;
}
```

`sigma` and `k` are always scalar.

### Suppressing Texture

Photographs often have regions (skin, fabric, foliage) where fine texture creates edge noise. Score every pixel for texture, then reduce sharpening and raise the threshold where the score is high:

```typescript
import { dog, preprocess } from 'dogpack';
import type { ChannelImage } from 'dogpack';

function adaptiveMap(base: number, sensitivity: number, texture: ChannelImage): ChannelImage {
  const data = new Float32Array(texture.data.length);
  for (let i = 0; i < data.length; i++) {
    data[i] = base + sensitivity * texture.data[i];
  }
  return { data, width: texture.width, height: texture.height };
}

async function run(gray: ChannelImage) {
  const variance = await preprocess.LocalVariance.create({ windowRadius: 2, normalizeByGradient: true });
  const textureMap = await variance.process(gray); // 0 = pure structure, 1 = pure texture
  variance.dispose();

  const pMap = adaptiveMap(20, -10, textureMap);        // weaker sharpening in texture
  const epsilonMap = adaptiveMap(0.5, 0.3, textureMap); // higher threshold in texture

  const xdog = new dog.XDoG({ sigma: 1.0, k: 1.6, phi: 10 });
  const result = await xdog.process(gray, { p: pMap, epsilon: epsilonMap });
  xdog.dispose();
  return result;
}
```

**Vary `p` and `epsilon` together.** Per Winnemöller et al., `p` changes the average brightness of the filtered response. Varying only one produces a visible local brightness shift rather than clean texture suppression.

This works the same with `FDoG`. The flow parameters are unaffected.

### Built-in Estimators

For common cases you don't need to build maps by hand. `preprocess.parameterEstimation` produces maps from the image itself:

```typescript
import { dog, preprocess } from 'dogpack';
import type { ChannelImage } from 'dogpack';

async function run(gray: ChannelImage) {
  const { epsilon, p, phi } = preprocess.parameterEstimation;

  // epsilon follows local brightness, so shadows and highlights are both treated sensibly
  const epsilonMap = await epsilon.localBaselineEstimate(gray, { sigma: 1.0, offset: 0.05 });

  // p follows edge strength: strong sharpening only where there is real structure
  const pMap = await p.magnitudeAdaptiveEstimate(gray, { pWeak: 5, pStrong: 25 });

  // phi follows local detail: soft in flat areas, hard where detail is dense
  const phiMap = await phi.varianceAdaptiveEstimate(gray, { phiSoft: 1, phiHard: 50, sigma: 2 });

  const xdog = new dog.XDoG();
  const result = await xdog.process(gray, { epsilon: epsilonMap, p: pMap, phi: phiMap });
  xdog.dispose();
  return result;
}
```

The numbers above are starting points. `phi` maps only matter under `SoftThresholdStrategy`, because the hard and hysteresis strategies ignore `phi`. Tone-based estimators (`toneAdaptiveEstimate`) are also available for `p` and `phi` as a stylistic option. For ADoG, use `epsilon.adogLocalBaselineEstimate`, which accounts for ADoG's different response range.

With FDoG, prefer the built-in [confidence weighting](#fdog-controls), which adapts `p` and `epsilon` from the flow field.

## FDoG Controls

FDoG keeps XDoG's `sigma` (the edge width, called σe in the paper) and adds controls for the flow field and the line smoothing:

| Parameter | Controls |
|-----------|----------|
| `sigma` | Edge width. Larger values discard fine detail and give wider lines. |
| `sigmaC` | Smoothness of the flow field. Small values follow fine edge directions but add noise. Large values give smoother flow that can distort small features. |
| `sigmaM` | Line coherence. Larger values join short segments into long, continuous lines. Very large values relative to `sigmaC` can add noise. |
| `sigmaA` | Anti-aliasing along the flow. 0 disables it, 0.5 to 2 is typical, and higher values give a stylistic smoothing. |
| `etfIterations` | Refinement passes for the flow field (typically 2 to 4). More is smoother but slower, and can round off sharp corners. |
| `confidenceWeighting` | Opt-in adaptation to flow reliability. See below. |

Exact defaults and recommended ranges are in `dog.FDOG_PARAM_RANGES`, with the paper's Table A.1 span as the reference.

### Confidence Weighting

Where the flow field is unreliable (flat regions, texture noise), FDoG can raise the threshold and ease off sharpening and smoothing automatically. It's off unless you pass the option:

```typescript
import { dog } from 'dogpack';

const fdog = new dog.FDoG({
  confidenceWeighting: {
    epsilonMargin: 0.15,  // raise epsilon where flow confidence is low (0 disables)
    sigmaMBlend: true,    // blend the sigmaM smoothing back toward its input where unreliable
    sigmaABlend: true,    // same for the sigmaA anti-aliasing pass
    pByMagnitude: true,   // scale p by edge strength (ignored if p is already a map)
  },
});
```

Pass `{}` to turn everything on at its defaults. An `epsilon` that is already a per-pixel map is never overridden.

## Color-Aware Stylization

The algorithms work on one channel at a time. These patterns use color information so that edges between regions of equal brightness but different hue are not lost.

The examples start from `utilities.color.imageDataToRGB()`, which converts canvas `ImageData` into a planar RGB image (`channels[0..2]`, each in [0, 1]). From there, `utilities.channelViews()` splits it into per-channel images without copying, and `utilities.color.toFlowChannels()` converts it to another color space and scales each channel to [0, 1] for processing. If you already have an image in another color space, `utilities.color.convertColorSpace(image, target)` converts between gray, rgb, linear-rgb, lab, hsv and hsl, keeping each space's native units (Lab is L 0–100, a and b about ±128).

### Approach 1: Per-Channel RGB

Process R, G and B separately and combine the results with `min`. Edges are dark on a white page, so the minimum keeps an edge if any channel found it:

```typescript
import { dog, utilities } from 'dogpack';

async function xdogPerChannel(imageData: ImageData): Promise<ImageData> {
  const { width, height } = imageData;
  const rgb = utilities.color.imageDataToRGB(imageData);
  const [r, g, b] = utilities.channelViews(rgb); // zero-copy views of the R, G and B planes

  const xdog = new dog.XDoG();
  try {
    const er = await xdog.process(r);
    const eg = await xdog.process(g);
    const eb = await xdog.process(b);

    const combined = utilities.createChannelImage(width, height);
    for (let i = 0; i < width * height; i++) {
      combined.data[i] = Math.min(er.data[i], eg.data[i], eb.data[i]);
    }
    return utilities.luminanceToImageData(combined);
  } finally {
    xdog.dispose();
  }
}
```

**Formula:** `E = min(E_R, E_G, E_B)`

**Good for:** photographs where color boundaries should produce lines. It needs no color-space conversion.

Using `max` instead would keep only edges found in all three channels, which gives fewer lines.

### Approach 2: Perceptual Weighting in Lab

Lab separates lightness (L) from color (a, b). Weight the lightness edges more heavily, since luminance carries most of the visible structure, and let color edges contribute faintly:

```typescript
import { dog, utilities } from 'dogpack';

async function xdogPerceptual(imageData: ImageData): Promise<ImageData> {
  const rgb = utilities.color.imageDataToRGB(imageData);
  const [l, a, b] = utilities.color.toFlowChannels(rgb, 'lab'); // L, a, b as ChannelImages in [0, 1]

  const xdog = new dog.XDoG();
  try {
    const el = await xdog.process(l);
    const ea = await xdog.process(a);
    const eb = await xdog.process(b);

    const combined = utilities.createChannelImage(imageData.width, imageData.height);
    for (let i = 0; i < combined.data.length; i++) {
      combined.data[i] = 0.8 * el.data[i] + 0.1 * ea.data[i] + 0.1 * eb.data[i];
    }
    return utilities.luminanceToImageData(combined);
  } finally {
    xdog.dispose();
  }
}
```

**Formula:** `E = 0.8 · E_L + 0.1 · E_a + 0.1 · E_b`

Edges found only in color appear as faint gray lines rather than solid black. Raise the chroma weights for stronger color edges.

### Approach 3: A Shared Flow Field

For FDoG, you can let all channels guide one flow field. See [Multi-Channel ETF](#multi-channel-etf).

## Preprocessing

Photographs often contain texture and noise (grass, fabric, skin pores) that clutters the output. Smoothing the image first while keeping strong edges lets the important structure stand out. This is the "indication" effect from Section 3.2 of the XDoG paper.

```typescript
import { dog, utilities, preprocess } from 'dogpack';

async function run(imageData: ImageData) {
  const gray = utilities.imageDataToLuminance(imageData);
  const cleaned = await preprocess.PreprocessingPresets.standard(gray);

  const xdog = dog.XDoG.withPreset('threshold');
  try {
    return await xdog.process(cleaned);
  } finally {
    xdog.dispose();
  }
}
```

### Presets

| Preset | Best for |
|--------|----------|
| `light` | Clean studio photos, illustrations, already-processed images. Removes only obvious noise. |
| `standard` | Most outdoor photos and portraits. A balanced smoothing pass. |
| `heavy` | Very textured images such as fabric, foliage-heavy backgrounds or rough surfaces. |
| `nature` | Landscapes, grass, beaches and foliage, where texture exists at many scales. |
| `artistic` | A painterly, posterized base for abstract results. |

### Custom Pipelines

Chain operations with `PreprocessingPipeline`. Each step is async:

```typescript
import { preprocess } from 'dogpack';
import type { ChannelImage } from 'dogpack';

async function clean(gray: ChannelImage) {
  const pipeline = new preprocess.PreprocessingPipeline();
  await pipeline.bilateral({ sigmaSpatial: 6, sigmaRange: 0.15 }); // broad smoothing
  await pipeline.bilateral({ sigmaSpatial: 3, sigmaRange: 0.08 }); // refine edges
  await pipeline.contrast(0.01, 0.99);                             // stretch to full range
  const result = await pipeline.apply(gray);
  pipeline.clear(); // releases every step's resources
  return result;
}
```

The bilateral filter is the most useful step. It averages pixels by both distance and intensity similarity, so texture flattens while strong edges stay sharp.

### Individual Filters

Each filter resolves its own best backend (WebGPU, then WebGL, then CPU), falls back if one fails, and exposes `process()` and `dispose()`:

```typescript
import { preprocess } from 'dogpack';

async function create() {
  const bilateral = await preprocess.BilateralFilter.create({ sigmaSpatial: 3, sigmaRange: 0.1 }); // edge-preserving smoothing
  const median    = await preprocess.MedianFilter.create({ radius: 2 });   // salt-and-pepper noise
  const kuwahara  = await preprocess.KuwaharaFilter.create({ radius: 3 }); // painterly flat regions
  const gaussian  = await preprocess.GaussianBlur.create(1.5);             // plain smoothing
  const contrast  = await preprocess.ContrastEnhancer.create(0.01, 0.99);  // histogram stretch
  const quantize  = await preprocess.Quantizer.create(8);                  // posterize to 8 levels
  return [bilateral, median, kuwahara, gaussian, contrast, quantize];
}
```

Every `create()` accepts `{ forceCPU: true }` as a final argument if you want to bypass the GPU.

### Filtering Color Images

Bilateral, median and Kuwahara also have multi-channel versions that treat all channels jointly, so they don't create color fringes. They work on planar `MultiChannelImage`s in non-circular color spaces (gray, rgb, linear-rgb, lab):

```typescript
import { filters, utilities } from 'dogpack';

async function smooth(imageData: ImageData) {
  const rgb = utilities.color.imageDataToRGB(imageData);
  const bilateral = await filters.multiChannel.BilateralFilter.create({ sigmaSpatial: 3, sigmaRange: 0.1 });
  const smoothed = await bilateral.apply(rgb, {});
  bilateral.dispose();
  return smoothed;
}
```

## Architecture and Extensibility

The library separates the core DoG algorithm from the blur implementation, so blur strategies are interchangeable. XDoG and FDoG differ mainly in how they compute their Gaussian blurs.

#### XDoG and FDoG (shared core)

Both route through `DoGProcessor`, differing in which blur strategy they hand it. FDoG additionally computes an Edge Tangent Flow up front and uses it to build two blur strategies. Only `GradientAlignedBlur` goes through `DoGProcessor`. FDoG calls `FlowGuidedBlur` directly afterward for the flow-aligned smoothing (σm) and anti-aliasing (σa) passes:

```mermaid
flowchart LR
    XDoG["XDoG"] --> DoG["DoGProcessor"]
    DoG --> Iso["IsotropicBlur"]

    FDoG["FDoG"] --> ETF["EdgeTangentFlowComputer"]
    ETF --> Grad["GradientAlignedBlur"]
    ETF --> Flow["FlowGuidedBlur"]

    FDoG --> DoG
    DoG --> Grad

    FDoG -->|"σm smoothing, σa anti-aliasing<br/>(bypasses DoGProcessor)"| Flow
```

#### ADoG

ADoG has its own blur-and-subtract pipeline and never touches `DoGProcessor`. It injects tone-dependent noise (skippable with `noiseScaleC: 0`), blurs the result with `IsotropicBlur` at two scales, then does its own tone-weighted subtraction:

```mermaid
flowchart LR
    ADoG["ADoG"] --> Noise["Adaptive noise injection<br/>(tone-dependent σ)"]
    Noise --> IsoBlur["IsotropicBlur<br/>(σc and σs = k·σc)"]
    ADoG -->|"skips noise step if<br/>noiseScaleC = 0"| IsoBlur
    IsoBlur --> Weighted["Weighted subtract<br/>ρ(x)·G_σs"]
    Weighted --> ADoG
```

#### HDoG

HDoG runs FDoG plus two ADoG instances and combines their binarized outputs pixel by pixel:

```mermaid
flowchart LR
    HDoG["HDoG"] --> FDoG["FDoG pass"]
    HDoG -->|"scale s"| ADoG1["ADoG (primary)"]
    HDoG -->|"scale s'=4s"| ADoG2["ADoG (secondary)"]

    FDoG --> AND["Pixel-wise AND"]
    ADoG1 --> AND
    ADoG2 --> AND
    AND --> HDoG
```

### Custom Blur Strategies

Implement `BlurStrategy` for specialized effects such as motion-aligned or radial blur. A strategy needs a `blur()` method, a `backend` label, and a `dispose()` method. Pass it to `XDoG` through the `blurStrategy` option, or build a `DoGProcessor` around it:

```typescript
import { dog, DoGProcessor } from 'dogpack';
import type { BlurStrategy, ChannelImage } from 'dogpack';

class MyCustomBlur implements BlurStrategy {
  readonly backend = 'cpu' as const;

  async blur(input: ChannelImage, sigma: number): Promise<ChannelImage> {
    // Your implementation here
    return input;
  }

  dispose(): void {}
}

const xdog = new dog.XDoG({ sigma: 1.0, p: 20, blurStrategy: new MyCustomBlur() });
const processor = new DoGProcessor(new MyCustomBlur(), { sigma: 1.0, p: 20 });
```

### Backend Selection and Fallback

`IsotropicBlur`, `FlowGuidedBlur`, `GradientAlignedBlur`, `EdgeTangentFlowComputer` and the preprocessing filters all pick a backend for you. Their `create()` factory tries a fixed best-to-worst list (WebGPU, WebGL, CPU), calls each candidate's `isSupported()` in turn, and constructs the first one that works.

If the active backend throws during a later call (a lost WebGL context, a driver crash), the wrapper demotes it, tries the next supported candidate, and retries the call once. Failed backends are remembered per instance, so a transient failure doesn't blacklist a backend for the whole session, and one call can't cascade through every remaining candidate. If no fallback is left, the original error is thrown.

You rarely need to check support yourself. For diagnostics, use the utility checks and each wrapper's `backend` property:

```typescript
import { blur, utilities } from 'dogpack';

async function report() {
  console.log(await utilities.isWebGPUSupported());
  console.log(utilities.isWebGLComputeSupported());

  const isoBlur = await blur.IsotropicBlur.create();
  console.log(isoBlur.backend); // 'webgpu' | 'webgl' | 'cpu'
  isoBlur.dispose();
}
```

## Working with Grayscale Images

For batch processing or other performance-sensitive work, convert once and stay in the library's grayscale format (`Float32Array` values from 0 to 1):

```typescript
import { dog, utilities } from 'dogpack';

async function run(imageData: ImageData) {
  const gray = utilities.imageDataToLuminance(imageData); // RGBA to grayscale

  const xdog = new dog.XDoG();
  const result = await xdog.process(gray);
  xdog.dispose();

  return utilities.luminanceToImageData(result); // back to ImageData for display
}
```

## Advanced FDoG Usage

### Inspecting the Flow Field

The Edge Tangent Flow gives the edge direction at every pixel, and inspecting it helps when tuning `sigmaC`. A `FlowField` exposes `getTangent(x, y)`, `getMagnitude(x, y)` (gradient strength) and `getAnisotropy(x, y)` (0 to 1, how coherent the local direction is). `fdog.processDetailed()` returns the field it used as `etf`, or you can compute one directly:

```typescript
import { EdgeTangentFlowComputer, utilities } from 'dogpack';

async function drawFlow(imageData: ImageData, ctx: CanvasRenderingContext2D) {
  const gray = utilities.imageDataToLuminance(imageData);

  const etfComputer = await EdgeTangentFlowComputer.create();
  const etf = await etfComputer.compute(gray, { iterations: 3 }, /* sigmaC */ 2.5);
  etfComputer.dispose();

  // There is no built-in visualization, so draw tangent vectors yourself
  for (let y = 0; y < gray.height; y += 10) {
    for (let x = 0; x < gray.width; x += 10) {
      const t = etf.getTangent(x, y);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + t.x * 5, y + t.y * 5);
      ctx.stroke();
    }
  }
}
```

### Reusing a Flow Field

For video, or any case where scene structure stays stable between frames, compute the flow field once and reuse it:

```typescript
import { dog, EdgeTangentFlowComputer } from 'dogpack';
import type { ChannelImage } from 'dogpack';

async function processFrames(frames: ChannelImage[]) {
  const etfComputer = await EdgeTangentFlowComputer.create();
  const etf = await etfComputer.compute(frames[0]);
  etfComputer.dispose();

  const fdog = new dog.FDoG();
  const results: ChannelImage[] = [];
  for (const frame of frames) {
    results.push(await fdog.processWithETF(frame, etf));
  }
  fdog.dispose();
  return results;
}
```

### Multi-Channel ETF

`compute()` derives the flow from one channel. To let several co-registered channels (RGB, or Lab) guide a single flow field, use `computeMultiChannel`. It sums the per-channel structure tensors before one eigendecomposition (Di Zenzo's method), which gives a better-informed field than averaging per-channel tangents afterward.

`utilities.color.rgbToLabChannels` takes a planar RGB image and returns the three Lab channels as `ChannelImage`s, with L scaled to [0, 1] and a and b scaled from [-128, 127] to [0, 1]:

```typescript
import { dog, EdgeTangentFlowComputer, utilities } from 'dogpack';

async function colorAwareLines(imageData: ImageData) {
  const rgb = utilities.color.imageDataToRGB(imageData);
  const [l, a, b] = utilities.color.rgbToLabChannels(rgb);

  const etfComputer = await EdgeTangentFlowComputer.create();
  const etf = await etfComputer.computeMultiChannel([l, a, b], { iterations: 3 }, /* sigmaC */ 2.5);
  etfComputer.dispose();

  const fdog = new dog.FDoG();
  const result = await fdog.processWithETF(l, etf);
  fdog.dispose();
  return result;
}
```

All channels must have the same dimensions. The resulting flow field works anywhere a precomputed one is accepted.

### Intermediate Results

`processDetailed` returns each stage of the FDoG pipeline, for debugging or custom compositing:

```typescript
import { dog, utilities } from 'dogpack';

async function inspect(imageData: ImageData) {
  const gray = utilities.imageDataToLuminance(imageData);
  const fdog = new dog.FDoG();
  const { result, etf, sharpened, thresholded, smoothed } = await fdog.processDetailed(gray);
  fdog.dispose();
  return { result, etf, sharpened, thresholded, smoothed };
}
```

- `etf`: the computed Edge Tangent Flow.
- `sharpened`: the DoG-enhanced image before thresholding.
- `thresholded`: the thresholded image.
- `smoothed`: the flow-aligned smoothed image.
- `result`: the final output.

## ADoG (Adaptive Difference of Gaussians)

ADoG produces a screentone effect. Instead of one global edge threshold, it makes the filter's sensitivity depend on local tone, so dark regions fill with dense, grainy texture while light regions stay clean. Reach for it when you want a manga or comic look rather than a line drawing. It uses a hard threshold by default, so the output is strictly black and white.

Based on: Kang, H. & Stamoulis, I. (2021), "Gaussian Image Binarization" (Section 3.2). The equations are in [How it works](./docs/HOW_IT_WORKS.md#adog).

### Usage

```typescript
import { dog } from 'dogpack';
import type { ChannelImage } from 'dogpack';

async function run(gray: ChannelImage) {
  const adog = new dog.ADoG({
    sigma: 1.0,         // base blur scale
    k: 1.6,             // surround blur = k * sigma
    tau: 0.99,          // minimum contrast sensitivity
    s: 2.0,             // how sharply density ramps up in dark tones
    noiseScaleC: 0.01,  // grain in dark areas (0 disables)
  });

  try {
    const result = await adog.process(gray);
    const { rhoMap, noisyInput, rawDoG } = await adog.processDetailed(gray);
    return { result, rhoMap, noisyInput, rawDoG };
  } finally {
    adog.dispose();
  }
}

const preset = new dog.ADoG(dog.ADOG_STYLE_PRESETS.standard);
```

`processDetailed` returns these intermediate images alongside `result` and `sharpened`:

- `sharpened`: the tone-weighted response before thresholding.
- `rawDoG`: the plain, unweighted DoG, for comparison.
- `rhoMap`: the per-pixel adaptive sensitivity ρ(x).
- `noisyInput`: the input after noise injection (or the original if `noiseScaleC` is 0).

### Parameters

| Parameter | Controls |
|-----------|----------|
| `tau` | Minimum contrast sensitivity. ρ(x) stays within `[tau, 1]`. The paper restricts it to 0.97 to 1.0 to avoid artifacts. Adjust in small steps and compare. |
| `s` | How sharply density ramps up with darkness. Larger values keep midtones cleaner and concentrate screentone in true shadows. |
| `noiseScaleC` | Strength of the grain injected before blurring. Tone-weighting alone often looks good, and noise adds extra grain in shadows. 0 disables it. |
| `kernelSizeMultiplier` | Gaussian kernel size relative to sigma. The default of 6 rarely needs changing. |

ADoG also uses `sigma`, `k` and `epsilon` from the core config, with its own recommended ranges in `dog.ADOG_PARAM_RANGES`. `phi` has no effect under the default hard threshold.

### Choosing Epsilon and Sigma

ADoG's `epsilon` has a ceiling that depends on `tau`. Past it, no region can cross the threshold and the output floods to solid black. The library can measure your image and suggest values:

```typescript
import { dog } from 'dogpack';
import type { ChannelImage } from 'dogpack';

async function suggest(gray: ChannelImage) {
  const epsilon = await dog.ADoG.estimateEpsilon(gray);              // one good value
  const range = await dog.ADoG.getEpsilonRange(gray, { tau: 0.99 }); // a slider range for this image
  const ceiling = dog.ADoG.getEpsilonCeiling(0.99);                  // the hard upper bound for this tau
  const sigma = dog.ADoG.estimateSigma(gray);                        // scales sigma to the image size
  return { epsilon, range, ceiling, sigma };
}
```

**Use ADoG when:** you want halftone or screentone shading (manga backgrounds, Ben-Day dots) rather than clean line art. Combine it with HDoG if you also want linework on top.

---

## HDoG (Hybrid Difference of Gaussians)

HDoG combines FDoG's coherent linework with two ADoG screentone passes at different scales, so the result looks like an inked illustration with halftone shading. The equation is in [How it works](./docs/HOW_IT_WORKS.md#hdog).

HDoG runs three processors on the same input and combines their binarized outputs with a pixel-wise AND. A pixel is white only if all three passes leave it white, so ink from any pass shows in the result:

1. **FDoG:** the coherent, flow-aligned line art.
2. **Primary ADoG** (scale `s`): screentone at one density.
3. **Secondary ADoG** (scale `s' = s * adogSecondaryScaleFactor`, default 4×): a denser layer that appears only in the darkest regions, adding shadow detail without touching midtones.

It is the most computationally expensive processor in the library.

### Usage

```typescript
import { dog } from 'dogpack';
import type { ChannelImage } from 'dogpack';

async function run(gray: ChannelImage) {
  const hdog = new dog.HDoG({
    fdog: { sigma: 1.4, sigmaC: 2.5, sigmaM: 4.0, sigmaA: 1.0 },
    adog: { sigma: 1.0, tau: 0.99, s: 2.0 },
    adogSecondaryScaleFactor: 4, // s' = 4 * adog.s
    adogSecondary: { epsilon: 0.03 }, // optional: override just this on the secondary pass
  });

  try {
    const result = await hdog.process(gray);
    const { fdogResult, adogPrimaryResult, adogSecondaryResult } = await hdog.processDetailed(gray);
    return { result, fdogResult, adogPrimaryResult, adogSecondaryResult };
  } finally {
    hdog.dispose();
  }
}

// For a single image there is also a one-shot helper: await dog.hdog(gray, config)
```

`processDetailed` also returns `sharpened`, which is FDoG's pre-threshold image, as a representative stage.

### Configuration

Unlike the other processors, `HDoGConfig` is nested:

| Field | Description |
|-------|-------------|
| `fdog` | `Partial<FDoGConfig>`, passed to the internal FDoG instance. |
| `adog` | `Partial<ADoGConfig>`, passed to the primary ADoG instance. |
| `adogSecondaryScaleFactor` | Default 4. The secondary pass reuses `adog`'s config with `s` multiplied by this factor. |
| `adogSecondary` | Optional partial override applied on top of the derived secondary config, for fields like `epsilon` on that pass only. |

Because the config is nested, `HDoG.process()` takes no per-call overrides, since a flat override couldn't say whether it targets the FDoG config, the ADoG config or the scale factor. Configure HDoG in the constructor. To change settings, dispose the instance and construct a new one.

**Use HDoG when:** you want one output that looks like a finished illustration, with inked lines and tonal shading together.

## Performance Considerations

XDoG is efficient: its Gaussian blurs are separable (a horizontal pass and a vertical pass), and they run on the GPU when one is available. Measure on your target devices before committing to a real-time frame rate.

FDoG costs more, because it computes the Edge Tangent Flow (structure tensor, smoothing and iterative refinement) and runs line-integral-convolution passes. For video:

- Compute the flow field on keyframes and reuse it for the frames between (`processWithETF()`).
- Downscale the image for the flow computation, then use the field at full resolution.
- Reuse one flow field when processing the same image with different FDoG settings.

### Releasing Resources with `dispose()`

Blur strategies can be backed by WebGL or WebGPU, and GPU resources are **not** managed by JavaScript's garbage collector. An `XDoG`, `ADoG` or `HDoG` instance keeps its blur strategy (and for `HDoG`, three sub-processors) for as long as you keep the instance, so those resources stay allocated until you release them.

**Always call `dispose()` when you're done with an instance.** That means any time you create one in a loop, a request handler, or a component that mounts and unmounts repeatedly, not only at the end of a script. Leaking GPU resources degrades performance and can exhaust context limits, since most browsers cap the number of live WebGL contexts.

```typescript
import { dog } from 'dogpack';
import type { ChannelImage } from 'dogpack';

async function bad(images: ChannelImage[]) {
  const results: ChannelImage[] = [];
  for (const image of images) {
    const xdog = new dog.XDoG();                // a new GPU-backed instance per image...
    results.push(await xdog.process(image));    // ...that is never disposed
  }
  return results;
}

async function good(images: ChannelImage[]) {
  const results: ChannelImage[] = [];
  const xdog = new dog.XDoG();                  // one instance, reused
  try {
    for (const image of images) {
      results.push(await xdog.process(image));
    }
  } finally {
    xdog.dispose();                             // released once
  }
  return results;
}
```

The one-shot helpers (`dog.xdog()`, `dog.fdog()`, `dog.adog()`, `dog.hdog()`) already dispose internally, so they are safe without extra cleanup. Each one allocates a fresh GPU context, though, so for repeated processing (video frames, batches, many images), build a single instance and dispose of it yourself.

Notes:

- `HDoG.dispose()` disposes its internal `FDoG` and both `ADoG` instances.
- `FDoG.dispose()` is currently a no-op: `process()` and `processDetailed()` create their flow and blur strategies fresh on each call and release them before returning, so an `FDoG` instance holds no GPU state between calls. Calling it is still safe, and future-proof.
- Don't call `process()` on a disposed instance. Construct a new one instead.
