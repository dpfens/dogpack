# DoGPack

[![npm](https://img.shields.io/npm/v/dogpack.svg)](https://www.npmjs.com/package/dogpack)
[![license](https://img.shields.io/npm/l/dogpack.svg)](https://github.com/dpfens/dogpack/blob/main/LICENSE)

Turn photos into hand-drawn-style line drawings and screentone shading, right in the browser. GPU-accelerated with automatic fallback, fully typed, and tunable from soft pencil to stark woodcut with a handful of parameters.

| Original | HDoG (lines + screentone) |
|----------|-----|
| ![Original](https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/dog/original.png) | ![HDoG](https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/dog/line-drawing-hdog.png) |

- **Four styles:** XDoG (fast lines), FDoG (smooth, coherent lines), ADoG (screentone shading) and HDoG (lines and shading together).
- **Presets** for pencil, pastel, charcoal, woodcut and clean line art.
- **Fast:** runs on WebGPU or WebGL2 when available and falls back to CPU automatically.
- **Extras:** noise-reducing preprocessing, color-preserving line art, multi-scale blending, hatching and more.

## Installation

```bash
npm install dogpack
```

DoGPack is built for browsers: it works on canvas `ImageData` and uses WebGPU or WebGL2 when your device supports them, falling back to CPU otherwise. It ships as both ES modules and CommonJS, with type definitions included.

### Importing

The main entry point exposes everything as namespaces (`dog`, `utilities`, `preprocess`, `filters`, `blur`, `threshold`, `extensions`). The package is tree-shakeable, and each namespace is also available as its own subpath if you prefer direct imports:

```typescript
// namespaces from the main entry point (used throughout these docs)
import { dog, utilities } from 'dogpack';

// or import from a subpath
import { XDoG } from 'dogpack/dog';
import { imageDataToLuminance, luminanceToImageData } from 'dogpack/utils';
```

Subpaths: `dogpack/dog`, `dogpack/blur`, `dogpack/etf`, `dogpack/extensions`, `dogpack/filters`, `dogpack/preprocess`, `dogpack/threshold` and `dogpack/utils`.

## Quick Start

```typescript
import { dog, utilities } from 'dogpack';

const canvas = document.querySelector('canvas')!;
const ctx = canvas.getContext('2d')!;
// ...draw your image onto the canvas first, e.g. ctx.drawImage(img, 0, 0)
const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

const xdog = new dog.XDoG();
try {
  const gray = utilities.imageDataToLuminance(imageData); // 0–1 grayscale
  const lines = await xdog.process(gray);
  ctx.putImageData(utilities.luminanceToImageData(lines), 0, 0);
} finally {
  xdog.dispose(); // always release GPU resources
}
```

Processors work on a `ChannelImage`, a plain `{ data: Float32Array, width, height }` with values from 0 (black) to 1 (white). `utilities.imageDataToLuminance()` and `utilities.luminanceToImageData()` convert to and from canvas `ImageData`.

If you only have canvas data and don't need the intermediate image, `processGrayscaleImageData(imageData)` does the round trip for you and returns an `ImageData`.

## Which algorithm should I use?

| | Output | Cost | Use it when |
|---|---|---|---|
| **XDoG** | Lines | Lowest | You want a fast result, live previews, or a stylized look from soft pencil to hard woodcut. |
| **FDoG** | Lines | Higher | Lines look noisy or broken. FDoG follows the direction of edges for smoother, more connected, hand-inked strokes. |
| **ADoG** | Screentone dots | Low | You want manga- or comic-style shading: darker areas get denser dots, lighter areas stay clean. |
| **HDoG** | Lines + screentone | Highest | You want inked lines and shading together. It runs FDoG plus two ADoG passes. |

A good path: start with XDoG, switch to FDoG if the lines look rough, and add ADoG or HDoG when you want tone.

## Gallery

Left to right: original, XDoG, FDoG, ADoG, HDoG, and a multi-scale blend of XDoG and FDoG.

| Subject   | Original | XDoG | FDoG | ADoG | HDoG | XDoG + FDoG Multi-Scale |
|-----------|----------|------|------|------|------|-------------------------|
| Chelsea | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/chelsea/original.png" alt="Chelsea Original" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/chelsea/line-drawing-xdog.png" alt="Chelsea XDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/chelsea/line-drawing-fdog.png" alt="Chelsea FDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/chelsea/line-drawing-adog.png" alt="Chelsea ADoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/chelsea/line-drawing-hdog.png" alt="Chelsea HDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/chelsea/xdog-multiScale.png" alt="Chelsea XDoG Multi-Scale" width="140"> |
| House | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/house/original.png" alt="House Original" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/house/line-drawing-xdog.png" alt="House XDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/house/line-drawing-fdog.png" alt="House FDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/house/line-drawing-adog.png" alt="House ADoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/house/line-drawing-hdog.png" alt="House HDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/house/xdog-multiScale.png" alt="House XDoG Multi-Scale" width="140"> |
| Landscape | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/landscape/original.png" alt="Landscape Original" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/landscape/line-drawing-xdog.png" alt="Landscape XDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/landscape/line-drawing-fdog.png" alt="Landscape FDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/landscape/line-drawing-adog.png" alt="Landscape ADoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/landscape/line-drawing-hdog.png" alt="Landscape HDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/landscape/xdog-multiScale.png" alt="Landscape XDoG Multi-Scale" width="140"> |
| Mandrill | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/mandrill/original.png" alt="Mandrill Original" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/mandrill/line-drawing-xdog.png" alt="Mandrill XDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/mandrill/line-drawing-fdog.png" alt="Mandrill FDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/mandrill/line-drawing-adog.png" alt="Mandrill ADoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/mandrill/line-drawing-hdog.png" alt="Mandrill HDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/mandrill/xdog-multiScale.png" alt="Mandrill XDoG Multi-Scale" width="140"> |
| Peppers | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/peppers/original.png" alt="Peppers Original" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/peppers/line-drawing-xdog.png" alt="Peppers XDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/peppers/line-drawing-fdog.png" alt="Peppers FDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/peppers/line-drawing-adog.png" alt="Peppers ADoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/peppers/line-drawing-hdog.png" alt="Peppers HDoG" width="140"> | <img src="https://raw.githubusercontent.com/dpfens/dogpack/refs/heads/main/images/peppers/xdog-multiScale.png" alt="Peppers XDoG Multi-Scale" width="140"> |

## Style Presets

Every processor has presets, so you can get a good-looking result before touching any parameter. Pass overrides as a second argument to tweak one.

```typescript
import { dog } from 'dogpack';

const pencil  = dog.XDoG.withPreset('pencilShading');
const woodcut = dog.XDoG.withPreset('woodcut', { p: 100 }); // preset + one override
const inked   = dog.FDoG.withPreset('standard');
const tone    = new dog.ADoG(dog.ADOG_STYLE_PRESETS.standard);
const both    = new dog.HDoG(dog.HDOG_STYLE_PRESETS.default);
```

You can also pass your own settings to `withPreset`, or keep them in a plain object and reuse them: `dog.XDoG.withPreset({ sigma: 1.1, p: 45, phi: 60, epsilon: 0.7 })`.

**XDoG presets**

| Preset | Look | Key settings |
|--------|------|--------------|
| `pencilShading` | Fine, soft graphite texture | sigma=0.4, p=20, phi=0.01 |
| `pastel` | Soft, medium-width strokes on a light page | sigma=2.0, p=40, phi=0.01 |
| `charcoal` | Broad, bold strokes with little fine detail | sigma=7.0, p=70, phi=0.01 |
| `threshold` | Clean black-and-white line art (comics, technical drawing) | sigma=1.4, p=20, phi=100 |
| `woodcut` | Harsh, high-contrast carved look | sigma=0.8, p=120, phi=100 |

**FDoG presets**

| Preset | Look | Key settings |
|--------|------|--------------|
| `standard` | Smooth, connected lines. A good default for portraits and figures. | sigmaC=2.28, sigmaM=4.4, sigmaA=1.0 |
| `pastel` | Soft, brushy texture running along edges | sigmaC=0.1, sigmaM=20, sigmaA=7.2 |
| `woodcut` | Dramatic, carved flow effect | sigmaC=5.84, sigmaM=3.2, sigmaA=0.75 |

## Tuning Guide

Start from a preset, then change one thing at a time.

| I want… | Try |
|---|---|
| Thicker, bolder strokes that ignore fine detail | Raise `sigma` |
| More fine detail (at the cost of more noise) | Lower `sigma` |
| Stronger, darker lines | Raise `p` |
| Soft gradients like pencil or pastel | Lower `phi` (≈ 0.01) |
| Hard black-and-white edges | Raise `phi` (≈ 100 or more) |
| A whiter page with fewer faint marks | Lower `epsilon` |
| More ink and darker midtones | Raise `epsilon` |
| Smoother, longer lines (FDoG) | Raise `sigmaM` |
| Less wobble in line direction (FDoG) | Raise `sigmaC` |
| Smoother, less jagged edges (FDoG) | Raise `sigmaA` |
| Less noise from a textured photo | [Preprocess](#cleaning-up-noisy-photos) with a bilateral filter, or switch to FDoG |

### Core parameters

All processors share these. You can set them in the constructor or override them per call, which leaves the instance unchanged:

```typescript
const xdog = new dog.XDoG({ sigma: 1.4, p: 20, epsilon: 0.78, phi: 100 });
const soft = await xdog.process(gray, { phi: 5 });
```

| Parameter | What it controls |
|-----------|------------------|
| `sigma` | Edge scale. Small values capture fine detail, large values give broad strokes. Presets use 0.4 to 7. |
| `k` | Ratio between the two blur sizes. The default of 1.6 works well, so leave it alone unless you have a reason. |
| `p` | Edge strength. About 20 suits most styles, 100 or more gives an extreme woodcut look. |
| `epsilon` | Brightness cutoff. Areas brighter than this stay white. |
| `phi` | How sharp the black/white transition is. Low is soft, high is a hard cutoff. |

For slider UIs, every processor exports its limits and defaults: `dog.DOG_PARAM_RANGES`, `dog.FDOG_PARAM_RANGES`, `dog.ADOG_PARAM_RANGES` and `dog.HDOG_PARAM_RANGES`. Each entry has `hardMin`, `hardMax`, `recommendedMin`, `recommendedMax`, `default` and `step`.

## FDoG: Smooth, Coherent Lines

```typescript
const fdog = new dog.FDoG({
  sigma: 1.4,   // line width
  sigmaC: 2.5,  // how smooth the line direction is
  sigmaM: 4.0,  // how long and connected lines are
  sigmaA: 1.0,  // anti-aliasing
  p: 20,
  phi: 10,
});

try {
  const lines = await fdog.process(gray);
} finally {
  fdog.dispose();
}
```

## ADoG: Screentone Shading

```typescript
const adog = new dog.ADoG();
try {
  const tone = await adog.process(gray);
} finally {
  adog.dispose();
}
```

Extra controls: `s` sets how quickly density ramps up in dark tones, `noiseScaleC` adds irregularity to the dots (0 turns it off), and `tau` (keep it between 0.97 and 1.0) sets the minimum contrast.

If the output comes out solid black, `epsilon` is too high for your `tau`. Let the library suggest a value, or get a slider range for your image:

```typescript
const epsilon = await dog.ADoG.estimateEpsilon(gray);
const range   = await dog.ADoG.getEpsilonRange(gray); // { recommendedMin, recommendedMax, default, ... }
```

## HDoG: Lines + Shading

```typescript
const hdog = new dog.HDoG({
  fdog: { sigmaM: 4.0 },        // line settings (same as FDoG)
  adog: { s: 2.0 },             // shading settings (same as ADoG)
  adogSecondaryScaleFactor: 4,  // extra tone in the darkest areas
});

try {
  const result = await hdog.process(gray);
} finally {
  hdog.dispose();
}
```

`HDoG.process()` takes no per-call overrides. Set everything in the constructor. For each pass separately (lines, primary tone, secondary tone), use `hdog.processDetailed(gray)`.

## Cleaning Up Noisy Photos

Grass, fabric and foliage produce busy, noisy lines. Smoothing the image first while keeping strong edges fixes most of it:

```typescript
import { dog, preprocess } from 'dogpack';

const bilateral = await preprocess.BilateralFilter.create({ sigmaSpatial: 3, sigmaRange: 0.1 });
const smoothed = await bilateral.process(gray);
bilateral.dispose();

// or use a ready-made pipeline: light, standard, heavy, artistic or nature
const cleaned = await preprocess.PreprocessingPresets.nature(gray);
```

Other preprocessors include median, Kuwahara (painterly), Gaussian blur, contrast stretch and quantization. Chain them with `preprocess.PreprocessingPipeline`.

## Keeping Color

Draw colored edges over the original photo instead of black-and-white lines:

```typescript
import { dog, utilities, extensions } from 'dogpack';

const { colorRetention } = extensions;

const xdog = new dog.XDoG();
const lines = await xdog.process(utilities.imageDataToLuminance(imageData));
xdog.dispose();

const strategy = colorRetention.ColorRetentionStrategy.withBlend(
  colorRetention.BlendFunctions.coloredEdges(),
);
const colored = await strategy.apply({
  stylized: lines,
  originalColor: utilities.color.imageDataToRGB(imageData),
});
ctx.putImageData(utilities.color.rgbToImageData(colored), 0, 0);
```

## Combining Scales

Blend several processors for fine detail and bold structure at once. This is how the multi-scale gallery column is made:

```typescript
import { dog, extensions } from 'dogpack';

const { MultiScaleStrategy, BlendFunctions } = extensions.multiScale;

const fine   = new dog.XDoG({ sigma: 0.8 });
const coarse = new dog.FDoG({ sigma: 2.0 });

const multi = new MultiScaleStrategy({
  layers: [
    { processor: fine, weight: 1 },
    { processor: coarse, weight: 1 },
  ],
  blend: BlendFunctions.min, // keep every edge from either scale
});

const result = await multi.apply(gray);
fine.dispose();
coarse.dispose();
```

Other blend modes include `average`, `max`, `multiply` and `priority`, or pass your own function.

## Releasing GPU Resources

Processors hold GPU resources that JavaScript does not garbage collect. Call `.dispose()` when you're done with an `XDoG`, `FDoG`, `ADoG` or `HDoG`, ideally in a `finally` block as in the examples above. The one-shot helpers `dog.xdog()`, `dog.fdog()`, `dog.adog()` and `dog.hdog()` are convenient for single images:

```typescript
const result = await dog.xdog(gray, { sigma: 1.4, p: 20 });
```

If you process many images or update sliders live, create one processor and reuse it. See [ADVANCED.md](https://github.com/dpfens/dogpack/blob/main/ADVANCED.md#performance-considerations) for caching and reuse strategies.

## Troubleshooting

- **Output is almost all white:** raise `epsilon` or `p`.
- **Output is almost all black:** lower `epsilon`. For ADoG, see [the epsilon tip above](#adog-screentone-shading).
- **`getImageData` throws a security error:** the image is from another origin. Set `img.crossOrigin = 'anonymous'` before loading it, and make sure the server sends CORS headers.
- **Slow on large images:** downscale before processing. FDoG and HDoG cost more than XDoG and ADoG. You can check what the device supports with `await utilities.isWebGPUSupported()` and `utilities.isWebGLComputeSupported()`. DoGPack falls back to CPU automatically when neither is available.
- **Lines are noisy:** preprocess the image, or switch from XDoG to FDoG.

## More

- [ADVANCED.md](https://github.com/dpfens/dogpack/blob/main/ADVANCED.md): threshold strategies, spatially varying parameters, FDoG controls, color-aware stylization, preprocessing pipelines, ADoG and HDoG in depth, extending the library, and performance.

## References

- Winnemöller, H., Kyprianidis, J. E., & Olsen, S. C. (2012). "XDoG: An eXtended difference-of-Gaussians compendium including advanced image stylization." *Computers & Graphics*, 36(6), 720–753.
- Kang, H., Lee, S., & Chui, C. K. (2007). "Coherent line drawing." *Proceedings of NPAR '07*, 43–50.
- Kang, H., & Stamoulis, I. (2021). "Gaussian Image Binarization." *International Journal of Image and Graphics*, 21(4), 2150047.
- Kyprianidis, J. E., & Döllner, J. (2008). "Image abstraction by structure adaptive filtering." *Proc. EG UK Theory and Practice of Computer Graphics*, 51–58.
- Marr, D., & Hildreth, E. C. (1980). "Theory of edge detection." *Proc. Royal Society of London B*, 207, 187–217.

## License

Apache 2.0
