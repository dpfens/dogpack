/**
 * Color space conversion utilities
 *
 * Converts MultiChannelImages between color spaces (gray, rgb, linear-rgb,
 * lab, hsv, hsl) and prepares them as independent ChannelImages for
 * multi-channel Edge Tangent Flow. Kept separate from the ETF/structure-tensor
 * math so that the ETF backends stay color-agnostic: they only ever see
 * ChannelImage[].
 *
 * Images are stored in each space's native units (see ColorSpace in
 * interfaces/base.ts). Normalizing for gradient computation is a separate,
 * explicit step: see toFlowChannels().
 */

import type {
  ChannelImage,
  ColorSpace,
  LabImage,
  MultiChannelImage,
  RGBImage,
} from '../interfaces/base.js';
import { channelViews, createChannelImage, createMultiChannelImage } from './image.js';

type Triple = [number, number, number];

// =============================================================================
// Whole-image conversion
// =============================================================================

/**
 * Convert an image to another color space. Returns the input unchanged when it
 * is already in the target space; otherwise returns a new image (alpha plane,
 * if any, is shared by reference since conversions never modify it).
 *
 * Conversions route through sRGB. Out-of-gamut results (e.g. Lab -> RGB) are
 * clamped to [0, 1]. Converting to 'gray' is lossy and uses Rec. 601 luma on
 * the gamma-encoded values, matching rgbToGrayscale().
 */
export function convertColorSpace<T extends ColorSpace>(
  image: MultiChannelImage,
  target: T
): MultiChannelImage<T> {
  if (image.space === target) return image as MultiChannelImage<T>;

  const toRGB = TO_RGB[image.space];
  const fromRGB = FROM_RGB[target];
  const { width, height } = image;
  const size = width * height;

  const out = createMultiChannelImage(target, width, height);
  out.alpha = image.alpha;

  const [s0, s1, s2] = image.channels;
  const [d0, d1, d2] = out.channels;

  for (let i = 0; i < size; i++) {
    const [r, g, b] = toRGB(s0[i], s1 ? s1[i] : 0, s2 ? s2[i] : 0);
    const o = fromRGB(r, g, b);
    d0[i] = o[0];
    if (d1) d1[i] = o[1];
    if (d2) d2[i] = o[2];
  }

  return out;
}

// =============================================================================
// Flow (ETF) preparation
// =============================================================================

/**
 * Which color space to decompose an image into before computing a
 * multi-channel Edge Tangent Flow. Only spaces whose channels are all linear
 * scalars qualify: HSV/HSL hue is circular, so plain per-channel gradients
 * would be wrong at the wrap-around.
 */
export type FlowColorSpace = 'rgb' | 'lab';

/**
 * Prepare an image for multi-channel ETF: convert to `space` if needed, then
 * return three ChannelImages each in roughly [0, 1].
 *
 * - 'rgb': zero-copy views of the sRGB planes.
 * - 'lab': new planes. L is divided by 100; a and b are mapped via
 *   (v + 128) / 255. This keeps chroma from dominating or being drowned out
 *   by L purely because of differing native scales.
 */
export function toFlowChannels(
  image: MultiChannelImage,
  space: FlowColorSpace
): [ChannelImage, ChannelImage, ChannelImage] {
  if (space === 'rgb') {
    const [r, g, b] = channelViews(convertColorSpace(image, 'rgb'));
    return [r, g, b];
  }
  return normalizeLab(convertColorSpace(image, 'lab'));
}

/**
 * Three zero-copy ChannelImage views of an RGB image's planes, in [0, 1].
 * Writes through a view affect the source image.
 */
export function splitRGBChannels(rgb: RGBImage): [ChannelImage, ChannelImage, ChannelImage] {
  return toFlowChannels(rgb, 'rgb');
}

/**
 * CIE Lab's L, a, b as independent ChannelImages normalized to [0, 1]
 * (see toFlowChannels). Input RGB is assumed to be sRGB in [0, 1].
 */
export function rgbToLabChannels(rgb: RGBImage): [ChannelImage, ChannelImage, ChannelImage] {
  return toFlowChannels(rgb, 'lab');
}

function normalizeLab(lab: LabImage): [ChannelImage, ChannelImage, ChannelImage] {
  const { width, height, channels } = lab;
  const size = width * height;

  const l = createChannelImage(width, height);
  const a = createChannelImage(width, height);
  const b = createChannelImage(width, height);

  for (let i = 0; i < size; i++) {
    l.data[i] = channels[0][i] / 100;
    a.data[i] = (channels[1][i] + 128) / 255;
    b.data[i] = (channels[2][i] + 128) / 255;
  }

  return [l, a, b];
}

// =============================================================================
// Per-pixel converters (all through sRGB)
// =============================================================================

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

const TO_RGB: Record<ColorSpace, (a: number, b: number, c: number) => Triple> = {
  gray: v => [v, v, v],
  rgb: (r, g, b) => [r, g, b],
  'linear-rgb': (r, g, b) => [linearToSrgbChannel(r), linearToSrgbChannel(g), linearToSrgbChannel(b)],
  lab: labToSrgb,
  hsv: hsvToRgb,
  hsl: hslToRgb,
};

const FROM_RGB: Record<ColorSpace, (r: number, g: number, b: number) => Triple> = {
  gray: (r, g, b) => [0.299 * r + 0.587 * g + 0.114 * b, 0, 0],
  rgb: (r, g, b) => [r, g, b],
  'linear-rgb': (r, g, b) => [srgbChannelToLinear(r), srgbChannelToLinear(g), srgbChannelToLinear(b)],
  lab: srgbToLab,
  hsv: rgbToHsv,
  hsl: rgbToHsl,
};

// ---- sRGB <-> CIE Lab (D65, 2-degree observer) ------------------------------

const REF_X = 0.95047;
const REF_Y = 1.0;
const REF_Z = 1.08883;
const DELTA = 6 / 29;

/**
 * Convert a single sRGB pixel (each component in [0, 1]) to CIE Lab.
 * L is in [0, 100]; a and b are roughly in [-128, 127] but are not clamped.
 */
export function srgbToLab(r: number, g: number, b: number): Triple {
  const lr = srgbChannelToLinear(r);
  const lg = srgbChannelToLinear(g);
  const lb = srgbChannelToLinear(b);

  const x = lr * 0.4124564 + lg * 0.3575761 + lb * 0.1804375;
  const y = lr * 0.2126729 + lg * 0.7151522 + lb * 0.0721750;
  const z = lr * 0.0193339 + lg * 0.1191920 + lb * 0.9503041;

  const fx = labF(x / REF_X);
  const fy = labF(y / REF_Y);
  const fz = labF(z / REF_Z);

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/**
 * Convert a single CIE Lab pixel (D65) to sRGB, clamped to [0, 1].
 */
export function labToSrgb(l: number, a: number, b: number): Triple {
  const fy = (l + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;

  const x = REF_X * labFInv(fx);
  const y = REF_Y * labFInv(fy);
  const z = REF_Z * labFInv(fz);

  const lr = x * 3.2404542 + y * -1.5371385 + z * -0.4985314;
  const lg = x * -0.9692660 + y * 1.8760108 + z * 0.0415560;
  const lb = x * 0.0556434 + y * -0.2040259 + z * 1.0572252;

  return [
    clamp01(linearToSrgbChannel(lr)),
    clamp01(linearToSrgbChannel(lg)),
    clamp01(linearToSrgbChannel(lb)),
  ];
}

function srgbChannelToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgbChannel(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function labF(t: number): number {
  return t > DELTA ** 3 ? Math.cbrt(t) : t / (3 * DELTA * DELTA) + 4 / 29;
}

function labFInv(t: number): number {
  return t > DELTA ? t * t * t : 3 * DELTA * DELTA * (t - 4 / 29);
}

// ---- sRGB <-> HSL / HSV (h as fraction of a turn, in [0, 1)) ----------------

export function rgbToHsl(r: number, g: number, b: number): Triple {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;

  if (max === min) return [0, 0, l];

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

  let h: number;
  switch (max) {
    case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
    case g: h = ((b - r) / d + 2) / 6; break;
    default: h = ((r - g) / d + 4) / 6; break;
  }

  return [h, s, l];
}

export function hslToRgb(h: number, s: number, l: number): Triple {
  if (s === 0) return [l, l, l];

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;

  const hue2rgb = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };

  return [hue2rgb(h + 1 / 3), hue2rgb(h), hue2rgb(h - 1 / 3)];
}

export function rgbToHsv(r: number, g: number, b: number): Triple {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const v = max;
  const d = max - min;
  const s = max === 0 ? 0 : d / max;

  if (max === min) return [0, s, v];

  let h: number;
  switch (max) {
    case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
    case g: h = ((b - r) / d + 2) / 6; break;
    default: h = ((r - g) / d + 4) / 6; break;
  }

  return [h, s, v];
}

export function hsvToRgb(h: number, s: number, v: number): Triple {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);

  switch (i % 6) {
    case 0: return [v, t, p];
    case 1: return [q, v, p];
    case 2: return [p, v, t];
    case 3: return [p, q, v];
    case 4: return [t, p, v];
    default: return [v, p, q];
  }
}


/**
 * Canvas ImageData (0-255, RGBA) -> planar sRGB image in [0, 1].
 * Alpha is dropped unless `keepAlpha` is set.
 */
export function imageDataToRGB(imageData: ImageData, keepAlpha = false): RGBImage {
  const { width, height, data } = imageData;
  const size = width * height;
  
  const r = new Float32Array(size);
  const g = new Float32Array(size);
  const b = new Float32Array(size);
  const alpha = keepAlpha ? new Float32Array(size) : undefined;
  
  for (let i = 0; i < size; i++) {
    r[i] = data[i * 4] / 255;
    g[i] = data[i * 4 + 1] / 255;
    b[i] = data[i * 4 + 2] / 255;
    if (alpha) alpha[i] = data[i * 4 + 3] / 255;
  }
  
  return { space: 'rgb', width, height, channels: [r, g, b], alpha };
}

function clamp(value: number, min: number = 0, max: number = 1): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Planar sRGB image -> canvas ImageData. Uses the image's alpha plane when
 * present, otherwise fully opaque.
 */
export function rgbToImageData(rgb: RGBImage): ImageData {
  const { width, height, alpha } = rgb;
  const [r, g, b] = rgb.channels;
  const imageData = new ImageData(width, height);
  const size = width * height;
  
  for (let i = 0; i < size; i++) {
    imageData.data[i * 4] = Math.round(clamp(r[i]) * 255);
    imageData.data[i * 4 + 1] = Math.round(clamp(g[i]) * 255);
    imageData.data[i * 4 + 2] = Math.round(clamp(b[i]) * 255);
    imageData.data[i * 4 + 3] = alpha ? Math.round(clamp(alpha[i]) * 255) : 255;
  }
  
  return imageData;
}