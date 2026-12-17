import { buildGenerateContext } from '../lib/generateConversation';
/**
 * Generation Hook
 * Wires Gemini API service with app state for all generation features
 */

import { useCallback, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../store';
import { adaptImagePromptForModel, buildLocalizedVisualEditInstruction, generatePrompt, isMasterplanSiteContext, requestsNanoBanana3Transparency } from '../engine/promptEngine';
import { buildSitePlacementGuide } from '../services/siteContextService';
import {
  getGeminiService,
  isGeminiServiceInitialized,
  initGeminiService,
  ImageUtils,
  IMAGE_MODEL,
  GeminiResponse,
  ImageData,
  ImageEditRequest,
  GeneratedImage,
  AttachmentData,
  GenerationConfig,
  ImageConfig,
  TEXT_MODEL,
  type ImageGenerationProgress
} from '../services/geminiService';
import { getVideoGenerationService } from '../services/videoGenerationService';
import { classifyDocumentRole } from '../services/materialValidationPipeline';
import { createMaterialValidationService } from '../services/materialValidationService';
import { translateToEnglish, needsTranslation } from '../services/translationService';
import { translateDocument } from '../services/documentTranslationService';
import { convertCvBatch } from '../services/cvConversionService';
import { createBilingualContract } from '../services/bilingualContractService';
import {
  createGatewayTraceId,
  getImageEditGatewayErrorInfo,
  imageEditRequest,
  isGatewayAuthenticated,
  queueAppLogEvent,
  setActiveGenerationTraceId,
  type GatewayImageEditPng,
  type GatewayImageEditReference,
  type GatewayImageEditSource,
  type ImageEditOperation,
} from '../services/apiGateway';
import { isConvertApiConfigured } from '../services/convertApiService';
import { initializeILoveApi, isILoveApiConfigured } from '../services/iLoveApiService';
import { compressPdfBatch } from '../lib/pdfCompression';
import { getMaterialById } from '../lib/materialCatalog';
import { buildMaterialQueuePrompt } from '../lib/visualMaterialQueue';
import {
  applyVisualPostProduction,
  normalizeGeneratedImagesAspectRatio
} from '../lib/visualPostProcessing';
import {
  getVisualExtendCanvasLayout,
  scaleVisualExtendCanvasLayout,
  type VisualExtendCanvasLayout
} from '../lib/visualExtend';
import {
  buildInwardFeatherMatte,
  dilateEditableAlpha,
  getEditableAlphaBounds,
  getOpenAIEditFrameSize,
  planOpenAIFullFrameEdit,
} from '../lib/openAIImageEdit.js';
import {
  buildLocalizedVisualEditContract,
  hasUsableVisualSelection,
  isUsableVisualSelection,
  resolveVisualEditScope,
  visualEditRequiresSelection,
  type LocalizedVisualEditContract,
  type VisualEditScope,
} from '../lib/visualEditPolicy';
import { nanoid } from 'nanoid';
import { AI_SLOP_UPSCALE_IMAGE_MODEL, VISUAL_EDIT_IMAGE_MODEL, isVisualNanoBanana3Tool, VISUAL_TRANSLATE_OTHER, isNanoBanana3ExtremeAspectRatio, fallbackForExtremeAspectRatio, type AppState, type BilingualContractOutput, type CvConversionOutput, type CvConversionProgress, type DocumentTranslateOutput, type DocumentTranslateQueueItem, type GenerationMode, type GenerationProgressStage, type StyleReferenceRole, type TranslationProgress, type VideoGenerationProgress, type VisualSelectionShape, type XlsxTranslationStats } from '../types';

const TEXT_ONLY_MODES: GenerationMode[] = ['material-validation', 'document-translate', 'bilingual-contract', 'cv-convert'];
const RENDER_FORMAT_MODES: GenerationMode[] = ['render-3d', 'render-cad', 'render-sketch'];
const SOURCE_LOCKED_MODES: GenerationMode[] = [
  'render-3d',
  'scene-compose',
  'render-cad',
  'render-sketch',
  'masterplan',
  'exploded',
  'section',
  'angle-change',
  'multi-angle',
  'img-to-cad'
];
const STRICT_SOURCE_FIDELITY_MODES: GenerationMode[] = ['render-3d', 'render-cad', 'render-sketch', 'upscale'];
const RENDER_GENERATION_PIPELINE_MODES: GenerationMode[] = ['render-sketch'];
const TEMPORARY_AI_SERVICE_STATUSES = new Set([500, 502, 503, 504]);

type LocalizedImageEditErrorAlert = {
  tone: 'warning' | 'error';
  title: string;
  message: string;
};

const formatRetryDelay = (seconds: number | undefined): string => {
  if (seconds === undefined) return 'a moment';
  const boundedSeconds = Math.max(1, seconds);
  if (boundedSeconds < 60) return `${boundedSeconds} second${boundedSeconds === 1 ? '' : 's'}`;
  const minutes = Math.ceil(boundedSeconds / 60);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
};

const getLocalizedImageEditErrorAlert = (error: unknown): LocalizedImageEditErrorAlert | null => {
  const info = getImageEditGatewayErrorInfo(error);
  if (!info) return null;

  const retryDelay = formatRetryDelay(info.retryAfterSeconds);
  const requestReference = info.requestId
    ? ` If this continues, give support OpenAI request ID ${info.requestId}.`
    : '';

  switch (info.kind) {
    case 'gateway-concurrency-limit':
      return {
        tone: 'warning',
        title: 'Another image edit is still running',
        message: `Wait ${retryDelay} for the current edit to finish, then press Apply Edits again. Your original image was not changed.`,
      };
    case 'gateway-rate-limit':
      return {
        tone: 'warning',
        title: 'Image edit limit reached',
        message: `Wait ${retryDelay}, then press Apply Edits again. Your original image was not changed.`,
      };
    case 'upstream-rate-limit':
      return {
        tone: 'warning',
        title: 'OpenAI is temporarily rate-limiting image edits',
        message: `Wait ${retryDelay}, then press Apply Edits again. The app did not submit an automatic duplicate request and your original image was not changed.${requestReference}`,
      };
    case 'payload-too-large':
      return {
        tone: 'error',
        title: 'This image is too large to send for editing',
        message: 'Use a smaller source image or remove unnecessary reference images, then press Apply Edits again. Your original image was not changed.',
      };
    case 'invalid-request':
      return {
        tone: 'error',
        title: 'OpenAI could not process this selected edit',
        message: `${info.message} Adjust the selection or edit description, then press Apply Edits again. Your original image was not changed.${requestReference}`,
      };
    case 'authorization':
      return {
        tone: 'error',
        title: 'Image editing is not authorized',
        message: `The production OpenAI credentials or project permissions were rejected. Ask an administrator to check the OpenAI project, then try again.${requestReference}`,
      };
    case 'upstream-unavailable':
      return {
        tone: 'warning',
        title: 'OpenAI image editing is temporarily unavailable',
        message: `Wait ${retryDelay}, then press Apply Edits again. Your original image was not changed.${requestReference}`,
      };
    default:
      return {
        tone: 'error',
        title: 'The selected image edit failed',
        message: `${info.message} Your original image was not changed.${requestReference}`,
      };
  }
};

const estimateBase64Bytes = (base64: string): number => {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
};

const summarizeDataUrlForLog = (value: string | null | undefined) => {
  if (!value) return null;
  const match = value.match(/^data:([^;,]+)(?:;[^,]*)?,(.*)$/s);
  const payload = match?.[2] || '';
  return {
    present: true,
    mimeType: match?.[1] || null,
    chars: value.length,
    bytesApprox: payload ? estimateBase64Bytes(payload) : null,
  };
};

const summarizeImageDataForLog = (image: ImageData, index: number) => ({
  index,
  mimeType: image.mimeType,
  width: image.width ?? null,
  height: image.height ?? null,
  base64Chars: image.base64?.length || 0,
  bytesApprox: image.base64 ? estimateBase64Bytes(image.base64) : 0,
});

const summarizeAttachmentForLog = (attachment: AttachmentData, index: number) => ({
  index,
  name: attachment.name || null,
  mimeType: attachment.mimeType,
  base64Chars: attachment.base64?.length || 0,
  bytesApprox: attachment.base64 ? estimateBase64Bytes(attachment.base64) : 0,
});

const getGenerationLogRoute = (
  mode: GenerationMode,
  imageGenerationModel: AppState['imageGenerationModel'],
  videoState: AppState['workflow']['videoState']
) => {
  if (mode === 'video') {
    const videoProviders: Record<string, string> = {
      'kling-2.6': 'kling',
      'gemini-omni-1.1-flash': 'omni',
    };
    return {
      provider: videoProviders[videoState.model] || 'veo',
      model: videoState.model,
    };
  }

  if (mode === 'pdf-compression') {
    return { provider: 'pdf-compression', model: null };
  }

  if (imageGenerationModel === 'chatgpt-images-2-5' && !TEXT_ONLY_MODES.includes(mode)) {
    return { provider: 'openai', model: 'gpt-image-2.5-sunburst' };
  }

  return {
    provider: 'gemini',
    model: TEXT_ONLY_MODES.includes(mode) ? TEXT_MODEL : IMAGE_MODEL,
  };
};

const getErrorMetadata = (error: unknown): { status?: number; provider?: string } => {
  const seen = new Set<unknown>();
  const metadata: { status?: number; provider?: string } = {};

  const visit = (value: unknown, depth = 0) => {
    if (!value || depth > 4 || seen.has(value)) return;
    seen.add(value);

    if (typeof value === 'object') {
      const candidate = value as {
        status?: unknown;
        provider?: unknown;
        details?: unknown;
        cause?: unknown;
      };
      if (metadata.status === undefined && typeof candidate.status === 'number') {
        metadata.status = candidate.status;
      }
      if (metadata.provider === undefined && typeof candidate.provider === 'string') {
        metadata.provider = candidate.provider;
      }
      visit(candidate.details, depth + 1);
      visit(candidate.cause, depth + 1);
    }
  };

  visit(error);
  return metadata;
};

const isTemporaryAiServiceFailure = (error: unknown, message: string): boolean => {
  const { status, provider } = getErrorMetadata(error);
  const lowerMessage = message.toLowerCase();
  const isAuthOrConfigurationIssue =
    status === 401 ||
    status === 403 ||
    lowerMessage.includes('unauthorized') ||
    lowerMessage.includes('forbidden') ||
    lowerMessage.includes('api_key') ||
    lowerMessage.includes('api key') ||
    lowerMessage.includes('not configured');

  if (isAuthOrConfigurationIssue) return false;

  if (status !== undefined && TEMPORARY_AI_SERVICE_STATUSES.has(status)) {
    return provider === 'openai-image' || lowerMessage.includes('openai') || lowerMessage.includes('image api');
  }

  return (
    lowerMessage.includes('503') ||
    lowerMessage.includes('502') ||
    lowerMessage.includes('504') ||
    lowerMessage.includes('service unavailable') ||
    lowerMessage.includes('temporarily unavailable') ||
    lowerMessage.includes('overloaded') ||
    lowerMessage.includes('capacity') ||
    lowerMessage.includes('try again later') ||
    lowerMessage.includes('gateway timeout') ||
    lowerMessage.includes('timed out')
  );
};

const getTemporaryAiServiceAlertMessage = (error: unknown, message: string): string => {
  const { status } = getErrorMetadata(error);
  const lowerMessage = message.toLowerCase();

  if (status === 504 || lowerMessage.includes('timeout') || lowerMessage.includes('timed out')) {
    return 'The AI image service did not return in time. This is usually temporary, so please try again in a few minutes.';
  }

  return 'The request reached the app, but the AI image service returned a temporary availability error. This is usually an upstream service disruption, so please try again in a few minutes.';
};

const IMAGE_PIPELINE_PROGRESS_RANGES: Record<ImageGenerationProgress['phase'], [number, number]> = {
  'ai-middle-layer': [3, 28],
  generation: [28, 84],
  'image-transfer': [84, 90],
  complete: [98, 98],
};

const IMAGE_PIPELINE_STAGES: Record<ImageGenerationProgress['phase'], GenerationProgressStage> = {
  'ai-middle-layer': 'aiLayer',
  generation: 'generation',
  'image-transfer': 'transfer',
  complete: 'finalizing',
};

const SOURCE_FIDELITY_CONTRACT = [
  'Source fidelity contract: the first input image is the locked source reference.',
  'Preserve the camera, crop, perspective, horizon, field of view, room layout, structural geometry, major object count, object positions, wall/floor/ceiling boundaries, signage blocks, openings, stairs, columns, railings, furniture, planting, and graphic placements.',
  'Do not invent a different design, move architectural elements, replace the scene, or use style/lighting instructions as permission to redraw the composition.',
  'If any user instruction conflicts with the source image, follow the source image.'
].join(' ');

const ISOLATED_BACKGROUND_REQUEST_PATTERN = /(?:transparent|transparente|alpha|png)\s+(?:background|fondo)|(?:background|fondo)\s+(?:transparent|transparente)|(?:no|without|remove)\s+(?:background|fondo)|sin\s+fondo|fondo\s+transparente|png\s+transparente/i;
const ISOLATED_ASSET_PATTERN = /\b(emoji|emojis|emoticon|emoticono|emoticonos|emote|sticker|stickers|icon|icons|icono|iconos|avatar|badge|badges|cutout|cut-out)\b/i;

const ISOLATED_ASSET_OUTPUT_INSTRUCTION = [
  'Isolated asset output:',
  'The selected image models do not provide real alpha transparency, so use a clean pure white background instead.',
  'Do not render a checkerboard pattern, gray transparency grid, photo backdrop, shadow box, or visible scene background.',
  'Keep the subject centered with clean anti-aliased edges and a tight icon/sticker-safe silhouette.'
].join(' ');

const shouldUseIsolatedAssetOutput = (prompt: string): boolean => {
  const normalized = prompt.trim();
  if (!normalized) return false;
  return ISOLATED_BACKGROUND_REQUEST_PATTERN.test(normalized) || ISOLATED_ASSET_PATTERN.test(normalized);
};

const loadCanvasImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image for canvas processing.'));
    img.src = src;
  });

const generatedImageFromDataUrl = (dataUrl: string): GeneratedImage => {
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/);
  return {
    dataUrl,
    mimeType: (match?.[1] as GeneratedImage['mimeType']) || 'image/png',
    base64: match?.[2] || dataUrl.split(',')[1] || ''
  };
};

const normalizeGatewayImageEditReference = async (
  image: ImageData | null
): Promise<GatewayImageEditReference | null> => {
  if (!image) return null;
  if (image.mimeType === 'image/png' || image.mimeType === 'image/jpeg' || image.mimeType === 'image/webp') {
    return {
      base64: image.base64,
      mimeType: image.mimeType,
      width: image.width,
      height: image.height,
    };
  }

  const converted = await ImageUtils.convertImageFormat(image, 'image/png');
  if (converted.mimeType !== 'image/png') {
    throw new Error('The selected reference image could not be converted to PNG for OpenAI Image Edit.');
  }
  return {
    base64: converted.base64,
    mimeType: 'image/png',
    width: converted.width,
    height: converted.height,
  };
};

/** Scene Compose cut-outs by source image and label, newest last. */
const SCENE_CUTOUT_CACHE_LIMIT = 30;
const sceneCutoutCache = new Map<string, string>();
const rememberSceneCutout = (key: string, dataUrl: string) => {
  sceneCutoutCache.delete(key);
  sceneCutoutCache.set(key, dataUrl);
  while (sceneCutoutCache.size > SCENE_CUTOUT_CACHE_LIMIT) {
    const oldest = sceneCutoutCache.keys().next().value;
    if (oldest === undefined) break;
    sceneCutoutCache.delete(oldest);
  }
};

/** True when a cut-out kept a visible subject, not a blank transparent frame. */
const cutoutHasSubject = async (dataUrl: string): Promise<boolean> => {
  const img = await loadCanvasImage(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return true;
  ctx.drawImage(img, 0, 0, 64, 64);
  const data = ctx.getImageData(0, 0, 64, 64).data;
  let visible = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 16) visible += 1;
  }
  return visible / (64 * 64) >= 0.01;
};

const pickFinalImage = (images?: GeneratedImage[]): GeneratedImage | null => {
  if (!images || images.length === 0) return null;
  return images[images.length - 1];
};

const OPENAI_SELECTION_ALPHA_THRESHOLD = 16;
/** Above this encoded size the whole-frame edit source is sent as JPEG. */
const OPENAI_EDIT_SOURCE_PNG_BUDGET_BYTES = 8 * 1024 * 1024;
const VISUAL_EXTEND_SEAM_MIN_PX = 18;
const VISUAL_EXTEND_SEAM_MAX_PX = 96;
const VISUAL_EXTEND_SEAM_RATIO = 0.018;

/**
 * Everything needed to map one GPT Images 2.5 whole-frame result back onto the
 * untouched source image. `providerAlpha` is the dilated editable plane that
 * was actually sent, in source pixels.
 */
type FullFrameEditLayout = {
  sourceWidth: number;
  sourceHeight: number;
  requestWidth: number;
  requestHeight: number;
  /** Null on whole-frame runs, where the returned frame replaces the source. */
  providerAlpha: Uint8ClampedArray | null;
  compositeFeather: number;
};

/**
 * Legal GPT Images 2.5 request canvas for a whole source frame. Shared by the
 * outpaint and non-masked provider routes so every OpenAI request lands on the
 * same multiple-of-16 grid with the same aspect fidelity.
 */
const getPreciseEditSize = (width: number, height: number) =>
  getOpenAIEditFrameSize(width, height);


const renderVisualSelectionSnapshot = async (
  sourceDataUrl: string,
  shapes: VisualSelectionShape[]
): Promise<{
  canvas: HTMLCanvasElement;
  editableAlpha: Uint8ClampedArray;
  width: number;
  height: number;
} | null> => {
  const usableShapes = shapes.filter(isUsableVisualSelection);
  if (usableShapes.length === 0) return null;
  const source = await loadCanvasImage(sourceDataUrl);
  const width = source.naturalWidth || source.width;
  const height = source.naturalHeight || source.height;
  if (width < 2 || height < 2) return null;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to rasterize the current selection.');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#fff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  usableShapes.forEach((shape) => {
    if (shape.type === 'rect') {
      const x = Math.min(shape.start.x, shape.end.x);
      const y = Math.min(shape.start.y, shape.end.y);
      const rectWidth = Math.abs(shape.end.x - shape.start.x);
      const rectHeight = Math.abs(shape.end.y - shape.start.y);
      if (rectWidth >= 1 && rectHeight >= 1) ctx.fillRect(x, y, rectWidth, rectHeight);
      return;
    }
    if (shape.type === 'lasso') {
      if (shape.points.length < 3) return;
      ctx.beginPath();
      ctx.moveTo(shape.points[0].x, shape.points[0].y);
      shape.points.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
      ctx.closePath();
      ctx.fill();
      return;
    }
    if (shape.points.length === 0) return;
    const brushSize = Math.max(1, shape.brushSize || 1);
    ctx.lineWidth = brushSize;
    if (shape.points.length === 1) {
      ctx.beginPath();
      ctx.arc(shape.points[0].x, shape.points[0].y, brushSize / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(shape.points[0].x, shape.points[0].y);
    shape.points.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
    ctx.stroke();
  });

  const pixels = ctx.getImageData(0, 0, width, height).data;
  const editableAlpha = new Uint8ClampedArray(width * height);
  let selectedPixels = 0;
  for (let index = 0, pixel = 0; pixel < pixels.length; index += 1, pixel += 4) {
    const alpha = clampByte(pixels[pixel] * (pixels[pixel + 3] / 255));
    editableAlpha[index] = alpha;
    if (alpha >= OPENAI_SELECTION_ALPHA_THRESHOLD) selectedPixels += 1;
  }
  if (selectedPixels === 0) return null;
  return { canvas, editableAlpha, width, height };
};

const alphaToMaskCanvas = (
  alpha: Uint8ClampedArray,
  width: number,
  height: number
): HTMLCanvasElement => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to create the localized edit mask.');
  const imageData = ctx.createImageData(width, height);
  for (let index = 0, pixel = 0; index < alpha.length; index += 1, pixel += 4) {
    imageData.data[pixel] = 255;
    imageData.data[pixel + 1] = 255;
    imageData.data[pixel + 2] = 255;
    imageData.data[pixel + 3] = alpha[index];
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
};

const prepareFullFrameOpenAIEditInputs = async (
  sourceDataUrl: string,
  selectionSnapshot: {
    editableAlpha: Uint8ClampedArray;
    width: number;
    height: number;
  } | null,
  contract: LocalizedVisualEditContract,
  featherAmount: number,
  editOutsideSelection: boolean
): Promise<{
  sourceImage: GatewayImageEditSource;
  selectionMask: GatewayImageEditPng;
  selectionStats: {
    selectedPixels: number;
    selectedRatio: number;
    userSelectedPixels: number;
    userSelectedRatio: number;
    providerEditablePixels: number;
    providerEditableRatio: number;
  };
  layout: FullFrameEditLayout;
}> => {
  const source = await loadCanvasImage(sourceDataUrl);
  const sourceWidth = source.naturalWidth || source.width;
  const sourceHeight = source.naturalHeight || source.height;
  if (selectionSnapshot && (
    sourceWidth !== selectionSnapshot.width ||
    sourceHeight !== selectionSnapshot.height ||
    selectionSnapshot.editableAlpha.length !== sourceWidth * sourceHeight
  )) {
    throw new Error('The current selection no longer matches the source image. Select the area again.');
  }

  // The Background tool edits everything the user did not select, so the
  // canonical editable plane is inverted before anything else consumes it.
  const drawnAlpha = selectionSnapshot?.editableAlpha ?? null;
  const editableAlpha = drawnAlpha && editOutsideSelection
    ? Uint8ClampedArray.from(drawnAlpha, (value) => 255 - value)
    : drawnAlpha;

  const selectionBounds = editableAlpha
    ? getEditableAlphaBounds(editableAlpha, sourceWidth, sourceHeight)
    : null;
  if (editableAlpha && !selectionBounds) {
    throw new Error('Select a visible area before applying this edit.');
  }

  const frame = getOpenAIEditFrameSize(sourceWidth, sourceHeight);
  const plan = selectionBounds
    ? planOpenAIFullFrameEdit({
        sourceWidth,
        sourceHeight,
        selectionBounds,
        operation: contract.operation,
        featherAmount,
        editOutsideSelection,
      })
    : frame && { requestWidth: frame.width, requestHeight: frame.height, providerExpansion: 0, compositeFeather: 0 };
  if (!plan) {
    throw new Error('GPT Images 2.5 cannot edit this image because its aspect ratio is more extreme than 3:1.');
  }

  // OpenAI documents the mask as guidance rather than a hard boundary and
  // recommends erring generous so the model has room to blend shadows,
  // reflections and soft edges. The composite ramp lives in that overscan.
  const providerAlpha = editableAlpha
    ? dilateEditableAlpha(editableAlpha, sourceWidth, sourceHeight, plan.providerExpansion)
    : null;

  const sourceCanvas = document.createElement('canvas');
  sourceCanvas.width = plan.requestWidth;
  sourceCanvas.height = plan.requestHeight;
  const sourceCtx = sourceCanvas.getContext('2d');
  if (!sourceCtx) throw new Error('Failed to prepare the source image for GPT Images 2.5.');
  sourceCtx.imageSmoothingEnabled = true;
  sourceCtx.imageSmoothingQuality = 'high';
  // The whole frame is sent, so the model keeps the camera, perspective,
  // lighting and style of the real scene while it fills the editable region.
  sourceCtx.fillStyle = '#ffffff';
  sourceCtx.fillRect(0, 0, plan.requestWidth, plan.requestHeight);
  sourceCtx.drawImage(source, 0, 0, plan.requestWidth, plan.requestHeight);

  const providerMaskCanvas = alphaToMaskCanvas(
    providerAlpha ?? new Uint8ClampedArray(sourceWidth * sourceHeight).fill(255),
    sourceWidth,
    sourceHeight
  );
  const requestMaskCanvas = document.createElement('canvas');
  requestMaskCanvas.width = plan.requestWidth;
  requestMaskCanvas.height = plan.requestHeight;
  const requestMaskCtx = requestMaskCanvas.getContext('2d');
  if (!requestMaskCtx) throw new Error('Failed to prepare the GPT Images 2.5 selection mask.');
  requestMaskCtx.imageSmoothingEnabled = true;
  requestMaskCtx.imageSmoothingQuality = 'high';
  requestMaskCtx.drawImage(providerMaskCanvas, 0, 0, plan.requestWidth, plan.requestHeight);

  // Transmitted convention: opaque white means editable. The gateway inverts it
  // into OpenAI's alpha-zero-is-editable mask, so the plane is flattened here
  // and never depends on canvas alpha surviving PNG serialization.
  const requestMaskPixels = requestMaskCtx.getImageData(0, 0, plan.requestWidth, plan.requestHeight);
  let providerEditablePixels = 0;
  for (let pixel = 0; pixel < requestMaskPixels.data.length; pixel += 4) {
    const value = clampByte(requestMaskPixels.data[pixel] * (requestMaskPixels.data[pixel + 3] / 255));
    requestMaskPixels.data[pixel] = value;
    requestMaskPixels.data[pixel + 1] = value;
    requestMaskPixels.data[pixel + 2] = value;
    requestMaskPixels.data[pixel + 3] = 255;
    if (value >= OPENAI_SELECTION_ALPHA_THRESHOLD) providerEditablePixels += 1;
  }
  requestMaskCtx.putImageData(requestMaskPixels, 0, 0);

  // A whole-frame 4K PNG is tens of megabytes to upload, which dominates the
  // round trip. Protected pixels never come back from the provider anyway, so
  // once the lossless encode gets large the frame is sent as high-quality JPEG.
  let encodedSourceDataUrl = sourceCanvas.toDataURL('image/png');
  if (estimateBase64Bytes(encodedSourceDataUrl.split(',')[1] || '') > OPENAI_EDIT_SOURCE_PNG_BUDGET_BYTES) {
    encodedSourceDataUrl = sourceCanvas.toDataURL('image/jpeg', 0.95);
  }
  const sourceData = ImageUtils.dataUrlToImageData(encodedSourceDataUrl);
  const maskData = ImageUtils.dataUrlToImageData(requestMaskCanvas.toDataURL('image/png'));
  if (!sourceData || !maskData) throw new Error('Failed to serialize the GPT Images 2.5 edit inputs.');
  const requestPixels = plan.requestWidth * plan.requestHeight;
  const sourcePixels = sourceWidth * sourceHeight;

  return {
    sourceImage: {
      base64: sourceData.base64,
      mimeType: sourceData.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png',
      width: plan.requestWidth,
      height: plan.requestHeight,
    },
    selectionMask: {
      base64: maskData.base64,
      mimeType: 'image/png',
      width: plan.requestWidth,
      height: plan.requestHeight,
    },
    selectionStats: {
      selectedPixels: providerEditablePixels,
      selectedRatio: providerEditablePixels / Math.max(requestPixels, 1),
      userSelectedPixels: selectionBounds?.selectedPixels ?? sourcePixels,
      userSelectedRatio: (selectionBounds?.selectedPixels ?? sourcePixels) / Math.max(sourcePixels, 1),
      providerEditablePixels,
      providerEditableRatio: providerEditablePixels / Math.max(requestPixels, 1),
    },
    layout: {
      sourceWidth,
      sourceHeight,
      requestWidth: plan.requestWidth,
      requestHeight: plan.requestHeight,
      providerAlpha,
      compositeFeather: plan.compositeFeather,
    },
  };
};

const renderPngDataUrlAtSize = async (
  imageDataUrl: string,
  width: number,
  height: number,
  options: { fill?: string } = {}
): Promise<string> => {
  const image = await loadCanvasImage(imageDataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to prepare image for GPT Images 2.5 edit.');

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (options.fill) {
    ctx.fillStyle = options.fill;
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.clearRect(0, 0, width, height);
  }
  ctx.drawImage(image, 0, 0, width, height);

  return canvas.toDataURL('image/png');
};

const prepareGenericOpenAIEditInputs = async (
  sourceDataUrl: string,
  editableMaskDataUrl: string
) => {
  const sourceImage = await loadCanvasImage(sourceDataUrl);
  const width = sourceImage.naturalWidth || sourceImage.width;
  const height = sourceImage.naturalHeight || sourceImage.height;
  const size = getPreciseEditSize(width, height);
  if (!size) {
    throw new Error('The image aspect ratio is too extreme for GPT Images 2.5 editing.');
  }

  const sourcePng = await renderPngDataUrlAtSize(sourceDataUrl, size.width, size.height, { fill: '#ffffff' });
  const maskPng = await renderPngDataUrlAtSize(editableMaskDataUrl, size.width, size.height);
  const sourceImageData = ImageUtils.dataUrlToImageData(sourcePng);
  const maskImageData = ImageUtils.dataUrlToImageData(maskPng);
  if (!sourceImageData || !maskImageData) {
    throw new Error('Failed to prepare source image and selection mask for GPT Images 2.5 edit.');
  }

  return {
    sourceImage: {
      base64: sourceImageData.base64,
      mimeType: 'image/png' as const,
      width: size.width,
      height: size.height,
    },
    maskImage: {
      base64: maskImageData.base64,
      mimeType: 'image/png' as const,
      width: size.width,
      height: size.height,
    },
  };
};

const getVisualExtendMaskDataUrl = (
  layout: VisualExtendCanvasLayout,
  openAIAlphaMask: boolean
): string => {
  const canvas = document.createElement('canvas');
  canvas.width = layout.targetWidth;
  canvas.height = layout.targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to prepare outpaint mask.');

  const imageData = ctx.createImageData(layout.targetWidth, layout.targetHeight);
  const pixels = imageData.data;
  const sourceX1 = layout.offsetX;
  const sourceY1 = layout.offsetY;
  const sourceX2 = layout.offsetX + layout.sourceWidth;
  const sourceY2 = layout.offsetY + layout.sourceHeight;
  const seamWidth = openAIAlphaMask ? getVisualExtendSeamWidth(layout.sourceWidth, layout.sourceHeight) : 0;
  const hasLeftExtension = sourceX1 > 0;
  const hasRightExtension = sourceX2 < layout.targetWidth;
  const hasTopExtension = sourceY1 > 0;
  const hasBottomExtension = sourceY2 < layout.targetHeight;

  for (let y = 0; y < layout.targetHeight; y += 1) {
    for (let x = 0; x < layout.targetWidth; x += 1) {
      const insideSource = x >= sourceX1 && x < sourceX2 && y >= sourceY1 && y < sourceY2;
      const pixel = (y * layout.targetWidth + x) * 4;
      if (openAIAlphaMask) {
        const seamDistance = insideSource
          ? getVisualExtendSourceEdgeDistance(x, y, {
              sourceX1,
              sourceY1,
              sourceX2,
              sourceY2,
              hasLeftExtension,
              hasRightExtension,
              hasTopExtension,
              hasBottomExtension,
            })
          : 0;
        const protectedAlpha = insideSource && seamDistance < seamWidth
          ? clampByte(smoothStep(0, seamWidth, seamDistance) * 255)
          : insideSource
            ? 255
            : 0;
        pixels[pixel] = 255;
        pixels[pixel + 1] = 255;
        pixels[pixel + 2] = 255;
        pixels[pixel + 3] = protectedAlpha;
      } else {
        const value = insideSource ? 0 : 255;
        pixels[pixel] = value;
        pixels[pixel + 1] = value;
        pixels[pixel + 2] = value;
        pixels[pixel + 3] = 255;
      }
    }
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
};

const getVisualExtendSeamWidth = (sourceWidth: number, sourceHeight: number): number =>
  Math.round(Math.min(
    VISUAL_EXTEND_SEAM_MAX_PX,
    Math.max(
      VISUAL_EXTEND_SEAM_MIN_PX,
      Math.max(sourceWidth, sourceHeight) * VISUAL_EXTEND_SEAM_RATIO
    ),
    Math.max(1, Math.min(sourceWidth, sourceHeight) * 0.16)
  ));

const getVisualExtendSourceEdgeDistance = (
  x: number,
  y: number,
  edges: {
    sourceX1: number;
    sourceY1: number;
    sourceX2: number;
    sourceY2: number;
    hasLeftExtension: boolean;
    hasRightExtension: boolean;
    hasTopExtension: boolean;
    hasBottomExtension: boolean;
  }
): number => {
  let distance = Number.POSITIVE_INFINITY;
  if (edges.hasLeftExtension) distance = Math.min(distance, x - edges.sourceX1);
  if (edges.hasRightExtension) distance = Math.min(distance, edges.sourceX2 - 1 - x);
  if (edges.hasTopExtension) distance = Math.min(distance, y - edges.sourceY1);
  if (edges.hasBottomExtension) distance = Math.min(distance, edges.sourceY2 - 1 - y);
  return distance;
};

const prepareVisualExtendOutpaintInputs = async (
  sourceDataUrl: string,
  extend: AppState['workflow']['visualExtend'],
  imageGenerationModel: AppState['imageGenerationModel']
): Promise<{ sourceImage: ImageData; maskImage: ImageData; layout: VisualExtendCanvasLayout }> => {
  const source = await loadCanvasImage(sourceDataUrl);
  const sourceWidth = source.naturalWidth || source.width;
  const sourceHeight = source.naturalHeight || source.height;
  if (!sourceWidth || !sourceHeight) {
    throw new Error('Failed to read the source image size for extension.');
  }

  let layout = getVisualExtendCanvasLayout(extend, { width: sourceWidth, height: sourceHeight });
  if (!layout.extended) {
    throw new Error('Choose an extension direction or target ratio before generating.');
  }

  if (imageGenerationModel === 'chatgpt-images-2-5') {
    const preciseSize = getPreciseEditSize(layout.targetWidth, layout.targetHeight);
    if (!preciseSize) {
      throw new Error('This extension is too wide or tall for GPT Images 2.5. Reduce the amount or switch Extend to Nano Banana.');
    }
    layout = scaleVisualExtendCanvasLayout(layout, preciseSize.width, preciseSize.height);
  }

  const sourceCanvas = document.createElement('canvas');
  sourceCanvas.width = layout.targetWidth;
  sourceCanvas.height = layout.targetHeight;
  const sourceCtx = sourceCanvas.getContext('2d');
  if (!sourceCtx) throw new Error('Failed to prepare outpaint source canvas.');

  sourceCtx.clearRect(0, 0, layout.targetWidth, layout.targetHeight);
  sourceCtx.imageSmoothingEnabled = true;
  sourceCtx.imageSmoothingQuality = 'high';
  sourceCtx.drawImage(
    source,
    layout.offsetX,
    layout.offsetY,
    layout.sourceWidth,
    layout.sourceHeight
  );

  const sourceImageData = ImageUtils.dataUrlToImageData(sourceCanvas.toDataURL('image/png'));
  const maskImageData = ImageUtils.dataUrlToImageData(
    getVisualExtendMaskDataUrl(layout, imageGenerationModel === 'chatgpt-images-2-5')
  );
  if (!sourceImageData || !maskImageData) {
    throw new Error('Failed to prepare outpaint source and mask images.');
  }

  return {
    sourceImage: {
      ...sourceImageData,
      mimeType: 'image/png',
      width: layout.targetWidth,
      height: layout.targetHeight,
    },
    maskImage: {
      ...maskImageData,
      mimeType: 'image/png',
      width: layout.targetWidth,
      height: layout.targetHeight,
    },
    layout,
  };
};

const compositeVisualExtendResult = async (
  sourceDataUrl: string,
  generated: GeneratedImage,
  layout: VisualExtendCanvasLayout
): Promise<GeneratedImage> => {
  const [source, generatedImage] = await Promise.all([
    loadCanvasImage(sourceDataUrl),
    loadCanvasImage(generated.dataUrl)
  ]);

  const width = generatedImage.naturalWidth || generatedImage.width;
  const height = generatedImage.naturalHeight || generatedImage.height;
  if (!width || !height) return generated;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return generated;

  ctx.drawImage(generatedImage, 0, 0, width, height);
  const scaleX = width / Math.max(layout.targetWidth, 1);
  const scaleY = height / Math.max(layout.targetHeight, 1);
  const sourceX = Math.round(layout.offsetX * scaleX);
  const sourceY = Math.round(layout.offsetY * scaleY);
  const sourceWidth = Math.round(layout.sourceWidth * scaleX);
  const sourceHeight = Math.round(layout.sourceHeight * scaleY);
  const sourceLayer = document.createElement('canvas');
  sourceLayer.width = width;
  sourceLayer.height = height;
  const sourceCtx = sourceLayer.getContext('2d');
  if (!sourceCtx) return generated;

  sourceCtx.imageSmoothingEnabled = true;
  sourceCtx.imageSmoothingQuality = 'high';
  sourceCtx.drawImage(
    source,
    sourceX,
    sourceY,
    sourceWidth,
    sourceHeight
  );
  const restoreMask = getVisualExtendSourceRestoreMask(width, height, {
    x: sourceX,
    y: sourceY,
    width: sourceWidth,
    height: sourceHeight,
  });
  if (restoreMask) {
    sourceCtx.globalCompositeOperation = 'destination-in';
    sourceCtx.drawImage(restoreMask, 0, 0);
    sourceCtx.globalCompositeOperation = 'source-over';
  }
  ctx.drawImage(sourceLayer, 0, 0);

  const dataUrl = canvas.toDataURL('image/png');
  const imageData = ImageUtils.dataUrlToImageData(dataUrl);
  return imageData
    ? {
        ...imageData,
        mimeType: 'image/png',
        dataUrl,
      }
    : generated;
};

const getVisualExtendSourceRestoreMask = (
  canvasWidth: number,
  canvasHeight: number,
  sourceRect: { x: number; y: number; width: number; height: number }
): HTMLCanvasElement | null => {
  if (sourceRect.width <= 0 || sourceRect.height <= 0) return null;

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = canvasWidth;
  maskCanvas.height = canvasHeight;
  const maskCtx = maskCanvas.getContext('2d');
  if (!maskCtx) return null;

  const sourceX1 = Math.max(0, sourceRect.x);
  const sourceY1 = Math.max(0, sourceRect.y);
  const sourceX2 = Math.min(canvasWidth, sourceRect.x + sourceRect.width);
  const sourceY2 = Math.min(canvasHeight, sourceRect.y + sourceRect.height);
  const hasLeftExtension = sourceX1 > 0;
  const hasRightExtension = sourceX2 < canvasWidth;
  const hasTopExtension = sourceY1 > 0;
  const hasBottomExtension = sourceY2 < canvasHeight;
  const seamWidth = getVisualExtendSeamWidth(sourceX2 - sourceX1, sourceY2 - sourceY1);
  const imageData = maskCtx.createImageData(canvasWidth, canvasHeight);
  const pixels = imageData.data;

  for (let y = sourceY1; y < sourceY2; y += 1) {
    for (let x = sourceX1; x < sourceX2; x += 1) {
      const seamDistance = getVisualExtendSourceEdgeDistance(x, y, {
        sourceX1,
        sourceY1,
        sourceX2,
        sourceY2,
        hasLeftExtension,
        hasRightExtension,
        hasTopExtension,
        hasBottomExtension,
      });
      const restoreAlpha = seamDistance < seamWidth
        ? clampByte(smoothStep(0, seamWidth, seamDistance) * 255)
        : 255;
      const pixel = (y * canvasWidth + x) * 4;
      pixels[pixel] = 255;
      pixels[pixel + 1] = 255;
      pixels[pixel + 2] = 255;
      pixels[pixel + 3] = restoreAlpha;
    }
  }

  maskCtx.putImageData(imageData, 0, 0);
  return maskCanvas;
};

/**
 * Tools that run as a GPT Images 2.5 masked edit against the whole frame.
 * `background` inverts the drawn selection; `adjust` and `extend` keep their
 * own geometry pipelines.
 */
const OPENAI_MASKED_EDIT_TOOLS = new Set([
  'select',
  'material',
  'lighting',
  'object',
  'sky',
  'people',
  'remove',
  'replace',
  'background',
]);

const drawMaskImageData = (
  mask: HTMLImageElement,
  width: number,
  height: number,
  options: { invert?: boolean; alphaMask?: boolean } = {}
): HTMLCanvasElement | null => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(mask, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);
  const pixels = imageData.data;
  for (let index = 0; index < pixels.length; index += 4) {
    const luminance = (pixels[index] + pixels[index + 1] + pixels[index + 2]) / 3;
    const value = options.invert ? 255 - luminance : luminance;
    pixels[index] = options.alphaMask ? 255 : value;
    pixels[index + 1] = options.alphaMask ? 255 : value;
    pixels[index + 2] = options.alphaMask ? 255 : value;
    pixels[index + 3] = options.alphaMask ? value : 255;
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
};

const clampByte = (value: number): number => Math.max(0, Math.min(255, Math.round(value)));

const smoothStep = (edge0: number, edge1: number, value: number): number => {
  if (edge0 === edge1) return value >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

const alphaToCanvas = (alpha: Uint8ClampedArray, width: number, height: number): HTMLCanvasElement | null => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const imageData = ctx.createImageData(width, height);
  const pixels = imageData.data;
  for (let index = 0, pixel = 0; index < alpha.length; index += 1, pixel += 4) {
    pixels[pixel] = 255;
    pixels[pixel + 1] = 255;
    pixels[pixel + 2] = 255;
    pixels[pixel + 3] = alpha[index];
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
};

const blurAlpha = (
  alpha: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number
): Uint8ClampedArray => {
  if (radius <= 0) return alpha;
  const sourceCanvas = alphaToCanvas(alpha, width, height);
  if (!sourceCanvas) return alpha;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return alpha;
  ctx.clearRect(0, 0, width, height);
  ctx.filter = `blur(${Math.max(0, Math.round(radius))}px)`;
  ctx.drawImage(sourceCanvas, 0, 0);
  ctx.filter = 'none';
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const out = new Uint8ClampedArray(width * height);
  for (let index = 0, pixel = 0; index < out.length; index += 1, pixel += 4) {
    out[index] = pixels[pixel + 3];
  }
  return out;
};

const getSelectionAlpha = (
  mask: HTMLImageElement,
  width: number,
  height: number,
  invert = false
): Uint8ClampedArray | null => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(mask, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const alpha = new Uint8ClampedArray(width * height);
  for (let index = 0, pixel = 0; index < alpha.length; index += 1, pixel += 4) {
    const luminance = ((pixels[pixel] + pixels[pixel + 1] + pixels[pixel + 2]) / 3) * (pixels[pixel + 3] / 255);
    alpha[index] = clampByte(invert ? 255 - luminance : luminance);
  }
  return alpha;
};

const buildSeamlessCompositeMatte = (
  sourcePixels: Uint8ClampedArray,
  editedPixels: Uint8ClampedArray,
  selectionAlpha: Uint8ClampedArray,
  width: number,
  height: number,
  featherAmount: number
): Uint8ClampedArray => {
  const longEdge = Math.max(width, height);
  const normalizedFeather = Math.min(100, Math.max(0, featherAmount)) / 100;
  const coreAlpha = new Uint8ClampedArray(width * height);
  const transitionAlpha = new Uint8ClampedArray(width * height);
  let selectedCount = 0;
  let coreCount = 0;

  for (let index = 0, pixel = 0; index < coreAlpha.length; index += 1, pixel += 4) {
    const selection = selectionAlpha[index] / 255;
    if (selection <= 0.01) continue;
    selectedCount += 1;

    const redDelta = Math.abs(editedPixels[pixel] - sourcePixels[pixel]);
    const greenDelta = Math.abs(editedPixels[pixel + 1] - sourcePixels[pixel + 1]);
    const blueDelta = Math.abs(editedPixels[pixel + 2] - sourcePixels[pixel + 2]);
    const colorDistance = Math.sqrt((redDelta * redDelta + greenDelta * greenDelta + blueDelta * blueDelta) / 3);
    const maxDelta = Math.max(redDelta, greenDelta, blueDelta, colorDistance);
    const coreValue = clampByte(smoothStep(24, 68, maxDelta) * selection * 255);
    const transitionValue = clampByte(smoothStep(13, 42, maxDelta) * selection * 255);
    coreAlpha[index] = coreValue;
    transitionAlpha[index] = transitionValue;
    if (coreValue > 24) coreCount += 1;
  }

  const coreFeather = Math.round(Math.min(28, Math.max(5, longEdge * (0.002 + normalizedFeather * 0.005))));
  const transitionFeather = Math.round(Math.min(42, Math.max(8, longEdge * (0.003 + normalizedFeather * 0.007))));
  const selectionFeather = Math.round(Math.min(36, Math.max(6, longEdge * (0.0025 + normalizedFeather * 0.006))));
  const softCore = blurAlpha(coreAlpha, width, height, coreFeather);
  const outerCore = blurAlpha(coreAlpha, width, height, transitionFeather);
  const softSelection = blurAlpha(selectionAlpha, width, height, selectionFeather);
  const useSelectionFallback = coreCount < Math.max(48, selectedCount * 0.002);
  const matte = new Uint8ClampedArray(width * height);

  for (let index = 0; index < matte.length; index += 1) {
    if (useSelectionFallback) {
      matte[index] = softSelection[index];
      continue;
    }
    const core = Math.max(coreAlpha[index], Math.min(255, softCore[index] * 1.2));
    const transition = Math.min(transitionAlpha[index], Math.min(255, outerCore[index] * 1.1));
    const selectionGuard = Math.min(255, Math.max(selectionAlpha[index], softSelection[index] * 0.55));
    const value = Math.max(core, transition);
    matte[index] = clampByte(Math.min(selectionGuard, value));
  }

  return matte;
};

const getPixelLuminance = (pixels: Uint8ClampedArray, pixel: number): number =>
  pixels[pixel] * 0.2126 + pixels[pixel + 1] * 0.7152 + pixels[pixel + 2] * 0.0722;

const getPixelOffset = (x: number, y: number, width: number): number =>
  (y * width + x) * 4;

const getClampedLuminance = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number
): number => {
  const safeX = Math.min(width - 1, Math.max(0, x));
  const safeY = Math.min(height - 1, Math.max(0, y));
  return getPixelLuminance(pixels, getPixelOffset(safeX, safeY, width));
};

const getLuminanceEdgeStrength = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number
): number => {
  const horizontal = getClampedLuminance(pixels, width, height, x + 1, y) -
    getClampedLuminance(pixels, width, height, x - 1, y);
  const vertical = getClampedLuminance(pixels, width, height, x, y + 1) -
    getClampedLuminance(pixels, width, height, x, y - 1);
  return Math.hypot(horizontal, vertical) / Math.SQRT2;
};

const getPixelMaxDelta = (
  sourcePixels: Uint8ClampedArray,
  editedPixels: Uint8ClampedArray,
  pixel: number
): number => {
  const redDelta = Math.abs(editedPixels[pixel] - sourcePixels[pixel]);
  const greenDelta = Math.abs(editedPixels[pixel + 1] - sourcePixels[pixel + 1]);
  const blueDelta = Math.abs(editedPixels[pixel + 2] - sourcePixels[pixel + 2]);
  const colorDistance = Math.sqrt((redDelta * redDelta + greenDelta * greenDelta + blueDelta * blueDelta) / 3);
  return Math.max(redDelta, greenDelta, blueDelta, colorDistance);
};

const buildSelectionBoundaryAlpha = (
  selectionAlpha: Uint8ClampedArray,
  width: number,
  height: number,
  featherAmount: number
): Uint8ClampedArray => {
  const longEdge = Math.max(width, height);
  const normalizedFeather = Math.min(100, Math.max(0, featherAmount)) / 100;
  const boundaryRadius = Math.round(Math.min(54, Math.max(8, longEdge * (0.004 + normalizedFeather * 0.008))));
  const softSelection = blurAlpha(selectionAlpha, width, height, boundaryRadius);
  const boundaryAlpha = new Uint8ClampedArray(selectionAlpha.length);

  for (let index = 0; index < boundaryAlpha.length; index += 1) {
    const edgeDistance = Math.min(softSelection[index], 255 - softSelection[index]);
    const band = smoothStep(2, 52, edgeDistance) * (1 - smoothStep(154, 238, edgeDistance));
    boundaryAlpha[index] = clampByte(band * 255);
  }

  return boundaryAlpha;
};

const buildBoundaryArtifactSuppression = (
  sourcePixels: Uint8ClampedArray,
  editedPixels: Uint8ClampedArray,
  matte: Uint8ClampedArray,
  boundaryAlpha: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray => {
  const longEdge = Math.max(width, height);
  const candidates = new Uint8ClampedArray(matte.length);

  for (let index = 0, pixel = 0; index < candidates.length; index += 1, pixel += 4) {
    const boundary = boundaryAlpha[index] / 255;
    if (boundary <= 0.03 || matte[index] < 10) continue;

    const sourceLuma = getPixelLuminance(sourcePixels, pixel);
    const editedLuma = getPixelLuminance(editedPixels, pixel);
    const maxDelta = getPixelMaxDelta(sourcePixels, editedPixels, pixel);
    const lumaDelta = Math.abs(editedLuma - sourceLuma);
    const darkDrop = sourceLuma - editedLuma;

    const darkStroke = smoothStep(18, 54, darkDrop) * (1 - smoothStep(92, 138, editedLuma));
    const hardTrace = smoothStep(58, 116, maxDelta) * smoothStep(18, 72, lumaDelta) * 0.48;
    const artifactStrength = Math.max(darkStroke, hardTrace) * smoothStep(24, 62, maxDelta) * boundary;
    candidates[index] = clampByte(artifactStrength * 255);
  }

  const densityRadius = Math.round(Math.min(7, Math.max(3, longEdge * 0.0018)));
  const localDensity = blurAlpha(candidates, width, height, densityRadius);
  const expanded = blurAlpha(candidates, width, height, 1);
  const suppression = new Uint8ClampedArray(matte.length);

  for (let index = 0; index < suppression.length; index += 1) {
    const thinness = 1 - smoothStep(82, 168, localDensity[index]);
    const strength = Math.max(candidates[index], expanded[index] * 0.72) * thinness;
    suppression[index] = clampByte(strength);
  }

  return suppression;
};

const buildEdgeRegistrationSuppression = (
  sourcePixels: Uint8ClampedArray,
  editedPixels: Uint8ClampedArray,
  matte: Uint8ClampedArray,
  selectionAlpha: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray => {
  const candidates = new Uint8ClampedArray(matte.length);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const matteValue = matte[index];
      if (matteValue < 12 || selectionAlpha[index] < 8) continue;

      const pixel = getPixelOffset(x, y, width);
      const maxDelta = getPixelMaxDelta(sourcePixels, editedPixels, pixel);
      if (maxDelta < 24) continue;

      const sourceEdge = getLuminanceEdgeStrength(sourcePixels, width, height, x, y);
      const editedEdge = getLuminanceEdgeStrength(editedPixels, width, height, x, y);
      const newEditedEdge = smoothStep(18, 54, editedEdge) * (1 - smoothStep(10, 34, sourceEdge));
      const lostSourceEdge = smoothStep(18, 54, sourceEdge) * (1 - smoothStep(10, 34, editedEdge));
      const edgeMismatch = Math.max(newEditedEdge, lostSourceEdge);
      if (edgeMismatch <= 0.02) continue;

      const deltaWeight = smoothStep(24, 82, maxDelta);
      const matteWeight = 1 - smoothStep(218, 255, matteValue);
      candidates[index] = clampByte(edgeMismatch * deltaWeight * Math.max(0.35, matteWeight) * 255);
    }
  }

  const expanded = blurAlpha(candidates, width, height, 1);
  const suppression = new Uint8ClampedArray(matte.length);
  for (let index = 0; index < suppression.length; index += 1) {
    suppression[index] = clampByte(Math.max(candidates[index], expanded[index] * 0.58) * 0.84);
  }
  return suppression;
};

const buildMaskBoundaryTraceSuppression = (
  selectionAlpha: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray => {
  const candidates = new Uint8ClampedArray(selectionAlpha.length);
  const horizontalInsideBand = new Uint8ClampedArray(selectionAlpha.length);

  const boostHorizontalInsideBand = (index: number, value: number) => {
    horizontalInsideBand[index] = Math.max(horizontalInsideBand[index], clampByte(value));
  };

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const center = selectionAlpha[index];
      let neighborDelta = center > 0 && center < 255 ? 255 : 0;
      let verticalNeighborDelta = neighborDelta;

      if (x > 0) neighborDelta = Math.max(neighborDelta, Math.abs(center - selectionAlpha[index - 1]));
      if (x < width - 1) neighborDelta = Math.max(neighborDelta, Math.abs(center - selectionAlpha[index + 1]));
      if (y > 0) {
        const topDelta = Math.abs(center - selectionAlpha[index - width]);
        neighborDelta = Math.max(neighborDelta, topDelta);
        verticalNeighborDelta = Math.max(verticalNeighborDelta, topDelta);
      }
      if (y < height - 1) {
        const bottomDelta = Math.abs(center - selectionAlpha[index + width]);
        neighborDelta = Math.max(neighborDelta, bottomDelta);
        verticalNeighborDelta = Math.max(verticalNeighborDelta, bottomDelta);
      }

      const boundaryStrength = smoothStep(24, 190, neighborDelta);
      if (boundaryStrength > 0) {
        candidates[index] = clampByte(boundaryStrength * 255);
      }

      const horizontalBoundaryStrength = smoothStep(24, 190, verticalNeighborDelta);
      if (horizontalBoundaryStrength <= 0 || center <= 8) continue;

      const edgeBoost = horizontalBoundaryStrength * 255;
      if (y > 0 && selectionAlpha[index - width] + 16 < center) {
        boostHorizontalInsideBand(index, edgeBoost);
        if (y < height - 1 && selectionAlpha[index + width] > 8) {
          boostHorizontalInsideBand(index + width, edgeBoost);
        }
      }
      if (y < height - 1 && selectionAlpha[index + width] + 16 < center) {
        boostHorizontalInsideBand(index, edgeBoost);
        if (y > 0 && selectionAlpha[index - width] > 8) {
          boostHorizontalInsideBand(index - width, edgeBoost);
        }
      }
    }
  }

  const tightBand = blurAlpha(candidates, width, height, 1);
  const softBand = blurAlpha(candidates, width, height, 2);
  const horizontalSoftBand = blurAlpha(horizontalInsideBand, width, height, 1);
  const suppression = new Uint8ClampedArray(selectionAlpha.length);
  for (let index = 0; index < suppression.length; index += 1) {
    suppression[index] = clampByte(Math.max(
      candidates[index],
      tightBand[index] * 0.92,
      softBand[index] * 0.45,
      horizontalInsideBand[index],
      horizontalSoftBand[index] * 0.56
    ));
  }
  return suppression;
};

const estimateSeamColorOffset = (
  sourcePixels: Uint8ClampedArray,
  editedPixels: Uint8ClampedArray,
  matte: Uint8ClampedArray
): { red: number; green: number; blue: number } => {
  let red = 0;
  let green = 0;
  let blue = 0;
  let weight = 0;
  for (let index = 0, pixel = 0; index < matte.length; index += 1, pixel += 4) {
    const alpha = matte[index];
    if (alpha < 10 || alpha > 150) continue;
    const redDelta = Math.abs(editedPixels[pixel] - sourcePixels[pixel]);
    const greenDelta = Math.abs(editedPixels[pixel + 1] - sourcePixels[pixel + 1]);
    const blueDelta = Math.abs(editedPixels[pixel + 2] - sourcePixels[pixel + 2]);
    const maxDelta = Math.max(redDelta, greenDelta, blueDelta);
    if (maxDelta > 36) continue;
    const sampleWeight = (1 - smoothStep(10, 150, alpha)) * (1 - smoothStep(16, 36, maxDelta));
    if (sampleWeight <= 0) continue;
    red += (sourcePixels[pixel] - editedPixels[pixel]) * sampleWeight;
    green += (sourcePixels[pixel + 1] - editedPixels[pixel + 1]) * sampleWeight;
    blue += (sourcePixels[pixel + 2] - editedPixels[pixel + 2]) * sampleWeight;
    weight += sampleWeight;
  }

  if (weight < 80) return { red: 0, green: 0, blue: 0 };
  return {
    red: Math.max(-18, Math.min(18, red / weight)),
    green: Math.max(-18, Math.min(18, green / weight)),
    blue: Math.max(-18, Math.min(18, blue / weight)),
  };
};

const getGuidanceMaskFeatherRadius = (width: number, height: number, featherAmount: number): number => {
  const longEdge = Math.max(width, height);
  const normalizedFeather = Math.min(100, Math.max(0, featherAmount)) / 100;
  const radius = longEdge * (0.006 + normalizedFeather * 0.028);
  return Math.round(Math.min(96, Math.max(4, radius)));
};

const createGuidanceMaskDataUrl = async (
  maskDataUrl: string,
  featherAmount: number
): Promise<string> => {
  const mask = await loadCanvasImage(maskDataUrl);
  const width = mask.naturalWidth || mask.width;
  const height = mask.naturalHeight || mask.height;
  if (!width || !height) return maskDataUrl;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return maskDataUrl;

  const radius = getGuidanceMaskFeatherRadius(width, height, featherAmount);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  ctx.filter = `blur(${radius}px)`;
  ctx.drawImage(mask, 0, 0, width, height);
  ctx.filter = 'none';

  return canvas.toDataURL('image/png');
};

/**
 * Nano Banana 3 Blend: how far past the selection the model may paint so it
 * can finish an object (a fly's head, a chair leg) that crosses the edge.
 */
const getNanoBanana3BlendMarginPx = (width: number, height: number): number =>
  Math.round(Math.min(160, Math.max(18, Math.max(width, height) * 0.04)));

/** Grows a white-on-black selection mask outward by roughly `radius` pixels. */
const createDilatedMaskDataUrl = async (maskDataUrl: string, radius: number): Promise<string> => {
  const mask = await loadCanvasImage(maskDataUrl);
  const width = mask.naturalWidth || mask.width;
  const height = mask.naturalHeight || mask.height;
  if (!width || !height) return maskDataUrl;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return maskDataUrl;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  // A blur spreads the selection; thresholding it low turns the spread into
  // a solid band, i.e. a dilation.
  ctx.filter = `blur(${Math.max(1, Math.round(radius / 2))}px)`;
  ctx.drawImage(mask, 0, 0, width, height);
  ctx.filter = 'none';
  const imageData = ctx.getImageData(0, 0, width, height);
  const pixels = imageData.data;
  for (let pixel = 0; pixel < pixels.length; pixel += 4) {
    const value = (pixels[pixel] + pixels[pixel + 1] + pixels[pixel + 2]) / 3 > 6 ? 255 : 0;
    pixels[pixel] = value;
    pixels[pixel + 1] = value;
    pixels[pixel + 2] = value;
    pixels[pixel + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
};

/** Blurs a single-channel 0-255 map with the canvas filter. */
const blurAlphaMap = (alpha: Uint8ClampedArray, width: number, height: number, radius: number): Uint8ClampedArray => {
  if (radius <= 0) return alpha;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return alpha;
  const imageData = ctx.createImageData(width, height);
  for (let index = 0, pixel = 0; index < alpha.length; index += 1, pixel += 4) {
    imageData.data[pixel] = alpha[index];
    imageData.data[pixel + 1] = alpha[index];
    imageData.data[pixel + 2] = alpha[index];
    imageData.data[pixel + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const outCtx = out.getContext('2d');
  if (!outCtx) return alpha;
  outCtx.fillStyle = '#000';
  outCtx.fillRect(0, 0, width, height);
  outCtx.filter = `blur(${radius}px)`;
  outCtx.drawImage(canvas, 0, 0);
  const pixels = outCtx.getImageData(0, 0, width, height).data;
  const result = new Uint8ClampedArray(alpha.length);
  for (let index = 0, pixel = 0; index < result.length; index += 1, pixel += 4) result[index] = pixels[pixel];
  return result;
};

/**
 * Composites a Nano Banana 3 Blend edit. Inside the selection the edit is
 * kept in full; in the margin around it, only pixels the model actually
 * changed are kept (the part of a new object or its shadow that crosses the
 * edge), faded out towards the margin's outer border. Untouched margin
 * pixels stay the original, so nothing else shifts.
 */
const compositeNanoBanana3BlendResult = async (
  sourceDataUrl: string,
  generated: GeneratedImage,
  selectedMaskDataUrl: string,
  marginMaskDataUrl: string
): Promise<GeneratedImage> => {
  const [source, generatedImage, selectedMask, marginMask] = await Promise.all([
    loadCanvasImage(sourceDataUrl),
    loadCanvasImage(generated.dataUrl),
    loadCanvasImage(selectedMaskDataUrl),
    loadCanvasImage(marginMaskDataUrl),
  ]);
  const width = source.naturalWidth || source.width;
  const height = source.naturalHeight || source.height;
  if (!width || !height) return generated;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const editCanvas = document.createElement('canvas');
  editCanvas.width = width;
  editCanvas.height = height;
  const editCtx = editCanvas.getContext('2d');
  if (!ctx || !editCtx) return generated;
  ctx.drawImage(source, 0, 0, width, height);
  editCtx.drawImage(generatedImage, 0, 0, width, height);

  const selection = getSelectionAlpha(selectedMask, width, height);
  const margin = getSelectionAlpha(marginMask, width, height);
  if (!selection || !margin) return generated;
  const marginPx = getNanoBanana3BlendMarginPx(width, height);
  // Soft selection edge (a couple of pixels) so the outline never shows.
  const softSelection = blurAlphaMap(selection, width, height, Math.max(1, Math.round(marginPx / 24)));
  // Allowed zone fades to zero at the margin's outer border.
  const allowed = blurAlphaMap(margin, width, height, Math.max(2, Math.round(marginPx / 4)));

  const sourceData = ctx.getImageData(0, 0, width, height);
  const editedData = editCtx.getImageData(0, 0, width, height);
  const sourcePixels = sourceData.data;
  const editedPixels = editedData.data;

  // Where the model changed something meaningful, closed and feathered so
  // an object's soft edge and shadow come along without speckle.
  const change = new Uint8ClampedArray(width * height);
  for (let index = 0, pixel = 0; index < change.length; index += 1, pixel += 4) {
    if (margin[index] < 128) continue;
    change[index] = clampByte(255 * smoothStep(14, 38, getPixelMaxDelta(sourcePixels, editedPixels, pixel)));
  }
  const changeSoft = blurAlphaMap(change, width, height, Math.max(1, Math.round(marginPx / 30)));

  for (let index = 0, pixel = 0; index < change.length; index += 1, pixel += 4) {
    const inside = softSelection[index] / 255;
    const outside = Math.min(1, (changeSoft[index] / 255) * 1.8) * (allowed[index] / 255);
    const alpha = Math.max(inside, outside);
    if (alpha <= 0.004) continue;
    const inverse = 1 - alpha;
    sourcePixels[pixel] = clampByte(sourcePixels[pixel] * inverse + editedPixels[pixel] * alpha);
    sourcePixels[pixel + 1] = clampByte(sourcePixels[pixel + 1] * inverse + editedPixels[pixel + 1] * alpha);
    sourcePixels[pixel + 2] = clampByte(sourcePixels[pixel + 2] * inverse + editedPixels[pixel + 2] * alpha);
    sourcePixels[pixel + 3] = clampByte(sourcePixels[pixel + 3] * inverse + editedPixels[pixel + 3] * alpha);
  }
  ctx.putImageData(sourceData, 0, 0);
  return generatedImageFromDataUrl(canvas.toDataURL('image/png'));
};

const createEditableMaskDataUrl = async (maskDataUrl: string, invert: boolean, alphaMask = false): Promise<string> => {
  if (!invert && !alphaMask) return maskDataUrl;
  const mask = await loadCanvasImage(maskDataUrl);
  const width = mask.naturalWidth || mask.width;
  const height = mask.naturalHeight || mask.height;
  if (!width || !height) return maskDataUrl;
  return drawMaskImageData(mask, width, height, { invert, alphaMask })?.toDataURL('image/png') || maskDataUrl;
};

const createOpenAIEditableMaskDataUrl = async (
  maskDataUrl: string,
  editOutsideSelection: boolean
): Promise<string> => {
  const mask = await loadCanvasImage(maskDataUrl);
  const width = mask.naturalWidth || mask.width;
  const height = mask.naturalHeight || mask.height;
  if (!width || !height) return maskDataUrl;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return maskDataUrl;

  ctx.drawImage(mask, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);
  const pixels = imageData.data;
  for (let index = 0; index < pixels.length; index += 4) {
    const luminance = ((pixels[index] + pixels[index + 1] + pixels[index + 2]) / 3) * (pixels[index + 3] / 255);
    const selectedAlpha = clampByte(luminance <= 6 ? 0 : luminance);
    const protectedAlpha = editOutsideSelection
      ? selectedAlpha
      : 255 - selectedAlpha;
    pixels[index] = 255;
    pixels[index + 1] = 255;
    pixels[index + 2] = 255;
    pixels[index + 3] = protectedAlpha;
  }
  ctx.putImageData(imageData, 0, 0);

  return canvas.toDataURL('image/png');
};

const createSceneComposePlacementGuideDataUrl = async (
  sourceDataUrl: string,
  references: AppState['workflow']['sceneInsertionReferences']
): Promise<string | null> => {
  const placedReferences = references.filter((reference) => Boolean(reference.placement));
  if (placedReferences.length === 0) return null;

  const source = await loadCanvasImage(sourceDataUrl);
  const width = source.naturalWidth || source.width;
  const height = source.naturalHeight || source.height;
  if (!width || !height) return null;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);

  const shortEdge = Math.min(width, height);
  const radiusScale = placedReferences.length === 1 ? 0.2 : 0.15;
  const radiusX = Math.min(width * 0.32, Math.max(96, shortEdge * radiusScale * 1.25));
  const radiusY = Math.min(height * 0.28, Math.max(72, shortEdge * radiusScale * 0.9));

  placedReferences.forEach((reference) => {
    if (!reference.placement) return;
    const x = Math.min(Math.max(reference.placement.x, 0), 1) * width;
    const y = Math.min(Math.max(reference.placement.y, 0), 1) * height;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(radiusX, radiusY);
    const gradient = ctx.createRadialGradient(0, 0, 0.05, 0, 0, 1);
    gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
    gradient.addColorStop(0.42, 'rgba(255, 255, 255, 0.9)');
    gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });

  return canvas.toDataURL('image/png');
};

const getVisualMaskMode = (
  activeVisualTool: string,
  shouldUseSelectionMask: boolean,
  editOutsideSelection: boolean
): ImageEditRequest['maskMode'] | undefined => {
  if (!shouldUseSelectionMask) return undefined;
  return editOutsideSelection ? 'strict' : 'guided';
};

const materialPreviewToImageData = async (previewUrl: string, fallbackUrl?: string): Promise<ImageData | null> => {
  try {
    let preview: HTMLImageElement;
    try {
      preview = await loadCanvasImage(previewUrl);
    } catch {
      if (!fallbackUrl || fallbackUrl === previewUrl) return null;
      preview = await loadCanvasImage(fallbackUrl);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(preview, 0, 0, canvas.width, canvas.height);
    return ImageUtils.dataUrlToImageData(canvas.toDataURL('image/png'));
  } catch {
    return null;
  }
};

/**
 * Draws numbered light-source markers onto a downscaled copy of the source.
 * The copy is attached as a reference so the model can see which door, window
 * or fixture each marker sits on; the edited image itself never has markers.
 */
const buildLightingGuideImage = async (
  sourceDataUrl: string,
  points: Array<{ x: number; y: number }>
): Promise<ImageData | null> => {
  const source = await loadCanvasImage(sourceDataUrl);
  const naturalWidth = source.naturalWidth || source.width;
  const naturalHeight = source.naturalHeight || source.height;
  const scale = Math.min(1, 1536 / Math.max(naturalWidth, naturalHeight));
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, width, height);
  const radius = Math.max(14, Math.round(Math.min(width, height) * 0.025));
  points.forEach((point, index) => {
    const cx = point.x * width;
    const cy = point.y * height;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.9, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(251, 191, 36, 0.28)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#f59e0b';
    ctx.fill();
    ctx.lineWidth = Math.max(3, radius * 0.22);
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${Math.round(radius * 1.1)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(index + 1), cx, cy + 1);
  });
  return ImageUtils.dataUrlToImageData(canvas.toDataURL('image/jpeg', 0.9));
};

/** Raised when the provider hands back the selection unrendered. */
class UnrenderedEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnrenderedEditError';
  }
}

/**
 * Maps one GPT Images 2.5 whole-frame result back onto the source image.
 *
 * gpt-image-2.5-sunburst re-renders the entire canvas even when a mask is supplied, and
 * OpenAI explicitly does not guarantee that protected pixels come back
 * byte-identical. Compositing the returned frame over the original through the
 * dilated selection is what turns "mostly preserved" into "exactly preserved":
 * generated pixels inside the selection, source pixels everywhere else, and a
 * feathered ramp in the dilated overscan so no seam is visible.
 *
 * This step never rejects a result. Whatever the model produced inside the
 * selection is what the user gets.
 */
const compositeFullFrameVisualEditResult = async (
  sourceDataUrl: string,
  generated: GeneratedImage,
  layout: FullFrameEditLayout
): Promise<GeneratedImage> => {
  const [source, generatedImage] = await Promise.all([
    loadCanvasImage(sourceDataUrl),
    loadCanvasImage(generated.dataUrl),
  ]);
  const sourceWidth = source.naturalWidth || source.width;
  const sourceHeight = source.naturalHeight || source.height;
  if (sourceWidth !== layout.sourceWidth || sourceHeight !== layout.sourceHeight) {
    throw new Error('The source image changed while the edit was running. The result was not applied.');
  }

  const outputCanvas = document.createElement('canvas');
  outputCanvas.width = sourceWidth;
  outputCanvas.height = sourceHeight;
  const outputCtx = outputCanvas.getContext('2d');
  if (!outputCtx) throw new Error('Failed to composite the GPT Images 2.5 edit.');

  // Whole-frame runs (People / Auto, Quick Remove) deliberately regenerate the
  // entire scene, so the returned frame is the result — there is nothing to
  // composite it through.
  if (!layout.providerAlpha) {
    outputCtx.imageSmoothingEnabled = true;
    outputCtx.imageSmoothingQuality = 'high';
    outputCtx.drawImage(generatedImage, 0, 0, sourceWidth, sourceHeight);
    return {
      ...generated,
      ...generatedImageFromDataUrl(outputCanvas.toDataURL('image/png')),
    };
  }

  outputCtx.drawImage(source, 0, 0, sourceWidth, sourceHeight);
  const sourceData = outputCtx.getImageData(0, 0, sourceWidth, sourceHeight);

  const generatedCanvas = document.createElement('canvas');
  generatedCanvas.width = sourceWidth;
  generatedCanvas.height = sourceHeight;
  const generatedCtx = generatedCanvas.getContext('2d');
  if (!generatedCtx) throw new Error('Failed to read the GPT Images 2.5 edit.');
  generatedCtx.imageSmoothingEnabled = true;
  generatedCtx.imageSmoothingQuality = 'high';
  // The request canvas is within a fraction of a percent of the source aspect
  // ratio, so this inverse scale restores the original geometry exactly. Drawn
  // on a cleared canvas first so the provider's own alpha is still readable.
  generatedCtx.clearRect(0, 0, sourceWidth, sourceHeight);
  generatedCtx.drawImage(generatedImage, 0, 0, sourceWidth, sourceHeight);
  const generatedData = generatedCtx.getImageData(0, 0, sourceWidth, sourceHeight);

  // gpt-image-2.5-sunburst shows itself the masked area as an erased hole and sometimes
  // hands that hole straight back — either as alpha 0, or painted flat black.
  // Copying either into the frame destroys the very region the user selected,
  // so measure the selection before trusting the result.
  const sourceProbe = sourceData.data;
  const generatedProbe = generatedData.data;
  let editablePixels = 0;
  let unrenderedPixels = 0;
  for (let index = 0, pixel = 0; index < layout.providerAlpha.length; index += 1, pixel += 4) {
    if (layout.providerAlpha[index] < OPENAI_SELECTION_ALPHA_THRESHOLD) continue;
    editablePixels += 1;
    const alpha = generatedProbe[pixel + 3];
    if (alpha < 8) {
      unrenderedPixels += 1;
      continue;
    }
    const generatedIsBlack = generatedProbe[pixel] < 10 &&
      generatedProbe[pixel + 1] < 10 &&
      generatedProbe[pixel + 2] < 10;
    const sourceIsBlack = sourceProbe[pixel] < 40 &&
      sourceProbe[pixel + 1] < 40 &&
      sourceProbe[pixel + 2] < 40;
    if (generatedIsBlack && !sourceIsBlack) unrenderedPixels += 1;
  }
  const unrenderedRatio = unrenderedPixels / Math.max(editablePixels, 1);
  if (unrenderedRatio > 0.5) {
    throw new UnrenderedEditError(
      `GPT Images 2.5 returned the selected area unrendered: ${Math.round(unrenderedRatio * 100)}% of it came back ` +
      `${unrenderedPixels === 0 ? 'empty' : 'blank'} instead of edited. Your image was left unchanged.`
    );
  }
  // Anything the provider left transparent now falls back to the original
  // rather than compositing as black.
  const flattenCtx = generatedCanvas.getContext('2d');
  if (!flattenCtx) throw new Error('Failed to read the GPT Images 2.5 edit.');
  flattenCtx.globalCompositeOperation = 'destination-over';
  flattenCtx.drawImage(source, 0, 0, sourceWidth, sourceHeight);
  flattenCtx.globalCompositeOperation = 'source-over';
  const flattened = flattenCtx.getImageData(0, 0, sourceWidth, sourceHeight);
  generatedData.data.set(flattened.data);

  // The ramp lives inside the dilated overscan, so the user's own selection is
  // carried at full generated strength and protected pixels stay untouched.
  const matte = buildInwardFeatherMatte(
    layout.providerAlpha,
    sourceWidth,
    sourceHeight,
    layout.compositeFeather
  );

  const sourcePixels = sourceData.data;
  const generatedPixels = generatedData.data;
  for (let index = 0, pixel = 0; index < matte.length; index += 1, pixel += 4) {
    const weight = matte[index];
    if (weight === 0) continue;
    if (weight === 255) {
      sourcePixels[pixel] = generatedPixels[pixel];
      sourcePixels[pixel + 1] = generatedPixels[pixel + 1];
      sourcePixels[pixel + 2] = generatedPixels[pixel + 2];
      continue;
    }
    const alpha = weight / 255;
    const inverse = 1 - alpha;
    sourcePixels[pixel] = sourcePixels[pixel] * inverse + generatedPixels[pixel] * alpha;
    sourcePixels[pixel + 1] = sourcePixels[pixel + 1] * inverse + generatedPixels[pixel + 1] * alpha;
    sourcePixels[pixel + 2] = sourcePixels[pixel + 2] * inverse + generatedPixels[pixel + 2] * alpha;
  }
  outputCtx.putImageData(sourceData, 0, 0);

  return {
    ...generated,
    ...generatedImageFromDataUrl(outputCanvas.toDataURL('image/png')),
  };
};

const compositeVisualEditResult = async (
  sourceDataUrl: string,
  generated: GeneratedImage,
  selectedMaskDataUrl: string,
  editOutsideSelection: boolean,
  options: { seamless?: boolean; featherAmount?: number } = {}
): Promise<GeneratedImage> => {
  const [source, generatedImage, selectedMask] = await Promise.all([
    loadCanvasImage(sourceDataUrl),
    loadCanvasImage(generated.dataUrl),
    loadCanvasImage(selectedMaskDataUrl)
  ]);

  const width = source.naturalWidth || source.width;
  const height = source.naturalHeight || source.height;
  if (!width || !height) return generated;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return generated;
  ctx.drawImage(source, 0, 0, width, height);

  const editCanvas = document.createElement('canvas');
  editCanvas.width = width;
  editCanvas.height = height;
  const editCtx = editCanvas.getContext('2d');
  if (!editCtx) return generated;
  editCtx.drawImage(generatedImage, 0, 0, width, height);

  if (options.seamless) {
    const selectionAlpha = getSelectionAlpha(selectedMask, width, height, editOutsideSelection);
    if (!selectionAlpha) return generated;
    const featherAmount = options.featherAmount ?? 55;
    const sourceImageData = ctx.getImageData(0, 0, width, height);
    const editedImageData = editCtx.getImageData(0, 0, width, height);
    const matte = buildSeamlessCompositeMatte(
      sourceImageData.data,
      editedImageData.data,
      selectionAlpha,
      width,
      height,
      featherAmount
    );
    const boundaryAlpha = buildSelectionBoundaryAlpha(
      selectionAlpha,
      width,
      height,
      featherAmount
    );
    const seamOffset = estimateSeamColorOffset(sourceImageData.data, editedImageData.data, matte);
    const sourcePixels = sourceImageData.data;
    const editedPixels = editedImageData.data;
    const boundaryArtifactSuppression = buildBoundaryArtifactSuppression(
      sourcePixels,
      editedPixels,
      matte,
      boundaryAlpha,
      width,
      height
    );
    const edgeRegistrationSuppression = buildEdgeRegistrationSuppression(
      sourcePixels,
      editedPixels,
      matte,
      selectionAlpha,
      width,
      height
    );
    const maskBoundaryTraceSuppression = buildMaskBoundaryTraceSuppression(
      selectionAlpha,
      width,
      height
    );

    for (let index = 0, pixel = 0; index < matte.length; index += 1, pixel += 4) {
      const matteValue = matte[index];
      if (matteValue < 8) continue;
      const maxDelta = getPixelMaxDelta(sourcePixels, editedPixels, pixel);
      if (matteValue < 160 && maxDelta < 22) continue;
      const confidence = Math.max(smoothStep(14, 48, maxDelta), smoothStep(120, 232, matteValue));
      const artifactSuppression = Math.max(
        Math.min(
          0.985,
          Math.max(
            boundaryArtifactSuppression[index],
            edgeRegistrationSuppression[index]
          ) / 255
        ),
        Math.min(1, maskBoundaryTraceSuppression[index] / 255)
      );
      const alpha = smoothStep(8, 245, matteValue) * confidence * (1 - artifactSuppression);
      if (alpha <= 0) continue;
      const inverse = 1 - alpha;
      const boundaryWeight = 1 - smoothStep(96, 220, matteValue);
      const editedRed = editedPixels[pixel] + seamOffset.red * boundaryWeight;
      const editedGreen = editedPixels[pixel + 1] + seamOffset.green * boundaryWeight;
      const editedBlue = editedPixels[pixel + 2] + seamOffset.blue * boundaryWeight;
      sourcePixels[pixel] = clampByte(sourcePixels[pixel] * inverse + editedRed * alpha);
      sourcePixels[pixel + 1] = clampByte(sourcePixels[pixel + 1] * inverse + editedGreen * alpha);
      sourcePixels[pixel + 2] = clampByte(sourcePixels[pixel + 2] * inverse + editedBlue * alpha);
      sourcePixels[pixel + 3] = clampByte(sourcePixels[pixel + 3] * inverse + editedPixels[pixel + 3] * alpha);
    }

    ctx.putImageData(sourceImageData, 0, 0);
    return generatedImageFromDataUrl(canvas.toDataURL('image/png'));
  }

  const maskCanvas = drawMaskImageData(selectedMask, width, height, {
    invert: editOutsideSelection,
    alphaMask: true
  });
  if (!maskCanvas) return generated;

  editCtx.globalCompositeOperation = 'destination-in';
  editCtx.drawImage(maskCanvas, 0, 0);
  ctx.drawImage(editCanvas, 0, 0);

  return generatedImageFromDataUrl(canvas.toDataURL('image/png'));
};

// Initialize Gemini service if gateway is authenticated
const ensureServiceInitialized = (): boolean => {
  if (isGeminiServiceInitialized()) {
    return true;
  }

  if (!isGatewayAuthenticated()) {
    return false;
  }

  initGeminiService();
  return true;
};

// Check if PDF conversion is available (ConvertAPI via gateway)
const ensurePdfConverterInitialized = (): boolean => {
  return isConvertApiConfigured();
};

// Initialize iLovePDF API (gateway handles auth)
const ensureILoveApiInitialized = async (): Promise<boolean> => {
  if (isILoveApiConfigured()) {
    return await initializeILoveApi();
  }
  return false;
};

export type GenerationAttachment = string | { dataUrl: string; name?: string };

export interface GenerationOptions {
  prompt?: string;
  attachments?: GenerationAttachment[];
  numberOfImages?: number;
}

export interface UseGenerationReturn {
  generate: (options?: GenerationOptions) => Promise<void>;
  generateFromState: () => Promise<void>;
  cancelGeneration: () => void;
  isReady: boolean;
  setApiKey: (key: string) => void;
}

type VisualEditGenerationSession = {
  sourceImageUrl: string;
  activeTool: string;
  visualSelections: AppState['workflow']['visualSelections'];
};

export function useGeneration(): UseGenerationReturn {
  const { state, dispatch } = useAppStore();
  const { i18n } = useTranslation();
  const abortControllerRef = useRef<AbortController | null>(null);
  const upscaleBatchSnapshotRef = useRef<AppState['workflow']['upscaleBatch'] | null>(null);
  const latestStateRef = useRef(state);
  const activeVisualEditSessionRef = useRef<VisualEditGenerationSession | null>(null);
  latestStateRef.current = state;

  useEffect(() => {
    const session = activeVisualEditSessionRef.current;
    if (!session) return;
    if (
      state.mode !== 'visual-edit' ||
      state.uploadedImage !== session.sourceImageUrl ||
      state.workflow.activeTool !== session.activeTool ||
      state.workflow.visualSelections !== session.visualSelections
    ) {
      abortControllerRef.current?.abort();
    }
  }, [state.mode, state.uploadedImage, state.workflow.activeTool, state.workflow.visualSelections]);

  const isReady = ensureServiceInitialized();
  const effectiveImageGenerationModel =
    state.mode === 'visual-edit'
      ? state.workflow.activeTool === 'extend'
        ? state.workflow.visualExtend.imageGenerationModel
        : state.workflow.activeTool === 'adjust'
          ? state.workflow.visualAdjust.imageGenerationModel
          : state.workflow.visualEditImageGenerationModel ?? VISUAL_EDIT_IMAGE_MODEL
      : state.mode === 'upscale' && state.workflow.upscaleMode === 'ai-slop'
      ? AI_SLOP_UPSCALE_IMAGE_MODEL
      : state.imageGenerationModel;

  // Auto-initialize PDF services
  useEffect(() => {
    ensureILoveApiInitialized(); // iLovePDF via gateway (best quality, monthly limit)
  }, []);

  // No-op — API keys are managed server-side by the gateway
  const setApiKey = useCallback((_key: string) => {
    // No-op: gateway handles API keys server-side
  }, []);

  const normalizeResponseImagesToAspectRatio = useCallback(async (
    response: GeminiResponse,
    aspectRatio?: ImageConfig['aspectRatio'] | null
  ): Promise<GeminiResponse> => {
    if (!aspectRatio || response.images.length === 0) return response;
    return {
      ...response,
      images: await normalizeGeneratedImagesAspectRatio(response.images, aspectRatio)
    };
  }, []);

  /**
   * Convert data URL to ImageData for API
   */
  const dataUrlToImageData = useCallback((dataUrl: string): ImageData | null => {
    try {
      return ImageUtils.dataUrlToImageData(dataUrl);
    } catch {
      return null;
    }
  }, []);

  const parseDataUrl = useCallback((dataUrl: string) => {
    const matches = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!matches) return null;
    return { mimeType: matches[1], base64: matches[2] };
  }, []);

  const resolveClosestAspectRatio = useCallback(async (dataUrl?: string | null): Promise<ImageConfig['aspectRatio'] | null> => {
    if (!dataUrl) return null;
    const supportedRatios: Array<{ label: ImageConfig['aspectRatio']; value: number }> = [
      { label: '1:1', value: 1 },
      { label: '2:3', value: 2 / 3 },
      { label: '3:2', value: 3 / 2 },
      { label: '3:4', value: 3 / 4 },
      { label: '4:3', value: 4 / 3 },
      { label: '4:5', value: 4 / 5 },
      { label: '5:4', value: 5 / 4 },
      { label: '9:16', value: 9 / 16 },
      { label: '16:9', value: 16 / 9 },
      { label: '21:9', value: 21 / 9 },
    ];

    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const width = img.naturalWidth || img.width;
        const height = img.naturalHeight || img.height;
        if (!width || !height) {
          resolve(null);
          return;
        }
        const ratio = width / height;
        let closest = supportedRatios[0];
        let minDelta = Math.abs(ratio - closest.value);
        supportedRatios.forEach((candidate) => {
          const delta = Math.abs(ratio - candidate.value);
          if (delta < minDelta) {
            minDelta = delta;
            closest = candidate;
          }
        });
        resolve(closest.label);
      };
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
  }, []);

  const buildMaterialValidationPrompt = useCallback((userPrompt?: string) => {
    const { documents, checks } = state.materialValidation;
    const docLines = documents.map((doc) => `- ${doc.name}`);
    const scope: string[] = [];
    if (checks.crossReferenceBoq) scope.push('Cross-reference BoQ against materials.');
    if (checks.technicalSpec) scope.push('Validate technical specifications and standards.');

    const checkItems: string[] = [];
    if (checks.dimensions) checkItems.push('dimensions');
    if (checks.productRefs) checkItems.push('product references');
    if (checks.quantities) checkItems.push('quantities');

    const userNotes = userPrompt?.trim() ? `User notes: ${userPrompt.trim()}` : '';

    return [
      'You are an architectural materials validation engine.',
      'Use the attached documents to extract materials and BoQ items, then report discrepancies.',
      'Documents:',
      ...(docLines.length > 0 ? docLines : ['- (none listed)']),
      scope.length > 0 ? `Scope: ${scope.join(' ')}` : 'Scope: standard material validation.',
      checkItems.length > 0 ? `Checks to run: ${checkItems.join(', ')}.` : 'Checks to run: none.',
      userNotes,
      'Return ONLY valid JSON with this shape:',
      '{ "summary": string, "materials": [...], "boqItems": [...], "issues": [...] }',
      'Materials: [{ code, name, category, description, referenceProduct:{type,brand}, drawingRef, source, dimensions, notes, application }]',
      'BoQ items: [{ code, section, description, materialRef, product:{type,brand}, quantity:{terminal,cargo,unit} }]',
      'Issues: [{ id, code, type, severity, message, details, recommendation, sourceDocument, resolved, date }]',
      'Rules:',
      '- type must be one of: technical, boq, drawing, documentation.',
      '- severity must be one of: pass, warning, error, info, pending.',
      '- Use empty strings or empty arrays instead of null.',
      '- If a field is unknown, use empty string or omit optional fields.',
      '- Use material codes as code; for missing codes use MAT-###.',
      '- Keep JSON compact (no markdown, no extra commentary).',
      '- Prefer listing only materials/BoQ items that have discrepancies; omit fully matching items if output is long.',
      '- If you must omit items, note that in the summary (e.g., "Omitted N matching items for brevity").'
    ].filter(Boolean).join('\n');
  }, [state.materialValidation]);

  const normalizeMaterialValidationResult = useCallback((text: string) => {
    const repairTruncatedJson = (value: string) => {
      const input = value.trim();
      let inString = false;
      let escape = false;
      const stack: string[] = [];
      let lastBoundaryIndex = -1;
      let lastBoundaryStack: string[] = [];

      for (let i = 0; i < input.length; i += 1) {
        const ch = input[i];
        if (inString) {
          if (escape) {
            escape = false;
            continue;
          }
          if (ch === '\\') {
            escape = true;
            continue;
          }
          if (ch === '"') {
            inString = false;
          }
          continue;
        }

        if (ch === '"') {
          inString = true;
          continue;
        }

        if (ch === '{' || ch === '[') {
          stack.push(ch);
          continue;
        }

        if (ch === '}' || ch === ']') {
          const last = stack[stack.length - 1];
          const matches = (ch === '}' && last === '{') || (ch === ']' && last === '[');
          if (matches) {
            stack.pop();
            lastBoundaryIndex = i;
            lastBoundaryStack = [...stack];
          }
        }
      }

      if (lastBoundaryIndex === -1) {
        throw new Error('JSON response appears truncated and cannot be repaired.');
      }

      const trimmed = input.slice(0, lastBoundaryIndex + 1);
      const closing = lastBoundaryStack
        .slice()
        .reverse()
        .map((open) => (open === '{' ? '}' : ']'))
        .join('');

      return `${trimmed}${closing}`;
    };

    const extractJson = (value: string) => {
      const fenced = value.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const candidate = (fenced ? fenced[1] : value).trim();
      const start = candidate.indexOf('{');
      const end = candidate.lastIndexOf('}');
      if (start === -1 || end === -1) {
        throw new Error('No JSON object found in response.');
      }
      const jsonSlice = candidate.slice(start, end + 1);
      try {
        return JSON.parse(jsonSlice);
      } catch {
        const repaired = repairTruncatedJson(jsonSlice);
        return JSON.parse(repaired);
      }
    };

    const normalizeCategory = (value: string, code: string) => {
      const upper = value.toUpperCase();
      const allowed = new Set(['FF', 'WF', 'IC', 'WP', 'RF', 'L']);
      if (allowed.has(upper)) return upper;
      const fromCode = code.slice(0, 2).toUpperCase();
      return allowed.has(fromCode) ? fromCode : 'FF';
    };

    const normalizeSource = (value: string, name: string) => {
      const lowered = value.toLowerCase();
      if (lowered === 'cargo' || name.toLowerCase().includes('cargo')) return 'cargo';
      return 'terminal';
    };

    const normalizeIssueType = (value: string) => {
      const lowered = value.toLowerCase();
      if (['technical', 'boq', 'drawing', 'documentation'].includes(lowered)) return lowered;
      return 'technical';
    };

    const normalizeSeverity = (value: string) => {
      const lowered = value.toLowerCase();
      if (['pass', 'warning', 'error', 'pending', 'info'].includes(lowered)) return lowered;
      return 'warning';
    };

    const raw = extractJson(text);
    const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
    const rawMaterials = Array.isArray(raw.materials) ? raw.materials : [];
    const rawBoqItems = Array.isArray(raw.boqItems) ? raw.boqItems : [];
    const rawIssues = Array.isArray(raw.issues) ? raw.issues : [];

    const materials = rawMaterials.map((item: any, index: number) => {
      const code = typeof item.code === 'string' && item.code.trim() ? item.code.trim() : `MAT-${index + 1}`;
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const category = normalizeCategory(
        typeof item.category === 'string' ? item.category : '',
        code
      );
      const referenceProduct = item.referenceProduct || {};
      return {
        code,
        name,
        category,
        description: typeof item.description === 'string' ? item.description.trim() : '',
        referenceProduct: {
          type: typeof referenceProduct.type === 'string' ? referenceProduct.type.trim() : '',
          brand: typeof referenceProduct.brand === 'string' ? referenceProduct.brand.trim() : ''
        },
        drawingRef: typeof item.drawingRef === 'string' ? item.drawingRef.trim() : '',
        source: normalizeSource(typeof item.source === 'string' ? item.source : '', name),
        dimensions: typeof item.dimensions === 'string' ? item.dimensions.trim() : undefined,
        notes: Array.isArray(item.notes)
          ? item.notes.map((note: any) => String(note))
          : typeof item.notes === 'string' && item.notes.trim()
            ? [item.notes.trim()]
            : [],
        application: typeof item.application === 'string' ? item.application.trim() : undefined
      };
    });

    const boqItems = rawBoqItems.map((item: any, index: number) => {
      const quantity = item.quantity || {};
      const product = item.product || {};
      return {
        code: typeof item.code === 'string' ? item.code.trim() : `BOQ-${index + 1}`,
        section: typeof item.section === 'string' ? item.section.trim() : '',
        description: typeof item.description === 'string' ? item.description.trim() : '',
        materialRef: typeof item.materialRef === 'string' ? item.materialRef.trim() : '',
        product: {
          type: typeof product.type === 'string' ? product.type.trim() : '',
          brand: typeof product.brand === 'string' ? product.brand.trim() : ''
        },
        quantity: {
          terminal: typeof quantity.terminal === 'number' ? quantity.terminal : undefined,
          cargo: typeof quantity.cargo === 'number' ? quantity.cargo : undefined,
          unit: typeof quantity.unit === 'string' ? quantity.unit.trim() : ''
        }
      };
    });

    const issues = rawIssues.map((item: any, index: number) => ({
      id: typeof item.id === 'string' ? item.id : `issue-${index + 1}`,
      code: typeof item.code === 'string' ? item.code.trim() : '',
      type: normalizeIssueType(typeof item.type === 'string' ? item.type : ''),
      severity: normalizeSeverity(typeof item.severity === 'string' ? item.severity : ''),
      message: typeof item.message === 'string' ? item.message.trim() : 'Issue detected',
      details: typeof item.details === 'string' ? item.details.trim() : undefined,
      recommendation: typeof item.recommendation === 'string' ? item.recommendation.trim() : undefined,
      sourceDocument: typeof item.sourceDocument === 'string' ? item.sourceDocument.trim() : undefined,
      resolved: Boolean(item.resolved),
      date: typeof item.date === 'string' ? item.date.trim() : undefined
    }));

    return { summary, materials, boqItems, issues };
  }, []);

  /**
   * Run batch material validation using the new MaterialValidationService
   * Processes documents one at a time, fetches web links, and uses batch API
   */
  const runBatchMaterialValidation = useCallback(async () => {
    const { documents, checks } = state.materialValidation;
    const materialDocs = documents.filter((doc) => classifyDocumentRole(doc) === 'materials');
    const boqDocs = documents.filter((doc) => classifyDocumentRole(doc) === 'boq');

    if (materialDocs.length === 0) {
      throw new Error('No material documents found. Upload at least one material schedule.');
    }

    // Clear previous results and set initial state
    dispatch({
      type: 'UPDATE_MATERIAL_VALIDATION',
      payload: {
        materials: [],
        issues: [],
        boqItems: [],
        aiSummary: 'Starting batch validation...',
        error: null
      }
    });

    // Create validation service with progress callback
    const validationService = createMaterialValidationService((progress) => {
      // Calculate overall progress percentage
      const docsWeight = progress.documentsTotal > 0 ? progress.documentsProcessed / progress.documentsTotal : 0;
      const matWeight = progress.materialsTotal > 0 ? progress.materialsProcessed / progress.materialsTotal : 0;
      const overallProgress = Math.min(90, Math.round((docsWeight * 0.7 + matWeight * 0.3) * 90));

      dispatch({ type: 'SET_PROGRESS', payload: overallProgress });
      dispatch({
        type: 'UPDATE_MATERIAL_VALIDATION',
        payload: {
          aiSummary: `${progress.phase}${progress.document ? ` - ${progress.document}` : ''}: ${progress.materialsProcessed}/${progress.materialsTotal || '...'}`
        }
      });
    });

    // Run the batch validation
    const result = await validationService.validateDocuments(materialDocs, boqDocs, checks);

    // Calculate final stats
    const errorCount = result.issues.filter(i => i.severity === 'error').length;
    const warningCount = result.issues.filter(i => i.severity === 'warning').length;

    // Update final state
    dispatch({
      type: 'UPDATE_MATERIAL_VALIDATION',
      payload: {
        materials: result.materials,
        issues: result.issues,
        boqItems: result.boqItems,
        aiSummary: result.summary,
        stats: {
          total: result.materials.length,
          validated: result.materials.length,
          warnings: warningCount,
          errors: errorCount
        }
      }
    });

    dispatch({ type: 'SET_PROGRESS', payload: 100 });
  }, [state.materialValidation, dispatch]);

  /**
   * Build generation config based on current mode and state
   */
  const buildGenerationConfig = useCallback((state: AppState, aspectRatioOverride?: ImageConfig['aspectRatio']) => {
    const usesRender3DEnhance = state.mode === 'render-3d' && state.workflow.renderMode === 'enhance';
    const usesRender3DAlter = state.mode === 'render-3d' && state.workflow.render3dSourceMode === 'alter-rendering';
    const usesRenderFormat = RENDER_FORMAT_MODES.includes(state.mode) && !usesRender3DEnhance && !usesRender3DAlter;
    const aspectRatioSource = usesRenderFormat ? state.workflow.render3d.render.aspectRatio : state.output.aspectRatio;
    const resolutionSource = usesRender3DEnhance || usesRender3DAlter
      ? '1080p'
      : usesRenderFormat
        ? state.workflow.render3d.render.resolution
        : state.output.resolution;

    // Map output settings to image config
    const aspectRatioMap: Record<string, ImageConfig['aspectRatio']> = {
      '1:1': '1:1',
      '2:3': '2:3',
      '3:2': '3:2',
      '3:4': '3:4',
      '16:9': '16:9',
      '9:16': '9:16',
      '4:3': '4:3',
      '4:5': '4:5',
      '5:4': '5:4',
      '21:9': '21:9',
      '4:1': '4:1',
      '8:1': '8:1',
      '1:4': '1:4',
      '1:8': '1:8',
    };

    // 8K exists only on Nano Banana 3; every other model tops out at 4K.
    // Visual Edit composites onto the source, so 8K output buys nothing there.
    const usesNanoBanana3 = state.imageGenerationModel === 'nano-banana';
    const supportsEightK = usesNanoBanana3 && state.mode !== 'visual-edit';
    const resolutionMap: Record<string, NonNullable<ImageConfig['imageSize']>> = {
      '720p': '1K',
      '1080p': '2K',
      '1440p': '2K',
      '2k': '2K',
      '4k': '4K',
      '8k': supportsEightK ? '8K' : '4K',
      'print': supportsEightK ? '8K' : '4K',
    };
    const usesNanoBanana3TransparentBackground = requestsNanoBanana3Transparency(state);

    // Structure-heavy outputs (line drawings, sections, diagrams, plans,
    // multi-panel grids) get Nano Banana 3's high thinking level. Renders,
    // edits and headshots keep the model default to protect latency.
    const usesNanoBanana3HighThinking = usesNanoBanana3 && (
      state.mode === 'img-to-cad' ||
      state.mode === 'section' ||
      state.mode === 'exploded' ||
      state.mode === 'masterplan' ||
      state.mode === 'multi-angle'
    );

    // Generate's panorama/strip shapes are an explicit choice, so they win
    // over the reference image's ratio. They exist only on Nano Banana 3.
    const generateShape = state.mode === 'generate-text' && usesNanoBanana3 && state.workflow.generateAspectRatio !== 'default'
      ? state.workflow.generateAspectRatio
      : undefined;
    const requestedAspectRatio = generateShape || aspectRatioOverride || aspectRatioMap[aspectRatioSource] || '16:9';
    // A saved project or locked model can still carry an extreme ratio onto
    // another model; send the nearest ratio it supports instead.
    const aspectRatio = !usesNanoBanana3 && isNanoBanana3ExtremeAspectRatio(requestedAspectRatio)
      ? fallbackForExtremeAspectRatio(requestedAspectRatio)
      : requestedAspectRatio;

    return {
      ...(usesNanoBanana3HighThinking ? { thinkingConfig: { thinkingLevel: 'high' as const } } : {}),
      imageConfig: {
        aspectRatio,
        imageSize: resolutionMap[resolutionSource] || '2K',
        // Nano Banana 3 renders a real alpha channel instead of a white stand-in.
        ...(usesNanoBanana3TransparentBackground ? { background: 'transparent' as const } : {}),
      }
    };
  }, []);

  /**
   * Get mode-specific prompt enhancement
   */
  const getModePromptPrefix = useCallback((mode: GenerationMode, renderMode = state.workflow.renderMode): string => {
    if (mode === 'render-3d') {
      if (state.workflow.render3dSourceMode === 'alter-rendering') {
        return 'Lightly adjust this existing architectural render while preserving the image: ';
      }
      if (renderMode === 'enhance') {
        return 'Enhance this existing architectural render into a hyper-realistic architectural photograph: ';
      }
      return 'Convert this 3D, Revit, BIM, or viewport screenshot into a hyper-realistic architectural render: ';
    }

    if (mode === 'render-cad') {
      return 'Convert this CAD, Revit, BIM, or drawing source into a hyper-realistic architectural visualization: ';
    }

    if (mode === 'render-sketch') {
      if (renderMode === 'concept-push') {
        return 'Create an intentionally artificial architectural concept render from this sketch: ';
      }
      return 'Transform this sketch into a photorealistic render: ';
    }

    const prefixes: Partial<Record<GenerationMode, string>> = {
      'scene-compose': 'Create a photorealistic architectural scene composition: ',
      'masterplan': 'Generate a detailed masterplan visualization: ',
      'visual-edit': 'Edit this image according to the following instructions: ',
      'angle-change': 'Reshoot this image from a new camera viewpoint: ',
      'exploded': 'Create an exploded architectural diagram: ',
      'section': 'Generate an architectural section drawing: ',
      'multi-angle': 'Generate a photorealistic architectural view: ',
      'upscale': 'Enhance and upscale this architectural image: ',
      'img-to-cad': 'Convert this image into a CAD drawing: ',
      'video': 'Generate an architectural visualization video: ',
      'material-validation': 'Analyze materials in this architectural image: ',
      'generate-text': '',
    };
    return prefixes[mode] || '';
  }, [state.workflow.render3dSourceMode, state.workflow.renderMode]);

  /**
   * Main generation function
   */
  const generate = useCallback(async (options: GenerationOptions = {}) => {
    if (latestStateRef.current.isGenerating) return;
    if (!ensureServiceInitialized()) {
      dispatch({
        type: 'SET_APP_ALERT',
        payload: {
          id: nanoid(),
          tone: 'error',
          message: 'Please sign in to use AI generation.'
        }
      });
      dispatch({ type: 'SET_GENERATING', payload: false });
      dispatch({ type: 'SET_GENERATION_STAGE', payload: null });
      return;
    }

    const service = getGeminiService();

    if (state.mode === 'material-validation' && state.materialValidation.documents.length === 0) {
      dispatch({
        type: 'UPDATE_MATERIAL_VALIDATION',
        payload: { error: 'Upload material schedule and BoQ documents to run validation.' }
      });
      return;
    }

    if (state.mode === 'document-translate' && (state.workflow.documentTranslate.queue || []).length === 0) {
      dispatch({
        type: 'UPDATE_DOCUMENT_TRANSLATE',
        payload: { error: 'Please upload at least one document to translate.', warnings: null, xlsxStats: null }
      });
      return;
    }

    if (state.mode === 'bilingual-contract' && !state.workflow.bilingualContract.sourceDocument) {
      dispatch({
        type: 'UPDATE_BILINGUAL_CONTRACT',
        payload: { error: 'Upload the contract in its original language first.' }
      });
      return;
    }

    if (state.mode === 'cv-convert' && (
      state.workflow.cvConversion.sourceDocuments.length === 0 ||
      !state.workflow.cvConversion.templateDocument
    )) {
      dispatch({
        type: 'UPDATE_CV_CONVERSION',
        payload: { error: 'Upload at least one company CV and a tender template before converting.' }
      });
      return;
    }

    // Cancel any ongoing generation
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    abortControllerRef.current = new AbortController();
    const abortSignal = abortControllerRef.current.signal;
    const generationTraceId = createGatewayTraceId('gen');
    const generationStartedAt = Date.now();
    setActiveGenerationTraceId(generationTraceId);

    const isMaterialValidationMode = state.mode === 'material-validation';
    let lastProgress = 0;
    let lastGenerationStage: GenerationProgressStage | null = null;
    const updateGenerationStage = (stage: GenerationProgressStage | null) => {
      if (isMaterialValidationMode) return;
      if (lastGenerationStage === stage) return;
      lastGenerationStage = stage;
      dispatch({ type: 'SET_GENERATION_STAGE', payload: stage });
    };
    const updateProgress = (value: number) => {
      if (isMaterialValidationMode) return;
      const next = Math.round(Math.min(100, Math.max(value, lastProgress)));
      if (next !== lastProgress) {
        lastProgress = next;
        dispatch({ type: 'SET_PROGRESS', payload: next });
      }
    };
    const updateImagePipelineProgress = (progress: ImageGenerationProgress) => {
      const range = IMAGE_PIPELINE_PROGRESS_RANGES[progress.phase];
      const stage = IMAGE_PIPELINE_STAGES[progress.phase];
      updateGenerationStage(stage);
      if (!range) return;
      const [start, end] = range;
      updateProgress(start + ((end - start) * progress.progress) / 100);
    };

    if (state.mode === 'layers') {
      const settings = state.workflow.layers;
      const sourceUrl = state.uploadedImage;
      const fail = (message: string) => dispatch({
        type: 'SET_APP_ALERT',
        payload: { id: nanoid(), tone: 'error', message }
      });
      if (!sourceUrl) {
        fail('Upload an image to the canvas first.');
        return;
      }
      const splitList = (value: string) => value.split(/[\n,]+/).map((item) => item.trim()).filter(Boolean);
      const objects = splitList(settings.objects);
      if (settings.operation === 'cutout' && objects.length === 0) {
        fail('List at least one object to cut out, one per line.');
        return;
      }

      dispatch({ type: 'SET_GENERATING', payload: true });
      dispatch({ type: 'SET_PROGRESS', payload: 0 });
      updateGenerationStage('preparing');
      updateProgress(4);
      try {
        const source = ImageUtils.dataUrlToImageData(sourceUrl);
        const layerNames = splitList(settings.layerNames);
        const response = await service.extractImageLayers({
          image: source,
          operation: settings.operation,
          layerCount: settings.layerCount,
          layerNames,
          objects,
          instructions: settings.instructions,
          abortSignal,
          onProgress: updateImagePipelineProgress,
        });
        if (abortSignal.aborted) return;

        // Results arrive in request order; the model may return more or fewer
        // than asked, so any extras get a plain numbered label.
        const labelFor = (index: number, mimeType: string): string => {
          if (settings.operation === 'svg') {
            return mimeType === 'image/svg+xml' ? 'Layered SVG' : 'Preview';
          }
          if (settings.operation === 'cutout') return objects[index] || `Cutout ${index + 1}`;
          if (index === 0) return 'Layer 0 · Background';
          return `Layer ${index}${layerNames[index - 1] ? ` · ${layerNames[index - 1]}` : ''}`;
        };
        const results = response.images.map((image, index) => ({
          id: nanoid(),
          label: labelFor(index, image.mimeType),
          dataUrl: image.dataUrl,
          mimeType: image.mimeType,
        }));
        if (results.length === 0) {
          throw new Error(response.text?.trim() || 'Nano Banana 3 returned no layers. Try fewer layers or clearer object names.');
        }

        dispatch({
          type: 'UPDATE_WORKFLOW',
          payload: { layers: { ...settings, results, resultsSource: sourceUrl } }
        });
        const preview = results.find((item) => item.mimeType !== 'image/svg+xml') || results[0];
        dispatch({
          type: 'ADD_HISTORY',
          payload: {
            id: nanoid(),
            timestamp: Date.now(),
            thumbnail: preview.dataUrl,
            prompt: settings.operation === 'cutout'
              ? `Cutouts: ${objects.join(', ')}`
              : settings.operation === 'svg'
                ? 'Layered SVG'
                : `${results.length} layers`,
            attachments: [],
            mode: state.mode,
            settings: undefined
          }
        });
        updateGenerationStage('complete');
        updateProgress(100);
        dispatch({
          type: 'SET_APP_ALERT',
          payload: {
            id: nanoid(),
            tone: 'success',
            message: `Extracted ${results.length} ${settings.operation === 'cutout' ? 'cutout' : settings.operation === 'svg' ? 'file' : 'layer'}${results.length === 1 ? '' : 's'}.`
          }
        });
      } catch (error) {
        if ((error as DOMException)?.name !== 'AbortError' && !abortSignal.aborted) {
          fail(error instanceof Error ? error.message : 'Layer extraction failed.');
        }
      } finally {
        dispatch({ type: 'SET_GENERATING', payload: false });
        dispatch({ type: 'SET_PROGRESS', payload: 0 });
        dispatch({ type: 'SET_GENERATION_STAGE', payload: null });
      }
      return;
    }

    const conversationReplyId = state.mode === 'generate-text' ? nanoid() : null;
    const conversationContext = buildGenerateContext(state.generateMessages, state.generateReferenceImage);
    if (conversationReplyId) {
      dispatch({ type: 'ADD_GENERATE_MESSAGE', payload: {
        id: nanoid(), role: 'user', content: options.prompt ?? state.prompt,
        attachments: [...(state.generateReferenceImage ? [state.generateReferenceImage] : []), ...(options.attachments || []).map(item => typeof item === 'string' ? item : item.dataUrl)]
      } });
      dispatch({ type: 'ADD_GENERATE_MESSAGE', payload: { id: conversationReplyId, role: 'assistant', content: '', status: 'pending', model: effectiveImageGenerationModel } });
      dispatch({ type: 'SET_GENERATE_REFERENCE', payload: null });
    }
    dispatch({ type: 'SET_GENERATING', payload: true });
    let multiAngleHistoryHandled = false;
    dispatch({ type: 'SET_PROGRESS', payload: 0 });
    updateGenerationStage('preparing');
    updateProgress(2);
    let generationPromptForLog = state.prompt?.trim() || options.prompt?.trim() || '';
    let generationLogRoute = getGenerationLogRoute(
      state.mode,
      effectiveImageGenerationModel,
      state.workflow.videoState
    );
    let visualEditSession: VisualEditGenerationSession | null = null;
    // Workflow updates that must land only once the result is on the canvas,
    // so an aborted run never discards queued work.
    let afterVisualResultApplied: (() => void) | null = null;
    const assertVisualEditSessionCurrent = () => {
      if (!visualEditSession) return;
      const latest = latestStateRef.current;
      if (
        abortSignal.aborted ||
        latest.mode !== 'visual-edit' ||
        latest.uploadedImage !== visualEditSession.sourceImageUrl ||
        latest.workflow.activeTool !== visualEditSession.activeTool ||
        latest.workflow.visualSelections !== visualEditSession.visualSelections
      ) {
        throw new DOMException('The visual edit session changed before the result could be applied.', 'AbortError');
      }
    };

    try {
      if (abortSignal.aborted) {
        throw new DOMException('Request aborted', 'AbortError');
      }

      const isSourceLockedMode = SOURCE_LOCKED_MODES.includes(state.mode);
      const usesConceptRenderPipeline =
        RENDER_GENERATION_PIPELINE_MODES.includes(state.mode) &&
        state.workflow.renderMode === 'concept-push';
      const usesStrictSourceFidelity =
        STRICT_SOURCE_FIDELITY_MODES.includes(state.mode) && !usesConceptRenderPipeline;
      const keepsStructuredPrompt = isSourceLockedMode || state.mode === 'upscale';
      const usesRender3DAlterSource =
        state.mode === 'render-3d' && state.workflow.render3dSourceMode === 'alter-rendering';
      const usesSceneComposeCurrentCanvas = state.mode === 'scene-compose';
      const sourceImage = state.sourceImage || state.uploadedImage;
      const baseImage = state.mode === 'generate-text' ? null : usesRender3DAlterSource || usesSceneComposeCurrentCanvas
        ? state.uploadedImage || sourceImage
        : isSourceLockedMode
          ? sourceImage
          : state.uploadedImage;
      const plainGenerateContextImage = state.mode === 'generate-text'
        ? conversationContext.images[0] || null
        : null;
      // Masterplan with a captured site: the satellite image is the canvas the
      // design is placed onto, so it leads the image list and sets the ratio.
      const usesMasterplanSite = isMasterplanSiteContext(state);
      const masterplanSiteAerial = usesMasterplanSite ? state.workflow.mpContext.aerialImage : null;

      // Build prompt. Source-based modes always keep the structured prompt so
      // preservation constraints cannot be bypassed by a freeform prompt.
      let basePrompt = '';
      let explicitPrompt = state.mode === 'visual-edit'
        ? options.prompt?.trim() || state.workflow.visualPrompt?.trim() || ''
        : options.prompt?.trim() || state.prompt?.trim() || '';
      if (explicitPrompt && needsTranslation(i18n.language)) {
        try {
          explicitPrompt = await translateToEnglish(explicitPrompt, i18n.language);
        } catch (error) {
        }
      }
      if (state.mode === 'visual-edit') {
        const visualPrompt = explicitPrompt || state.workflow.visualPrompt;
        basePrompt = generatePrompt({
          ...state,
          workflow: {
            ...state.workflow,
            visualPrompt
          }
        });
      } else if (state.mode === 'material-validation') {
        basePrompt = '';
      } else if (keepsStructuredPrompt) {
        const structuredPrompt = generatePrompt({
          ...state,
          prompt: ''
        });
        basePrompt = explicitPrompt
          ? [
              structuredPrompt,
              `Additional user request: ${explicitPrompt}`,
              'Apply the additional request only where it does not conflict with the source-preservation constraints above.'
            ].join('\n\n')
          : structuredPrompt;
      } else {
        basePrompt = explicitPrompt || (state.mode === 'generate-text' ? 'Create an image using the attached references.' : generatePrompt(state));
      }

      const modePrefix = usesMasterplanSite ? '' : getModePromptPrefix(state.mode, state.workflow.renderMode);
      const isolatedPlainOutput = state.mode === 'generate-text' && shouldUseIsolatedAssetOutput([
        explicitPrompt,
        basePrompt,
        options.prompt || '',
        state.prompt || ''
      ].filter(Boolean).join('\n'));
      let fullPrompt = state.mode === 'material-validation'
        ? buildMaterialValidationPrompt(options.prompt)
        : [
            modePrefix + basePrompt,
            usesStrictSourceFidelity && baseImage ? SOURCE_FIDELITY_CONTRACT : ''
          ].filter(Boolean).join('\n\n');
      if (state.mode === 'generate-text') {
        fullPrompt = [conversationContext.prompt, `Current user request: ${fullPrompt}`, isolatedPlainOutput ? ISOLATED_ASSET_OUTPUT_INSTRUCTION : ''].filter(Boolean).join('\n\n');
      }
      const attachmentUrls = options.attachments
        ? options.attachments.map((attachment) =>
            typeof attachment === 'string' ? attachment : attachment.dataUrl
          )
        : [];

      const primaryRatioSource = masterplanSiteAerial || baseImage || plainGenerateContextImage || attachmentUrls.find((url) => url.startsWith('data:image/'));
      const inputAspectRatio = await resolveClosestAspectRatio(primaryRatioSource);
      const adjustAspectRatio = state.mode === 'visual-edit' && state.workflow.activeTool === 'adjust'
        ? state.workflow.visualAdjust.aspectRatio
        : 'same';
      const usesRender3DEnhanceRatio = state.mode === 'render-3d' && (
        state.workflow.renderMode === 'enhance' ||
        state.workflow.render3dSourceMode === 'alter-rendering'
      );
      const usesRenderFormatAspectRatio = RENDER_FORMAT_MODES.includes(state.mode) && !usesRender3DEnhanceRatio;
      const aspectRatioOverride = adjustAspectRatio && adjustAspectRatio !== 'same'
        ? adjustAspectRatio
        : usesRenderFormatAspectRatio
          ? undefined
        : inputAspectRatio || undefined;

      if (isSourceLockedMode && !state.sourceImage && state.uploadedImage) {
        dispatch({ type: 'SET_SOURCE_IMAGE', payload: state.uploadedImage });
      }

      // Collect images from state and attachments
      const images: ImageData[] = [];
      const attachments: AttachmentData[] = [];

      // Image 1 is the clean capture to build on, image 2 the same capture with
      // the plot marked, and the uploaded design follows as image 3.
      if (usesMasterplanSite && masterplanSiteAerial) {
        const siteContext = state.workflow.mpContext;
        const placementGuide = await buildSitePlacementGuide(
          masterplanSiteAerial,
          siteContext.aerialMeta!,
          siteContext.coordinates!,
          siteContext.footprint
        );
        for (const siteImage of [masterplanSiteAerial, placementGuide]) {
          const imgData = dataUrlToImageData(siteImage);
          if (imgData) images.push(imgData);
        }
      }

      // Add uploaded image if available (skip for material validation and headshot — headshot adds its own reference images below)
      if (baseImage && state.mode !== 'material-validation' && state.mode !== 'headshot') {
        const imgData = dataUrlToImageData(baseImage);
        if (imgData) {
          images.push(imgData);
        }
      }

      if (state.mode === 'generate-text') {
        for (const url of conversationContext.images) {
          const image = dataUrlToImageData(url);
          if (image) images.push(image);
        }
      }

      // Add style reference image for render-style modes if enabled
      if (
        (state.mode === 'render-3d' || state.mode === 'render-cad') &&
        state.workflow.styleReferenceEnabled &&
        state.workflow.styleReferenceImage
      ) {
        const styleImgData = dataUrlToImageData(state.workflow.styleReferenceImage);
        if (styleImgData) {
          images.push(styleImgData);
          // Nano Banana 3 only: more style references, each tied to one role.
          if (effectiveImageGenerationModel === 'nano-banana') {
            const roleInstructions: Record<StyleReferenceRole, string> = {
              look: 'take its overall look and rendering style',
              materials: 'take only the materials and surface finishes from it',
              lighting: 'take only the lighting and mood from it',
              palette: 'take only the colour palette from it',
            };
            const extraLines: string[] = [];
            for (const extra of (state.workflow.styleReferenceExtras ?? []).slice(0, 3)) {
              const extraData = dataUrlToImageData(extra.image);
              if (!extraData) continue;
              images.push(extraData);
              extraLines.push(`Reference ${extraLines.length + 2}: ${roleInstructions[extra.role] ?? roleInstructions.look}.`);
            }
            if (extraLines.length > 0) {
              fullPrompt = [
                fullPrompt,
                `Style references: the first style image is reference 1 and takes its overall look. The ${extraLines.length === 1 ? 'next image is' : `next ${extraLines.length} images are`} further style references, in order. ${extraLines.join(' ')} Never copy any reference's scene, subject, composition or geometry.`,
              ].join('\n\n');
            }
          }
        }
      }

      // Add background reference image for render-style modes if enabled
      if (
        (state.mode === 'render-3d' || state.mode === 'render-cad') &&
        state.workflow.backgroundReferenceEnabled &&
        state.workflow.backgroundReferenceImage
      ) {
        const bgImgData = dataUrlToImageData(state.workflow.backgroundReferenceImage);
        if (bgImgData) {
          images.push(bgImgData);
        }
      }

      const sceneInsertionReferences = state.workflow.sceneInsertionReferences ?? [];
      if (state.mode === 'scene-compose' && sceneInsertionReferences.length > 0) {
        sceneInsertionReferences.forEach((reference) => {
          const referenceImage = dataUrlToImageData(reference.image);
          if (referenceImage) {
            images.push(referenceImage);
          }
        });
      }

      // Add attachments
      const requestAttachments = [...(state.mode === 'generate-text' ? conversationContext.files : []), ...(options.attachments || [])];
      if (requestAttachments.length) {
        for (const attachment of requestAttachments) {
          const dataUrl = typeof attachment === 'string' ? attachment : attachment.dataUrl;
          const parsed = parseDataUrl(dataUrl);
          if (!parsed) continue;
          if (parsed.mimeType.startsWith('image/')) {
            const imgData = dataUrlToImageData(dataUrl);
            if (imgData) {
              images.push(imgData);
            }
            continue;
          }
          attachments.push({
            base64: parsed.base64,
            mimeType: parsed.mimeType,
            name: typeof attachment === 'string' ? undefined : attachment.name
          });
        }
      }

      const isMultiAngleMode = state.mode === 'multi-angle';
      const isAngleChangeMode = state.mode === 'angle-change';
      const isUpscaleMode = state.mode === 'upscale';
      const isVisualEditMode = state.mode === 'visual-edit';
      const isSceneComposeMode = state.mode === 'scene-compose';
      const isVideoMode = state.mode === 'video';
      const isPdfCompressionMode = state.mode === 'pdf-compression';
      const isHeadshotMode = state.mode === 'headshot';
      // The site prompt carries per-image roles and metric scale that the
      // optimizer's generic rewrite ("image 1 primary, the rest references")
      // would flatten, so it goes to the image model as written.
      const excludesAiMiddleLayer =
        state.mode === 'generate-text' ||
        isHeadshotMode ||
        isUpscaleMode ||
        usesMasterplanSite;

      // Add headshot reference images (front first as primary, then left, then right)
      if (isHeadshotMode) {
        const { leftImage, frontImage, rightImage } = state.workflow.headshot;
        for (const refUrl of [frontImage, leftImage, rightImage]) {
          if (refUrl) {
            const imgData = dataUrlToImageData(refUrl);
            if (imgData) images.push(imgData);
          }
        }
      }

      // Headshot aspect ratio override
      const headshotAspectRatio: ImageConfig['aspectRatio'] | undefined =
        isHeadshotMode
          ? (state.workflow.headshot.style === 'website-custom' ? '16:9' : '3:4')
          : undefined;

      generationLogRoute = getGenerationLogRoute(
        state.mode,
        effectiveImageGenerationModel,
        state.workflow.videoState
      );
      generationPromptForLog = fullPrompt;
      const generationInputSummary = {
        explicitPrompt: explicitPrompt || null,
        modePrefix: modePrefix || null,
        optionPromptProvided: Boolean(options.prompt),
        requestedImageCount: options.numberOfImages || 1,
        sourceImage: summarizeDataUrlForLog(baseImage),
        plainGenerateContextImage: summarizeDataUrlForLog(plainGenerateContextImage),
        attachmentUrls: attachmentUrls.map((url, index) => ({
          index,
          summary: summarizeDataUrlForLog(url),
        })),
        imageInputs: images.map(summarizeImageDataForLog),
        attachments: attachments.map(summarizeAttachmentForLog),
        output: {
          aspectRatio: state.output.aspectRatio,
          resolution: state.output.resolution,
        },
        workflow: {
          renderMode: state.workflow.renderMode,
          render3dSourceMode: state.workflow.render3dSourceMode,
          activeVisualTool: state.workflow.activeTool,
          upscaleMode: state.workflow.upscaleMode,
          videoInputMode: state.workflow.videoState.inputMode,
          videoModel: state.workflow.videoState.model,
          videoDuration: state.workflow.videoState.duration,
          videoResolution: state.workflow.videoState.resolution,
          videoAspectRatio: state.workflow.videoState.aspectRatio,
          headshotStyle: state.workflow.headshot.style,
        },
        historyCount: state.history.length,
      };

      queueAppLogEvent({
        traceId: generationTraceId,
        eventType: 'generation_started',
        session: true,
        status: 'started',
        mode: state.mode,
        provider: generationLogRoute.provider,
        model: generationLogRoute.model,
        action: options.numberOfImages && options.numberOfImages > 1 ? 'batch-generation' : 'generation',
        prompt: fullPrompt,
        inputSummary: generationInputSummary,
        metadata: {
          imageGenerationModel: effectiveImageGenerationModel,
          language: i18n.language,
          app: 'archviz-ai-studio',
        },
      });

      if (isPdfCompressionMode) {
        updateGenerationStage('generation');
        updateProgress(5);
        const queue = state.workflow.pdfCompression.queue;
        if (queue.length === 0) {
          dispatch({ type: 'SET_GENERATING', payload: false });
          dispatch({ type: 'SET_PROGRESS', payload: 0 });
          dispatch({ type: 'SET_GENERATION_STAGE', payload: null });
          return;
        }

        let progressTimer: ReturnType<typeof setInterval> | null = null;
        let tickProgress = () => {};

        try {
          // Get compression settings from right panel state
          const compressionLevel = (state.workflow.pdfCompression as any).compressionLevel || 'balanced';
          const imageQuality = ((state.workflow.pdfCompression as any).imageQuality || 70) / 100;
          const stripMetadata = (state.workflow.pdfCompression as any).stripMetadata ?? true;

          let progressValue = 5;
          let progressTarget = 5;
          const clampTarget = (value: number) => Math.min(85, Math.max(progressTarget, value));
          tickProgress = () => {
            if (progressValue >= progressTarget) return;
            const delta = progressTarget - progressValue;
            const step = Math.max(1, Math.round(delta * 0.25));
            progressValue = Math.min(progressTarget, progressValue + step);
            updateProgress(progressValue);
          };
          progressTimer = setInterval(tickProgress, 250);

          // Perform REAL compression
          const results = await compressPdfBatch(
            queue,
            {
              compressionLevel,
              imageQuality,
              removeMetadata: stripMetadata,
              compressImages: true,
              preserveText: true,
              preserveVectors: true,
            },
            (current, total) => {
              const fraction = total > 0 ? (current - 0.5) / total : 0;
              progressTarget = clampTarget(10 + Math.round(fraction * 70));
            }
          );

          // Create outputs from successful compressions
          const now = Date.now();
          const outputs = results
            .filter(result => result.success)
            .map((result, index) => ({
              id: nanoid(),
              name: result.name.replace(/\.pdf$/i, '') + '-compressed.pdf',
              size: result.compressedSize,
              dataUrl: result.dataUrl, // Use the ACTUAL compressed dataUrl
              sourceId: result.id,
              compressedAt: now + index
            }));

          const latestQuota = results.reduce<{
            remainingFiles?: number;
            remainingCredits?: number;
          }>((acc, result) => {
            if (result.remainingFiles != null || result.remainingCredits != null) {
              return {
                remainingFiles: result.remainingFiles ?? acc.remainingFiles,
                remainingCredits: result.remainingCredits ?? acc.remainingCredits
              };
            }
            return acc;
          }, {
            remainingFiles: state.workflow.pdfCompression.remainingFiles,
            remainingCredits: state.workflow.pdfCompression.remainingCredits
          });

          // Update state: CLEAR queue and add outputs
          dispatch({
            type: 'UPDATE_WORKFLOW',
            payload: {
              pdfCompression: {
                ...state.workflow.pdfCompression,
                queue: [], // Clear the queue
                selectedId: outputs[0]?.id || null,
                outputs: [...state.workflow.pdfCompression.outputs, ...outputs],
                remainingFiles: latestQuota.remainingFiles,
                remainingCredits: latestQuota.remainingCredits
              }
            }
          });

          progressTarget = 90;
          tickProgress();
          if (progressTimer) {
            clearInterval(progressTimer);
            progressTimer = null;
          }
          updateGenerationStage('complete');
          updateProgress(100);

          // Show success message
          const avgCompression = results.reduce((sum, r) => sum + r.compressionRatio, 0) / results.length;
          dispatch({
            type: 'SET_APP_ALERT',
            payload: {
              type: 'success',
              message: i18n.t('pdfCompression.alerts.success', {
                count: outputs.length,
                avg: Math.round(avgCompression)
              })
            }
          });

          queueAppLogEvent({
            traceId: generationTraceId,
            eventType: 'generation_completed',
            session: true,
            status: 'completed',
            mode: state.mode,
            provider: generationLogRoute.provider,
            model: generationLogRoute.model,
            action: 'pdf-compression',
            prompt: fullPrompt,
            durationMs: Date.now() - generationStartedAt,
            outputSummary: {
              inputCount: queue.length,
              outputCount: outputs.length,
              averageCompressionRatio: Number.isFinite(avgCompression) ? avgCompression : null,
              results: results.map((result) => ({
                id: result.id,
                name: result.name,
                success: result.success,
                originalSize: result.originalSize,
                compressedSize: result.compressedSize,
                compressionRatio: result.compressionRatio,
                error: result.error || null,
              })),
            },
          });

        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : 'PDF compression failed';
          queueAppLogEvent({
            traceId: generationTraceId,
            eventType: 'generation_failed',
            session: true,
            status: 'failed',
            mode: state.mode,
            provider: generationLogRoute.provider,
            model: generationLogRoute.model,
            action: 'pdf-compression',
            prompt: fullPrompt,
            durationMs: Date.now() - generationStartedAt,
            errorMessage,
          });

          // Check if it's an API configuration error
          if (errorMessage.includes('not configured') || errorMessage.includes('API key')) {
            dispatch({
              type: 'SET_APP_ALERT',
              payload: {
                type: 'error',
                message: i18n.t('pdfCompression.alerts.notConfigured')
              }
            });
          } else {
            dispatch({
              type: 'SET_APP_ALERT',
              payload: {
                type: 'error',
                message: i18n.t('pdfCompression.alerts.failed', { message: errorMessage })
              }
            });
          }
        } finally {
          if (progressTimer) {
            clearInterval(progressTimer);
          }
          dispatch({ type: 'SET_GENERATING', payload: false });
          dispatch({ type: 'SET_PROGRESS', payload: 0 });
          dispatch({ type: 'SET_GENERATION_STAGE', payload: null });
        }
        return;
      }

      // The labels end in a colon, so they cannot sit inside the trailing \b:
      // there is no word boundary between ":" and the space after it. When they
      // did, an adapted prompt without one of the verbs got this prefix, stopped
      // looking adapted, and was adapted again and trimmed to 270 words.
      const buildImagePrompt = (prompt: string) => (
        /\b(generate|create|edit|convert|transform)\b|\b(model|task|output artifact):/i.test(prompt)
          ? prompt
          : `Generate an image: ${prompt}`
      );

      const DEFAULT_MAX_RETRIES = 3;
      const DEFAULT_TIMEOUT_MS = 2 * 60 * 1000;
      const IMAGE_GENERATION_TIMEOUT_MS = 10 * 60 * 1000;

      const runWithRetry = async <T>(
        label: string,
        fn: () => Promise<T>,
        options?: {
          timeoutMs?: number;
          maxRetries?: number;
          shouldRetry?: (error: unknown, attempt: number) => boolean;
        }
      ): Promise<T> => {
        const maxRetries = options?.maxRetries ?? DEFAULT_MAX_RETRIES;
        const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        let lastError: Error | null = null;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          if (abortSignal.aborted) {
            throw new DOMException('Request aborted', 'AbortError');
          }

          let timeoutId: ReturnType<typeof setTimeout> | undefined;
          try {
            const result = await Promise.race([
              fn(),
              new Promise<never>((_, reject) => {
                timeoutId = setTimeout(() => {
                  reject(new Error(`Request timed out after ${timeoutMs / 1000} seconds`));
                }, timeoutMs);
              })
            ]);
            if (timeoutId) clearTimeout(timeoutId);
            return result;
          } catch (error) {
            if (timeoutId) clearTimeout(timeoutId);
            lastError = error as Error;
            if ((error as DOMException)?.name === 'AbortError' || abortSignal.aborted) {
              throw error;
            }
            const { status } = getErrorMetadata(error);
            const isHttpClientFailure = status !== undefined && status >= 400 && status < 500;
            const retryAllowed = options?.shouldRetry
              ? options.shouldRetry(error, attempt)
              : !isHttpClientFailure;
            if (attempt >= maxRetries || !retryAllowed) {
              throw error;
            }
            const isTimeout = lastError.message?.includes('timed out');
            const delay = isTimeout ? 1000 : Math.min(1000 * Math.pow(2, attempt), 8000);
            await new Promise(resolve => setTimeout(resolve, delay));
          }
        }

        throw lastError || new Error(`${label} failed after ${maxRetries + 1} attempts`);
      };
      const runAbortableWithTimeout = async <T>(
        label: string,
        timeoutMs: number,
        fn: (signal: AbortSignal) => Promise<T>
      ): Promise<T> => {
        if (abortSignal.aborted) {
          throw new DOMException('Request aborted', 'AbortError');
        }

        const controller = new AbortController();
        const abortFromParent = () => controller.abort();
        abortSignal.addEventListener('abort', abortFromParent, { once: true });
        let timeoutId: ReturnType<typeof setTimeout> | undefined;

        try {
          return await Promise.race([
            fn(controller.signal),
            new Promise<never>((_, reject) => {
              timeoutId = setTimeout(() => {
                controller.abort();
                reject(new Error(`${label} timed out after ${timeoutMs / 1000} seconds`));
              }, timeoutMs);
            })
          ]);
        } finally {
          if (timeoutId) clearTimeout(timeoutId);
          abortSignal.removeEventListener('abort', abortFromParent);
          if (!controller.signal.aborted) {
            controller.abort();
          }
        }
      };
      const imageGenerationRetryOptions = {
        timeoutMs: IMAGE_GENERATION_TIMEOUT_MS,
        maxRetries: 0
      };

      const runStreamedImageGeneration = async (request: {
        prompt: string;
        images?: ImageData[];
        generationConfig?: GenerationConfig;
        promptAlreadyOptimized?: boolean;
        skipPromptOptimization?: boolean;
      }): Promise<GeminiResponse> => {
        updateProgress(10);
        if (abortSignal.aborted) {
          throw new DOMException('Request aborted', 'AbortError');
        }

        const promptForModel = request.promptAlreadyOptimized
          ? request.prompt
          : buildImagePrompt(request.prompt);
        const promptPreparationFlags = request.promptAlreadyOptimized
          ? { promptOptimized: true, skipPromptOptimization: true }
          : request.skipPromptOptimization
            ? { skipPromptOptimization: true }
          : {};

        if (effectiveImageGenerationModel === 'chatgpt-images-2-5') {
          const result = await service.generateImages({
            ...request,
            attachments,
            prompt: promptForModel,
            imageGenerationModel: effectiveImageGenerationModel,
            ...promptPreparationFlags
          } as any);
          const normalizedResult = await normalizeResponseImagesToAspectRatio(
            result,
            request.generationConfig?.imageConfig?.aspectRatio
          );
          updateProgress(normalizedResult.images.length > 0 ? 95 : 85);
          return normalizedResult;
        }

        let chunkCount = 0;
        let sawImage = false;
        let text: string | null = null;
        let imagesOut: GeneratedImage[] = [];
        let optimizedPrompt: string | undefined;
        let grounding: Pick<GeminiResponse, 'sources' | 'searchQueries' | 'groundingSkipped'> = {};

        for await (const chunk of service.generateStream({
          ...request,
          attachments,
          prompt: promptForModel,
          model: IMAGE_MODEL,
          ...promptPreparationFlags
        } as any)) {
          if (abortSignal.aborted) {
            throw new DOMException('Request aborted', 'AbortError');
          }
          chunkCount += 1;
          if (typeof chunk.text === 'string') {
            text = chunk.text;
          }
          if (Array.isArray(chunk.images)) {
            imagesOut = chunk.images;
          }
          if (typeof chunk.optimizedPrompt === 'string' && chunk.optimizedPrompt.trim()) {
            optimizedPrompt = chunk.optimizedPrompt;
          }
          if (chunk.sources) grounding = { ...grounding, sources: chunk.sources };
          if (chunk.searchQueries) grounding = { ...grounding, searchQueries: chunk.searchQueries };
          if (chunk.groundingSkipped) grounding = { ...grounding, groundingSkipped: true };

          if (chunkCount === 1) {
            updateProgress(35);
          }

          if (!sawImage && chunk.images && chunk.images.length > 0) {
            sawImage = true;
            updateProgress(90);
          } else if (!sawImage) {
            const paced = Math.min(80, 35 + chunkCount * 5);
            updateProgress(paced);
          }
        }

        updateProgress(sawImage ? 95 : 85);
        return normalizeResponseImagesToAspectRatio(
          { text, images: imagesOut, optimizedPrompt, ...grounding },
          request.generationConfig?.imageConfig?.aspectRatio
        );
      };

      const runImageGeneration = async (
        label: string,
        prompt: string,
        _referenceImages: ImageData[] | undefined,
        generateAttempt: (promptForAttempt: string, promptAlreadyOptimized: boolean) => Promise<GeminiResponse>,
        _originalPrompt = prompt,
        generationOptions: {
          timeoutMs?: number;
          maxRetries?: number;
          shouldRetry?: (error: unknown, attempt: number) => boolean;
        } = imageGenerationRetryOptions
      ): Promise<GeminiResponse> => {
        const effectiveGenerationRetryOptions = {
          timeoutMs: generationOptions.timeoutMs ?? imageGenerationRetryOptions.timeoutMs,
          maxRetries: generationOptions.maxRetries ?? imageGenerationRetryOptions.maxRetries,
          shouldRetry: generationOptions.shouldRetry,
        };
        if (abortSignal.aborted) {
          throw new DOMException('Request aborted', 'AbortError');
        }
        const rawResult = await runWithRetry(
          label,
          () => generateAttempt(prompt, false),
          effectiveGenerationRetryOptions
        );
        const normalizedResult = await normalizeResponseImagesToAspectRatio(
          rawResult,
          state.mode === 'visual-edit' ? null : generationConfig?.imageConfig?.aspectRatio
        );
        return {
          ...normalizedResult,
          optimizedPrompt: normalizedResult.optimizedPrompt || prompt
        };
      };

      const runBatchImageGeneration = async (
        label: string,
        prompt: string,
        _referenceImages: ImageData[] | undefined,
        generateAttempt: (promptForAttempt: string, promptAlreadyOptimized: boolean) => Promise<GeminiResponse>,
        _originalPrompt = prompt
      ): Promise<GeminiResponse> => {
        if (abortSignal.aborted) {
          throw new DOMException('Request aborted', 'AbortError');
        }
        const rawResult = await runWithRetry(
          label,
          () => generateAttempt(prompt, false),
          imageGenerationRetryOptions
        );
        const normalizedResult = await normalizeResponseImagesToAspectRatio(
          rawResult,
          generationConfig?.imageConfig?.aspectRatio
        );
        return {
          ...normalizedResult,
          optimizedPrompt: normalizedResult.optimizedPrompt || prompt
        };
      };

      // Build generation config
      const generationConfig = buildGenerationConfig(state, headshotAspectRatio ?? aspectRatioOverride);
      const generationConfigWithAbort: GenerationConfig = {
        ...generationConfig,
        abortSignal,
        openAI: isolatedPlainOutput
          ? { background: 'opaque' }
          : usesMasterplanSite
            // Fitting a design into real surroundings is fidelity work; medium
            // quality smears the neighbouring roofs and street detail.
            ? { quality: generationConfig.imageConfig?.imageSize === '4K' ? 'xhigh' : 'high' }
            : undefined,
        onProgress: updateImagePipelineProgress,
        // Nano Banana 3 grounds the image in Google Search (Generate, Scene
        // Compose and Masterplan each have their own switch).
        ...(effectiveImageGenerationModel === 'nano-banana' && (
          (state.mode === 'generate-text' && state.workflow.generateSearchGrounding) ||
          (state.mode === 'scene-compose' && state.workflow.sceneComposeSearchGrounding) ||
          (state.mode === 'masterplan' && state.workflow.masterplanSearchGrounding)
        )
          ? { googleSearch: true }
          : {}),
      };

      let result: GeminiResponse;
      let generationOutputSummary: Record<string, any> = {};
      const isTextOnlyMode = TEXT_ONLY_MODES.includes(state.mode);
      const hasImageSourceForPrompt = Boolean(
        masterplanSiteAerial ||
        baseImage ||
        plainGenerateContextImage ||
        (isHeadshotMode && images.length > 0)
      );
      const imageModelPrompt = !isTextOnlyMode && !isVideoMode && !isVisualEditMode
        ? adaptImagePromptForModel(state, fullPrompt, {
            hasSourceImage: hasImageSourceForPrompt,
            hasReferenceImages: images.length > (hasImageSourceForPrompt ? 1 : 0),
            promptKind: options.numberOfImages && options.numberOfImages > 1 ? 'batch' : 'generation'
          })
        : fullPrompt;

      // Handle different modes
      if (isTextOnlyMode) {
        if (state.mode === 'material-validation') {
          dispatch({
            type: 'UPDATE_MATERIAL_VALIDATION',
            payload: { isRunning: true, aiSummary: null, lastRunAt: Date.now(), error: null }
          });
          await runBatchMaterialValidation();
          result = { text: null, images: [] };
        } else if (state.mode === 'document-translate') {
          // Document translation mode — batch queue: translate every queued document one by one
          const docTranslate = state.workflow.documentTranslate;
          const queueSnapshot: DocumentTranslateQueueItem[] = (docTranslate.queue || []).map((item) => ({ ...item }));

          if (queueSnapshot.length === 0) {
            dispatch({
              type: 'UPDATE_DOCUMENT_TRANSLATE',
              payload: { error: 'Please upload at least one document to translate.', warnings: null, xlsxStats: null }
            });
            dispatch({ type: 'SET_GENERATING', payload: false });
            dispatch({ type: 'SET_PROGRESS', payload: 0 });
            dispatch({ type: 'SET_GENERATION_STAGE', payload: null });
            return;
          }

          // Check if the PDF converter is needed for any queued PDF document
          const hasPdf = queueSnapshot.some((item) => item.mimeType.includes('pdf'));
          if (hasPdf) {
            const hasCustomApi = ensurePdfConverterInitialized();

            if (!hasCustomApi) {
              dispatch({
                type: 'UPDATE_DOCUMENT_TRANSLATE',
                payload: {
                  error: 'PDF conversion service is unavailable. Please try again later.',
                  warnings: null,
                  xlsxStats: null,
                }
              });
              dispatch({ type: 'SET_GENERATING', payload: false });
              dispatch({ type: 'SET_PROGRESS', payload: 0 });
              dispatch({ type: 'SET_GENERATION_STAGE', payload: null });
              return;
            }
          }

          const totalCount = queueSnapshot.length;
          let processedCount = 0;
          const failedResults: Array<{ name: string; error: string }> = [];
          const completedResults: DocumentTranslateQueueItem[] = [];

          const syncQueue = (nextQueue: DocumentTranslateQueueItem[]) => {
            dispatch({
              type: 'UPDATE_DOCUMENT_TRANSLATE',
              payload: { queue: [...nextQueue] }
            });
          };

          const selectActive = (
            item: DocumentTranslateQueueItem,
            result?: { dataUrl: string; warnings: string[] | null; xlsxStats: XlsxTranslationStats | null }
          ) => {
            const done = Boolean(result);
            dispatch({
              type: 'UPDATE_DOCUMENT_TRANSLATE',
              payload: {
                activeDocumentId: item.id,
                sourceDocument: {
                  id: item.id,
                  name: item.name,
                  type: item.type,
                  mimeType: item.mimeType,
                  size: item.size,
                  dataUrl: item.dataUrl,
                  uploadedAt: item.uploadedAt,
                },
                translatedDocumentUrl: result?.dataUrl ?? null,
                warnings: result?.warnings ?? null,
                xlsxStats: result?.xlsxStats ?? null,
                error: null,
                progress: done
                  ? { phase: 'complete', currentSegment: 0, totalSegments: 0, currentBatch: 0, totalBatches: 0 }
                  : { phase: 'parsing', currentSegment: 0, totalSegments: 0, currentBatch: 0, totalBatches: 0 },
              }
            });
          };

          try {
            // Iterate by index so the full queue stays in the store: every
            // document is updated in place and none are dropped as the run goes.
            for (let index = 0; index < queueSnapshot.length; index++) {
              if (abortSignal.aborted) {
                throw new DOMException('Request aborted', 'AbortError');
              }
              const item = queueSnapshot[index];

              // Skip documents already handled by a previous run of the batch
              if (item.status === 'done') {
                completedResults.push(item);
                processedCount += 1;
                continue;
              }
              if (item.status === 'failed') {
                failedResults.push({ name: item.name, error: item.error || 'Translation failed.' });
                processedCount += 1;
                continue;
              }

              // Mark as processing and show it in the preview
              queueSnapshot[index] = { ...item, status: 'processing', error: null };
              syncQueue(queueSnapshot);
              selectActive(queueSnapshot[index]);

              try {
                const translationResult = await runWithRetry(
                  'document translation',
                  () => translateDocument({
                    sourceDocument: {
                      id: item.id,
                      name: item.name,
                      type: item.type,
                      mimeType: item.mimeType,
                      size: item.size,
                      dataUrl: item.dataUrl,
                      uploadedAt: item.uploadedAt,
                    },
                    sourceLanguage: docTranslate.sourceLanguage,
                    targetLanguage: docTranslate.targetLanguage,
                    translationModel: docTranslate.translationModel,
                    translateHeaders: docTranslate.translateHeaders,
                    translateFootnotes: docTranslate.translateFootnotes,
                    onProgress: (progress: TranslationProgress) => {
                      updateGenerationStage('generation');
                      dispatch({
                        type: 'UPDATE_DOCUMENT_TRANSLATE',
                        payload: { progress }
                      });
                      // Global progress: overall batch position + per-document progress
                      const docPercent = progress.totalSegments > 0
                        ? Math.min(1, progress.currentSegment / progress.totalSegments)
                        : 0;
                      const overall = Math.round(((processedCount + docPercent) / totalCount) * 100);
                      dispatch({ type: 'SET_PROGRESS', payload: Math.max(0, Math.min(100, overall)) });
                    },
                    abortSignal,
                  }),
                  { timeoutMs: 8 * 60 * 1000 }
                );

                const doneItem: DocumentTranslateQueueItem = {
                  ...queueSnapshot[index],
                  status: 'done',
                  translatedDocumentUrl: translationResult.dataUrl,
                  warnings: translationResult.warnings,
                  xlsxStats: translationResult.xlsxStats,
                  error: null,
                };
                queueSnapshot[index] = doneItem;
                syncQueue(queueSnapshot);
                completedResults.push(doneItem);
                selectActive(doneItem, translationResult);
              } catch (error) {
                if ((error as DOMException)?.name === 'AbortError') {
                  throw error;
                }
                const errorMessage = error instanceof Error ? error.message : 'Translation failed.';
                const failedItem: DocumentTranslateQueueItem = {
                  ...queueSnapshot[index],
                  status: 'failed',
                  error: errorMessage,
                };
                queueSnapshot[index] = failedItem;
                syncQueue(queueSnapshot);
                failedResults.push({ name: item.name, error: errorMessage });
                dispatch({
                  type: 'UPDATE_DOCUMENT_TRANSLATE',
                  payload: {
                    error: `${item.name}: ${errorMessage}`,
                    warnings: null,
                    xlsxStats: null,
                    progress: { phase: 'error', currentSegment: 0, totalSegments: 0, currentBatch: 0, totalBatches: 0 }
                  }
                });
              }

              processedCount += 1;
            }

            // Final summary: leave the last successful document selected so its
            // preview and download remain available.
            const lastDone = completedResults[completedResults.length - 1];
            if (lastDone && lastDone.translatedDocumentUrl) {
              selectActive(lastDone, {
                dataUrl: lastDone.translatedDocumentUrl,
                warnings: lastDone.warnings || null,
                xlsxStats: lastDone.xlsxStats || null,
              });
            }
            const summaryError =
              failedResults.length === 1
                ? `${failedResults[0].name}: ${failedResults[0].error}`
                : failedResults.length > 1
                  ? `${failedResults.length} of ${totalCount} document${totalCount === 1 ? '' : 's'} failed to translate.`
                  : null;

            // Move completed translations into `outputs` so the right panel keeps
            // every translated document, then clear them from the left queue so it
            // is ready for the next batch. Failed items stay queued for retry.
            const newOutputs: DocumentTranslateOutput[] = completedResults
              .filter((entry): entry is DocumentTranslateQueueItem & { translatedDocumentUrl: string } =>
                !!entry.translatedDocumentUrl
              )
              .map((entry) => ({
                id: entry.id,
                name: entry.name,
                type: entry.type,
                mimeType: entry.mimeType,
                size: entry.size,
                dataUrl: entry.dataUrl,
                uploadedAt: entry.uploadedAt,
                translatedDocumentUrl: entry.translatedDocumentUrl,
                warnings: entry.warnings || null,
                xlsxStats: entry.xlsxStats || null,
                translatedAt: Date.now(),
              }));
            const existingOutputIds = new Set((docTranslate.outputs || []).map((output) => output.id));
            const mergedOutputs = [
              ...(docTranslate.outputs || []),
              ...newOutputs.filter((output) => !existingOutputIds.has(output.id)),
            ];
            const remainingQueue = queueSnapshot.filter((entry) => entry.status !== 'done');

            dispatch({
              type: 'UPDATE_DOCUMENT_TRANSLATE',
              payload: {
                error: summaryError,
                outputs: mergedOutputs,
                queue: remainingQueue,
                progress: {
                  phase: failedResults.length === totalCount ? 'error' : 'complete',
                  currentSegment: 0,
                  totalSegments: 0,
                  currentBatch: 0,
                  totalBatches: 0,
                },
              }
            });
          } catch (error) {
            if ((error as DOMException)?.name === 'AbortError') {
              dispatch({
                type: 'UPDATE_DOCUMENT_TRANSLATE',
                payload: {
                  error: 'Translation cancelled.',
                  warnings: null,
                  xlsxStats: null,
                  progress: { phase: 'idle', currentSegment: 0, totalSegments: 0, currentBatch: 0, totalBatches: 0 }
                }
              });
            } else {
              dispatch({
                type: 'UPDATE_DOCUMENT_TRANSLATE',
                payload: {
                  error: error instanceof Error ? error.message : 'Translation failed.',
                  warnings: null,
                  xlsxStats: null,
                  progress: { phase: 'error', currentSegment: 0, totalSegments: 0, currentBatch: 0, totalBatches: 0 }
                }
              });
            }
          }
          result = { text: null, images: [] };
        } else if (state.mode === 'bilingual-contract') {
          const contract = state.workflow.bilingualContract;
          const sourceDocument = contract.sourceDocument!;
          dispatch({
            type: 'UPDATE_BILINGUAL_CONTRACT',
            payload: { error: null, progress: { phase: 'translating', percent: 2, message: 'Preparing contract…' } },
          });

          try {
            const contractResult = await runWithRetry(
              'bilingual contract',
              () => createBilingualContract({
                sourceDocument,
                sourceLanguage: contract.sourceLanguage,
                targetLanguage: contract.targetLanguage,
                layout: contract.layout,
                order: contract.order,
                translationModel: contract.translationModel,
                columnHeaders: contract.columnHeaders,
                columnDivider: contract.columnDivider,
                italicTranslation: contract.italicTranslation,
                onProgress: (progress) => {
                  updateGenerationStage(progress.phase === 'building' ? 'finalizing' : 'generation');
                  dispatch({ type: 'UPDATE_BILINGUAL_CONTRACT', payload: { progress } });
                  updateProgress(progress.percent);
                },
                abortSignal,
              }),
              { timeoutMs: 15 * 60 * 1000, maxRetries: 1 }
            );

            const output: BilingualContractOutput = {
              id: nanoid(),
              sourceName: sourceDocument.name,
              name: contractResult.name,
              dataUrl: contractResult.dataUrl,
              layout: contract.layout,
              sourceLanguageLabel: contractResult.sourceLanguageLabel,
              targetLanguageLabel: contractResult.targetLanguageLabel,
              warnings: contractResult.warnings.length > 0 ? contractResult.warnings : null,
              createdAt: Date.now(),
            };
            dispatch({
              type: 'UPDATE_BILINGUAL_CONTRACT',
              payload: {
                outputs: [...contract.outputs, output],
                activeOutputId: output.id,
                error: null,
                progress: { phase: 'complete', percent: 100, message: 'Bilingual contract ready.' },
              },
            });
          } catch (error) {
            const cancelled = (error as DOMException)?.name === 'AbortError';
            dispatch({
              type: 'UPDATE_BILINGUAL_CONTRACT',
              payload: {
                error: cancelled ? 'Bilingual contract cancelled.' : error instanceof Error ? error.message : 'Could not create the bilingual contract.',
                progress: { phase: cancelled ? 'idle' : 'error', percent: 0 },
              },
            });
          }
          result = { text: null, images: [] };
        } else if (state.mode === 'cv-convert') {
          const cvConversion = state.workflow.cvConversion;
          if (cvConversion.sourceDocuments.length === 0 || !cvConversion.templateDocument) {
            dispatch({
              type: 'UPDATE_CV_CONVERSION',
              payload: { error: 'Upload at least one company CV and a tender template before converting.' }
            });
            return;
          }

          const streamedOutputs: CvConversionOutput[] = [];
          dispatch({
            type: 'UPDATE_CV_CONVERSION',
            payload: {
              outputs: [],
              activeOutputId: null,
              error: null,
              progress: {
                phase: 'converting',
                currentDocument: 0,
                totalDocuments: cvConversion.sourceDocuments.length,
                percent: 0,
                message: 'Preparing tender template…',
              },
            },
          });

          try {
            const outputs = await runWithRetry(
              'tender CV conversion',
              () => convertCvBatch({
                sourceDocuments: cvConversion.sourceDocuments,
                templateDocument: cvConversion.templateDocument!,
                targetLanguage: cvConversion.targetLanguage,
                conversionModel: cvConversion.conversionModel,
                onProgress: (progress: CvConversionProgress) => {
                  updateGenerationStage(progress.phase === 'rebuilding' ? 'finalizing' : 'generation');
                  dispatch({ type: 'UPDATE_CV_CONVERSION', payload: { progress } });
                  updateProgress(progress.percent);
                },
                onOutput: (output: CvConversionOutput) => {
                  streamedOutputs.push(output);
                  const latestSuccessfulOutput = [...streamedOutputs].reverse().find((candidate) => candidate.dataUrl);
                  dispatch({
                    type: 'UPDATE_CV_CONVERSION',
                    payload: {
                      outputs: [...streamedOutputs],
                      activeOutputId: latestSuccessfulOutput?.id ?? null,
                    },
                  });
                },
                abortSignal,
              }),
              { timeoutMs: 20 * 60 * 1000 }
            );

            const successfulOutputs = outputs.filter((output) => output.dataUrl);
            dispatch({
              type: 'UPDATE_CV_CONVERSION',
              payload: {
                outputs,
                activeOutputId: successfulOutputs.at(-1)?.id ?? null,
                error: successfulOutputs.length === 0 ? 'No CVs could be converted. Review the output errors and try again.' : null,
                progress: {
                  phase: 'complete',
                  currentDocument: cvConversion.sourceDocuments.length,
                  totalDocuments: cvConversion.sourceDocuments.length,
                  percent: 100,
                  message: `Converted ${successfulOutputs.length} of ${cvConversion.sourceDocuments.length} CVs.`,
                },
              },
            });
          } catch (error) {
            const cancelled = (error as DOMException)?.name === 'AbortError';
            dispatch({
              type: 'UPDATE_CV_CONVERSION',
              payload: {
                error: cancelled ? 'CV conversion cancelled.' : error instanceof Error ? error.message : 'CV conversion failed.',
                progress: {
                  phase: cancelled ? 'idle' : 'error',
                  currentDocument: 0,
                  totalDocuments: cvConversion.sourceDocuments.length,
                  percent: 0,
                },
              },
            });
          }
          result = { text: null, images: [] };
        } else {
          updateGenerationStage('generation');
          updateProgress(10);
          const textGenerationConfig = generationConfig;
          // Text-only generation (analysis modes)
          const text = await runWithRetry('text generation', () => service.generateText({
            prompt: fullPrompt || 'Analyze the provided materials and return a concise validation summary.',
            images,
            attachments,
            generationConfig: generationConfigWithAbort
          }));
          if (!text.trim()) {
            throw new Error('No text returned from Gemini. Ensure the model supports document analysis.');
          }
          result = { text, images: [] };
        }
      } else if (isMultiAngleMode) {
        updateProgress(10);
        if (abortSignal.aborted) {
          throw new DOMException('Request aborted', 'AbortError');
        }
        const wf = state.workflow;
        const count = Math.max(1, wf.multiAngleViewCount);
        const [azStart, azEnd] = wf.multiAngleAzimuthRange;
        const [elStart, elEnd] = wf.multiAngleElevationRange;
        const span = azEnd - azStart;
        const fullCircle = Math.abs(span - 360) < 0.001;
        const step = count > 1 ? (fullCircle ? span / count : span / (count - 1)) : 0;

        // Calculate angle views based on distribution mode
        const angleViews = wf.multiAngleDistribution === 'manual' && wf.multiAngleAngles.length > 0
          ? wf.multiAngleAngles.slice(0, count)
          : Array.from({ length: count }, (_, index) => {
              const t = count > 1 ? index / (count - 1) : 0.5;
              return {
                azimuth: Math.round((azStart + step * index) * 10) / 10,
                elevation: Math.round((elStart + (elEnd - elStart) * t) * 10) / 10,
              };
            });

        const outputs: Array<{ id: string; name: string; url: string }> = [];
        const imagesOut: GeneratedImage[] = [];
        const sourceForHistory = state.sourceImage ?? (isSourceLockedMode ? state.uploadedImage : null);
        const hasSourceEntry = sourceForHistory
          ? state.history.some((item) => item.thumbnail === sourceForHistory && item.settings?.kind === 'source')
          : false;
        if (state.mode !== 'generate-text' && sourceForHistory && !hasSourceEntry) {
          dispatch({
            type: 'ADD_HISTORY',
            payload: {
              id: nanoid(),
              timestamp: Date.now(),
              thumbnail: sourceForHistory,
              prompt: basePrompt,
              attachments: attachmentUrls,
              mode: state.mode,
              settings: { kind: 'source' }
            }
          });
        }
        const normalizeAzimuth = (value: number) => ((value % 360) + 360) % 360;
        const compassLabel = (azimuth: number) => {
          const directions = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
          const index = Math.round(normalizeAzimuth(azimuth) / 45) % directions.length;
          return directions[index];
        };
        const facadeDescriptor = (azimuth: number) => {
          const normalized = normalizeAzimuth(azimuth);
          if (normalized < 22.5 || normalized >= 337.5) return 'front';
          if (normalized < 67.5) return 'front-right';
          if (normalized < 112.5) return 'right';
          if (normalized < 157.5) return 'back-right';
          if (normalized < 202.5) return 'back';
          if (normalized < 247.5) return 'back-left';
          if (normalized < 292.5) return 'left';
          return 'front-left';
        };

        // Build descriptions for each angle
        const angleDescriptions: string[] = [];
        for (let i = 0; i < angleViews.length; i++) {
          const view = angleViews[i];
          const azimuth = normalizeAzimuth(view.azimuth);
          const elevation = view.elevation;
          const direction = compassLabel(azimuth);

          let viewName = '';
          let cameraTransform = '';

          if (azimuth === 0) {
            viewName = 'Front';
            cameraTransform = '0-degree rotation around the Y-axis (front view)';
          } else if (azimuth === 90) {
            viewName = 'Profile (Right)';
            cameraTransform = '90-degree rotation around the Y-axis to show the right side';
          } else if (azimuth === 180) {
            viewName = 'Rear';
            cameraTransform = '180-degree rotation around the Y-axis to show the back';
          } else if (azimuth === 270) {
            viewName = 'Profile (Left)';
            cameraTransform = '270-degree rotation around the Y-axis to show the left side';
          } else {
            viewName = `Angle ${azimuth}°`;
            cameraTransform = `${azimuth}-degree rotation around the Y-axis`;
          }

          if (elevation !== 0) {
            cameraTransform += ` and ${Math.abs(elevation)}-degree tilt ${elevation > 0 ? 'down' : 'up'} on the X-axis`;
          }

          angleDescriptions.push(`Panel ${i + 1} (${viewName}): ${cameraTransform}`);
        }

        // Nano Banana 3: make the first view alone, then use it as a reference
        // for every other view so materials, colours and lighting stay put.
        const useConsistentViews =
          effectiveImageGenerationModel === 'nano-banana' &&
          wf.multiAngleConsistency &&
          count > 1 &&
          images.length > 0;

        if (useConsistentViews) {
          const MATCH_FIRST_VIEW =
            'Match the materials, colours, lighting, furniture and details of the attached reference view exactly; only the camera angle changes.';
          const buildViewPrompt = (index: number, referenceView: boolean) => [
            'Using the first attached image as the absolute geometric reference, generate one photorealistic architectural view of this building from a new camera position.',
            `${angleDescriptions[index].replace(/^Panel \d+ /, 'Camera ')}.`,
            'Keep the internal proportions, textures and material properties 100% consistent. Use a fixed global light source so shadows follow the camera. Do not add text, labels or annotations.',
            referenceView ? `The last attached image is the first finished view. ${MATCH_FIRST_VIEW}` : '',
            fullPrompt ? `Additional requirements: ${fullPrompt}` : '',
          ].filter((part) => part.trim()).join(' ');
          const viewGenerationConfig: GenerationConfig = {
            ...generationConfig,
            abortSignal,
            onProgress: updateImagePipelineProgress,
          };
          const generateView = async (index: number, firstView: GeneratedImage | null) => {
            const viewImages = firstView
              ? [...images, { base64: firstView.base64, mimeType: firstView.mimeType } as ImageData]
              : images;
            const viewPrompt = buildViewPrompt(index, Boolean(firstView));
            const viewResult = await runImageGeneration(
              `multi-angle view ${index + 1}`,
              viewPrompt,
              viewImages,
              (promptForAttempt) => service.generateImages({
                prompt: promptForAttempt,
                images: viewImages,
                imageGenerationModel: effectiveImageGenerationModel,
                generationConfig: viewGenerationConfig,
                promptOptimized: true,
                skipPromptOptimization: true,
              } as any),
              viewPrompt
            );
            const viewImage = pickFinalImage(viewResult.images);
            if (!viewImage) throw new Error(`No image generated for view ${index + 1}`);
            return { viewImage, viewPrompt, optimizedPrompt: viewResult.optimizedPrompt };
          };

          const first = await generateView(0, null);
          updateProgress(40);
          const rest = await Promise.allSettled(
            angleViews.slice(1).map((_, offset) => generateView(offset + 1, first.viewImage))
          );
          if (abortSignal.aborted) {
            throw new DOMException('Request aborted', 'AbortError');
          }
          const finished = [
            { index: 0, ...first },
            ...rest.flatMap((entry, offset) =>
              entry.status === 'fulfilled' ? [{ index: offset + 1, ...entry.value }] : []
            ),
          ];
          const failedCount = rest.length - (finished.length - 1);
          if (failedCount > 0) {
            dispatch({
              type: 'SET_APP_ALERT',
              payload: {
                id: nanoid(),
                tone: 'error',
                message: `${failedCount} of ${count} views could not be made. The others are ready.`,
              },
            });
          }
          updateProgress(80);

          for (const item of finished) {
            outputs.push({
              id: nanoid(),
              name: `View ${item.index + 1} of ${count}`,
              url: item.viewImage.dataUrl,
            });
            imagesOut.push({
              base64: item.viewImage.base64,
              mimeType: item.viewImage.mimeType,
              dataUrl: item.viewImage.dataUrl,
            });
            dispatch({
              type: 'ADD_HISTORY',
              payload: {
                id: nanoid(),
                timestamp: Date.now(),
                thumbnail: item.viewImage.dataUrl,
                prompt: item.viewPrompt,
                modelPrompt: item.optimizedPrompt,
                attachments: attachmentUrls,
                mode: state.mode,
                settings: {
                  kind: 'multi-angle',
                  viewIndex: item.index + 1,
                  viewCount: count,
                },
              },
            });
          }

          updateProgress(90);
          dispatch({ type: 'UPDATE_WORKFLOW', payload: { multiAngleOutputs: outputs } });
          result = { text: null, images: imagesOut };
          multiAngleHistoryHandled = true;
        } else {
          // Determine optimal grid layout for various view counts
          let gridRows = 1;
          let gridCols = count;

          if (count === 1) {
            gridRows = 1;
            gridCols = 1;
          } else if (count === 2) {
            gridRows = 1;
            gridCols = 2;
          } else if (count === 3) {
            gridRows = 1;
            gridCols = 3;
          } else if (count === 4) {
            gridRows = 2;
            gridCols = 2;
          } else if (count === 5) {
            gridRows = 2;
            gridCols = 3; // 2x3 grid with one empty slot
          } else if (count === 6) {
            gridRows = 2;
            gridCols = 3;
          } else if (count === 7) {
            gridRows = 2;
            gridCols = 4; // 2x4 grid with one empty slot
          } else if (count === 8) {
            gridRows = 2;
            gridCols = 4;
          } else if (count === 9) {
            gridRows = 3;
            gridCols = 3;
          } else if (count === 10) {
            gridRows = 2;
            gridCols = 5;
          } else if (count === 12) {
            gridRows = 3;
            gridCols = 4;
          } else {
            // For other counts, create a 2-row layout
            gridRows = 2;
            gridCols = Math.ceil(count / 2);
          }

          // Map panel numbers to letters
          const panelLetters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'];

          // Build frame descriptions with letters
          const frameDescriptions: string[] = [];
          for (let i = 0; i < angleViews.length; i++) {
            const view = angleViews[i];
            const azimuth = normalizeAzimuth(view.azimuth);
            const elevation = view.elevation;
            const letter = panelLetters[i] || `${i + 1}`;

            let frameDesc = '';
            if (azimuth === 0 && elevation === 0) {
              frameDesc = `Frame ${letter} (Front): The original view for reference.`;
            } else if (azimuth === 90 && elevation === 0) {
              frameDesc = `Frame ${letter} (Profile): A 90-degree rotation around the Y-axis to show the right side.`;
            } else if (azimuth === 180 && elevation === 0) {
              frameDesc = `Frame ${letter} (Rear): A 180-degree rotation around the Y-axis to show the back.`;
            } else if (azimuth === 270 && elevation === 0) {
              frameDesc = `Frame ${letter} (Left Profile): A 270-degree rotation around the Y-axis to show the left side.`;
            } else {
              let rotationDesc = `A ${azimuth}-degree rotation around the Y-axis`;
              if (elevation !== 0) {
                rotationDesc += ` and a ${Math.abs(elevation)}-degree tilt ${elevation > 0 ? 'down' : 'up'} on the X-axis`;
              }
              frameDesc = `Frame ${letter}: ${rotationDesc}.`;
            }
            frameDescriptions.push(frameDesc);
          }

          // Build the grid prompt using the exact structure that works
          const gridPrompt = [
            `Act as a 3D camera operator. Using the attached image as the absolute geometric reference, generate a multi-angle orthographic study of this building. Keep the internal proportions, textures, and material properties 100% consistent.`,
            ``,
            `Render a ${gridRows}x${gridCols} grid showing the following specific camera transformations:`,
            ``,
            ...frameDescriptions,
            ``,
            `Do not add text labels, letters, markings, or panel IDs such as A, B, or C. Generate clean panels without annotations.`,
            ``,
            `Lighting Instruction: Maintain a fixed global light source so that shadows shift realistically as the camera moves around the building. No hallucinations or added features.`,
            ``,
            fullPrompt ? `Additional requirements: ${fullPrompt}` : '',
          ].filter(p => p.trim()).join(' ');
          const gridPromptForModel = adaptImagePromptForModel(state, gridPrompt, {
            hasSourceImage: images.length > 0,
            hasReferenceImages: false,
            promptKind: 'grid'
          });

          updateProgress(10);

          // Use the global generation config (respects user's resolution choice)
          const gridGenerationConfig: GenerationConfig = {
            ...generationConfig,
            abortSignal,
            onProgress: updateImagePipelineProgress
          };

          // Generate the grid image
          const gridResult = await runImageGeneration(
            'multi-angle grid',
            gridPromptForModel,
            images.length > 0 ? images : undefined,
            (promptForAttempt, promptAlreadyOptimized) => service.generateImages({
              prompt: promptForAttempt,
              images: images.length > 0 ? images : undefined,
              imageGenerationModel: effectiveImageGenerationModel,
              generationConfig: gridGenerationConfig,
              ...(promptAlreadyOptimized ? { promptOptimized: true, skipPromptOptimization: true } : {})
            } as any),
            gridPromptForModel
          );

          const gridImage = pickFinalImage(gridResult.images);
          if (!gridImage) {
            throw new Error('No grid image generated');
          }

          updateProgress(70);

          // TODO: Split the grid into individual panels
          // For now, just store the full grid
          outputs.push({
            id: nanoid(),
            name: `Multi-angle Grid (${count} views)`,
            url: gridImage.dataUrl
          });

          imagesOut.push({
            base64: gridImage.base64,
            mimeType: gridImage.mimeType,
            dataUrl: gridImage.dataUrl
          });

          dispatch({
            type: 'ADD_HISTORY',
            payload: {
              id: nanoid(),
              timestamp: Date.now(),
              thumbnail: gridImage.dataUrl,
              prompt: gridPromptForModel,
              modelPrompt: gridResult.optimizedPrompt,
              attachments: attachmentUrls,
              mode: state.mode,
              settings: {
                kind: 'multi-angle',
                gridLayout: `${gridRows}x${gridCols}`
              }
            }
          });

          updateProgress(90);

          dispatch({ type: 'UPDATE_WORKFLOW', payload: { multiAngleOutputs: outputs } });
          result = { text: null, images: imagesOut };
          multiAngleHistoryHandled = true;
        }
      } else if (isUpscaleMode) {
        updateProgress(10);
        const wf = state.workflow;
        const hasBatchQueue = wf.upscaleBatch.length > 0;
        const canvasUpscaleItem = !hasBatchQueue && state.uploadedImage
          ? {
              id: `canvas-${Date.now()}`,
              name: 'Canvas Image',
              status: 'queued' as const,
              url: state.uploadedImage
            }
          : null;
        const queued = hasBatchQueue
          ? wf.upscaleBatch.map((item) => ({ ...item }))
          : canvasUpscaleItem
            ? [canvasUpscaleItem]
            : [];
        const failedItems: typeof queued = []; // Track failed items to keep them in the batch
        const syncUpscaleBatch = (nextBatch: typeof queued) => {
          if (!hasBatchQueue) return;
          upscaleBatchSnapshotRef.current = nextBatch.map((item) => ({ ...item }));
          dispatch({ type: 'UPDATE_WORKFLOW', payload: { upscaleBatch: [...nextBatch] } });
        };
        syncUpscaleBatch(queued);
        const completedIds = new Set(queued.filter((item) => item.status === 'done').map((item) => item.id));
        const imagesOut: GeneratedImage[] = [];

        const totalCount = queued.length;
        let processedCount = 0;
        // Set once the API refuses the native upscale request shape, so the
        // rest of the batch goes straight to the prompt-guided upscale.
        let nativeUpscaleRejected = false;

        while (queued.length > 0) {
          if (abortSignal.aborted) {
            throw new DOMException('Request aborted', 'AbortError');
          }
          const item = queued[0];

          // Skip items that are already in failed status (from previous runs)
          if (item.status === 'failed') {
            failedItems.push(item);
            queued.shift();
            processedCount += 1;
            const progress = Math.round((processedCount / Math.max(totalCount, 1)) * 90);
            updateProgress(progress);
            syncUpscaleBatch([...failedItems, ...queued]);
            continue;
          }

          if (item.status === 'done' && item.url) {
            const existing = dataUrlToImageData(item.url);
            if (existing) {
              imagesOut.push({
                base64: existing.base64,
                mimeType: existing.mimeType,
                dataUrl: item.url
              });
            }
            queued.shift();
            processedCount += 1;
            const progress = Math.round((processedCount / Math.max(totalCount, 1)) * 90);
            updateProgress(progress);
            syncUpscaleBatch([...failedItems, ...queued]);
            continue;
          }
          if (!item.url) {
            queued.shift();
            processedCount += 1;
            const progress = Math.round((processedCount / Math.max(totalCount, 1)) * 90);
            updateProgress(progress);
            syncUpscaleBatch([...failedItems, ...queued]);
            continue;
          }
          const currentRetryCount = item.retryCount || 0;
          queued[0] = { ...item, status: 'processing', retryCount: currentRetryCount };
          syncUpscaleBatch(queued);

          const source = dataUrlToImageData(item.url);
          if (!source) {
            queued.shift();
            processedCount += 1;
            const progress = Math.round((processedCount / Math.max(totalCount, 1)) * 90);
            updateProgress(progress);
            syncUpscaleBatch(queued);
            continue;
          }

          const itemAspectRatio = await resolveClosestAspectRatio(item.url);

          // Retry logic: up to 3 retries per image
          const MAX_RETRIES = 3;
          // GPT Images renders the full 4K canvas (3840x2160 at high quality),
          // which regularly takes several minutes; match the gateway's window.
          const isOpenAIUpscale = effectiveImageGenerationModel === 'chatgpt-images-2-5';
          // Nano Banana 3's content-locked upscale: no prompt, same framing.
          const isNativeUpscale = effectiveImageGenerationModel === 'nano-banana' &&
            wf.upscaleMode === 'resolution' &&
            wf.upscaleEngine !== 'enhance' &&
            !nativeUpscaleRejected;
          // Both image models render 4K-8K canvases that can take minutes;
          // match the gateway's 10-minute window.
          const isLongRunningUpscale = isOpenAIUpscale || effectiveImageGenerationModel === 'nano-banana';
          const REQUEST_TIMEOUT_MS = isLongRunningUpscale ? 10 * 60 * 1000 : 2 * 60 * 1000;
          let upscaleSuccess = false;
          let lastError: Error | null = null;

          for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            try {
              if (abortSignal.aborted) {
                throw new DOMException('Request aborted', 'AbortError');
              }

              // Update retry count in UI
              if (attempt > 0) {
                queued[0] = { ...item, status: 'processing', retryCount: attempt };
                syncUpscaleBatch(queued);
              }

              if (isNativeUpscale) try {
                const nativeImageSize = state.output.resolution === '8k'
                  ? '8K'
                  : state.output.resolution === '4k'
                    ? '4K'
                    : '2K';
                const nativeResult = await runWithRetry(
                  'native image upscale',
                  () => service.upscaleImages({
                    images: [source],
                    imageSize: nativeImageSize,
                    abortSignal,
                    onProgress: updateImagePipelineProgress,
                  }),
                  { timeoutMs: REQUEST_TIMEOUT_MS, maxRetries: 0 }
                );
                const nativeImage = pickFinalImage(nativeResult.images);
                if (!nativeImage) {
                  throw new Error('Nano Banana 3 returned no upscaled image.');
                }
                queued[0] = { ...item, status: 'done', url: nativeImage.dataUrl, retryCount: attempt };
                imagesOut.push(nativeImage);
                dispatch({ type: 'SET_IMAGE', payload: nativeImage.dataUrl });
                dispatch({ type: 'SET_CANVAS_ZOOM', payload: 1 });
                dispatch({ type: 'SET_CANVAS_PAN', payload: { x: 0, y: 0 } });
                if (!completedIds.has(item.id)) {
                  dispatch({
                    type: 'ADD_HISTORY',
                    payload: {
                      id: nanoid(),
                      timestamp: Date.now(),
                      thumbnail: nativeImage.dataUrl,
                      prompt: `Native ${nativeImageSize} upscale`,
                      attachments: attachmentUrls,
                      mode: state.mode,
                      settings: undefined
                    }
                  });
                  completedIds.add(item.id);
                }
                upscaleSuccess = true;
                break;
              } catch (nativeError) {
                const status = (nativeError as { status?: number })?.status;
                const message = nativeError instanceof Error ? nativeError.message : '';
                if (status !== 400 && !/\(400\)|INVALID_ARGUMENT/i.test(message)) throw nativeError;
                console.warn('[Nano Banana 3] Native upscale was rejected; using the prompt-guided upscale instead.', nativeError);
                nativeUpscaleRejected = true;
              }

              // Create a timeout-aware generation call
              const upscalePrompt = adaptImagePromptForModel(state, fullPrompt, {
                hasSourceImage: true,
                hasReferenceImages: false,
                promptKind: 'edit'
              });
              const upscaleGenerationConfig = {
                ...buildGenerationConfig(state, itemAspectRatio || inputAspectRatio || undefined),
                abortSignal,
                onProgress: updateImagePipelineProgress
              };
              const rawUpscaleResult = await runWithRetry(
                'image upscale',
                () => service.generateImages({
                  prompt: upscalePrompt,
                  images: [source],
                  imageGenerationModel: effectiveImageGenerationModel,
                  generationConfig: upscaleGenerationConfig,
                  skipPromptOptimization: true
                } as any),
                { timeoutMs: REQUEST_TIMEOUT_MS, maxRetries: 0 }
              );
              const upscaleResult = await normalizeResponseImagesToAspectRatio(
                rawUpscaleResult,
                upscaleGenerationConfig.imageConfig?.aspectRatio
              );

              const finalUpscaleImage = pickFinalImage(upscaleResult.images);
              if (finalUpscaleImage) {
                const outputUrl = finalUpscaleImage.dataUrl;
                queued[0] = { ...item, status: 'done', url: outputUrl, retryCount: attempt };
                imagesOut.push({
                  base64: finalUpscaleImage.base64,
                  mimeType: finalUpscaleImage.mimeType,
                  dataUrl: outputUrl
                });

                dispatch({ type: 'SET_IMAGE', payload: outputUrl });
                dispatch({ type: 'SET_CANVAS_ZOOM', payload: 1 });
                dispatch({ type: 'SET_CANVAS_PAN', payload: { x: 0, y: 0 } });

                if (!completedIds.has(item.id)) {
                  dispatch({
                    type: 'ADD_HISTORY',
                    payload: {
                      id: nanoid(),
                      timestamp: Date.now(),
                      thumbnail: outputUrl,
                      prompt: basePrompt,
                      modelPrompt: upscaleResult.optimizedPrompt,
                      attachments: attachmentUrls,
                      mode: state.mode,
                      settings: undefined
                    }
                  });
                  completedIds.add(item.id);
                }
                upscaleSuccess = true;
                break; // Success, exit retry loop
              } else {
                // No image returned but no error - treat as success with no output
                queued[0] = { ...item, status: 'done', retryCount: attempt };
                upscaleSuccess = true;
                break;
              }
            } catch (error) {
              lastError = error as Error;

              // Don't retry user-initiated abort errors
              if ((error as DOMException)?.name === 'AbortError') {
                throw error;
              }
              const isTimeout = lastError.message?.includes('timed out');
              // An abandoned GPT Images request still finishes and bills; after
              // a 10-minute timeout, retrying would only repeat the same cost.
              if (isTimeout && isLongRunningUpscale) break;
              // If we have more retries left, wait before retrying
              // Shorter delay for timeouts since we already waited
              if (attempt < MAX_RETRIES) {
                const delay = isTimeout ? 1000 : Math.min(1000 * Math.pow(2, attempt), 8000);
                await new Promise(resolve => setTimeout(resolve, delay));
              }
            }
          }

          // If all retries failed, mark as failed and keep in batch so user can retry
          if (!upscaleSuccess) {
            const errorMessage = lastError?.message || 'Upscale failed after multiple attempts';
            const failedItem = {
              ...item,
              status: 'failed' as const,
              retryCount: MAX_RETRIES + 1,
              error: errorMessage
            };

            // Add to failed items to keep in batch
            failedItems.push(failedItem);

            // Show alert for the failed image but continue processing
            dispatch({
              type: 'SET_APP_ALERT',
              payload: {
                id: nanoid(),
                tone: 'warning',
                message: hasBatchQueue
                  ? `Failed to upscale "${item.name}" after ${MAX_RETRIES + 1} attempts. Image kept in queue for retry.`
                  : `Failed to upscale the current canvas image after ${MAX_RETRIES + 1} attempts.`
              }
            });
          }

          queued.shift();
          processedCount += 1;
          const progress = Math.round((processedCount / Math.max(totalCount, 1)) * 90);
          updateProgress(progress);
          syncUpscaleBatch([...failedItems, ...queued]);
        }

        upscaleBatchSnapshotRef.current = null;
        result = { text: null, images: imagesOut };
      } else if (isVisualEditMode && isVisualNanoBanana3Tool(state.workflow.activeTool)) {
        // Fill, Regions and Translate text: Nano Banana 3 edits. Masked results are
        // composited back through the user's own selection, so pixels outside
        // it are restored from the source on every path.
        updateProgress(8);
        if (state.workflow.visualAutoSelecting) {
          throw new Error('Wait for auto-selection to finish before applying the edit.');
        }
        const sourceImageUrl = state.uploadedImage;
        if (!sourceImageUrl) {
          throw new Error('No source image available for visual edit.');
        }
        const activeVisualTool = state.workflow.activeTool;
        visualEditSession = {
          sourceImageUrl,
          activeTool: activeVisualTool,
          visualSelections: state.workflow.visualSelections,
        };
        activeVisualEditSessionRef.current = visualEditSession;
        assertVisualEditSessionCurrent();

        const featherAmount = state.workflow.visualSelection.featherEnabled
          ? state.workflow.visualSelection.featherAmount
          : 0;
        const referenceImage = await normalizeGatewayImageEditReference(
          state.workflow.visualReferenceImage ? dataUrlToImageData(state.workflow.visualReferenceImage) : null
        );
        // Translate text works from the image alone; a stray reference would
        // only invite the model to copy from it.
        const referenceImages = referenceImage && activeVisualTool !== 'translate' ? [referenceImage] : undefined;
        let guidedFallbacks = 0;

        // One masked edit of `baseUrl` inside `shapes`, returned at the full
        // resolution of `baseUrl`.
        const runMaskedEdit = async (
          baseUrl: string,
          shapes: VisualSelectionShape[],
          prompt: string,
          precision: 'exact' | 'blend',
          label: string,
          options: { skipPromptOptimization?: boolean; referenceImages?: GatewayImageEditReference[] } = {}
        ): Promise<GeneratedImage> => {
          const snapshot = await renderVisualSelectionSnapshot(baseUrl, shapes);
          if (!snapshot || !hasUsableVisualSelection(shapes)) {
            throw new Error(`${label}: the selection is empty. Draw it again before applying.`);
          }
          const selectedMaskDataUrl = snapshot.canvas.toDataURL('image/png');
          // Blend lets the model paint a margin past the selection so objects
          // that cross the edge are finished, not clipped.
          const marginMaskDataUrl = precision === 'blend'
            ? await createDilatedMaskDataUrl(
                selectedMaskDataUrl,
                getNanoBanana3BlendMarginPx(snapshot.canvas.width, snapshot.canvas.height)
              )
            : null;
          const maskForModel = marginMaskDataUrl ?? selectedMaskDataUrl;
          const editableMask = dataUrlToImageData(await createEditableMaskDataUrl(maskForModel, false));
          const sourceImage = dataUrlToImageData(baseUrl);
          if (!sourceImage || !editableMask) {
            throw new Error(`${label}: failed to prepare the image and mask.`);
          }
          const response = await runImageGeneration(
            'nano banana 3 masked edit',
            prompt,
            [sourceImage],
            (promptForAttempt) => service.editImage({
              sourceImage,
              maskImage: editableMask,
              maskMode: precision === 'exact' ? 'strict' : 'guided',
              referenceImages: options.referenceImages ?? referenceImages,
              prompt: promptForAttempt,
              editType: 'inpaint',
              skipPromptOptimization: options.skipPromptOptimization,
              activeTool: 'select',
              imageGenerationModel: 'nano-banana',
              generationConfig: generationConfigWithAbort,
            }),
            prompt
          );
          const generated = pickFinalImage(response.images);
          if (!generated) {
            throw new Error(`${label}: Nano Banana 3 returned no image.`);
          }
          if (response.hardMaskApplied === false) guidedFallbacks += 1;
          return marginMaskDataUrl
            ? compositeNanoBanana3BlendResult(baseUrl, generated, selectedMaskDataUrl, marginMaskDataUrl)
            : compositeVisualEditResult(baseUrl, generated, selectedMaskDataUrl, false);
        };

        if (activeVisualTool === 'fill') {
          const fill = state.workflow.visualFill;
          const prompt = fill.prompt.trim();
          if (!prompt) {
            throw new Error('Describe what should fill the selected area.');
          }
          const shapes = state.workflow.visualSelections;
          if (!hasUsableVisualSelection(shapes)) {
            throw new Error('Select the area you want to fill before applying.');
          }
          const count = Math.max(1, Math.min(4, Math.round(fill.variations) || 1));
          updateGenerationStage('aiLayer');
          updateProgress(15);
          let finished = 0;
          // Variations run in parallel; one failing does not discard the rest.
          const settled = await Promise.allSettled(
            Array.from({ length: count }, (_, index) =>
              runMaskedEdit(sourceImageUrl, shapes, prompt, fill.precision, count > 1 ? `Variation ${index + 1}` : 'Fill')
                .then((image) => {
                  finished += 1;
                  updateProgress(15 + Math.round((finished / count) * 75));
                  return image;
                })
            )
          );
          assertVisualEditSessionCurrent();
          const images = settled
            .filter((entry): entry is PromiseFulfilledResult<GeneratedImage> => entry.status === 'fulfilled')
            .map((entry) => entry.value);
          if (images.length === 0) {
            const firstError = settled.find((entry): entry is PromiseRejectedResult => entry.status === 'rejected');
            throw firstError?.reason instanceof Error ? firstError.reason : new Error('Fill failed.');
          }
          const variants = count > 1 ? images.map((image) => ({ id: nanoid(), url: image.dataUrl })) : [];
          afterVisualResultApplied = () => dispatch({
            type: 'UPDATE_WORKFLOW',
            payload: {
              visualFill: {
                ...latestStateRef.current.workflow.visualFill,
                variants,
                variantsSource: count > 1 ? sourceImageUrl : null,
              },
            },
          });
          if (images.length < count) {
            dispatch({
              type: 'SET_APP_ALERT',
              payload: { id: nanoid(), tone: 'warning', message: `${count - images.length} of ${count} variations failed; showing the rest.` },
            });
          }
          result = { text: null, images: [images[0]] };
        } else if (activeVisualTool === 'translate') {
          const translate = state.workflow.visualTranslate;
          const language = (translate.language === VISUAL_TRANSLATE_OTHER ? translate.customLanguage : translate.language).trim();
          if (!language) {
            throw new Error('Type the language to translate into.');
          }
          const extra = translate.instruction.trim();
          const prompt = [
            `Translate every visible piece of text in this image into ${language}.`,
            'Keep the exact position, size, font style, colour, weight, alignment, spacing and perspective of each text element, so the new text looks like the original lettering.',
            'Keep everything that is not text identical: every object, surface, material, light, shadow, person and the whole composition.',
            'Do not translate proper names, brand names, logos, units, numbers or codes unless told to.',
            'Keep the translated text legible and correctly spelled, with the characters of the target language drawn properly. If a translation is longer, fit it inside the same area by tightening letter spacing rather than changing the layout.',
            'Leave text that is already in the target language as it is.',
            extra ? `Additional instruction from the user, which takes priority: ${extra}` : '',
          ].filter(Boolean).join(' ');
          const shapes = state.workflow.visualSelections;
          updateGenerationStage('aiLayer');
          updateProgress(15);
          let image: GeneratedImage;
          if (hasUsableVisualSelection(shapes)) {
            image = await runMaskedEdit(sourceImageUrl, shapes, prompt, translate.precision, 'Translate text', { skipPromptOptimization: true });
          } else {
            const sourceImage = dataUrlToImageData(sourceImageUrl);
            if (!sourceImage) {
              throw new Error('Failed to prepare the source image for Translate text.');
            }
            const response = await runImageGeneration(
              'nano banana 3 translate text',
              prompt,
              [sourceImage],
              (promptForAttempt) => service.editImage({
                sourceImage,
                prompt: promptForAttempt,
                editType: 'text-edit',
                skipPromptOptimization: true,
                activeTool: 'select',
                imageGenerationModel: 'nano-banana',
                generationConfig: generationConfigWithAbort,
              }),
              prompt
            );
            const generated = pickFinalImage(response.images);
            if (!generated) {
              throw new Error('Translate text: Nano Banana 3 returned no image.');
            }
            image = generated;
          }
          assertVisualEditSessionCurrent();
          result = { text: null, images: [image] };
        } else if (activeVisualTool === 'materials') {
          const queue = state.workflow.visualMaterials.items.filter((item) =>
            (item.materialId || item.description.trim()) && hasUsableVisualSelection(item.shapes)
          );
          if (queue.length === 0) {
            throw new Error('Add at least one material with a selection.');
          }
          let currentUrl = sourceImageUrl;
          let latest: GeneratedImage | null = null;
          let completed = 0;
          // Same approach as Regions: one hard-mask edit per item, each on the
          // previous full-resolution result. Blend lets a finish reach the
          // edge of the surface instead of stopping at the selection line.
          for (let index = 0; index < queue.length; index += 1) {
            if (abortSignal.aborted) throw new DOMException('Request aborted', 'AbortError');
            updateGenerationStage('aiLayer');
            updateProgress(10 + Math.round((index / queue.length) * 80));
            const item = queue[index];
            try {
              const swatch = item.materialId ? getMaterialById(item.materialId) : null;
              const swatchImage = swatch
                ? await normalizeGatewayImageEditReference(
                    await materialPreviewToImageData(swatch.referenceUrl || swatch.previewUrl, swatch.fallbackPreviewUrl)
                  )
                : null;
              latest = await runMaskedEdit(
                currentUrl,
                item.shapes,
                buildMaterialQueuePrompt(item, Boolean(swatchImage)),
                'blend',
                `Material ${index + 1}`,
                { skipPromptOptimization: true, referenceImages: swatchImage ? [swatchImage] : [] }
              );
            } catch (error) {
              // Keep the materials already paid for and leave the rest queued.
              if (!latest || (error instanceof DOMException && error.name === 'AbortError')) throw error;
              const reason = error instanceof Error ? error.message : 'an error';
              dispatch({
                type: 'SET_APP_ALERT',
                payload: {
                  id: nanoid(),
                  tone: 'warning',
                  message: `Applied ${completed} of ${queue.length} materials. Material ${index + 1} failed (${reason}); the remaining materials are still queued.`,
                },
              });
              break;
            }
            completed += 1;
            currentUrl = latest.dataUrl;
          }
          assertVisualEditSessionCurrent();
          const doneIds = new Set(queue.slice(0, completed).map((item) => item.id));
          afterVisualResultApplied = () => dispatch({
            type: 'UPDATE_WORKFLOW',
            payload: {
              visualMaterials: {
                ...latestStateRef.current.workflow.visualMaterials,
                items: latestStateRef.current.workflow.visualMaterials.items.filter((item) => !doneIds.has(item.id)),
              },
            },
          });
          result = { text: null, images: [latest!] };
        } else {
          const settings = state.workflow.visualRegions;
          const regions = settings.regions.filter((region) => region.prompt.trim() && hasUsableVisualSelection(region.shapes));
          if (regions.length === 0) {
            throw new Error('Add at least one region with a selection and an instruction.');
          }
          let currentUrl = sourceImageUrl;
          let latest: GeneratedImage | null = null;
          let completed = 0;
          // One mask per request: each region is a separate hard-mask edit on
          // the previous full-resolution result.
          for (let index = 0; index < regions.length; index += 1) {
            if (abortSignal.aborted) throw new DOMException('Request aborted', 'AbortError');
            updateGenerationStage('aiLayer');
            updateProgress(10 + Math.round((index / regions.length) * 80));
            try {
              latest = await runMaskedEdit(
                currentUrl,
                regions[index].shapes,
                regions[index].prompt.trim(),
                settings.precision,
                `Region ${index + 1}`
              );
            } catch (error) {
              // Keep the regions already paid for: apply them and leave the
              // rest queued. Aborts and a first-region failure still throw.
              if (!latest || (error instanceof DOMException && error.name === 'AbortError')) throw error;
              const reason = error instanceof Error ? error.message : 'an error';
              dispatch({
                type: 'SET_APP_ALERT',
                payload: {
                  id: nanoid(),
                  tone: 'warning',
                  message: `Applied ${completed} of ${regions.length} regions. Region ${index + 1} failed (${reason}); the remaining regions are still queued.`,
                },
              });
              break;
            }
            completed += 1;
            currentUrl = latest.dataUrl;
          }
          assertVisualEditSessionCurrent();
          const remaining = regions.slice(completed);
          afterVisualResultApplied = () => dispatch({
            type: 'UPDATE_WORKFLOW',
            payload: {
              visualRegions: { ...latestStateRef.current.workflow.visualRegions, regions: remaining },
            },
          });
          result = { text: null, images: [latest!] };
        }

        if (guidedFallbacks > 0) {
          dispatch({
            type: 'SET_APP_ALERT',
            payload: {
              id: nanoid(),
              tone: 'warning',
              message: 'Nano Banana 3 did not accept the hard mask for this edit, so it ran with selection guidance. Pixels outside the selection were still restored from the original.',
            },
          });
        }
        updateProgress(92);
      } else if (isVisualEditMode) {
        updateProgress(10);
        if (abortSignal.aborted) {
          throw new DOMException('Request aborted', 'AbortError');
        }
        const sourceImageUrl = state.uploadedImage;
        if (state.workflow.visualAutoSelecting) {
          throw new Error('Wait for auto-selection to finish before applying the edit.');
        }
        if (!sourceImageUrl) {
          throw new Error('No source image available for visual edit.');
        }
        const activeVisualTool = state.workflow.activeTool;
        visualEditSession = {
          sourceImageUrl: sourceImageUrl!,
          activeTool: activeVisualTool,
          visualSelections: state.workflow.visualSelections,
        };
        activeVisualEditSessionRef.current = visualEditSession;
        assertVisualEditSessionCurrent();
        const selectionShapesSnapshot = state.workflow.visualSelections.map((shape) => {
          if (shape.type === 'rect') {
            return {
              ...shape,
              start: { ...shape.start },
              end: { ...shape.end },
            };
          }
          return {
            ...shape,
            points: shape.points.map((point) => ({ ...point })),
          };
        });
        const selectionSnapshot = await renderVisualSelectionSnapshot(
          sourceImageUrl!,
          selectionShapesSnapshot
        );
        assertVisualEditSessionCurrent();
        const quickRemoveCount = state.workflow.visualRemove.quickRemove.length;
        const hasSelection = Boolean(selectionSnapshot) && hasUsableVisualSelection(selectionShapesSnapshot);
        if (visualEditRequiresSelection(activeVisualTool, { quickRemoveCount }) && !hasSelection) {
          throw new Error('Select the area you want to edit before clicking Apply Edits.');
        }
        const visualEditScope: VisualEditScope = resolveVisualEditScope({
          activeTool: activeVisualTool,
          peopleMode: state.workflow.visualPeople.mode,
          objectPlacementMode: state.workflow.visualObject.placementMode,
          quickRemoveCount,
          hasSelection,
        });
        const shouldUseSelectionMask = hasSelection &&
          !visualEditScope.wholeFrame &&
          activeVisualTool !== 'extend' &&
          !(activeVisualTool === 'adjust' && state.workflow.visualAdjust.aspectRatio !== 'same');
        const editOutsideSelection = activeVisualTool === 'background';
        const isOpenAIVisualEdit = effectiveImageGenerationModel === 'chatgpt-images-2-5';
        const willUseFullFrameOpenAIEdit = Boolean(
          isOpenAIVisualEdit &&
          OPENAI_MASKED_EDIT_TOOLS.has(activeVisualTool) &&
          activeVisualTool !== 'extend' &&
          (visualEditScope.wholeFrame || (shouldUseSelectionMask && selectionSnapshot))
        );
        // The GPT Images 2.5 route re-encodes the frame at the provider's request
        // size, so the untouched full-resolution copy is never materialized.
        const sourceImage = willUseFullFrameOpenAIEdit
          ? null
          : dataUrlToImageData(sourceImageUrl);
        if (!willUseFullFrameOpenAIEdit && !sourceImage) {
          throw new Error('Failed to prepare the source image for visual edit.');
        }
        // The GPT Images 2.5 route consumes the rasterized alpha plane directly.
        // Serialize a full-resolution PNG only for the other providers.
        const selectedMaskDataUrl = selectionSnapshot && !willUseFullFrameOpenAIEdit
          ? selectionSnapshot.canvas.toDataURL('image/png')
          : null;
        // The Exact / Blend control overrides each tool's default on Nano Banana 3.
        const maskPrecision = state.workflow.visualMaskPrecision;
        const maskMode = shouldUseSelectionMask &&
          effectiveImageGenerationModel === 'nano-banana' &&
          maskPrecision !== 'auto'
          ? maskPrecision === 'exact' ? 'strict' : 'guided'
          : getVisualMaskMode(activeVisualTool, shouldUseSelectionMask, editOutsideSelection);
        const effectiveFeatherAmount = state.workflow.visualSelection.featherEnabled
          ? state.workflow.visualSelection.featherAmount
          : 0;
        // Nano Banana 3 Blend: a hard mask grown past the selection, then a
        // composite that keeps whatever the model drew across the edge.
        const usesNanoBanana3Blend = Boolean(
          shouldUseSelectionMask &&
          selectedMaskDataUrl &&
          selectionSnapshot &&
          maskMode === 'guided' &&
          !editOutsideSelection &&
          effectiveImageGenerationModel === 'nano-banana' &&
          !willUseFullFrameOpenAIEdit
        );
        const nanoBanana3MarginMaskDataUrl = usesNanoBanana3Blend
          ? await createDilatedMaskDataUrl(
              selectedMaskDataUrl!,
              getNanoBanana3BlendMarginPx(selectionSnapshot!.canvas.width, selectionSnapshot!.canvas.height)
            )
          : null;
        const guidanceMaskDataUrl = nanoBanana3MarginMaskDataUrl
          ? nanoBanana3MarginMaskDataUrl
          : shouldUseSelectionMask && selectedMaskDataUrl && maskMode === 'guided' && !willUseFullFrameOpenAIEdit
            ? await createGuidanceMaskDataUrl(selectedMaskDataUrl, effectiveFeatherAmount)
            : selectedMaskDataUrl;
        const editableMaskDataUrl = shouldUseSelectionMask && guidanceMaskDataUrl && !willUseFullFrameOpenAIEdit
          ? isOpenAIVisualEdit
            ? await createOpenAIEditableMaskDataUrl(guidanceMaskDataUrl, editOutsideSelection)
            : await createEditableMaskDataUrl(guidanceMaskDataUrl, editOutsideSelection)
          : null;
        const maskImage = editableMaskDataUrl
          ? dataUrlToImageData(editableMaskDataUrl)
          : null;
        const localSelectionMaskDataUrl = shouldUseSelectionMask ? guidanceMaskDataUrl : null;
        let visualMaskHandledLocally = false;

        const editTypeMap: Record<string, ImageEditRequest['editType']> = {
          select: 'inpaint',
          material: 'style-transfer',
          lighting: 'enhance',
          object: 'replace',
          sky: 'replace',
          remove: 'remove',
          replace: 'replace',
          adjust: 'enhance',
          extend: 'outpaint',
          people: 'people',
        };
        const editType = editTypeMap[activeVisualTool] || 'replace';
        const visualMaterial = state.workflow.visualMaterial;
        const isMaterialReferenceMode = Boolean(
          activeVisualTool === 'material' &&
          visualMaterial.referenceEnabled
        );
        const materialReference = activeVisualTool === 'material' && !isMaterialReferenceMode
          ? getMaterialById(visualMaterial.materialId)
          : null;
        const materialReferenceImage = isMaterialReferenceMode && visualMaterial.referenceImage
          ? dataUrlToImageData(visualMaterial.referenceImage)
          : materialReference
            ? await materialPreviewToImageData(
                materialReference.referenceUrl || materialReference.previewUrl,
                materialReference.fallbackPreviewUrl
              )
            : null;
        const generalReferenceImage = activeVisualTool === 'select' && state.workflow.visualReferenceImage
          ? dataUrlToImageData(state.workflow.visualReferenceImage)
          : null;
        const backgroundReferenceImage = activeVisualTool === 'background' &&
          state.workflow.visualBackground.mode === 'image' &&
          state.workflow.visualBackground.referenceImage
          ? dataUrlToImageData(state.workflow.visualBackground.referenceImage)
          : null;
        const lightingSettings = state.workflow.visualLighting;
        const usesLightingPoints = activeVisualTool === 'lighting' &&
          lightingSettings.mode === 'sun' &&
          lightingSettings.useDirectionGrid === false;
        if (usesLightingPoints && (lightingSettings.sourcePoints || []).length === 0) {
          throw new Error('Click the image to place at least one light source, or turn the direction grid back on.');
        }
        const lightingGuideImage = usesLightingPoints
          ? await buildLightingGuideImage(sourceImageUrl!, lightingSettings.sourcePoints)
          : null;
        const visualEditReferenceImages = (await Promise.all([
          materialReferenceImage,
          generalReferenceImage,
          backgroundReferenceImage,
          lightingGuideImage,
        ].map(normalizeGatewayImageEditReference))).filter(
          (image): image is GatewayImageEditReference => image !== null
        );
        const visualExtendOutpaintInputs = activeVisualTool === 'extend'
          ? await prepareVisualExtendOutpaintInputs(
              sourceImageUrl!,
              state.workflow.visualExtend,
              effectiveImageGenerationModel
            )
          : null;
        const adjust = state.workflow.visualAdjust;
        const hasAdjustGeometryChange = activeVisualTool === 'adjust' && (
          adjust.aspectRatio !== 'same' ||
          adjust.transformRotate !== 0 ||
          adjust.transformHorizontal !== 0 ||
          adjust.transformVertical !== 0 ||
          adjust.transformDistortion !== 0 ||
          adjust.transformPerspective !== 0
        );

        if (activeVisualTool === 'adjust' && !hasAdjustGeometryChange) {
          const adjustedImage = await applyVisualPostProduction(
            sourceImageUrl!,
            adjust,
            localSelectionMaskDataUrl
          );
          result = { text: null, images: [adjustedImage] };
          visualMaskHandledLocally = shouldUseSelectionMask;
          updateProgress(90);
        } else {
          const includeMaskAsReferenceImage = !isOpenAIVisualEdit;
          const requestSourceImage = visualExtendOutpaintInputs?.sourceImage || sourceImage;
          const requestMaskImage = visualExtendOutpaintInputs?.maskImage || maskImage;
          const requestMaskMode: ImageEditRequest['maskMode'] = visualExtendOutpaintInputs
            ? isOpenAIVisualEdit ? 'guided' : 'strict'
            : maskMode;
          const visualExtendAspectRatio = visualExtendOutpaintInputs &&
            state.workflow.visualExtend.targetAspectRatio !== 'custom'
              ? state.workflow.visualExtend.targetAspectRatio as ImageConfig['aspectRatio']
              : undefined;
          const visualEditGenerationConfig = visualExtendAspectRatio
            ? {
                ...generationConfigWithAbort,
                imageConfig: {
                  ...generationConfigWithAbort.imageConfig,
                  aspectRatio: visualExtendAspectRatio,
                },
              }
            : generationConfigWithAbort;
          const editReferenceImages = [
            ...(requestSourceImage ? [requestSourceImage] : []),
            ...(includeMaskAsReferenceImage && requestMaskImage ? [requestMaskImage] : []),
            ...visualEditReferenceImages
          ];
          let usedFullFrameOpenAIEdit = false;
          let normalizedInputsForMaskedOpenAIEdit: { sourceImage: ImageData; maskImage: ImageData } | null = null;
          const getInputsForGenericEdit = async (): Promise<{ sourceImage: ImageData; maskImage: ImageData | null }> => {
            if (visualExtendOutpaintInputs) {
              return {
                sourceImage: visualExtendOutpaintInputs.sourceImage,
                maskImage: visualExtendOutpaintInputs.maskImage,
              };
            }
            if (!requestSourceImage) {
              throw new Error('Failed to prepare the source image for visual edit.');
            }
            if (effectiveImageGenerationModel !== 'chatgpt-images-2-5' || !requestMaskImage || !editableMaskDataUrl) {
              return { sourceImage: requestSourceImage, maskImage: requestMaskImage || null };
            }
            if (normalizedInputsForMaskedOpenAIEdit) {
              return normalizedInputsForMaskedOpenAIEdit;
            }

            normalizedInputsForMaskedOpenAIEdit = await prepareGenericOpenAIEditInputs(
              sourceImageUrl!,
              editableMaskDataUrl
            );
            return normalizedInputsForMaskedOpenAIEdit;
          };

          if (willUseFullFrameOpenAIEdit && (visualEditScope.wholeFrame || selectionSnapshot)) {
            const localizedInstruction = buildLocalizedVisualEditInstruction(
              state,
              explicitPrompt
            );
            const editContract = buildLocalizedVisualEditContract({
              activeTool: activeVisualTool,
              instruction: localizedInstruction,
              peopleMode: state.workflow.visualPeople.mode,
            });
            if (activeVisualTool === 'select' && !editContract.userInstruction) {
              throw new Error('Describe the requested change in the Edit Prompt field before applying the selection.');
            }
            if (!editContract.userInstruction) {
              throw new Error('The selected Visual Edit tool does not yet have a complete operation instruction.');
            }
            const fullFrameInputs = await prepareFullFrameOpenAIEditInputs(
              sourceImageUrl!,
              visualEditScope.wholeFrame ? null : selectionSnapshot,
              editContract,
              effectiveFeatherAmount,
              editOutsideSelection
            );
            assertVisualEditSessionCurrent();
            updateGenerationStage('aiLayer');
            updateProgress(18);
            const quality: 'draft' | 'standard' | 'final' =
              state.output.resolution === '720p' ? 'standard' : 'final';
            result = await runImageGeneration(
              'gpt image 2 edit',
              editContract.userInstruction,
              editReferenceImages,
              async () => {
                assertVisualEditSessionCurrent();
                updateGenerationStage('aiLayer');
                updateProgress(24);
                const editResponse = await imageEditRequest({
                  sourceImage: fullFrameInputs.sourceImage,
                  // A mask is sent only where the target should vanish or new
                  // content fills space the model need not read. Restyling
                  // edits go unmasked so the model can see what it must keep;
                  // the selection is enforced by the local composite instead.
                  ...(visualEditScope.useProviderMask
                    ? { selectionMask: fullFrameInputs.selectionMask }
                    : {}),
                  selectionStats: fullFrameInputs.selectionStats,
                  prompt: editContract.userInstruction,
                  operation: editContract.operation,
                  targetLabel: editContract.targetLabel,
                  colorHex: editContract.colorHex,
                  materialDescription: activeVisualTool === 'material'
                    ? materialReference?.label || editContract.requestedColorText
                    : editContract.requestedColorText,
                  quality,
                  variants: Math.max(1, Math.min(4, options.numberOfImages || 1)),
                  outputFormat: 'png',
                  referenceImages: visualEditReferenceImages.length > 0 ? visualEditReferenceImages : undefined,
                }, { signal: abortSignal });
                assertVisualEditSessionCurrent();
                updateGenerationStage('transfer');
                updateProgress(88);
                const finalizedImages: GeneratedImage[] = [];
                // Composited one at a time so a multi-variant 4K edit never
                // holds several full-resolution frames in memory at once.
                for (const version of editResponse.versions) {
                  assertVisualEditSessionCurrent();
                  finalizedImages.push(await compositeFullFrameVisualEditResult(
                    sourceImageUrl!,
                    generatedImageFromDataUrl(version.imageUrl),
                    fullFrameInputs.layout
                  ));
                }
                assertVisualEditSessionCurrent();
                return {
                  text: null,
                  images: finalizedImages,
                  optimizedPrompt: editResponse.versions[0]?.prompt || editContract.userInstruction
                };
              },
              editContract.userInstruction
            );
            visualMaskHandledLocally = true;
            usedFullFrameOpenAIEdit = true;
          }

          if (!usedFullFrameOpenAIEdit) {
            let nonPreciseEditComposited = false;
            result = await runImageGeneration(
              'image edit',
              basePrompt,
              editReferenceImages,
              async (promptForAttempt) => {
                const editInputs = await getInputsForGenericEdit();
                const editSourceImage = editInputs.sourceImage;
                const editMaskImage = editInputs.maskImage;
                const openAISizeOverride = isOpenAIVisualEdit &&
                  editMaskImage &&
                  editSourceImage.width &&
                  editSourceImage.height
                  ? `${editSourceImage.width}x${editSourceImage.height}`
                  : null;
                const editResult = await service.editImage({
                  sourceImage: editSourceImage,
                  maskImage: editMaskImage || undefined,
                  maskMode: requestMaskMode,
                  referenceImages: visualEditReferenceImages.length > 0 ? visualEditReferenceImages : undefined,
                  prompt: promptForAttempt,
                  editType,
                  activeTool: activeVisualTool,
                  imageGenerationModel: effectiveImageGenerationModel,
                  generationConfig: openAISizeOverride
                    ? {
                        ...visualEditGenerationConfig,
                        openAI: {
                          ...visualEditGenerationConfig.openAI,
                          size: openAISizeOverride,
                        },
                      }
                    : visualEditGenerationConfig
                });

                if (visualExtendOutpaintInputs && editResult.images?.length) {
                  return {
                    ...editResult,
                    images: await Promise.all(
                      editResult.images.map((image) =>
                        compositeVisualExtendResult(sourceImageUrl!, image, visualExtendOutpaintInputs.layout)
                      )
                    ),
                  };
                }

                if (
                  !shouldUseSelectionMask ||
                  !selectedMaskDataUrl ||
                  !editResult.images?.length ||
                  activeVisualTool === 'extend'
                ) {
                  return editResult;
                }

                const finalizedImages = await Promise.all(
                  editResult.images.map((image) =>
                    nanoBanana3MarginMaskDataUrl
                      ? compositeNanoBanana3BlendResult(sourceImageUrl!, image, selectedMaskDataUrl, nanoBanana3MarginMaskDataUrl)
                      : compositeVisualEditResult(sourceImageUrl!, image, selectedMaskDataUrl, editOutsideSelection, {
                          seamless: !editOutsideSelection && maskMode !== 'strict',
                          featherAmount: effectiveFeatherAmount,
                        })
                  )
                );
                nonPreciseEditComposited = true;
                return {
                  ...editResult,
                  images: finalizedImages,
                };
              },
              basePrompt
            );
            visualMaskHandledLocally = visualMaskHandledLocally || nonPreciseEditComposited;
          }
        }

        if (
          !isOpenAIVisualEdit &&
          !visualMaskHandledLocally &&
          shouldUseSelectionMask &&
          maskMode === 'strict' &&
          selectedMaskDataUrl &&
          result.images?.length
        ) {
          result = {
            ...result,
            images: await Promise.all(
              result.images.map((image) =>
                compositeVisualEditResult(sourceImageUrl!, image, selectedMaskDataUrl, editOutsideSelection)
              )
            )
          };
        }
      } else if (isSceneComposeMode && baseImage && sceneInsertionReferences.length > 0) {
        updateProgress(10);
        if (abortSignal.aborted) {
          throw new DOMException('Request aborted', 'AbortError');
        }

        const sceneSourceImage = dataUrlToImageData(baseImage);
        if (!sceneSourceImage) {
          throw new Error('No source image available for scene composition.');
        }

        // Nano Banana 3: lift each reference out of its photo first, so its
        // background does not leak into the scene. Any that fail keep the
        // original; results are cached so a re-run does not cut again.
        let referenceDataUrls = sceneInsertionReferences.map((reference) => reference.image);
        if (effectiveImageGenerationModel === 'nano-banana' && state.workflow.sceneComposeAutoCutout) {
          updateGenerationStage('aiLayer');
          updateProgress(12);
          let cutDone = 0;
          const cutouts = await Promise.allSettled(sceneInsertionReferences.map(async (reference) => {
            const label = reference.caption.trim() || 'the main object';
            const cacheKey = `${label}\n${reference.image}`;
            const cached = sceneCutoutCache.get(cacheKey);
            if (cached) return cached;
            const original = dataUrlToImageData(reference.image);
            if (!original) throw new Error('unreadable reference');
            const cut = await service.extractImageLayers({
              image: original,
              operation: 'cutout',
              objects: [label],
              abortSignal,
            });
            const cutImage = pickFinalImage(cut.images.filter((image) => image.mimeType.startsWith('image/') && image.mimeType !== 'image/svg+xml'));
            if (!cutImage || !(await cutoutHasSubject(cutImage.dataUrl))) throw new Error('empty cut-out');
            rememberSceneCutout(cacheKey, cutImage.dataUrl);
            return cutImage.dataUrl;
          }).map((task) => task.finally(() => {
            cutDone += 1;
            updateProgress(12 + Math.round((cutDone / sceneInsertionReferences.length) * 6));
          })));
          if (abortSignal.aborted) {
            throw new DOMException('Request aborted', 'AbortError');
          }
          referenceDataUrls = cutouts.map((outcome, index) =>
            outcome.status === 'fulfilled' ? outcome.value : sceneInsertionReferences[index].image
          );
          const failedCutouts = cutouts.filter((outcome) => outcome.status === 'rejected').length;
          if (failedCutouts > 0) {
            dispatch({
              type: 'SET_APP_ALERT',
              payload: {
                id: nanoid(),
                tone: 'warning',
                message: `Could not cut out ${failedCutouts} of ${cutouts.length} references, so the originals were used.`,
              },
            });
          }
          updateGenerationStage('generation');
        }

        const sceneReferenceImages = referenceDataUrls
          .map((dataUrl) => dataUrlToImageData(dataUrl))
          .filter((image): image is ImageData => Boolean(image));
        if (effectiveImageGenerationModel === 'nano-banana' && sceneReferenceImages.length > 12) {
          throw new Error(`Nano Banana 3 accepts up to 12 insertion references here (the scene and its placement guide use the other 2 of its 14 image slots). Remove ${sceneReferenceImages.length - 12} or switch to ChatGPT Images.`);
        }

        if (sceneReferenceImages.length === 0) {
          throw new Error('No valid scene composition reference images were found.');
        }

        const placementGuideDataUrl = await createSceneComposePlacementGuideDataUrl(baseImage, sceneInsertionReferences);
        const placementGuideImage = placementGuideDataUrl
          ? dataUrlToImageData(placementGuideDataUrl)
          : null;
        const editReferenceImages = [
          sceneSourceImage,
          ...(placementGuideImage ? [placementGuideImage] : []),
          ...sceneReferenceImages
        ];

        result = await runImageGeneration(
          'scene composition edit',
          fullPrompt,
          editReferenceImages,
          (promptForAttempt) => service.editImage({
            sourceImage: sceneSourceImage,
            maskImage: placementGuideImage || undefined,
            maskMode: placementGuideImage ? 'guided' : undefined,
            // The guide is a soft blob around a click, sized by guesswork, not
            // the object's footprint: a hard mask would clip large objects.
            nanoBanana3HardMask: false,
            referenceImages: sceneReferenceImages,
            prompt: promptForAttempt,
            editType: 'inpaint',
            activeTool: 'object',
            imageGenerationModel: effectiveImageGenerationModel,
            generationConfig: generationConfigWithAbort
          }),
          fullPrompt
        );
      } else if (isVideoMode) {
        updateProgress(10);
        const videoState = state.workflow.videoState;
        const videoService = getVideoGenerationService();
        // Prepare input image for image-animate mode
        // Prefer videoState.videoInputImage, fall back to global uploadedImage
        const isOmniModel = videoState.model === 'gemini-omni-1.1-flash';
        // Editing or extending only makes sense while the previous Omni
        // interaction id is still around to chain onto.
        const isUploadedVideo = isOmniModel && videoState.inputMode === 'video-upload';
        const omniFollowUp = isOmniModel && (isUploadedVideo || videoState.omniInteractionId)
          ? (videoState.omniFollowUp ?? 'none')
          : 'none';
        // A chained turn operates on the stored video, so re-sending the
        // original still would just compete with it.
        const isOmniFollowUp = omniFollowUp !== 'none';
        let inputImage: ImageData | undefined;
        if (videoState.inputMode === 'image-animate' && !isOmniFollowUp) {
          const src = videoState.videoInputImage || state.uploadedImage;
          if (src) {
            const converted = dataUrlToImageData(src);
            if (converted) {
              inputImage = { ...converted, dataUrl: src };
            }
          }
        }

        // Prepare start/end frames for Veo interpolation (image-morph mode)
        let startFrame: ImageData | undefined;
        let endFrame: ImageData | undefined;
        if (videoState.inputMode === 'image-morph') {
          if (videoState.startFrame) {
            const sf = dataUrlToImageData(videoState.startFrame);
            if (sf) startFrame = { ...sf, dataUrl: videoState.startFrame };
          }
          if (videoState.endFrame) {
            const ef = dataUrlToImageData(videoState.endFrame);
            if (ef) endFrame = { ...ef, dataUrl: videoState.endFrame };
          }
        }

        // Prepare keyframes for multi-frame modes
        let keyframes: ImageData[] | undefined;
        if (!isOmniFollowUp && videoState.inputMode !== 'image-animate' && videoState.inputMode !== 'image-morph' && videoState.keyframes.length > 0) {
          keyframes = videoState.keyframes
            .map((kf) => dataUrlToImageData(kf.url))
            .filter((img): img is ImageData => img !== null);
        }

        // Progress callback for video generation
        const onVideoProgress = (progress: VideoGenerationProgress) => {
          updateGenerationStage(progress.progress >= 92 ? 'transfer' : 'generation');
          dispatch({
            type: 'UPDATE_VIDEO_STATE',
            payload: { generationProgress: progress }
          });
          updateProgress(progress.progress);
        };

        // Assign a fresh random seed for this generation (unless the seed is locked)
        const activeSeed = videoState.seedLocked
          ? videoState.seed
          : (() => {
              const newSeed = Math.floor(Math.random() * 2147483647);
              dispatch({ type: 'UPDATE_VIDEO_STATE', payload: { seed: newSeed } });
              return newSeed;
            })();

        try {
          const videoResult = await runWithRetry(
            'video generation',
            () => videoService.generateVideo({
              model: videoState.model,
              prompt: fullPrompt,
              inputImage,
              startFrame,
              endFrame,
              keyframes,
              duration: videoState.duration,
              resolution: videoState.resolution,
              fps: 30,
              aspectRatio: videoState.aspectRatio,
              motionAmount: 5,
              camera: videoState.camera,
              quality: 'standard',
              transitionEffect: 'none',
              seed: activeSeed,
              generateAudio: videoState.generateAudio,
              personGeneration: videoState.personGeneration,
              negativePrompt: videoState.negativePrompt || undefined,
              klingProvider: 'piapi',
              // Gemini Omni Flash: pin the task to the chosen input mode, but
              // never alongside previousInteractionId — the API rejects the two
              // together and infers the task from the chained interaction.
              omniTask: isUploadedVideo ? (omniFollowUp === 'extend' ? 'extend' : 'edit') : isOmniModel && omniFollowUp === 'none'
                ? (videoState.inputMode === 'text-to-video'
                    ? 'text_to_video'
                    : videoState.inputMode === 'image-animate'
                      ? 'image_to_video'
                      : undefined)
                : undefined,
              previousInteractionId: isUploadedVideo || omniFollowUp === 'none' ? undefined : videoState.omniInteractionId || undefined,
              sourceVideoToken: isUploadedVideo ? videoState.omniSourceVideo?.fileToken : undefined,
              onProgress: onVideoProgress,
              abortSignal
            }),
            { timeoutMs: 10 * 60 * 1000, maxRetries: 0 }
          );
          // Store result in video state
          dispatch({
            type: 'UPDATE_VIDEO_STATE',
            payload: {
              generatedVideoUrl: videoResult.videoUrl,
              omniInteractionId: videoResult.interactionId ?? null,
              omniInteractionExpiresAt: videoResult.expiresAt?.toISOString() ?? null,
              inputMode: isUploadedVideo ? 'text-to-video' : videoState.inputMode,
              omniFollowUp: 'none',
              generationProgress: {
                phase: 'complete',
                progress: 100,
                message: 'Video generation complete!',
                videoUrl: videoResult.videoUrl
              },
              generationHistory: [
                ...videoState.generationHistory,
                {
                  id: nanoid(),
                  url: videoResult.videoUrl,
                  thumbnail: videoResult.thumbnailUrl || videoResult.videoUrl,
                  timestamp: Date.now(),
                  interactionId: videoResult.interactionId,
                  interactionExpiresAt: videoResult.expiresAt?.toISOString(),
                  settings: { ...videoState, generationHistory: [], omniInteractionId: videoResult.interactionId ?? null,
                    omniInteractionExpiresAt: videoResult.expiresAt?.toISOString() ?? null, omniFollowUp: 'none',
                    omniSourceVideo: null, inputMode: isUploadedVideo ? 'text-to-video' : videoState.inputMode }
                }
              ].slice(-10) // Keep last 10
            }
          });

          // Also set as uploaded image for canvas display compatibility
          dispatch({ type: 'SET_IMAGE', payload: videoResult.videoUrl });
          generationOutputSummary = {
            videoUrlKind: videoResult.videoUrl.startsWith('blob:') ? 'blob' : 'remote',
            thumbnailUrlPresent: Boolean(videoResult.thumbnailUrl),
            model: videoResult.model,
            expiresAt: videoResult.expiresAt?.toISOString?.() || null,
          };

          // Return empty result to skip normal image handling
          result = { text: null, images: [] };
        } catch (videoError) {
          // Handle video generation errors
          const errorMessage = videoError instanceof Error ? videoError.message : 'Video generation failed';

          // Show user-friendly error notification
          dispatch({
            type: 'SET_APP_ALERT',
            payload: {
              id: nanoid(),
              tone: 'error',
              message: errorMessage
            }
          });

          dispatch({
            type: 'UPDATE_VIDEO_STATE',
            payload: {
              generationProgress: {
                phase: 'error',
                progress: 0,
                message: errorMessage
              }
            }
          });
          throw videoError;
        }
      } else if (options.numberOfImages && options.numberOfImages > 1) {
        updateProgress(10);
        const batchResult = excludesAiMiddleLayer
          ? await runWithRetry(
              'batch image generation',
              () => service.generateBatchImages({
                prompt: imageModelPrompt,
                referenceImages: images.length > 0 ? images : undefined,
                numberOfImages: options.numberOfImages,
                imageConfig: generationConfig.imageConfig,
                openAI: generationConfigWithAbort.openAI,
                imageGenerationModel: effectiveImageGenerationModel,
                abortSignal,
                onProgress: updateImagePipelineProgress,
                skipPromptOptimization: true
              }),
              imageGenerationRetryOptions
            )
          : await runBatchImageGeneration(
              'batch image generation',
              imageModelPrompt,
              images.length > 0 ? images : undefined,
              (promptForAttempt, promptAlreadyOptimized) => service.generateBatchImages({
                prompt: promptForAttempt,
                referenceImages: images.length > 0 ? images : undefined,
                numberOfImages: options.numberOfImages,
                imageConfig: generationConfig.imageConfig,
                openAI: generationConfigWithAbort.openAI,
                imageGenerationModel: effectiveImageGenerationModel,
                abortSignal,
                onProgress: updateImagePipelineProgress,
                promptAlreadyOptimized
              }),
              imageModelPrompt
            );
        result = await normalizeResponseImagesToAspectRatio({
          text: batchResult.text,
          images: batchResult.images,
          optimizedPrompt: batchResult.optimizedPrompt
        }, generationConfig.imageConfig?.aspectRatio);
      } else {
        // Standard image generation
        result = excludesAiMiddleLayer
          ? await runWithRetry(
              'image generation',
              () => runStreamedImageGeneration({
                prompt: imageModelPrompt,
                images: images.length > 0 ? images : undefined,
                generationConfig: generationConfigWithAbort,
                skipPromptOptimization: true
              }),
              imageGenerationRetryOptions
            )
          : await runImageGeneration(
              'image generation',
              imageModelPrompt,
              images.length > 0 ? images : undefined,
              (promptForAttempt, promptAlreadyOptimized) => runStreamedImageGeneration({
                prompt: promptForAttempt,
                images: images.length > 0 ? images : undefined,
                generationConfig: generationConfigWithAbort,
                promptAlreadyOptimized
              }),
              imageModelPrompt
            );
      }
      updateProgress(95);
      assertVisualEditSessionCurrent();

      if (abortSignal.aborted) throw new DOMException('Request aborted', 'AbortError');
      if (conversationReplyId) {
        const outputImages = result.images?.map(image => image.dataUrl).filter(Boolean) || [];
        dispatch({ type: 'UPDATE_GENERATE_MESSAGE', payload: { id: conversationReplyId, updates: {
          content: [
            result.text || (outputImages.length ? '' : 'No image was returned. Please try again.'),
            result.groundingSkipped ? 'Google Search grounding was not available for this request, so the image was made without it.' : '',
          ].filter(Boolean).join('\n\n'),
          images: outputImages,
          status: outputImages.length || result.text ? 'complete' : 'error',
          ...(result.sources?.length ? { sources: result.sources } : {}),
          ...(result.searchQueries?.length ? { searchQueries: result.searchQueries } : {}),
        } } });
        for (const url of outputImages) {
          dispatch({ type: 'ADD_HISTORY', payload: { id: nanoid(), timestamp: Date.now(), thumbnail: url, prompt: options.prompt ?? state.prompt, mode: 'generate-text' } });
        }
        dispatch({ type: 'SET_ACTIVE_BOTTOM_TAB', payload: 'history' });
      }

      // Scene Compose and Masterplan: tell the user what Search did.
      if (
        effectiveImageGenerationModel === 'nano-banana' && (
          (state.mode === 'scene-compose' && state.workflow.sceneComposeSearchGrounding) ||
          (state.mode === 'masterplan' && state.workflow.masterplanSearchGrounding)
        )
      ) {
        if (result.groundingSkipped) {
          dispatch({
            type: 'SET_APP_ALERT',
            payload: { id: nanoid(), tone: 'warning', message: 'Search the web was not available, so the image was made without it.' },
          });
        } else if (result.sources?.length) {
          const titles = result.sources
            .slice(0, 3)
            .map((source) => source.title?.trim() || source.uri)
            .filter(Boolean)
            .join(', ');
          dispatch({
            type: 'SET_APP_ALERT',
            payload: { id: nanoid(), tone: 'info', message: `Looked up: ${titles}${result.sources.length > 3 ? ` and ${result.sources.length - 3} more` : ''}.` },
          });
        }
      }

      // Process result
      if (result.images && result.images.length > 0 && !isUpscaleMode && !multiAngleHistoryHandled) {
        assertVisualEditSessionCurrent();
        const sourceForHistory = state.mode === 'scene-compose'
          ? baseImage
          : state.sourceImage ?? (isSourceLockedMode ? state.uploadedImage : null);
        const hasSourceEntry = sourceForHistory
          ? state.history.some((item) => item.thumbnail === sourceForHistory && item.settings?.kind === 'source')
          : false;

        if (state.mode !== 'generate-text' && sourceForHistory && !hasSourceEntry) {
              dispatch({
                type: 'ADD_HISTORY',
                payload: {
                  id: nanoid(),
                  timestamp: Date.now(),
                  thumbnail: sourceForHistory,
                  prompt: basePrompt,
                  attachments: attachmentUrls,
                  mode: state.mode,
                  settings: { kind: 'source' }
                }
              });
            }

        // Use the final image part as the main image. Gemini 3 image models can
        // emit interim image parts before the finished render.
        const generatedImageUrl = pickFinalImage(result.images)?.dataUrl || result.images[0].dataUrl;
        assertVisualEditSessionCurrent();
        dispatch({ type: 'SET_IMAGE', payload: generatedImageUrl });
        afterVisualResultApplied?.();

        // Image to CAD with SVG output: Nano Banana 3 traces the finished
        // drawing into a layered SVG (a second request). The PNG drawing stays
        // on the canvas either way.
        if (state.mode === 'img-to-cad') {
          let vector: { dataUrl: string; source: string } | null = null;
          if (effectiveImageGenerationModel === 'nano-banana' && state.workflow.imgToCadFormat === 'svg') {
            updateGenerationStage('transfer');
            try {
              const drawing = dataUrlToImageData(generatedImageUrl);
              if (!drawing) throw new Error('could not read the drawing');
              const traced = await service.extractImageLayers({
                image: drawing,
                operation: 'svg',
                instructions: 'This is a CAD line drawing. Keep every line as a clean vector stroke at its exact position, group walls, openings, details and annotations separately, and add no fills, shading or texture.',
                abortSignal,
              });
              const svgImage = traced.images.find((image) => image.mimeType === 'image/svg+xml');
              if (!svgImage) throw new Error('no SVG came back');
              vector = { dataUrl: svgImage.dataUrl, source: generatedImageUrl };
            } catch (error) {
              if (error instanceof DOMException && error.name === 'AbortError') throw error;
              dispatch({
                type: 'SET_APP_ALERT',
                payload: {
                  id: nanoid(),
                  tone: 'warning',
                  message: `The drawing is ready, but the SVG trace failed (${error instanceof Error ? error.message : 'unknown error'}). Generate again to retry.`,
                },
              });
            }
          }
          dispatch({ type: 'UPDATE_WORKFLOW', payload: { imgToCadVector: vector } });
        }
        dispatch({ type: 'SET_CANVAS_ZOOM', payload: 1 });
        dispatch({ type: 'SET_CANVAS_PAN', payload: { x: 0, y: 0 } });
        if (isVisualEditMode) {
          dispatch({
            type: 'UPDATE_WORKFLOW',
            payload: {
              visualSelections: [],
              visualSelectionUndoStack: [],
              visualSelectionRedoStack: [],
              visualSelectionMask: null,
              visualSelectionMaskSize: null,
              visualSelectionViewScale: null,
              visualSelectionComposite: null,
              visualSelectionCompositeSize: null,
            }
          });
        }

        if (isAngleChangeMode) {
          const angleDeg = Math.max(-90, Math.min(90, Math.round(state.workflow.angleChangeDegrees)));
          const tiltDeg = Math.max(-30, Math.min(30, Math.round(state.workflow.angleChangePitch)));
          const angleLabel = Math.abs(angleDeg) < 3
            ? 'Original Angle'
            : `${Math.abs(angleDeg)}° ${angleDeg < 0 ? 'Left' : 'Right'} Angle`;
          const tiltLabel = Math.abs(tiltDeg) < 3
            ? 'Same Height'
            : `${Math.abs(tiltDeg)}° ${tiltDeg > 0 ? 'Higher' : 'Lower'}`;

          dispatch({
            type: 'UPDATE_WORKFLOW',
            payload: {
              angleChangeOutputs: [
                {
                  id: nanoid(),
                  name: `${angleLabel} · ${tiltLabel}`,
                  url: generatedImageUrl,
                  rotation: angleDeg,
                  pitch: tiltDeg,
                  createdAt: Date.now()
                },
                ...state.workflow.angleChangeOutputs
              ].slice(0, 24)
            }
          });
        }

        // Generate conversations already record every returned image above.
        if (state.mode !== 'generate-text') dispatch({
          type: 'ADD_HISTORY',
          payload: {
            id: nanoid(),
            timestamp: Date.now(),
            thumbnail: generatedImageUrl,
            prompt: basePrompt,
            modelPrompt: result.optimizedPrompt,
            attachments: attachmentUrls,
            mode: state.mode,
            settings: isAngleChangeMode
              ? {
                  kind: 'angle-change',
                  angleDeg: state.workflow.angleChangeDegrees,
                  tiltDeg: state.workflow.angleChangePitch
                }
              : undefined
          }
        });

        // If multiple images were generated, we could store them elsewhere
        // For now, the first one is the main result

        // Store headshot results in workflow state
        if (isHeadshotMode) {
          const newItems = result.images.map(img => ({
            id: nanoid(),
            url: img.dataUrl || '',
            style: state.workflow.headshot.style,
            colorMode: state.workflow.headshot.colorMode,
            createdAt: Date.now(),
          })).filter(item => item.url);
          if (newItems.length > 0) {
            dispatch({
              type: 'UPDATE_WORKFLOW',
              payload: {
                headshot: {
                  ...state.workflow.headshot,
                  generatedItems: [...state.workflow.headshot.generatedItems, ...newItems],
                }
              }
            });
          }
        }
      } else if (result.text) {
        // Text-only result - add as chat message if in text mode
        if (state.mode === 'generate-text') {
          dispatch({
            type: 'ADD_CHAT_MESSAGE',
            payload: {
              id: nanoid(),
              role: 'assistant',
              content: result.text,
              type: 'text',
              timestamp: Date.now()
            }
          });
        } else if (state.mode === 'material-validation') {
          try {
            const parsed = normalizeMaterialValidationResult(result.text);
            const issuesByCode = new Map<string, { hasError: boolean; hasWarning: boolean }>();

            parsed.issues.forEach((issue) => {
              if (!issue.code) return;
              const entry = issuesByCode.get(issue.code) || { hasError: false, hasWarning: false };
              if (issue.severity === 'error') entry.hasError = true;
              if (issue.severity === 'warning') entry.hasWarning = true;
              issuesByCode.set(issue.code, entry);
            });

            let errorCount = 0;
            let warningCount = 0;
            parsed.materials.forEach((material) => {
              const entry = issuesByCode.get(material.code);
              if (entry?.hasError) {
                errorCount += 1;
              } else if (entry?.hasWarning) {
                warningCount += 1;
              }
            });

            dispatch({
              type: 'UPDATE_MATERIAL_VALIDATION',
              payload: {
                aiSummary: parsed.summary || result.text,
                materials: parsed.materials,
                boqItems: parsed.boqItems,
                issues: parsed.issues,
                stats: {
                  total: parsed.materials.length,
                  validated: parsed.materials.length,
                  warnings: warningCount,
                  errors: errorCount
                },
                isRunning: false,
                error: null
              }
            });
          } catch (parseError) {
            dispatch({
              type: 'UPDATE_MATERIAL_VALIDATION',
              payload: {
                aiSummary: result.text,
                isRunning: false,
                error: parseError instanceof Error ? parseError.message : 'Failed to parse validation response.'
              }
            });
          }
        }
      }

      if (state.mode === 'material-validation') {
        dispatch({
          type: 'UPDATE_MATERIAL_VALIDATION',
          payload: { isRunning: false }
        });
      }

      updateGenerationStage('complete');
      updateProgress(100);
      queueAppLogEvent({
        traceId: generationTraceId,
        eventType: 'generation_completed',
        session: true,
        status: 'completed',
        mode: state.mode,
        provider: generationLogRoute.provider,
        model: generationLogRoute.model,
        action: options.numberOfImages && options.numberOfImages > 1 ? 'batch-generation' : 'generation',
        prompt: fullPrompt,
        durationMs: Date.now() - generationStartedAt,
        outputSummary: {
          ...generationOutputSummary,
          imageCount: result.images?.length || 0,
          textChars: result.text?.length || 0,
          optimizedPromptChars: result.optimizedPrompt?.length || 0,
        },
      });
      dispatch({ type: 'SET_GENERATING', payload: false });
      dispatch({ type: 'SET_PROGRESS', payload: 0 });
      dispatch({ type: 'SET_GENERATION_STAGE', payload: null });

    } catch (error) {
      if (conversationReplyId) dispatch({ type: 'UPDATE_GENERATE_MESSAGE', payload: { id: conversationReplyId, updates: {
        status: 'error', content: (error as DOMException)?.name === 'AbortError' ? 'Generation cancelled. You can send another message.' : (error instanceof Error ? error.message : 'Generation failed. Please try again.')
      } } });
      const resetUpscaleProcessing = () => {
        if (state.mode !== 'upscale') return;
        const snapshot = upscaleBatchSnapshotRef.current ?? state.workflow.upscaleBatch;
        if (!snapshot || snapshot.length === 0) return;
        const resetBatch = snapshot.map((item) =>
          item.status === 'processing' ? { ...item, status: 'queued' } : item
        );
        upscaleBatchSnapshotRef.current = resetBatch.map((item) => ({ ...item }));
        dispatch({ type: 'UPDATE_WORKFLOW', payload: { upscaleBatch: resetBatch } });
      };

      if ((error as DOMException)?.name === 'AbortError') {
        resetUpscaleProcessing();
        queueAppLogEvent({
          traceId: generationTraceId,
          eventType: 'generation_cancelled',
          session: true,
          status: 'cancelled',
          mode: state.mode,
          provider: generationLogRoute.provider,
          model: generationLogRoute.model,
          action: 'generation',
          prompt: generationPromptForLog,
          durationMs: Date.now() - generationStartedAt,
          errorMessage: 'Generation cancelled.',
        });
        if (state.mode === 'material-validation') {
          dispatch({
            type: 'UPDATE_MATERIAL_VALIDATION',
            payload: { isRunning: false, error: 'Validation canceled.' }
          });
        }
        dispatch({ type: 'SET_GENERATING', payload: false });
        dispatch({ type: 'SET_PROGRESS', payload: 0 });
        dispatch({ type: 'SET_GENERATION_STAGE', payload: null });
        return;
      }
      resetUpscaleProcessing();
      const errorMessage = error instanceof Error ? error.message : '';
      queueAppLogEvent({
        traceId: generationTraceId,
        eventType: 'generation_failed',
        session: true,
        status: 'failed',
        mode: state.mode,
        provider: generationLogRoute.provider,
        model: generationLogRoute.model,
        action: 'generation',
        prompt: generationPromptForLog,
        durationMs: Date.now() - generationStartedAt,
        errorMessage: errorMessage || 'Generation failed.',
        metadata: {
          errorName: error instanceof Error ? error.name : null,
        },
      });
      const isImageMode = !TEXT_ONLY_MODES.includes(state.mode);
      const localizedImageEditAlert = state.mode === 'visual-edit'
        ? getLocalizedImageEditErrorAlert(error)
        : null;
      const isServiceUnavailable = !localizedImageEditAlert && isImageMode && isTemporaryAiServiceFailure(error, errorMessage);
      if (localizedImageEditAlert) {
        dispatch({
          type: 'SET_APP_ALERT',
          payload: {
            id: nanoid(),
            ...localizedImageEditAlert,
          }
        });
      }
      if (isServiceUnavailable) {
        const providerName = effectiveImageGenerationModel === 'chatgpt-images-2-5'
          ? 'ChatGPT Images 2.5'
          : 'Nano Banana 3';
        dispatch({
          type: 'SET_APP_ALERT',
          payload: {
            id: nanoid(),
            tone: 'warning',
            title: `${providerName} is currently unavailable`,
            message: getTemporaryAiServiceAlertMessage(error, errorMessage)
          }
        });
      }
      if (!localizedImageEditAlert && !isServiceUnavailable) {
        const message = errorMessage || 'Generation failed. Please try again.';
        dispatch({
          type: 'SET_APP_ALERT',
          payload: {
            id: nanoid(),
            tone: 'error',
            message
          }
        });
      }
      if (state.mode === 'material-validation') {
        dispatch({
          type: 'UPDATE_MATERIAL_VALIDATION',
          payload: {
            isRunning: false,
            error: error instanceof Error ? error.message : 'Validation failed.'
          }
        });
      }
      dispatch({ type: 'SET_GENERATING', payload: false });
      dispatch({ type: 'SET_PROGRESS', payload: 0 });
      dispatch({ type: 'SET_GENERATION_STAGE', payload: null });

      // Could dispatch an error action here
      // dispatch({ type: 'SET_ERROR', payload: error.message });
    } finally {
      if (
        visualEditSession &&
        activeVisualEditSessionRef.current?.sourceImageUrl === visualEditSession.sourceImageUrl &&
        activeVisualEditSessionRef.current?.activeTool === visualEditSession.activeTool &&
        activeVisualEditSessionRef.current?.visualSelections === visualEditSession.visualSelections
      ) {
        activeVisualEditSessionRef.current = null;
      }
      setActiveGenerationTraceId(null);
    }
  }, [
    state,
    dispatch,
    dataUrlToImageData,
    parseDataUrl,
    buildMaterialValidationPrompt,
    normalizeMaterialValidationResult,
    buildGenerationConfig,
    getModePromptPrefix
  ]);

  /**
   * Generate using only state (no custom options)
   */
  const generateFromState = useCallback(async () => {
    return generate();
  }, [generate]);

  const cancelGeneration = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (state.mode === 'material-validation') {
      dispatch({
        type: 'UPDATE_MATERIAL_VALIDATION',
        payload: { isRunning: false, error: 'Validation canceled.' }
      });
    }
    if (state.mode === 'document-translate') {
      // Preserve translations that already finished before the cancel: move them
      // into outputs (so the right panel keeps them downloadable) and keep the
      // rest of the queue (processing items fall back to queued) for the next run.
      const currentQueue = state.workflow.documentTranslate.queue || [];
      const doneForOutputs: DocumentTranslateOutput[] = currentQueue
        .filter((item): item is DocumentTranslateQueueItem & { translatedDocumentUrl: string } =>
          item.status === 'done' && !!item.translatedDocumentUrl
        )
        .map((entry) => ({
          id: entry.id,
          name: entry.name,
          type: entry.type,
          mimeType: entry.mimeType,
          size: entry.size,
          dataUrl: entry.dataUrl,
          uploadedAt: entry.uploadedAt,
          translatedDocumentUrl: entry.translatedDocumentUrl,
          warnings: entry.warnings || null,
          xlsxStats: entry.xlsxStats || null,
          translatedAt: Date.now(),
        }));
      const existingOutputIds = new Set((state.workflow.documentTranslate.outputs || []).map((output) => output.id));
      const cancelOutputs = [
        ...(state.workflow.documentTranslate.outputs || []),
        ...doneForOutputs.filter((output) => !existingOutputIds.has(output.id)),
      ];
      dispatch({
        type: 'UPDATE_DOCUMENT_TRANSLATE',
        payload: {
          error: 'Translation cancelled.',
          warnings: null,
          xlsxStats: null,
          outputs: cancelOutputs,
          queue: currentQueue
            .filter((item) => item.status !== 'done')
            .map((item) =>
              item.status === 'processing' ? { ...item, status: 'queued' as const } : item
            ),
          progress: { phase: 'idle', currentSegment: 0, totalSegments: 0, currentBatch: 0, totalBatches: 0 }
        }
      });
    }
    if (state.mode === 'bilingual-contract') {
      dispatch({
        type: 'UPDATE_BILINGUAL_CONTRACT',
        payload: { error: 'Bilingual contract cancelled.', progress: { phase: 'idle', percent: 0 } }
      });
    }
    if (state.mode === 'cv-convert') {
      dispatch({
        type: 'UPDATE_CV_CONVERSION',
        payload: {
          error: 'CV conversion cancelled.',
          progress: { phase: 'idle', currentDocument: 0, totalDocuments: 0, percent: 0 },
        }
      });
    }
    dispatch({ type: 'SET_GENERATING', payload: false });
    dispatch({ type: 'SET_PROGRESS', payload: 0 });
    dispatch({ type: 'SET_GENERATION_STAGE', payload: null });
  }, [dispatch, state.mode]);

  return {
    generate,
    generateFromState,
    cancelGeneration,
    isReady,
    setApiKey
  };
}

export default useGeneration;
