import type { ChannelImage, ColorSpace, MultiChannelImage, RGBImage } from '../interfaces/base.js';
import { CHANNEL_COUNTS } from '../interfaces/base.js';

/**
 * Create a new grayscale image with given dimensions
 */
export function createChannelImage(width: number, height: number): ChannelImage {
  return {
    data: new Float32Array(width * height),
    width,
    height,
  };
}

/**
 * Clone a grayscale image
 */
export function cloneChannelImage(image: ChannelImage): ChannelImage {
  return {
    data: new Float32Array(image.data),
    width: image.width,
    height: image.height,
  };
}

/**
 * Get pixel value with bounds checking (clamps to edge)
 */
export function getPixel(image: ChannelImage, x: number, y: number): number {
  const clampedX = Math.max(0, Math.min(image.width - 1, Math.floor(x)));
  const clampedY = Math.max(0, Math.min(image.height - 1, Math.floor(y)));
  return image.data[clampedY * image.width + clampedX];
}

/**
 * Get pixel value with bilinear interpolation for sub-pixel sampling
 */
export function getPixelBilinear(image: ChannelImage, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  
  const fx = x - x0;
  const fy = y - y0;
  
  const v00 = getPixel(image, x0, y0);
  const v10 = getPixel(image, x1, y0);
  const v01 = getPixel(image, x0, y1);
  const v11 = getPixel(image, x1, y1);
  
  return (
    v00 * (1 - fx) * (1 - fy) +
    v10 * fx * (1 - fy) +
    v01 * (1 - fx) * fy +
    v11 * fx * fy
  );
}

/**
 * Set pixel value
 */
export function setPixel(image: ChannelImage, x: number, y: number, value: number): void {
  if (x >= 0 && x < image.width && y >= 0 && y < image.height) {
    image.data[y * image.width + x] = value;
  }
}

/**
 * Get pixel index for coordinates
 */
export function getIndex(width: number, x: number, y: number): number {
  return y * width + x;
}

/**
 * Create a zero-filled multi-channel image in the given color space
 */
export function createMultiChannelImage<S extends ColorSpace>(
  space: S,
  width: number,
  height: number,
  withAlpha = false
): MultiChannelImage<S> {
  const size = width * height;
  const channels: Float32Array[] = [];
  for (let c = 0; c < CHANNEL_COUNTS[space]; c++) channels.push(new Float32Array(size));
  return {
    space,
    width,
    height,
    channels,
    alpha: withAlpha ? new Float32Array(size) : undefined,
  };
}

/**
 * Deep-copy a multi-channel image
 */
export function cloneMultiChannelImage<S extends ColorSpace>(image: MultiChannelImage<S>): MultiChannelImage<S> {
  return {
    space: image.space,
    width: image.width,
    height: image.height,
    channels: image.channels.map(c => new Float32Array(c)),
    alpha: image.alpha ? new Float32Array(image.alpha) : undefined,
  };
}

/**
 * Zero-copy single-channel view: shares its buffer with `image.channels[c]`,
 * so writes through the view are visible in the source (and vice versa).
 */
export function channelView(image: MultiChannelImage, c: number): ChannelImage {
  const data = image.channels[c];
  if (!data) throw new RangeError(`Channel ${c} out of range for '${image.space}' image`);
  return { data, width: image.width, height: image.height };
}

/**
 * Zero-copy views of every channel (not including alpha)
 */
export function channelViews(image: MultiChannelImage): ChannelImage[] {
  return image.channels.map((_, c) => channelView(image, c));
}

/**
 * Assemble a multi-channel image from independent ChannelImages. Planes are
 * adopted, not copied. Validates channel count and dimensions.
 */
export function fromChannelImages<S extends ColorSpace>(
  space: S,
  channels: ChannelImage[],
  alpha?: Float32Array
): MultiChannelImage<S> {
  if (channels.length !== CHANNEL_COUNTS[space]) {
    throw new Error(`'${space}' needs ${CHANNEL_COUNTS[space]} channel(s), got ${channels.length}`);
  }
  const { width, height } = channels[0];
  for (const ch of channels) {
    if (ch.width !== width || ch.height !== height) {
      throw new Error('All channels must share the same dimensions');
    }
  }
  return { space, width, height, channels: channels.map(c => c.data), alpha };
}

/**
 * Convert RGB image to grayscale using luminance formula
 */
export function rgbToGrayscale(rgb: RGBImage): ChannelImage {
  const gray = createChannelImage(rgb.width, rgb.height);
  const pixelCount = rgb.width * rgb.height;
  const [rc, gc, bc] = rgb.channels;
  
  for (let i = 0; i < pixelCount; i++) {
    // Standard luminance formula
    gray.data[i] = 0.299 * rc[i] + 0.587 * gc[i] + 0.114 * bc[i];
  }
  
  return gray;
}

/**
 * Convert ImageData (from canvas) to grayscale image
 * Assumes values are in 0-255 range, normalizes to 0-1
 */
export function imageDataToLuminance(imageData: ImageData): ChannelImage {
  const gray = createChannelImage(imageData.width, imageData.height);
  const pixelCount = imageData.width * imageData.height;
  
  for (let i = 0; i < pixelCount; i++) {
    const r = imageData.data[i * 4] / 255;
    const g = imageData.data[i * 4 + 1] / 255;
    const b = imageData.data[i * 4 + 2] / 255;
    gray.data[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  
  return gray;
}

/**
 * Convert grayscale image to ImageData (for canvas display)
 * Assumes input is in 0-1 range
 *
 * @param alpha Optional per-pixel alpha (0-255), one entry per pixel in
 * the same row-major order as `gray.data`. Omit to get a fully opaque
 * image (alpha = 255 everywhere), which matches this function's original
 * behavior for callers that don't care about transparency.
 */
export function luminanceToImageData(gray: ChannelImage, alpha?: Uint8ClampedArray): ImageData {
  const imageData = new ImageData(gray.width, gray.height);
  const pixelCount = gray.width * gray.height;
  
  for (let i = 0; i < pixelCount; i++) {
    const value = Math.max(0, Math.min(255, Math.round(gray.data[i] * 255)));
    imageData.data[i * 4] = value;
    imageData.data[i * 4 + 1] = value;
    imageData.data[i * 4 + 2] = value;
    imageData.data[i * 4 + 3] = alpha ? alpha[i] : 255;
  }
  
  return imageData;
}