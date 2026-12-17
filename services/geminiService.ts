/**
 * Gemini API Service
 * All calls go through the API gateway (Cloudflare Worker) — no API keys in the client.
 * Public API is unchanged from the SDK-based version.
 */

import { geminiRequest, geminiStreamRequest, openAIImageRequest } from './apiGateway';
import { type ImageGenerationModel } from '../types';
import { adaptPromptForImageGenerationModel } from '../engine/promptEngine';

// ============================================================================
// Types & Interfaces
// ============================================================================

/** Nano Banana 3. Served on v1beta generateContent with a plain-string imageConfig. */
export const NANO_BANANA_3_MODEL = 'gemini-nano-banana-3';
export const DEFAULT_MODEL = NANO_BANANA_3_MODEL;
export const IMAGE_MODEL = NANO_BANANA_3_MODEL;
export const TEXT_MODEL = 'gemini-3.8-flash';
export const AUTO_SELECTION_MODEL = 'gemini-3.5-flash';
export const PROMPT_OPTIMIZER_MODEL = 'gemini-3.5-flash';
export const OPENAI_IMAGE_MODEL = 'gpt-image-2.5-sunburst';
// Includes the pre-2.5 spelling so prompts adapted before the model swap are
// still recognised as already-adapted and are not adapted a second time.
const ADAPTED_IMAGE_PROMPT_PATTERN = /^\s*Model:\s*(?:Nano Banana 3|Nano Banana 2|Nano Banana Pro|regular Nano Banana|ChatGPT Images? (?:Generation )?2(?:\.5)?)\b/i;

/**
 * Nano Banana 3 ids do not contain "image", so every model test goes through
 * these predicates instead of a substring check.
 */
export const isNanoBanana3Model = (model: string): boolean =>
  /^gemini-nano-banana-3\b/i.test(model);

export const isGeminiImageModel = (model: string): boolean => {
  const modelId = model.toLowerCase();
  return modelId.includes('image') || modelId.includes('nano-banana');
};
const PROMPT_OPTIMIZER_MIN_PROMPT_CHARS_WITHOUT_IMAGES = 420;
const PROMPT_OPTIMIZER_MAX_INPUT_CHARS = 14000;
const PROMPT_OPTIMIZER_MAX_OUTPUT_TOKENS = 900;
// Nano Banana 3 hard-mask limits: base between 512x512 and the 2K budget,
// aspect ratio up to 8:1, mask pixels above 127 are editable.
const NANO_BANANA_3_MASK_MIN_PIXELS = 512 * 512;
const NANO_BANANA_3_MASK_MAX_PIXELS = 2048 * 2048;
const NANO_BANANA_3_MASK_MAX_ASPECT = 8;
const NANO_BANANA_3_MASK_THRESHOLD = 16;
const NANO_BANANA_3_HARD_MASK_NOTE = 'Hard mask: the second image is a binary edit mask aligned to the first. Change only pixels under white mask areas; black mask areas must stay identical to the base image. Never render the mask itself.';
const NANO_BANANA_3_GUIDED_MASK_NOTE = 'Hard mask: the second image is a binary mask aligned to the first. White marks where edits may occur; change only the named target within it and keep everything else in the white area as it is. Black areas must stay identical to the base image. Never render the mask itself.';
/** Upscale accepts at most 14 input images per request. */
export const NANO_BANANA_3_UPSCALE_MAX_IMAGES = 14;
const OPENAI_IMAGE_SIZE_MULTIPLE = 16;
const OPENAI_IMAGE_MAX_EDGE = 3840;
const OPENAI_IMAGE_MIN_PIXELS = 655_360;
const OPENAI_IMAGE_MAX_PIXELS = 8_294_400;

export type ImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'image/svg+xml';

export interface GeminiConfig {
  model?: string;
}

export interface ImageData {
  base64: string;
  mimeType: ImageMimeType;
  width?: number;
  height?: number;
  /**
   * Nano Banana 3 hard-mask editing role. Sent as Part.imageMetadata so the
   * model treats the image as the edit base or the binary edit mask (white =
   * editable) rather than as one more reference.
   */
  referenceType?: 'base-image' | 'mask';
}

export interface AttachmentData {
  base64: string;
  mimeType: string;
  name?: string;
}

export interface GeminiRequest {
  prompt: string;
  images?: ImageData[];
  attachments?: AttachmentData[];
  generationConfig?: GenerationConfig;
  model?: string;
  imageGenerationModel?: ImageGenerationModel;
}

interface InternalGeminiRequest extends GeminiRequest {
  maskImage?: ImageData;
  promptOptimized?: boolean;
  skipPromptOptimization?: boolean;
}

type ImagePromptKind = 'generation' | 'batch' | 'edit' | 'grid';
export type ImageGenerationProgressPhase = 'ai-middle-layer' | 'generation' | 'image-transfer' | 'complete';

export interface ImageGenerationProgress {
  phase: ImageGenerationProgressPhase;
  progress: number;
  message?: string;
}

export type ImageGenerationProgressCallback = (progress: ImageGenerationProgress) => void;

interface PromptOptimizationContext {
  promptKind: ImagePromptKind;
  imageGenerationModel?: ImageGenerationModel;
  hasMaskImage?: boolean;
  hasReferenceImages?: boolean;
  originalUserPrompt?: string;
}

export type ImageAspectRatio =
  | '1:1' | '2:3' | '3:2' | '3:4' | '4:3' | '4:5' | '5:4' | '9:16' | '16:9' | '21:9'
  // Extreme panoramas and strips, Nano Banana 3 only.
  | '1:4' | '4:1' | '1:8' | '8:1';

/** Ratios only Nano Banana 3 can produce; other models must never receive them. */
export const NANO_BANANA_3_ONLY_ASPECT_RATIOS: readonly ImageAspectRatio[] = ['1:4', '4:1', '1:8', '8:1'];

export type ImageBackground = 'auto' | 'transparent' | 'opaque';

/**
 * Server-side image tasks. `upscale` re-samples the input images to imageSize
 * without changing their content (image-only input, no prompt, no ratio).
 * `svg-layering` returns a layered SVG plus a PNG preview.
 */
export type ImageTask = 'upscale' | 'svg-layering';

export interface ImageConfig {
  aspectRatio?: ImageAspectRatio;
  /** 8K is Nano Banana 3 only. */
  imageSize?: '1K' | '2K' | '4K' | '8K';
  /** Nano Banana 3 only. `transparent` returns an RGBA PNG. */
  background?: ImageBackground;
  /** Nano Banana 3 only. */
  task?: ImageTask;
}

const GEMINI_IMAGE_RESPONSE_ASPECT_RATIO_MAP: Record<ImageAspectRatio, string> = {
  '1:1': 'ASPECT_RATIO_ONE_BY_ONE',
  '2:3': 'ASPECT_RATIO_TWO_BY_THREE',
  '3:2': 'ASPECT_RATIO_THREE_BY_TWO',
  '3:4': 'ASPECT_RATIO_THREE_BY_FOUR',
  '4:3': 'ASPECT_RATIO_FOUR_BY_THREE',
  '4:5': 'ASPECT_RATIO_FOUR_BY_FIVE',
  '5:4': 'ASPECT_RATIO_FIVE_BY_FOUR',
  '9:16': 'ASPECT_RATIO_NINE_BY_SIXTEEN',
  '16:9': 'ASPECT_RATIO_SIXTEEN_BY_NINE',
  '21:9': 'ASPECT_RATIO_TWENTY_ONE_BY_NINE',
  '1:4': 'ASPECT_RATIO_ONE_BY_FOUR',
  '4:1': 'ASPECT_RATIO_FOUR_BY_ONE',
  '1:8': 'ASPECT_RATIO_ONE_BY_EIGHT',
  '8:1': 'ASPECT_RATIO_EIGHT_BY_ONE',
};

const GEMINI_IMAGE_RESPONSE_SIZE_MAP: Record<NonNullable<ImageConfig['imageSize']>, string> = {
  '1K': 'IMAGE_SIZE_ONE_K',
  '2K': 'IMAGE_SIZE_TWO_K',
  '4K': 'IMAGE_SIZE_FOUR_K',
  '8K': 'IMAGE_SIZE_EIGHT_K',
};

const GEMINI_THINKING_LEVEL_MAP: Record<string, 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH'> = {
  minimal: 'MINIMAL',
  low: 'LOW',
  medium: 'MEDIUM',
  high: 'HIGH',
  MINIMAL: 'MINIMAL',
  LOW: 'LOW',
  MEDIUM: 'MEDIUM',
  HIGH: 'HIGH',
};

export interface GenerationConfig {
  temperature?: number;
  topP?: number;
  topK?: number;
  maxOutputTokens?: number;
  responseMimeType?: string;
  abortSignal?: AbortSignal;
  responseModalities?: Array<'TEXT' | 'IMAGE'>;
  imageConfig?: ImageConfig;
  responseFormat?: {
    image?: ImageConfig;
  };
  thinkingConfig?: {
    thinkingBudget?: number;
    thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high' | 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';
  };
  openAI?: {
    background?: 'transparent' | 'opaque' | 'auto';
    size?: string;
    /** Overrides the quality otherwise derived from the requested resolution. */
    quality?: 'low' | 'medium' | 'high' | 'xhigh';
  };
  onProgress?: ImageGenerationProgressCallback;
  /** Nano Banana 3 only: ground the image in Google Search results. */
  googleSearch?: boolean;
}

export interface GeminiResponse {
  text: string | null;
  images: GeneratedImage[];
  finishReason?: string;
  optimizedPrompt?: string;
  /**
   * Set by a masked Nano Banana 3 edit: true when the native hard mask was
   * honoured, false when the request fell back to prompt-guided selection.
   */
  hardMaskApplied?: boolean;
  /** Web pages Google Search grounding drew on. */
  sources?: Array<{ uri: string; title: string }>;
  /** Searches the model ran while grounding. */
  searchQueries?: string[];
  /** True when Search grounding was asked for but the API refused it. */
  groundingSkipped?: boolean;
}

export interface GeneratedImage {
  base64: string;
  mimeType: ImageMimeType;
  dataUrl: string;
}

export interface BatchImageRequest {
  prompt: string;
  referenceImages?: ImageData[];
  numberOfImages: number;
  imageConfig?: ImageConfig;
  openAI?: GenerationConfig['openAI'];
  abortSignal?: AbortSignal;
  imageGenerationModel?: ImageGenerationModel;
  onProgress?: ImageGenerationProgressCallback;
  promptAlreadyOptimized?: boolean;
  skipPromptOptimization?: boolean;
}

export interface BatchImageResponse {
  images: GeneratedImage[];
  text: string | null;
  optimizedPrompt?: string;
}

export interface BatchTextResult {
  text: string | null;
  error?: string;
}

export interface BatchTextOptions {
  displayName?: string;
  pollIntervalMs?: number;
}

export type ImageLayerOperation = 'layers' | 'cutout' | 'svg';

export interface ImageLayerExtractionRequest {
  image: ImageData;
  operation: ImageLayerOperation;
  /** `layers` only: 3-6, background included. */
  layerCount?: number;
  /** `layers` only: names for layers 1..n (layer 0 is always the background). */
  layerNames?: string[];
  /** `cutout` only: objects to segment, one output each, in order. */
  objects?: string[];
  instructions?: string;
  abortSignal?: AbortSignal;
  onProgress?: ImageGenerationProgressCallback;
}

export interface ImageEditRequest {
  sourceImage: ImageData;
  maskImage?: ImageData;
  maskMode?: 'strict' | 'guided';
  /**
   * Set false when maskImage is a soft placement hint rather than a real
   * selection, so Nano Banana 3 does not lock edits to it as a hard mask.
   */
  nanoBanana3HardMask?: boolean;
  referenceImages?: ImageData[];
  prompt: string;
  editType: 'inpaint' | 'outpaint' | 'style-transfer' | 'enhance' | 'remove' | 'replace' | 'people' | 'text-edit';
  /** Send the prompt as written, without the AI rewrite step (precise instructions such as translation). */
  skipPromptOptimization?: boolean;
  activeTool?: string;
  generationConfig?: GenerationConfig;
  imageGenerationModel?: ImageGenerationModel;
}

type GeminiContentPart =
  | { text: string }
  | {
      inlineData: { mimeType: string; data: string };
      imageMetadata?: { referenceType: 'BASE_IMAGE' | 'MASK' };
    };

export class GeminiError extends Error {
  constructor(
    message: string,
    public code?: string,
    public status?: number,
    public details?: unknown
  ) {
    super(message);
    this.name = 'GeminiError';
  }
}

// ============================================================================
// Image Utilities
// ============================================================================

const readUint16BE = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset] << 8) | bytes[offset + 1];

const readUint32BE = (bytes: Uint8Array, offset: number): number =>
  ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;

const readUint24LE = (bytes: Uint8Array, offset: number): number =>
  bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);

const readUint16LE = (bytes: Uint8Array, offset: number): number =>
  bytes[offset] | (bytes[offset + 1] << 8);

const decodeBase64Prefix = (base64: string, maxBytes: number): Uint8Array | null => {
  const clean = base64.replace(/\s/g, '');
  const charCount = Math.min(clean.length, Math.ceil(maxBytes / 3) * 4);
  const alignedCharCount = charCount - (charCount % 4);
  if (alignedCharCount <= 0) return null;

  try {
    const binary = atob(clean.slice(0, alignedCharCount));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
};

const readImageDimensionsFromBase64 = (
  base64: string,
  mimeType: string
): Pick<ImageData, 'width' | 'height'> => {
  const normalizedMimeType = mimeType.toLowerCase().replace('image/jpg', 'image/jpeg');
  const bytes = decodeBase64Prefix(base64, 96 * 1024);
  if (!bytes) return {};

  if (
    normalizedMimeType === 'image/png' &&
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return {
      width: readUint32BE(bytes, 16),
      height: readUint32BE(bytes, 20),
    };
  }

  if (
    normalizedMimeType === 'image/gif' &&
    bytes.length >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46
  ) {
    return {
      width: readUint16LE(bytes, 6),
      height: readUint16LE(bytes, 8),
    };
  }

  if (
    normalizedMimeType === 'image/webp' &&
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      return {
        width: readUint24LE(bytes, 24) + 1,
        height: readUint24LE(bytes, 27) + 1,
      };
    }
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const value = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      return {
        width: (value & 0x3fff) + 1,
        height: ((value >> 14) & 0x3fff) + 1,
      };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      return {
        width: readUint16LE(bytes, 26) & 0x3fff,
        height: readUint16LE(bytes, 28) & 0x3fff,
      };
    }
  }

  if (
    normalizedMimeType === 'image/jpeg' &&
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8
  ) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (bytes[offset] === 0xff && offset < bytes.length) offset += 1;
      const marker = bytes[offset];
      offset += 1;
      if (marker === 0xda || marker === 0xd9) break;
      if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
      if (offset + 2 > bytes.length) break;
      const segmentLength = readUint16BE(bytes, offset);
      if (segmentLength < 2 || offset + segmentLength > bytes.length) break;
      const isStartOfFrame = (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      );
      if (isStartOfFrame && segmentLength >= 7) {
        return {
          width: readUint16BE(bytes, offset + 5),
          height: readUint16BE(bytes, offset + 3),
        };
      }
      offset += segmentLength;
    }
  }

  return {};
};

const isValidOpenAIImageSize = (width?: number, height?: number): boolean => {
  if (!width || !height || width <= 0 || height <= 0) return false;
  if (width % OPENAI_IMAGE_SIZE_MULTIPLE !== 0 || height % OPENAI_IMAGE_SIZE_MULTIPLE !== 0) return false;
  if (Math.max(width, height) > OPENAI_IMAGE_MAX_EDGE) return false;
  if (Math.max(width, height) / Math.max(1, Math.min(width, height)) > 3) return false;
  const pixels = width * height;
  return pixels >= OPENAI_IMAGE_MIN_PIXELS && pixels <= OPENAI_IMAGE_MAX_PIXELS;
};

/**
 * Square dilation of a binary RGBA mask (white = editable), in place. Two
 * separable passes with a running distance keep it linear in pixel count, so
 * a 4 MP mask dilates in milliseconds whatever the radius.
 */
const dilateBinaryMask = (data: Uint8ClampedArray, width: number, height: number, radius: number): void => {
  const on = new Uint8Array(width * height);
  for (let index = 0; index < on.length; index += 1) on[index] = data[index * 4] > 127 ? 1 : 0;
  const pass = (input: Uint8Array, length: number, count: number, at: (line: number, position: number) => number) => {
    const output = new Uint8Array(input.length);
    for (let line = 0; line < count; line += 1) {
      let distance = Infinity;
      for (let position = 0; position < length; position += 1) {
        const index = at(line, position);
        distance = input[index] ? 0 : distance + 1;
        if (distance <= radius) output[index] = 1;
      }
      distance = Infinity;
      for (let position = length - 1; position >= 0; position -= 1) {
        const index = at(line, position);
        distance = input[index] ? 0 : distance + 1;
        if (distance <= radius) output[index] = 1;
      }
    }
    return output;
  };
  const horizontal = pass(on, width, height, (row, column) => row * width + column);
  const dilated = pass(horizontal, height, width, (column, row) => row * width + column);
  for (let index = 0; index < dilated.length; index += 1) {
    const value = dilated[index] ? 255 : 0;
    data[index * 4] = value;
    data[index * 4 + 1] = value;
    data[index * 4 + 2] = value;
  }
};

const IMAGE_ASPECT_RATIOS: readonly ImageAspectRatio[] = [
  '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:4', '4:1', '1:8', '8:1',
];

/** Closest ratio Nano Banana 3 accepts, compared on a log scale. */
const closestImageAspectRatio = (width: number, height: number): ImageAspectRatio => {
  const target = Math.log(width / height);
  let best: ImageAspectRatio = '1:1';
  let bestDistance = Infinity;
  for (const ratio of IMAGE_ASPECT_RATIOS) {
    const [w, h] = ratio.split(':').map(Number);
    const distance = Math.abs(Math.log(w / h) - target);
    if (distance < bestDistance) {
      best = ratio;
      bestDistance = distance;
    }
  }
  return best;
};

export class ImageUtils {
  static async fileToImageData(file: File): Promise<ImageData> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = reader.result as string;
        const base64 = dataUrl.split(',')[1];
        const mimeType = file.type as ImageMimeType;

        const img = new Image();
        img.onload = () => {
          resolve({
            base64,
            mimeType,
            width: img.width,
            height: img.height
          });
        };
        img.onerror = () => resolve({ base64, mimeType });
        img.src = dataUrl;
      };
      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
  }

  static dataUrlToImageData(dataUrl: string): ImageData {
    const matches = dataUrl.match(/^data:(.+);base64,(.+)$/);
    if (!matches) {
      throw new Error('Invalid data URL format');
    }
    const mimeType = matches[1] as ImageMimeType;
    const dimensions = readImageDimensionsFromBase64(matches[2], mimeType);
    return {
      base64: matches[2],
      mimeType,
      ...dimensions
    };
  }

  static imageDataToDataUrl(imageData: ImageData): string {
    return `data:${imageData.mimeType};base64,${imageData.base64}`;
  }

  static async convertImageFormat(imageData: ImageData, mimeType: ImageMimeType): Promise<ImageData> {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;

        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);

        const dataUrl = canvas.toDataURL(mimeType);
        resolve({
          ...ImageUtils.dataUrlToImageData(dataUrl),
          width: img.width,
          height: img.height
        });
      };
      img.onerror = () => resolve(imageData);
      img.src = ImageUtils.imageDataToDataUrl(imageData);
    });
  }

  /**
   * Builds the base image and binary mask pair Nano Banana 3 hard-mask editing
   * requires: both PNG-or-original, identical dimensions, between 512x512 and
   * the 2K pixel budget, aspect ratio at most 8:1, white mask pixels editable.
   * Returns null when the inputs cannot meet those rules, so the caller can
   * fall back to the soft guidance path. The app composites the result back
   * onto the full-resolution source, so downscaling here costs no detail
   * outside the edit.
   */
  static async prepareNanoBanana3HardMaskPair(
    source: ImageData,
    mask: ImageData,
    options: { dilateFraction?: number } = {}
  ): Promise<{ base: ImageData; mask: ImageData; aspectRatio: ImageAspectRatio } | null> {
    const loadImage = (image: ImageData) => new Promise<HTMLImageElement | null>((resolve) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => resolve(null);
      element.src = ImageUtils.imageDataToDataUrl(image);
    });
    const [sourceElement, maskElement] = await Promise.all([loadImage(source), loadImage(mask)]);
    if (!sourceElement || !maskElement) return null;

    const sourceWidth = sourceElement.naturalWidth || sourceElement.width;
    const sourceHeight = sourceElement.naturalHeight || sourceElement.height;
    if (!sourceWidth || !sourceHeight) return null;
    if (Math.max(sourceWidth, sourceHeight) / Math.min(sourceWidth, sourceHeight) > NANO_BANANA_3_MASK_MAX_ASPECT) {
      return null;
    }

    const pixels = sourceWidth * sourceHeight;
    const scale = pixels > NANO_BANANA_3_MASK_MAX_PIXELS
      ? Math.sqrt(NANO_BANANA_3_MASK_MAX_PIXELS / pixels)
      : pixels < NANO_BANANA_3_MASK_MIN_PIXELS
        ? Math.sqrt(NANO_BANANA_3_MASK_MIN_PIXELS / pixels)
        : 1;
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));

    const baseCanvas = document.createElement('canvas');
    baseCanvas.width = width;
    baseCanvas.height = height;
    const baseCtx = baseCanvas.getContext('2d');
    if (!baseCtx) return null;
    baseCtx.imageSmoothingEnabled = true;
    baseCtx.imageSmoothingQuality = 'high';
    baseCtx.drawImage(sourceElement, 0, 0, width, height);

    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = width;
    maskCanvas.height = height;
    const maskCtx = maskCanvas.getContext('2d');
    if (!maskCtx) return null;
    maskCtx.drawImage(maskElement, 0, 0, width, height);
    const maskPixels = maskCtx.getImageData(0, 0, width, height);
    const data = maskPixels.data;
    let editablePixels = 0;
    for (let index = 0; index < data.length; index += 4) {
      // Soft guidance and feathered edges count as editable; the local
      // composite restores the exact selection edge afterwards.
      const coverage = ((data[index] + data[index + 1] + data[index + 2]) / 3) * (data[index + 3] / 255);
      const value = coverage > NANO_BANANA_3_MASK_THRESHOLD ? 255 : 0;
      if (value) editablePixels += 1;
      data[index] = value;
      data[index + 1] = value;
      data[index + 2] = value;
      data[index + 3] = 255;
    }
    // The API rejects a mask without a single editable pixel.
    if (editablePixels === 0) return null;
    if (options.dilateFraction && options.dilateFraction > 0) {
      const radius = Math.max(16, Math.round(Math.min(width, height) * options.dilateFraction));
      dilateBinaryMask(data, width, height, radius);
    }
    maskCtx.putImageData(maskPixels, 0, 0);

    // PNG keeps any transparent extension area intact; opaque photos travel as
    // high-quality JPEG to stay well under the 20 MB inline request limit.
    const baseMimeType: ImageMimeType = source.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
    return {
      aspectRatio: closestImageAspectRatio(width, height),
      base: {
        ...ImageUtils.dataUrlToImageData(baseCanvas.toDataURL(baseMimeType, 0.95)),
        width,
        height,
        referenceType: 'base-image',
      },
      mask: {
        ...ImageUtils.dataUrlToImageData(maskCanvas.toDataURL('image/png')),
        mimeType: 'image/png',
        width,
        height,
        referenceType: 'mask',
      },
    };
  }

  static async urlToImageData(url: string): Promise<ImageData> {
    const response = await fetch(url);
    const blob = await response.blob();
    const file = new File([blob], 'image', { type: blob.type });
    return this.fileToImageData(file);
  }

  static async resizeImage(
    imageData: ImageData,
    maxWidth: number,
    maxHeight: number
  ): Promise<ImageData> {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;

        if (width > maxWidth || height > maxHeight) {
          const ratio = Math.min(maxWidth / width, maxHeight / height);
          width = Math.floor(width * ratio);
          height = Math.floor(height * ratio);
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL(imageData.mimeType);
        resolve({
          ...ImageUtils.dataUrlToImageData(dataUrl),
          width,
          height
        });
      };
      img.src = ImageUtils.imageDataToDataUrl(imageData);
    });
  }

  static async compressImage(
    imageData: ImageData,
    quality: number = 0.8
  ): Promise<ImageData> {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;

        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);

        const mimeType = imageData.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
        const dataUrl = canvas.toDataURL(mimeType, quality);

        resolve({
          ...ImageUtils.dataUrlToImageData(dataUrl),
          width: img.width,
          height: img.height
        });
      };
      img.src = ImageUtils.imageDataToDataUrl(imageData);
    });
  }
}

// ============================================================================
// Main Gemini Service (REST through gateway)
// ============================================================================

export class GeminiService {
  private model: string;
  private maxRetries = 3;

  constructor(config: GeminiConfig = {}) {
    this.model = config.model || DEFAULT_MODEL;
  }

  setModel(model: string): void {
    this.model = model;
  }

  getModel(): string {
    return this.model;
  }

  // --------------------------------------------------------------------------
  // Core Generation Methods
  // --------------------------------------------------------------------------

  async generate(request: GeminiRequest): Promise<GeminiResponse> {
    const wantsImage = (request.generationConfig?.responseModalities || ['TEXT', 'IMAGE']).includes('IMAGE');
    const preparedRequest = wantsImage
      ? await this.prepareImageRequest(request, 'generation')
      : request;

    if (this.isOpenAIImageRequest(preparedRequest)) {
      return this.withOptimizedPrompt(await this.generateOpenAIImages(preparedRequest), preparedRequest);
    }

    const contents = this.buildContents(preparedRequest);
    const generationConfig = this.buildGenerationConfig(preparedRequest.generationConfig, ['TEXT', 'IMAGE'], this.model);

    this.emitProgress(preparedRequest.generationConfig, 'generation', 5, 'Starting image model request...');
    const response = await this.requestImageContent(
      this.model,
      contents,
      generationConfig,
      preparedRequest.generationConfig?.abortSignal,
      preparedRequest.generationConfig?.googleSearch
    );
    this.emitProgress(preparedRequest.generationConfig, 'image-transfer', 35, 'Receiving generated image...');

    const parsed = this.parseResponse(response);
    this.emitProgress(preparedRequest.generationConfig, 'image-transfer', 100, 'Image transfer complete.');
    this.emitProgress(preparedRequest.generationConfig, 'complete', 100);
    return this.withOptimizedPrompt(parsed, preparedRequest);
  }

  async generateText(request: GeminiRequest): Promise<string> {
    const contents = this.buildContents(request);
    const model = request.model || TEXT_MODEL;
    const { imageConfig: _ic, ...configWithoutImage } = request.generationConfig || {};
    const baseConfig = { ...configWithoutImage, responseModalities: ['TEXT'] as Array<'TEXT' | 'IMAGE'> };
    const normalized = this.normalizeThinkingConfig(model, baseConfig);
    const generationConfig = this.buildGenerationConfig(normalized, ['TEXT'], model);

    const response = await this.executeWithRetry(() =>
      geminiRequest(model, 'generateContent', {
        contents,
        generationConfig,
      }, { signal: request.generationConfig?.abortSignal })
    );

    const parsed = this.parseResponse(response);
    return parsed.text || '';
  }

  async generateImages(request: GeminiRequest): Promise<GeminiResponse> {
    const preparedRequest = await this.prepareImageRequest(request, 'generation');

    if (this.isOpenAIImageRequest(preparedRequest)) {
      return this.withOptimizedPrompt(await this.generateOpenAIImages(preparedRequest), preparedRequest);
    }

    const imagePrompt = /\b(generate|create|edit|convert|transform)\b|\b(model|task|output artifact):/i.test(preparedRequest.prompt)
      ? preparedRequest.prompt
      : `Generate an image: ${preparedRequest.prompt}`;

    const contents = this.buildContents({ ...preparedRequest, prompt: imagePrompt });
    const generationConfig = this.buildGenerationConfig(preparedRequest.generationConfig, ['TEXT', 'IMAGE'], IMAGE_MODEL);

    this.emitProgress(preparedRequest.generationConfig, 'generation', 5, 'Starting image model request...');
    const response = await this.requestImageContent(
      IMAGE_MODEL,
      contents,
      generationConfig,
      preparedRequest.generationConfig?.abortSignal,
      preparedRequest.generationConfig?.googleSearch
    );
    this.emitProgress(preparedRequest.generationConfig, 'image-transfer', 35, 'Receiving generated image...');

    const parsed = this.parseResponse(response);
    this.emitProgress(preparedRequest.generationConfig, 'image-transfer', 100, 'Image transfer complete.');
    this.emitProgress(preparedRequest.generationConfig, 'complete', 100);
    return this.withOptimizedPrompt(parsed, preparedRequest);
  }

  /**
   * Sends an image generateContent request. Nano Banana 3's 8K tier is listed
   * in the image guide but not in the generateContent reference; if the API
   * rejects it, the request is repeated once at 4K instead of failing.
   */
  private async requestImageContent(
    model: string,
    contents: unknown,
    generationConfig: Record<string, any>,
    signal?: AbortSignal,
    googleSearch = false
  ): Promise<any> {
    const useSearch = googleSearch && isNanoBanana3Model(model);
    const send = (config: Record<string, any>, withSearch = useSearch) => this.executeWithRetry(() =>
      geminiRequest(
        model,
        'generateContent',
        { contents, generationConfig: config, ...(withSearch ? { tools: [{ googleSearch: {} }] } : {}) },
        { signal }
      )
    );
    try {
      return await send(generationConfig);
    } catch (error) {
      // If the API or gateway refuses the search tool, make the image without
      // it rather than failing; the caller tells the user it was skipped.
      if (useSearch && this.isRejectedRequest(error)) {
        console.warn('[Nano Banana 3] Google Search grounding was rejected; generating without it.', error);
        const response = await send(generationConfig, false);
        return Array.isArray(response)
          ? response.map((chunk, index) => (index === 0 ? { ...chunk, __groundingSkipped: true } : chunk))
          : { ...response, __groundingSkipped: true };
      }
      if (
        isNanoBanana3Model(model) &&
        generationConfig.imageConfig?.imageSize === '8K' &&
        this.isRejectedRequest(error)
      ) {
        console.warn('[Nano Banana 3] 8K output was rejected; retrying at 4K.', error);
        return send({ ...generationConfig, imageConfig: { ...generationConfig.imageConfig, imageSize: '4K' } });
      }
      throw error;
    }
  }

  /** True for a 400: the API refused the request shape rather than failing. */
  private isRejectedRequest(error: unknown): boolean {
    const status = (error as { status?: number })?.status;
    if (status === 400) return true;
    const message = error instanceof Error ? error.message : String(error ?? '');
    return /\(400\)|INVALID_ARGUMENT/i.test(message);
  }

  /**
   * Nano Banana 3 native upscale (imageConfig.task UPSCALE). The model
   * re-samples each input to imageSize without changing its content, so no
   * prompt is sent and the source framing is kept. One image comes back per
   * input, in input order.
   */
  async upscaleImages(request: {
    images: ImageData[];
    imageSize: '2K' | '4K' | '8K';
    abortSignal?: AbortSignal;
    onProgress?: ImageGenerationProgressCallback;
  }): Promise<GeminiResponse> {
    if (request.images.length === 0) return { text: null, images: [] };
    if (request.images.length > NANO_BANANA_3_UPSCALE_MAX_IMAGES) {
      throw new GeminiError(`Nano Banana 3 upscales at most ${NANO_BANANA_3_UPSCALE_MAX_IMAGES} images per request.`);
    }
    const progressConfig: GenerationConfig = { onProgress: request.onProgress };
    const contents = [{
      role: 'user' as const,
      parts: request.images.map((image) => ({ inlineData: { mimeType: image.mimeType, data: image.base64 } })),
    }];
    const generationConfig = this.buildGenerationConfig(
      { imageConfig: { task: 'upscale', imageSize: request.imageSize } },
      ['IMAGE'],
      NANO_BANANA_3_MODEL
    );

    this.emitProgress(progressConfig, 'generation', 5, 'Starting native upscale...');
    const response = await this.requestImageContent(NANO_BANANA_3_MODEL, contents, generationConfig, request.abortSignal);
    this.emitProgress(progressConfig, 'image-transfer', 35, 'Receiving upscaled image...');
    const parsed = this.parseResponse(response);
    this.emitProgress(progressConfig, 'image-transfer', 100, 'Image transfer complete.');
    this.emitProgress(progressConfig, 'complete', 100);
    return parsed;
  }

  /**
   * Nano Banana 3 image decomposition, run on one source image:
   * - `layers`: 3-6 full-canvas layers, layer 0 the filled-in background and
   *   the rest transparent PNGs that restack into the original.
   * - `cutout`: one transparent cutout per named object, in the order given.
   * - `svg`: the svg-layering task, a layered SVG plus a PNG preview.
   * The model does not always return exactly the number of images asked for,
   * so callers label whatever comes back in order.
   */
  async extractImageLayers(request: ImageLayerExtractionRequest): Promise<GeminiResponse> {
    const { image, operation } = request;
    const aspectRatio = image.width && image.height ? closestImageAspectRatio(image.width, image.height) : undefined;
    const progressConfig: GenerationConfig = { onProgress: request.onProgress };
    const extra = request.instructions?.trim() ? ` Additional guidance: ${request.instructions.trim()}` : '';
    let prompt: string;
    let config: GenerationConfig;

    if (operation === 'cutout') {
      const objects = (request.objects || []).map((item) => item.trim()).filter(Boolean);
      if (objects.length === 0) throw new GeminiError('Name at least one object to cut out.');
      prompt = [
        `Segment the following object${objects.length > 1 ? 's' : ''} from this image and return one image per object in this exact order:`,
        objects.map((object, index) => `${index + 1}. ${object}`).join('\n'),
        'Each image keeps the full source canvas, shows only that object at its exact source position, scale and appearance with clean, accurate edges, and makes every other pixel fully transparent. Do not restyle, relight or complete the object.' + extra,
      ].join('\n');
      config = {
        thinkingConfig: { thinkingLevel: 'high' },
        imageConfig: { background: 'transparent', imageSize: '2K', ...(aspectRatio ? { aspectRatio } : {}) },
      };
    } else if (operation === 'svg') {
      prompt = 'Convert this image into a clean layered SVG, with each distinct shape, surface and element on its own named group, preserving the composition, proportions and colours.' + extra;
      config = {
        thinkingConfig: { thinkingLevel: 'medium' },
        imageConfig: { task: 'svg-layering' },
      };
    } else {
      const count = Math.min(6, Math.max(3, Math.round(request.layerCount || 4)));
      const names = (request.layerNames || []).map((item) => item.trim()).filter(Boolean).slice(0, count - 1);
      const namedLayers = ['the complete background', ...names].map((name, index) => `Layer ${index}: ${name}`);
      const firstUnnamed = names.length + 1;
      if (firstUnnamed < count) {
        namedLayers.push(firstUnnamed === count - 1
          ? `Layer ${firstUnnamed}: the remaining foreground elements`
          : `Layers ${firstUnnamed}-${count - 1}: the remaining foreground elements, nearest last`);
      }
      const order = namedLayers.join('\n');
      prompt = [
        `Decompose this image into ${count} full-canvas layers and return one image per layer, in order:`,
        order,
        'Layer 0 is the whole background with every foreground element removed and the revealed areas filled in naturally. Every other layer contains only its elements, at their exact source position and scale, on a fully transparent background. Stacking all layers in order must recreate the original image. Do not restyle or relight anything.' + extra,
      ].join('\n');
      config = {
        thinkingConfig: { thinkingLevel: 'high' },
        imageConfig: { background: 'auto', imageSize: '2K', ...(aspectRatio ? { aspectRatio } : {}) },
      };
    }

    const contents = this.buildContents({ prompt, images: [image] });
    const generationConfig = this.buildGenerationConfig(config, ['TEXT', 'IMAGE'], NANO_BANANA_3_MODEL);

    this.emitProgress(progressConfig, 'generation', 5, 'Starting layer extraction...');
    const response = await this.requestImageContent(NANO_BANANA_3_MODEL, contents, generationConfig, request.abortSignal);
    this.emitProgress(progressConfig, 'image-transfer', 35, 'Receiving layers...');
    const parsed = this.parseResponse(response);

    // The SVG can arrive as markup in a text part rather than an image part.
    if (operation === 'svg' && !parsed.images.some((item) => item.mimeType === 'image/svg+xml')) {
      const markup = parsed.text?.match(/<svg[\s\S]*<\/svg>/i)?.[0];
      if (markup) {
        const base64 = btoa(unescape(encodeURIComponent(markup)));
        parsed.images.unshift({ base64, mimeType: 'image/svg+xml', dataUrl: `data:image/svg+xml;base64,${base64}` });
      }
    }

    this.emitProgress(progressConfig, 'image-transfer', 100, 'Layer transfer complete.');
    this.emitProgress(progressConfig, 'complete', 100);
    return parsed;
  }

  // --------------------------------------------------------------------------
  // Batch Image Generation
  // --------------------------------------------------------------------------

  async generateBatchImages(request: BatchImageRequest): Promise<BatchImageResponse> {
    const numberOfImages = Math.min(Math.max(1, request.numberOfImages), 8);
    const promises: Promise<GeminiResponse>[] = [];
    const preparedBaseRequest = await this.prepareImageRequest({
      prompt: request.prompt,
      images: request.referenceImages,
      imageGenerationModel: request.imageGenerationModel,
      generationConfig: {
        imageConfig: request.imageConfig,
        openAI: request.openAI,
        abortSignal: request.abortSignal,
        onProgress: request.onProgress
      },
      promptOptimized: request.promptAlreadyOptimized,
      skipPromptOptimization: request.promptAlreadyOptimized || request.skipPromptOptimization
    }, 'batch');

    for (let i = 0; i < numberOfImages; i++) {
      const prompt = numberOfImages > 1
        ? `${preparedBaseRequest.prompt} Variation ${i + 1}: keep the same intent and references, but choose a distinct, plausible visual interpretation.`
        : preparedBaseRequest.prompt;

      promises.push(
        this.generateImages({
          prompt,
          images: request.referenceImages,
          imageGenerationModel: request.imageGenerationModel,
          promptOptimized: true,
          skipPromptOptimization: true,
          generationConfig: {
            imageConfig: request.imageConfig,
            openAI: request.openAI,
            abortSignal: request.abortSignal,
            onProgress: request.onProgress
          }
        } as InternalGeminiRequest)
      );
    }

    const results = await Promise.allSettled(promises);
    const allImages: GeneratedImage[] = [];
    let combinedText = '';

    for (const result of results) {
      if (result.status === 'fulfilled') {
        allImages.push(...result.value.images);
        if (result.value.text) {
          combinedText += result.value.text + '\n';
        }
      }
    }

    return {
      images: allImages,
      text: combinedText.trim() || null,
      optimizedPrompt: this.getOptimizedPromptForResponse(preparedBaseRequest)
    };
  }

  // --------------------------------------------------------------------------
  // Chat/Conversation Support
  // --------------------------------------------------------------------------

  async chat(
    messages: Array<{ role: 'user' | 'model'; content: string; images?: ImageData[] }>,
    generationConfig?: GenerationConfig
  ): Promise<GeminiResponse> {
    const contents = messages.map(msg => {
      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
        { text: msg.content }
      ];
      if (msg.images) {
        for (const img of msg.images) {
          parts.push({ inlineData: { mimeType: img.mimeType, data: img.base64 } });
        }
      }
      return { role: msg.role, parts };
    });

    const config = this.buildGenerationConfig(generationConfig, generationConfig?.responseModalities || ['TEXT', 'IMAGE'], this.model);

    const response = await this.executeWithRetry(() =>
      geminiRequest(this.model, 'generateContent', {
        contents,
        generationConfig: config,
      }, { signal: generationConfig?.abortSignal })
    );

    return this.parseResponse(response);
  }

  // --------------------------------------------------------------------------
  // Image Editing
  // --------------------------------------------------------------------------

  async editImage(request: ImageEditRequest): Promise<GeminiResponse> {
    let editPrompt = request.prompt;
    const referenceCount = request.referenceImages?.length || 0;
    const maskMode = request.maskMode ?? 'guided';
    const usesOpenAIAlphaMask = request.imageGenerationModel === 'chatgpt-images-2-5' && Boolean(request.maskImage);
    const referenceInstructions = referenceCount > 0
      ? ` Additional reference image${referenceCount > 1 ? 's' : ''} follow the source${request.maskImage && !usesOpenAIAlphaMask ? ' and selection guidance' : ''}. Reference relationship: use ${referenceCount > 1 ? 'these references' : 'this reference'} only for the explicit visual target described in the edit prompt, such as material color, pattern, texture scale, roughness, reflectivity, grain direction, joints, seams, object identity, or style cues. Do not copy unrelated reference-image framing, camera angle, background, people, signage, logos, or composition; do not add a reference image as a pasted object unless the edit prompt explicitly asks for object insertion.`
      : '';
    const cameraAndTextLock = [
      'Preserve the original camera position, field of view, horizon, crop, perspective, and aspect ratio unless the edit type explicitly changes the canvas.',
      'Preserve existing text, signage, numbers, logos, labels, UI marks, and graphic blocks as source-faithful shapes. Do not translate, rewrite, correct, invent, blur, or remove text unless the edit prompt explicitly requests text editing.',
      'All unaffected regions must remain visually identical in layout, object count, geometry, material boundaries, shadows, reflections, and scale relationships.'
    ].join(' ');
    const maskScopeInstructions = usesOpenAIAlphaMask
      ? maskMode === 'guided'
        ? [
            'Use the attached alpha mask as a search region: transparent or low-alpha pixels may contain the named target plus surrounding context, and opaque pixels protect the source image.',
            'Modify only the target explicitly named by the user inside the transparent region. Preserve unrelated objects, surfaces, occluders, text, shadows, and reflections even when the selection encloses them.',
            'Do not change opaque pixels or extend the edit beyond the mask. Follow real object and surface edges inside the selected region instead of filling the selection shape.',
            'Preserve unrelated architecture, materials, people, signage, camera, perspective, and overall composition.',
            'Never draw, expose, fill, or preserve the mask itself in the final image; no black bands, white blobs, blank patches, outlines, labels, or visible mask artifacts.'
          ].join(' ')
        : [
            'Use the attached alpha mask as the edit boundary: transparent pixels are editable, and opaque pixels are locked to the original source image.',
            'Never draw, expose, fill, or preserve the mask itself in the final image; no black bands, white blobs, blank patches, outlines, labels, or visible mask artifacts.'
          ].join(' ')
      : maskMode === 'guided'
      ? [
          'Use the bright selection pixels as a search region for the target explicitly named by the user.',
          'Modify only that named target inside the selected shape. Preserve unrelated objects, surfaces, occluders, text, shadows, and reflections even when they are enclosed by the selection.',
          'Follow real target edges rather than filling the rectangle, lasso, or brush shape, and do not extend the edit beyond the selected region.',
          'Preserve unrelated architecture, materials, people, signage, camera, perspective, and overall composition.',
          'Never draw, expose, fill, or preserve the selection guidance itself in the final image; no white blobs, blank patches, outlines, labels, or visible mask artifacts.'
        ].join(' ')
      : [
          'White mask pixels are the ONLY editable pixels. Black mask pixels are locked and must remain visually identical to the original source image.',
          'Never draw, expose, fill, or preserve the black-and-white mask itself in the final image; no white blobs, blank patches, outlines, labels, or visible mask artifacts.'
        ].join(' ');
    const maskInstructions = request.maskImage
      ? usesOpenAIAlphaMask
        ? [
            'You are given the original source image plus an attached same-size alpha mask.',
            maskMode === 'guided'
              ? 'The transparent or low-alpha area marks the intended target focus for a seamless localized edit.'
              : 'The transparent area is the editable region; opaque pixels are protected.',
            cameraAndTextLock,
            maskScopeInstructions,
            'Return a complete edited image with the same camera, framing, perspective, and aspect ratio as the source image.',
            referenceInstructions
          ].join(' ')
        : [
            referenceCount > 0
              ? 'You are given input images in this exact order:'
              : 'You are given two input images in this exact order:',
            '1. The original source image.',
            maskMode === 'guided'
              ? '2. A soft selection guidance map with the same framing as the source image; bright areas mark the intended target focus.'
              : '2. A black-and-white selection mask with the same framing as the source image.',
            cameraAndTextLock,
            maskScopeInstructions,
            'Return a complete edited image with the same camera, framing, perspective, and aspect ratio as the source image.',
            referenceInstructions
          ].join(' ')
      : `Return a complete edited image. ${cameraAndTextLock}${referenceInstructions}`;
    const editGuidanceLabel = usesOpenAIAlphaMask ? 'alpha mask' : 'selection guidance';
    const editGuidanceAreaLabel = usesOpenAIAlphaMask ? 'transparent editable area' : 'bright guidance area';
    const highFidelityEnhanceInstructions = [
      'Perform a conservative restoration and quality pass, not a redraw or redesign.',
      'Treat the source image as the exact visual blueprint: same object count, same object positions, same silhouettes, same scale relationships, same crop, same camera, and same perspective.',
      'Preserve fine architectural details exactly: ceiling slats, panels, mullions, columns, signage blocks, lights, railings, furniture, plants, reflections, floor joints, texture patterns, material colors, and material finishes.',
      'Preserve every person exactly in count, location, pose, clothing color, and silhouette. Do not merge people, remove people, invent faces, alter limbs, or simplify crowds.',
      'Preserve signage and text marks as source-faithful shapes. Do not rewrite, translate, invent, or make illegible text newly readable unless it is already readable in the source.',
      'Allowed changes are only optical-quality improvements: reduce noise and compression artifacts, recover local contrast, sharpen existing edges, clarify already-visible microdetail, and smooth obvious rendering artifacts.',
      'For blurry, tiny, distant, or ambiguous areas, keep the same shapes and approximate detail rather than inventing new content. When enhancement conflicts with preservation, preserve.'
    ].join(' ');
    const guidedRemoveTargetInstructions = [
      `For removal requests, treat the ${editGuidanceLabel} as target guidance for the complete subject centered inside the selected area, not as a request to remove only small high-contrast fragments.`,
      'If the centered target is a person, remove the entire person silhouette: head, torso, limbs, clothing, hair, hands, feet, carried bags, wheeled luggage, straps, personal items, contact shadows, and reflections.',
      `If the whole person or object extends slightly beyond the ${editGuidanceAreaLabel}, remove those connected parts too when needed so no body, accessory, shadow, or ghosted remnant remains.`,
      'Do not remove only luggage, bags, shadows, or accessories while leaving the selected person or main object visible.',
      'Treat selected floor, wall, kiosk, ceiling, sign, and architectural pixels as reconstruction context unless they are clearly the central selected subject.'
    ].join(' ');
    const strictRemoveTargetInstructions = [
      'For removal requests, remove the complete target content inside the editable area rather than only small high-contrast fragments.',
      'If the editable area contains a person, remove all visible person parts and personal accessories inside that area, then reconstruct the background naturally.',
      'Do not remove only luggage, bags, shadows, or accessories while leaving the targeted person or main object visible inside the editable area.'
    ].join(' ');

    switch (request.editType) {
      case 'inpaint':
        editPrompt = maskMode === 'guided'
          ? `${maskInstructions} Apply the requested edit only to the named target inside the ${editGuidanceLabel}: ${request.prompt}. Preserve all non-target content, including context pixels enclosed by a broad selection.`
          : `${maskInstructions} Edit only the allowed masked area according to this instruction: ${request.prompt}. Maintain seamless blending at the mask boundary.`;
        break;
      case 'outpaint':
        editPrompt = request.maskImage
          ? `${maskInstructions} Extend this image by generating new content only in the editable new canvas area: ${request.prompt}. Treat this as a natural camera/viewpoint continuation, as if the same view reveals more scene in the requested direction. The protected source-image area is the original image and must remain unchanged except for a tiny boundary blend at the extension seam. Match the existing style seamlessly. Continue the source perspective lines, vanishing points, horizon, depth scale, lighting direction, materials, shadows, reflections, and visible text/signage shapes into the new canvas area. Do not duplicate, mirror, tile, stretch, shift, or paste a second copy of the source image; do not attach an unrelated crop or change camera perspective at the boundary.`
          : `Extend this image by adding: ${request.prompt}. Treat this as a natural camera/viewpoint continuation, as if the same view reveals more scene in the requested direction. Match the existing style seamlessly. Continue the source perspective lines, vanishing points, horizon, depth scale, lighting direction, materials, shadows, reflections, and visible text/signage shapes into the new canvas area. Do not duplicate, mirror, tile, stretch, shift, or paste a second copy of the source image; do not attach an unrelated crop or change camera perspective at the boundary.`;
        break;
      case 'style-transfer':
        editPrompt = maskMode === 'guided'
          ? `${maskInstructions} Transform the existing target surface or object finish indicated by the ${editGuidanceLabel}: ${request.prompt}. This is a material/color/finish edit only, not object generation. Re-render the finish physically into the existing scene; do not paste, tile, or overlay the material/reference image as a flat texture. Treat the selection as a pointer to the intended material or object, not as the exact visible boundary of the final change. If the same selected surface or object continues slightly beyond the ${editGuidanceAreaLabel}, continue the finish naturally across the connected visible target where needed for a seamless result. Preserve the source image composition, camera, geometry, object count, object positions, signage, people, floors, walls, ceilings, furniture, belts, posts, counters, and unrelated materials. Do not add, remove, duplicate, enlarge, replace, or rearrange any elements. If a target is ambiguous, edit only the clearly matching existing surface or object and leave uncertain areas unchanged.`
          : `${maskInstructions} Transform only the existing target surface or object finish requested here: ${request.prompt}. This is a material/color/finish edit only, not object generation. Re-render the finish physically into the existing scene; do not paste, tile, or overlay the material/reference image as a flat texture. Preserve the source image composition, camera, geometry, object count, object positions, silhouettes, edges, seams, signage, people, floors, walls, ceilings, furniture, belts, posts, counters, and all unrelated materials. Do not add, remove, duplicate, enlarge, replace, or rearrange any elements. If a target is ambiguous, edit only the clearly matching existing surface and leave uncertain areas unchanged.`;
        break;
      case 'enhance':
        editPrompt = maskMode === 'guided'
          ? `${maskInstructions} Apply the enhancement primarily to the target indicated by the ${editGuidanceLabel}. ${highFidelityEnhanceInstructions} User enhancement request: ${request.prompt}.`
          : `${maskInstructions} ${highFidelityEnhanceInstructions} User enhancement request: ${request.prompt}.`;
        break;
      case 'remove':
        editPrompt = maskMode === 'guided'
          ? `${maskInstructions} ${guidedRemoveTargetInstructions} Remove the unwanted content indicated by the ${editGuidanceLabel} as requested: ${request.prompt}. Reconstruct the revealed floor, reflections, shadows, texture, and perspective from surrounding context so the object looks like it was never there. Do not leave a flat blank, white patch, masked silhouette, or smudged hole.`
          : `${maskInstructions} ${strictRemoveTargetInstructions} Remove only the content inside the allowed masked area as requested: ${request.prompt}. Fill naturally using the surrounding context while preserving every locked pixel.`;
        break;
      case 'replace':
        editPrompt = maskMode === 'guided'
          ? `${maskInstructions} Replace the target indicated by the ${editGuidanceLabel} with: ${request.prompt}. Keep the replacement anchored to the selected target while allowing natural blending, contact shadows, reflections, and occlusion beyond the guidance edge where necessary.`
          : `${maskInstructions} Replace only the allowed masked area with: ${request.prompt}. Blend seamlessly at the boundary and preserve every locked pixel.`;
        break;
      case 'text-edit':
        // Whole-image text edit. With a mask, the masked-edit wrappers already
        // bound the area, so the instruction goes in as written.
        editPrompt = `${maskInstructions} ${request.prompt}`;
        break;
      case 'people':
        editPrompt = maskMode === 'guided'
          ? `${maskInstructions} Edit, add, replace, or refine human figures and their immediate personal accessories indicated by the ${editGuidanceLabel} according to this instruction: ${request.prompt}. Do not render any part of the instruction as visible text, captions, labels, handwriting, signage, UI, or graphic overlays. When the instruction asks for automatic repopulation or new people, selected non-person pixels may guide plausible people placement; otherwise replace or refine targeted people only. Preserve architecture, floors, furniture, signage, lighting, camera, and perspective. Selected non-person pixels are context and must be naturally reconstructed around the people, not filled with text, white shapes, or decorative marks.`
          : `${maskInstructions} Edit, add, replace, or refine human figures and their immediate personal accessories according to this instruction: ${request.prompt}. Do not render any part of the instruction as visible text, captions, labels, handwriting, signage, UI, or graphic overlays. When the instruction asks for automatic repopulation or new people, place them only in plausible walkable, queuing, standing, or seated areas; otherwise target existing people only. Preserve architecture, floors, furniture, signage, lighting, camera, perspective, and all unrelated pixels. Non-person pixels are placement and reconstruction context, not targets for unrelated changes.`;
        break;
    }

    const images: ImageData[] = [request.sourceImage];
    if (request.maskImage) images.push(request.maskImage);
    if (request.referenceImages?.length) images.push(...request.referenceImages);
    const editIntentTool: Record<ImageEditRequest['editType'], string> = {
      inpaint: 'select',
      outpaint: 'extend',
      'style-transfer': 'material',
      enhance: 'adjust',
      remove: 'remove',
      replace: 'object',
      people: 'people',
      'text-edit': 'select'
    };
    this.emitProgress(request.generationConfig, 'ai-middle-layer', 8, 'Preparing image edit prompt...');
    const adaptedEditPrompt = adaptPromptForImageGenerationModel(
      editPrompt,
      request.imageGenerationModel || 'nano-banana',
      {
        mode: 'visual-edit',
        activeTool: request.activeTool || editIntentTool[request.editType],
        hasSourceImage: true,
        hasReferenceImages: referenceCount > 0,
        promptKind: 'edit'
      }
    );
    this.emitProgress(request.generationConfig, 'ai-middle-layer', 35, 'Image edit prompt prepared.');
    this.emitProgress(request.generationConfig, 'ai-middle-layer', 55, 'Optimizing prompt for image model...');
    const optimizedEditPrompt = request.skipPromptOptimization ? adaptedEditPrompt : await this.optimizePromptForImageGeneration(
      adaptedEditPrompt,
      images,
      request.generationConfig,
      {
        promptKind: 'edit',
        imageGenerationModel: request.imageGenerationModel,
        hasMaskImage: Boolean(request.maskImage),
        hasReferenceImages: referenceCount > 0,
        originalUserPrompt: request.prompt
      }
    );
    this.emitProgress(request.generationConfig, 'ai-middle-layer', 100, 'AI middle layer complete.');

    if (request.imageGenerationModel === 'chatgpt-images-2-5') {
      const openAISourceImage = request.maskImage && request.sourceImage.mimeType !== request.maskImage.mimeType
        ? await ImageUtils.convertImageFormat(request.sourceImage, request.maskImage.mimeType)
        : request.sourceImage;
      const openAIMaskImage = request.maskImage;
      if (openAIMaskImage) {
        if (openAIMaskImage.mimeType !== 'image/png' || openAISourceImage.mimeType !== 'image/png') {
          throw new Error('GPT Images 2.5 masked edits require PNG source and mask images with an alpha channel.');
        }
        const dimensionsKnown = Boolean(
          openAISourceImage.width &&
          openAISourceImage.height &&
          openAIMaskImage.width &&
          openAIMaskImage.height
        );
        if (
          dimensionsKnown &&
          (openAISourceImage.width !== openAIMaskImage.width || openAISourceImage.height !== openAIMaskImage.height)
        ) {
          throw new Error('GPT Images 2.5 masked edits require the source image and mask to have the same dimensions.');
        }
      }
      const maskedEditSizeOverride = openAIMaskImage &&
        !request.generationConfig?.openAI?.size &&
        isValidOpenAIImageSize(openAISourceImage.width, openAISourceImage.height)
        ? `${openAISourceImage.width}x${openAISourceImage.height}`
        : null;
      const openAIGenerationConfig = maskedEditSizeOverride
        ? {
            ...request.generationConfig,
            openAI: {
              ...request.generationConfig?.openAI,
              size: maskedEditSizeOverride,
            },
          }
        : request.generationConfig;
      const openAIImages = [openAISourceImage];
      if (request.referenceImages?.length) openAIImages.push(...request.referenceImages);

      const result = await this.generateOpenAIImages({
        prompt: optimizedEditPrompt,
        images: openAIImages,
        maskImage: openAIMaskImage,
        imageGenerationModel: request.imageGenerationModel,
        generationConfig: openAIGenerationConfig,
      });
      return optimizedEditPrompt !== adaptedEditPrompt
        ? { ...result, optimizedPrompt: optimizedEditPrompt }
        : result;
    }

    if (request.maskImage && request.nanoBanana3HardMask !== false && isNanoBanana3Model(this.model)) {
      // Guided prompts let the model finish a target slightly past the drawn
      // selection (a whole person, a continuous surface), so the hard mask
      // gets a margin; the local composite still restores the exact edge.
      const isGuidedMask = maskMode === 'guided';
      const hardMask = await ImageUtils.prepareNanoBanana3HardMaskPair(
        request.sourceImage,
        request.maskImage,
        { dilateFraction: isGuidedMask ? 0.03 : 0 }
      );
      if (hardMask) {
        // The base already holds the final canvas. Its own ratio is sent
        // explicitly; otherwise the model could infer one from a reference
        // swatch, and a project ratio could reframe the edit.
        const hardMaskImageConfig: ImageConfig = {
          ...request.generationConfig?.imageConfig,
          aspectRatio: hardMask.aspectRatio,
        };
        try {
          const hardMaskResult = await this.generate({
            prompt: `${optimizedEditPrompt}\n\n${isGuidedMask ? NANO_BANANA_3_GUIDED_MASK_NOTE : NANO_BANANA_3_HARD_MASK_NOTE}`,
            images: [hardMask.base, hardMask.mask, ...(request.referenceImages || [])],
            imageGenerationModel: request.imageGenerationModel,
            promptOptimized: true,
            skipPromptOptimization: true,
            generationConfig: { ...request.generationConfig, imageConfig: hardMaskImageConfig },
          } as InternalGeminiRequest);
          if (hardMaskResult.images.length > 0) {
            return optimizedEditPrompt !== adaptedEditPrompt
              ? { ...hardMaskResult, optimizedPrompt: optimizedEditPrompt, hardMaskApplied: true }
              : { ...hardMaskResult, hardMaskApplied: true };
          }
          console.warn('[Nano Banana 3] Hard-mask edit returned no image; retrying with selection guidance.');
        } catch (error) {
          if (!this.isRejectedRequest(error)) throw error;
          console.warn('[Nano Banana 3] Hard-mask edit was rejected; retrying with selection guidance.', error);
        }
      }
      const guidedResult = await this.generate({
        prompt: optimizedEditPrompt,
        images,
        imageGenerationModel: request.imageGenerationModel,
        promptOptimized: optimizedEditPrompt !== adaptedEditPrompt,
        skipPromptOptimization: true,
        generationConfig: request.generationConfig
      } as InternalGeminiRequest);
      return { ...guidedResult, hardMaskApplied: false };
    }

    return this.generate({
      prompt: optimizedEditPrompt,
      images,
      imageGenerationModel: request.imageGenerationModel,
      promptOptimized: optimizedEditPrompt !== adaptedEditPrompt,
      skipPromptOptimization: true,
      generationConfig: request.generationConfig
    } as InternalGeminiRequest);
  }

  async generateBatchImagesParallel(request: BatchImageRequest): Promise<BatchImageResponse> {
    return this.generateBatchImages(request);
  }

  // --------------------------------------------------------------------------
  // Batch Text Generation (uses batches API)
  // --------------------------------------------------------------------------

  async generateBatchText(
    requests: GeminiRequest[],
    options: BatchTextOptions = {}
  ): Promise<BatchTextResult[]> {
    if (!requests.length) return [];
    const pollIntervalMs = options.pollIntervalMs ?? 5000;

    const src = requests.map((request) => {
      const contents = this.buildContents(request);
      const { imageConfig: _ic, ...configWithoutImage } = request.generationConfig || {};
      const normalized = this.normalizeThinkingConfig(TEXT_MODEL, {
        ...configWithoutImage,
        responseModalities: ['TEXT'] as Array<'TEXT' | 'IMAGE'>
      });
      const config = this.buildGenerationConfig(normalized, ['TEXT'], TEXT_MODEL);
      return { contents, config };
    });

    // Create batch job via gateway passthrough
    const batchJob = await this.executeWithRetry(() =>
      geminiRequest(TEXT_MODEL, 'batchGenerateContent', {
        batch: {
          displayName: `archviz-batch-${Date.now()}`,
          model: `models/${TEXT_MODEL}`,
          inputConfig: {
            requests: {
              requests: src.map((s, index) => ({
                request: {
                  model: `models/${TEXT_MODEL}`,
                  contents: s.contents,
                  generationConfig: s.config,
                },
                metadata: { index },
              })),
            },
          },
        },
      })
    );

    // If it returns inline responses directly (sync batch)
    if (batchJob.responses) {
      return batchJob.responses.map((resp: any) => {
        if (resp?.candidates?.[0]) {
          const parsed = this.parseResponse(resp);
          return { text: parsed.text };
        }
        return { text: null, error: 'Batch item returned no response.' };
      });
    }

    // Async batch: poll for completion
    let job = batchJob;
    while (true) {
      const state = typeof job.state === 'string' ? job.state : job.state?.name;
      if (
        state === 'BATCH_STATE_SUCCEEDED' ||
        state === 'BATCH_STATE_FAILED' ||
        state === 'BATCH_STATE_CANCELLED' ||
        state === 'BATCH_STATE_EXPIRED' ||
        state === 'JOB_STATE_SUCCEEDED' ||
        state === 'JOB_STATE_FAILED' ||
        state === 'JOB_STATE_CANCELLED'
      ) {
        break;
      }
      await this.sleep(pollIntervalMs);
      const { geminiGetOperation } = await import('./apiGateway');
      job = await geminiGetOperation(job.name);
    }

    const finalState = typeof job.state === 'string' ? job.state : job.state?.name;
    if (finalState !== 'BATCH_STATE_SUCCEEDED' && finalState !== 'JOB_STATE_SUCCEEDED') {
      throw new GeminiError(`Batch job failed: ${finalState || 'unknown'}`);
    }

    const dest = job.output || job.dest || {};
    const inlineResponses = dest.inlinedResponses || dest.inlined_responses || dest.inlineResponses || [];

    return inlineResponses.map((response: any) => {
      if (response?.response) {
        const parsed = this.parseResponse(response.response);
        return { text: parsed.text };
      }
      if (response?.error) {
        return { text: null, error: response.error?.message || 'Batch item failed.' };
      }
      return { text: null, error: 'Batch item returned no response.' };
    });
  }

  // --------------------------------------------------------------------------
  // Streaming Support
  // --------------------------------------------------------------------------

  async *generateStream(request: GeminiRequest): AsyncGenerator<Partial<GeminiResponse>> {
    const wantsImage = (request.generationConfig?.responseModalities || ['TEXT', 'IMAGE']).includes('IMAGE');
    const preparedRequest = wantsImage
      ? await this.prepareImageRequest(request, 'generation')
      : request;

    if (wantsImage && this.isOpenAIImageRequest(preparedRequest)) {
      yield this.withOptimizedPrompt(await this.generateOpenAIImages(preparedRequest), preparedRequest);
      return;
    }

    const contents = this.buildContents(preparedRequest);
    const model = preparedRequest.model || this.model;
    const generationConfig = this.buildGenerationConfig(
      preparedRequest.generationConfig,
      preparedRequest.generationConfig?.responseModalities || ['TEXT', 'IMAGE'],
      model
    );

    if (wantsImage && this.usesNonStreamingImageGeneration(model)) {
      this.emitProgress(preparedRequest.generationConfig, 'generation', 5, 'Starting image model request...');
      const response = await this.requestImageContent(
        model,
        contents,
        generationConfig,
        preparedRequest.generationConfig?.abortSignal,
        preparedRequest.generationConfig?.googleSearch
      );
      this.emitProgress(preparedRequest.generationConfig, 'image-transfer', 35, 'Receiving generated image...');
      const parsed = this.parseResponse(response);
      this.emitProgress(preparedRequest.generationConfig, 'image-transfer', 100, 'Image transfer complete.');
      this.emitProgress(preparedRequest.generationConfig, 'complete', 100);
      if (parsed.text || parsed.images.length > 0) {
        yield this.withOptimizedPrompt(parsed, preparedRequest);
      }
      return;
    }

    this.emitProgress(preparedRequest.generationConfig, 'generation', 5, 'Starting image stream...');
    const response = await geminiStreamRequest(model, {
      contents,
      generationConfig,
    }, { signal: preparedRequest.generationConfig?.abortSignal });
    this.emitProgress(preparedRequest.generationConfig, 'generation', 25, 'Image stream connected.');

    const contentType = response.headers.get('content-type') || '';
    if (!response.body || contentType.includes('application/json')) {
      const json = await response.json();
      const parsed = this.parseResponse(json);
      if (parsed.text || parsed.images.length > 0) {
        yield this.withOptimizedPrompt(parsed, preparedRequest);
      }
      return;
    }

    let accumulatedText = '';
    const accumulatedImages: GeneratedImage[] = [];
    let lastThoughtImage: GeneratedImage | null = null;

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const STREAM_READ_TIMEOUT_MS = 30_000;

    let streamChunkCount = 0;

    while (true) {
      const { done, value } = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error('Stream stalled: no data received for 30 seconds. Please check your connection and try again.')),
            STREAM_READ_TIMEOUT_MS,
          ),
        ),
      ]);
      if (done) break;
      streamChunkCount += 1;
      if (accumulatedImages.length === 0) {
        this.emitProgress(
          preparedRequest.generationConfig,
          'generation',
          Math.min(82, 30 + streamChunkCount * 6),
          'Generating image...'
        );
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (line.startsWith('data: ')) {
          const jsonStr = line.slice(6).trim();
          if (!jsonStr || jsonStr === '[DONE]') continue;
          try {
            const chunk = JSON.parse(jsonStr);
            const parts = chunk.candidates?.[0]?.content?.parts || [];

            for (const part of parts) {
              const isThought = this.isThoughtPart(part);

              if (!isThought && 'text' in part && part.text) {
                accumulatedText += part.text;
              }
              const imageData = part.inlineData || part.inline_data;
              if (imageData) {
                const mimeType = imageData.mimeType as ImageMimeType;
                const base64 = imageData.data as string;
                if (base64) {
                  const generatedImage = {
                    base64,
                    mimeType,
                    dataUrl: `data:${mimeType};base64,${base64}`
                  };
                  if (isThought) {
                    lastThoughtImage = generatedImage;
                  } else {
                    accumulatedImages.push(generatedImage);
                    this.emitProgress(preparedRequest.generationConfig, 'image-transfer', 85, 'Receiving generated image...');
                  }
                }
              }
            }

            const visibleImages = accumulatedImages.length > 0
              ? accumulatedImages
              : lastThoughtImage
                ? [lastThoughtImage]
                : [];
            yield {
              text: accumulatedText || null,
              images: visibleImages,
              optimizedPrompt: this.getOptimizedPromptForResponse(preparedRequest)
            };
          } catch {
            // Skip malformed SSE chunks
          }
        }
      }
    }

    // Flush any remaining data left in the buffer after stream ends
    if (buffer.trim() && buffer.startsWith('data: ')) {
      const jsonStr = buffer.slice(6).trim();
      if (jsonStr && jsonStr !== '[DONE]') {
        try {
          const chunk = JSON.parse(jsonStr);
          const parts = chunk.candidates?.[0]?.content?.parts || [];
          for (const part of parts) {
            const isThought = this.isThoughtPart(part);

            if (!isThought && 'text' in part && part.text) {
              accumulatedText += part.text;
            }
            const imageData = part.inlineData || part.inline_data;
            if (imageData) {
              const mimeType = imageData.mimeType as ImageMimeType;
              const base64 = imageData.data as string;
              if (base64) {
                const generatedImage = {
                  base64,
                  mimeType,
                  dataUrl: `data:${mimeType};base64,${base64}`
                };
                if (isThought) {
                  lastThoughtImage = generatedImage;
                } else {
                  accumulatedImages.push(generatedImage);
                  this.emitProgress(preparedRequest.generationConfig, 'image-transfer', 85, 'Receiving generated image...');
                }
              }
            }
          }
          const visibleImages = accumulatedImages.length > 0
            ? accumulatedImages
            : lastThoughtImage
              ? [lastThoughtImage]
              : [];
          yield {
            text: accumulatedText || null,
            images: visibleImages,
            optimizedPrompt: this.getOptimizedPromptForResponse(preparedRequest)
          };
        } catch {
          // Skip malformed final chunk
        }
      }
    }
    this.emitProgress(preparedRequest.generationConfig, 'image-transfer', 100, 'Image transfer complete.');
    this.emitProgress(preparedRequest.generationConfig, 'complete', 100);
  }

  // --------------------------------------------------------------------------
  // Private Helper Methods
  // --------------------------------------------------------------------------

  private emitProgress(
    generationConfig: GenerationConfig | undefined,
    phase: ImageGenerationProgressPhase,
    progress: number,
    message?: string
  ): void {
    generationConfig?.onProgress?.({
      phase,
      progress: Math.min(100, Math.max(0, progress)),
      message
    });
  }

  private getOptimizedPromptForResponse(request: GeminiRequest | InternalGeminiRequest): string | undefined {
    const prompt = request.prompt?.trim();
    return (request as InternalGeminiRequest).promptOptimized && prompt ? prompt : undefined;
  }

  private withOptimizedPrompt<T extends GeminiResponse>(
    response: T,
    request: GeminiRequest | InternalGeminiRequest
  ): T {
    const optimizedPrompt = this.getOptimizedPromptForResponse(request);
    return optimizedPrompt ? { ...response, optimizedPrompt } : response;
  }

  private async prepareImageRequest(
    request: InternalGeminiRequest,
    promptKind: ImagePromptKind = 'generation'
  ): Promise<InternalGeminiRequest> {
    if (request.promptOptimized) {
      return request;
    }

    const prompt = this.prepareImagePrompt(request, promptKind);
    const preparedRequest: InternalGeminiRequest = { ...request, prompt };

    if (request.skipPromptOptimization) {
      return preparedRequest;
    }

    this.emitProgress(request.generationConfig, 'ai-middle-layer', 8, 'Preparing image prompt...');
    this.emitProgress(request.generationConfig, 'ai-middle-layer', 35, 'Image prompt prepared.');

    if (!this.shouldOptimizePromptForImageGeneration(prompt, request.images)) {
      this.emitProgress(request.generationConfig, 'ai-middle-layer', 100, 'AI middle layer complete.');
      return preparedRequest;
    }

    this.emitProgress(request.generationConfig, 'ai-middle-layer', 55, 'Optimizing prompt for image model...');
    const optimizedPrompt = await this.optimizePromptForImageGeneration(
      prompt,
      request.images,
      request.generationConfig,
      {
        promptKind,
        imageGenerationModel: request.imageGenerationModel,
        hasMaskImage: Boolean(request.maskImage),
        hasReferenceImages: Boolean(request.images && request.images.length > 1)
      }
    );
    this.emitProgress(request.generationConfig, 'ai-middle-layer', 100, 'AI middle layer complete.');

    return {
      ...preparedRequest,
      prompt: optimizedPrompt,
      promptOptimized: optimizedPrompt !== prompt
    };
  }

  private async optimizePromptForImageGeneration(
    prompt: string,
    images: ImageData[] | undefined,
    generationConfig: GenerationConfig | undefined,
    context: PromptOptimizationContext
  ): Promise<string> {
    if (!this.shouldOptimizePromptForImageGeneration(prompt, images)) {
      return prompt;
    }

    try {
      const optimized = await this.generateText({
        model: PROMPT_OPTIMIZER_MODEL,
        prompt: this.buildPromptOptimizerPrompt(prompt, images, context),
        images,
        generationConfig: {
          temperature: 0.18,
          topP: 0.85,
          maxOutputTokens: PROMPT_OPTIMIZER_MAX_OUTPUT_TOKENS,
          responseModalities: ['TEXT'],
          thinkingConfig: { thinkingLevel: 'high' },
          abortSignal: generationConfig?.abortSignal
        }
      });

      return this.cleanOptimizedPrompt(optimized, prompt);
    } catch (error) {
      console.warn('Prompt optimizer failed; using the original image prompt.', error);
      return prompt;
    }
  }

  private shouldOptimizePromptForImageGeneration(prompt: string, images?: ImageData[]): boolean {
    const normalized = prompt.trim();
    if (!normalized) return false;
    if (ADAPTED_IMAGE_PROMPT_PATTERN.test(normalized)) return true;
    if (images && images.length > 0) return true;
    return normalized.length >= PROMPT_OPTIMIZER_MIN_PROMPT_CHARS_WITHOUT_IMAGES;
  }

  private buildPromptOptimizerPrompt(
    appPrompt: string,
    images: ImageData[] | undefined,
    context: PromptOptimizationContext
  ): string {
    const imageCount = images?.length || 0;
    const imageRelationship = imageCount === 0
      ? 'No images are attached.'
      : context.hasMaskImage
        ? `Attached images: image 1 is the source/current image, image 2 is the mask or selection guidance, and any later images are secondary references.`
        : imageCount === 1
          ? 'Attached image: image 1 is the primary source or visual reference.'
          : `Attached images: image 1 is the primary source/current image, and images 2-${imageCount} are secondary references.`;
    const modelName = context.imageGenerationModel === 'chatgpt-images-2-5'
      ? 'ChatGPT Images 2.5'
      : 'Nano Banana 3';
    const originalUserLine = context.originalUserPrompt?.trim()
      ? `Original user request, before app expansion:\n${this.truncatePromptForOptimizer(context.originalUserPrompt.trim(), 1800)}`
      : '';

    return [
      'You are the prompt optimization layer inside an architectural image generation app.',
      'Your job is to read the app-generated prompt and inspect the attached images, infer the user intent, then rewrite the prompt for the final image model in natural human language.',
      '',
      `Final image model: ${modelName}.`,
      `Prompt kind: ${context.promptKind}.`,
      imageRelationship,
      originalUserLine,
      '',
      'Rewrite goals:',
      '- Keep the essential user intent and the most important visual priorities.',
      '- Preserve source-image relationships, camera, composition, spatial layout, geometry, and existing design when the prompt says the source is locked.',
      '- For edit or mask requests, keep the selected/masked area scope clear and preserve unaffected regions.',
      '- Keep exact visible text, signage, logos, or labels only when the prompt explicitly requires them.',
      '- Keep the few most important material, style, lighting, atmosphere, and quality cues.',
      '- Remove redundant rule lists, internal labels, priority systems, legalistic phrasing, excessive negative instructions, and over-specific micro-control.',
      '- Do not invent new requirements, new objects, new camera moves, or new design changes.',
      '',
      'Output requirements:',
      '- Return one concise prompt only.',
      '- Use natural language, as if an art director is briefing a renderer.',
      '- Prefer one paragraph, two short paragraphs only if the mask/reference relationship needs clarity.',
      '- Do not use markdown, bullets, JSON, quotes, headings, or meta commentary.',
      '- Target roughly 60-180 words, unless the request is extremely simple.',
      '',
      'App-generated prompt to rewrite:',
      this.truncatePromptForOptimizer(appPrompt, PROMPT_OPTIMIZER_MAX_INPUT_CHARS)
    ].filter(Boolean).join('\n');
  }

  private truncatePromptForOptimizer(prompt: string, maxChars: number): string {
    if (prompt.length <= maxChars) return prompt;
    const headLength = Math.floor(maxChars * 0.68);
    const tailLength = maxChars - headLength;
    return `${prompt.slice(0, headLength)}\n\n[...middle of app prompt omitted for brevity...]\n\n${prompt.slice(-tailLength)}`;
  }

  private cleanOptimizedPrompt(optimized: string, fallbackPrompt: string): string {
    const strippedFence = optimized
      .replace(/```(?:text|markdown|md)?\s*([\s\S]*?)```/gi, '$1')
      .replace(/^\s*(?:optimized prompt|rewritten prompt|final prompt)\s*:\s*/i, '')
      .trim();
    const withoutWrappingQuotes = strippedFence
      .replace(/^["'`]+/, '')
      .replace(/["'`]+$/, '')
      .trim();
    const normalized = withoutWrappingQuotes.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    const refusalPattern = /\b(?:i can(?:not|'t)|i'm unable|i am unable|sorry)\b/i;

    if (normalized.length < 24 || refusalPattern.test(normalized)) {
      return fallbackPrompt;
    }

    return normalized;
  }

  private isOpenAIImageRequest(request: GeminiRequest): boolean {
    return request.imageGenerationModel === 'chatgpt-images-2-5';
  }

  private prepareImagePrompt(
    request: GeminiRequest & { maskImage?: ImageData },
    promptKind: ImagePromptKind = 'generation'
  ): string {
    const prompt = request.prompt || '';
    if (!prompt.trim() || ADAPTED_IMAGE_PROMPT_PATTERN.test(prompt)) return prompt;

    return adaptPromptForImageGenerationModel(
      prompt,
      request.imageGenerationModel || 'nano-banana',
      {
        mode: request.maskImage ? 'visual-edit' : 'generate-text',
        hasSourceImage: Boolean(request.images?.length),
        hasReferenceImages: Boolean(request.images && request.images.length > 1),
        promptKind
      }
    );
  }

  private async generateOpenAIImages(
    request: GeminiRequest & { numberOfImages?: number; maskImage?: ImageData }
  ): Promise<GeminiResponse> {
    this.emitProgress(request.generationConfig, 'generation', 5, 'Starting image model request...');
    const response = await this.executeWithRetry(() =>
      openAIImageRequest({
        model: OPENAI_IMAGE_MODEL,
        prompt: request.prompt,
        images: request.images,
        maskImage: request.maskImage,
        numberOfImages: request.numberOfImages || 1,
        generationConfig: request.generationConfig,
      }, { signal: request.generationConfig?.abortSignal })
    );
    this.emitProgress(request.generationConfig, 'image-transfer', 35, 'Receiving generated image...');

    const parsed = this.parseOpenAIResponse(response);
    this.emitProgress(request.generationConfig, 'image-transfer', 100, 'Image transfer complete.');
    this.emitProgress(request.generationConfig, 'complete', 100);
    return parsed;
  }

  private toImagePart(image: ImageData): GeminiContentPart {
    if (!image.referenceType) {
      return { inlineData: { mimeType: image.mimeType, data: image.base64 } };
    }
    return {
      inlineData: { mimeType: image.mimeType, data: image.base64 },
      imageMetadata: { referenceType: image.referenceType === 'mask' ? 'MASK' : 'BASE_IMAGE' },
    };
  }

  private buildContents(request: GeminiRequest): Array<{ role: 'user'; parts: GeminiContentPart[] }> {
    const parts: GeminiContentPart[] = [];
    const attachments = request.attachments || [];
    const hasNonImageAttachment = attachments.some((attachment) => !attachment.mimeType.startsWith('image/'));

    if (hasNonImageAttachment) {
      if (request.prompt) parts.push({ text: request.prompt });
      for (const attachment of attachments) {
        parts.push({ inlineData: { mimeType: attachment.mimeType, data: attachment.base64 } });
      }
      if (request.images) {
        for (const image of request.images) {
          parts.push(this.toImagePart(image));
        }
      }
    } else {
      if (attachments.length > 0) {
        for (const attachment of attachments) {
          parts.push({ inlineData: { mimeType: attachment.mimeType, data: attachment.base64 } });
        }
      }
      if (request.images) {
        for (const image of request.images) {
          parts.push(this.toImagePart(image));
        }
      }
      if (request.prompt) parts.push({ text: request.prompt });
    }

    return [{ role: 'user', parts }];
  }

  /** Build REST API generationConfig from our GenerationConfig type */
  private buildGenerationConfig(
    config: GenerationConfig | undefined,
    defaultModalities: Array<'TEXT' | 'IMAGE'>,
    model = this.model
  ): Record<string, any> {
    if (isNanoBanana3Model(model)) {
      return this.buildNanoBanana3GenerationConfig(config, defaultModalities);
    }
    const requestedModalities = config?.responseModalities || defaultModalities;
    const normalizedConfig = this.normalizeThinkingConfig(model, {
      ...(config || {}),
      responseModalities: requestedModalities,
    });

    const {
      abortSignal,
      responseFormat,
      openAI,
      imageConfig,
      responseModalities,
      thinkingConfig,
      onProgress,
      googleSearch: _googleSearch,
      ...rest
    } = normalizedConfig;
    const wantsImage = (responseModalities || requestedModalities).includes('IMAGE');
    const responseImageConfig = responseFormat?.image || imageConfig;
    const result: Record<string, any> = {
      ...rest,
    };
    if (!wantsImage && thinkingConfig && Object.keys(thinkingConfig).length > 0) {
      result.thinkingConfig = this.toGeminiThinkingConfig(thinkingConfig);
    }
    if (wantsImage && responseImageConfig) {
      if (this.usesResponseFormatImageConfig(model)) {
        result.responseFormat = {
          image: this.toGeminiImageResponseFormat(responseImageConfig)
        };
      } else {
        result.imageConfig = responseImageConfig;
      }
    }

    return result;
  }

  /**
   * Nano Banana 3 generateContent shape: responseModalities must name IMAGE
   * (an empty list means text only), imageConfig carries plain strings, and
   * thinking is controlled by thinkingLevel. maxOutputTokens is rejected for
   * image models, so it is never forwarded.
   */
  private buildNanoBanana3GenerationConfig(
    config: GenerationConfig | undefined,
    defaultModalities: Array<'TEXT' | 'IMAGE'>
  ): Record<string, any> {
    const {
      abortSignal: _abortSignal,
      responseFormat,
      openAI: _openAI,
      imageConfig,
      responseModalities,
      thinkingConfig,
      onProgress: _onProgress,
      maxOutputTokens: _maxOutputTokens,
      googleSearch: _googleSearch,
      ...rest
    } = config || {};
    const source = responseFormat?.image || imageConfig;
    const isUpscale = source?.task === 'upscale';
    const modalities = isUpscale ? ['IMAGE'] : responseModalities || defaultModalities;
    const result: Record<string, any> = { ...rest, responseModalities: modalities };

    const level = thinkingConfig?.thinkingLevel?.toUpperCase();
    if (level && !isUpscale) {
      // Nano Banana 3 accepts MINIMAL, MEDIUM and HIGH; thinking cannot be disabled.
      result.thinkingConfig = { thinkingLevel: level === 'LOW' ? 'MINIMAL' : level };
    }

    if (modalities.includes('IMAGE') && source) {
      const nextImageConfig: Record<string, string> = {};
      if (source.task) nextImageConfig.task = source.task === 'upscale' ? 'UPSCALE' : 'SVG_LAYERING';
      // Upscale keeps the input framing; a ratio is rejected with 400.
      if (source.aspectRatio && !isUpscale) nextImageConfig.aspectRatio = source.aspectRatio;
      if (source.imageSize) nextImageConfig.imageSize = source.imageSize;
      if (source.background) nextImageConfig.background = source.background.toUpperCase();
      if (Object.keys(nextImageConfig).length > 0) result.imageConfig = nextImageConfig;
    }

    return result;
  }

  private usesNonStreamingImageGeneration(model: string): boolean {
    return this.usesGemini3ImageApiShape(model) || isNanoBanana3Model(model);
  }

  private usesResponseFormatImageConfig(model: string): boolean {
    return this.usesGemini3ImageApiShape(model);
  }

  private usesGemini3ImageApiShape(model: string): boolean {
    const modelId = model.toLowerCase();
    return modelId.startsWith('gemini-3') && modelId.includes('image');
  }

  private toGeminiImageResponseFormat(imageConfig: ImageConfig): Record<string, any> {
    const responseImageConfig: Record<string, any> = { ...imageConfig };
    const aspectRatio = imageConfig.aspectRatio;
    const imageSize = imageConfig.imageSize;

    if (aspectRatio) {
      responseImageConfig.aspectRatio = GEMINI_IMAGE_RESPONSE_ASPECT_RATIO_MAP[aspectRatio] || aspectRatio;
    }
    if (imageSize) {
      responseImageConfig.imageSize = GEMINI_IMAGE_RESPONSE_SIZE_MAP[imageSize] || imageSize;
    }

    return responseImageConfig;
  }

  private toGeminiThinkingConfig(thinkingConfig: NonNullable<GenerationConfig['thinkingConfig']>): Record<string, any> {
    const next: Record<string, any> = { ...thinkingConfig };
    const thinkingLevel = thinkingConfig.thinkingLevel;

    if (typeof thinkingLevel === 'string') {
      next.thinkingLevel = GEMINI_THINKING_LEVEL_MAP[thinkingLevel] || thinkingLevel;
    }

    return next;
  }

  private normalizeThinkingConfig(model: string, config: GenerationConfig): GenerationConfig {
    const modelId = model.toLowerCase();
    const isGemini3 = modelId.startsWith('gemini-3');
    const isGemini25 = modelId.startsWith('gemini-2.5');

    if (!isGemini3 && !isGemini25) return config;

    const incomingThinking = config.thinkingConfig || {};
    const thinkingConfig: GenerationConfig['thinkingConfig'] = { ...incomingThinking };

    if (isGemini3) {
      if ('thinkingBudget' in thinkingConfig) {
        delete (thinkingConfig as { thinkingBudget?: number }).thinkingBudget;
      }
      if (
        !thinkingConfig.thinkingLevel ||
        thinkingConfig.thinkingLevel === 'minimal' ||
        thinkingConfig.thinkingLevel === 'low' ||
        thinkingConfig.thinkingLevel === 'MINIMAL' ||
        thinkingConfig.thinkingLevel === 'LOW'
      ) {
        thinkingConfig.thinkingLevel = 'medium';
      }
    } else {
      if ('thinkingLevel' in thinkingConfig) {
        delete (thinkingConfig as { thinkingLevel?: string }).thinkingLevel;
      }
      if (
        typeof thinkingConfig.thinkingBudget !== 'number' ||
        (thinkingConfig.thinkingBudget <= 0 && thinkingConfig.thinkingBudget !== -1)
      ) {
        thinkingConfig.thinkingBudget = -1;
      }
    }

    return { ...config, thinkingConfig };
  }

  private async executeWithRetry<T>(fn: () => Promise<T>): Promise<T> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error as Error;
        const errorMessage = lastError.message?.toLowerCase() || '';
        const isRetryable =
          errorMessage.includes('rate') ||
          errorMessage.includes('429') ||
          errorMessage.includes('500') ||
          errorMessage.includes('503') ||
          errorMessage.includes('timeout');

        if (isRetryable && attempt < this.maxRetries) {
          const delay = Math.min(1000 * Math.pow(2, attempt), 10000);
          await this.sleep(delay);
          continue;
        }

        throw new GeminiError(
          lastError.message || 'Request failed',
          (lastError as Error & { code?: string }).code,
          (lastError as Error & { status?: number }).status,
          lastError
        );
      }
    }

    throw lastError || new GeminiError('Request failed after retries');
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  private parseResponse(response: any): GeminiResponse {
    // Handle JSON array responses (streamGenerateContent without ?alt=sse)
    const chunks = Array.isArray(response) ? response : [response];

    const result: GeminiResponse = {
      text: null,
      images: [],
      finishReason: chunks[chunks.length - 1]?.candidates?.[0]?.finishReason
    };
    const thoughtImages: GeneratedImage[] = [];
    const sources = new Map<string, string>();
    const searchQueries = new Set<string>();

    for (const chunk of chunks) {
      if (chunk?.__groundingSkipped) result.groundingSkipped = true;
      const grounding = chunk?.candidates?.[0]?.groundingMetadata;
      for (const groundingChunk of grounding?.groundingChunks || []) {
        const web = groundingChunk?.web;
        if (typeof web?.uri === 'string' && /^https?:\/\//i.test(web.uri) && !sources.has(web.uri)) {
          sources.set(web.uri, typeof web.title === 'string' && web.title ? web.title : web.uri);
        }
      }
      for (const query of grounding?.webSearchQueries || []) {
        if (typeof query === 'string' && query.trim()) searchQueries.add(query.trim());
      }
      const parts = chunk.candidates?.[0]?.content?.parts || [];

      for (const part of parts) {
        const isThought = this.isThoughtPart(part);

        if (!isThought && 'text' in part && part.text) {
          result.text = (result.text || '') + part.text;
        }

        const imageData = part.inlineData || part.inline_data;
        if (imageData) {
          const mimeType = imageData.mimeType as ImageMimeType;
          const base64 = imageData.data as string;
          if (base64) {
            const generatedImage = {
              base64,
              mimeType,
              dataUrl: `data:${mimeType};base64,${base64}`
            };
            if (isThought) {
              thoughtImages.push(generatedImage);
            } else {
              result.images.push(generatedImage);
            }
          }
        }
      }
    }

    if (result.images.length === 0 && thoughtImages.length > 0) {
      result.images.push(thoughtImages[thoughtImages.length - 1]);
    }
    if (sources.size) result.sources = [...sources].slice(0, 8).map(([uri, title]) => ({ uri, title }));
    if (searchQueries.size) result.searchQueries = [...searchQueries].slice(0, 6);

    return result;
  }

  private parseOpenAIResponse(response: any): GeminiResponse {
    const outputFormat = response?.output_format || response?.outputFormat || 'png';
    const defaultMimeType = (outputFormat === 'jpeg' ? 'image/jpeg' : `image/${outputFormat}`) as ImageMimeType;
    const responseImages = Array.isArray(response?.images)
      ? response.images
      : Array.isArray(response?.data)
        ? response.data
        : [];
    const images: GeneratedImage[] = responseImages.length > 0
      ? responseImages
          .map((image: any): GeneratedImage | null => {
            const base64 = image?.base64 || image?.b64_json;
            if (!base64 || typeof base64 !== 'string') return null;
            const mimeType = (image?.mimeType || image?.mime_type || defaultMimeType) as ImageMimeType;
            return {
              base64,
              mimeType,
              dataUrl: image?.dataUrl || `data:${mimeType};base64,${base64}`,
            };
          })
          .filter((image: GeneratedImage | null): image is GeneratedImage => Boolean(image))
      : [];

    return {
      text: typeof response?.text === 'string' ? response.text : null,
      images,
      finishReason: response?.finishReason,
    };
  }

  private isThoughtPart(part: any): boolean {
    return part?.thought === true;
  }
}

// ============================================================================
// Singleton Instance & Factory
// ============================================================================

let serviceInstance: GeminiService | null = null;

export function initGeminiService(config: GeminiConfig = {}): GeminiService {
  serviceInstance = new GeminiService(config);
  return serviceInstance;
}

export function getGeminiService(): GeminiService {
  if (!serviceInstance) {
    throw new GeminiError('Gemini service not initialized. Call initGeminiService first.');
  }
  return serviceInstance;
}

export function isGeminiServiceInitialized(): boolean {
  return serviceInstance !== null;
}

export default GeminiService;
