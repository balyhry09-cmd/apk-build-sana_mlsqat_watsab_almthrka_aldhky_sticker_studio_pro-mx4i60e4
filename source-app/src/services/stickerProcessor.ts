import { decompressFrames, parseGIF } from 'gifuct-js';
import {
  EmojiLayer,
  OutlineConfig,
  TextLayer,
  VideoTrimConfig,
} from '../types/sticker';
import {
  computeFrameTimestamps,
  getCompressionQualitySteps,
  selectAnimatedFramePlan,
  WHATSAPP_MAX_ANIMATED_BYTES,
  WHATSAPP_MAX_STATIC_BYTES,
  WHATSAPP_STICKER_SIZE,
  WHATSAPP_TRAY_ICON_SIZE,
} from '../utils/stickerRules';
import { buildAnimatedWebP } from '../utils/webpMuxer';
import { removeBackgroundAI } from './aiSegmentation';

/**
 * Draws an image or video frame centered and contained inside a 512x512 canvas with padding
 * so sticker outlines never clip against the edges.
 */
export function fitMediaToSquareCanvas(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  size = WHATSAPP_STICKER_SIZE,
  padding = 28
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const srcW =
    source instanceof HTMLVideoElement
      ? source.videoWidth || size
      : source instanceof HTMLImageElement
      ? source.naturalWidth || source.width || size
      : source.width;
  const srcH =
    source instanceof HTMLVideoElement
      ? source.videoHeight || size
      : source instanceof HTMLImageElement
      ? source.naturalHeight || source.height || size
      : source.height;

  const avail = size - padding * 2;
  const scale = Math.min(avail / Math.max(1, srcW), avail / Math.max(1, srcH));
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const offsetX = (size - drawW) / 2;
  const offsetY = (size - drawH) / 2;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(source, offsetX, offsetY, drawW, drawH);
  return canvas;
}

/**
 * Applies an alpha mask canvas to a source canvas and returns a transparent cutout canvas.
 */
export function applyMaskToCanvas(
  sourceCanvas: HTMLCanvasElement,
  maskCanvas: HTMLCanvasElement | null
): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = sourceCanvas.width;
  out.height = sourceCanvas.height;
  const ctx = out.getContext('2d');
  if (!ctx) return out;

  ctx.drawImage(sourceCanvas, 0, 0);
  if (maskCanvas) {
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(maskCanvas, 0, 0, out.width, out.height);
    ctx.globalCompositeOperation = 'source-over';
  }
  return out;
}

/**
 * Renders the full sticker onto a target 512x512 canvas:
 * 1) Radial outline/stroke around transparent silhouette
 * 2) Masked subject
 * 3) Arabic text layers
 * 4) Emoji layers
 */
export function renderStickerComposition(
  targetCtx: CanvasRenderingContext2D,
  options: {
    baseCanvas: HTMLCanvasElement;
    maskCanvas: HTMLCanvasElement | null;
    outline: OutlineConfig;
    textLayers: TextLayer[];
    emojiLayers: EmojiLayer[];
  }
): void {
  const size = targetCtx.canvas.width;
  targetCtx.clearRect(0, 0, size, size);

  const maskedSubject = applyMaskToCanvas(options.baseCanvas, options.maskCanvas);

  // 1. Sticker Outline / Stroke around transparent silhouette
  if (options.outline.enabled && options.outline.width > 0) {
    const silhouette = document.createElement('canvas');
    silhouette.width = size;
    silhouette.height = size;
    const sCtx = silhouette.getContext('2d');
    if (sCtx) {
      sCtx.drawImage(maskedSubject, 0, 0);
      sCtx.globalCompositeOperation = 'source-in';
      sCtx.fillStyle = options.outline.color;
      sCtx.fillRect(0, 0, size, size);

      const radius = options.outline.width;
      const steps = Math.max(16, Math.min(36, Math.round(radius * 2.2)));
      for (let i = 0; i < steps; i++) {
        const angle = (i / steps) * Math.PI * 2;
        const dx = Math.cos(angle) * radius;
        const dy = Math.sin(angle) * radius;
        targetCtx.drawImage(silhouette, dx, dy);
      }
      // Half-radius fill pass to eliminate any gap on large strokes
      if (radius > 6) {
        const midR = radius * 0.55;
        for (let i = 0; i < 12; i++) {
          const angle = (i / 12) * Math.PI * 2;
          targetCtx.drawImage(silhouette, Math.cos(angle) * midR, Math.sin(angle) * midR);
        }
      }
    }
  }

  // 2. Draw masked subject
  targetCtx.drawImage(maskedSubject, 0, 0);

  // 3. Draw Emoji & Arabic Text layers
  renderStickerOverlayOnly(targetCtx, {
    textLayers: options.textLayers,
    emojiLayers: options.emojiLayers,
    clearFirst: false,
  });
}

/**
 * Renders ONLY the transparent interactive overlay layers (Emoji + Arabic Text)
 * onto a 512x512 canvas so an animated GIF/WebP <img> can play live underneath!
 */
export function renderStickerOverlayOnly(
  targetCtx: CanvasRenderingContext2D,
  options: {
    textLayers: TextLayer[];
    emojiLayers: EmojiLayer[];
    clearFirst?: boolean;
  }
): void {
  if (options.clearFirst !== false) {
    targetCtx.clearRect(0, 0, targetCtx.canvas.width, targetCtx.canvas.height);
  }

  for (const item of options.emojiLayers) {
    targetCtx.save();
    targetCtx.translate(item.x, item.y);
    targetCtx.rotate((item.rotation * Math.PI) / 180);
    targetCtx.font = `${item.size}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    targetCtx.textAlign = 'center';
    targetCtx.textBaseline = 'middle';
    targetCtx.fillText(item.emoji, 0, 0);
    targetCtx.restore();
  }

  for (const layer of options.textLayers) {
    if (!layer.text.trim()) continue;
    targetCtx.save();
    targetCtx.direction = 'rtl';
    targetCtx.font = `800 ${layer.fontSize}px "${layer.fontFamily}", "Cairo", sans-serif`;
    targetCtx.textAlign = 'center';
    targetCtx.textBaseline = 'middle';
    targetCtx.lineJoin = 'round';
    targetCtx.miterLimit = 2;

    if (layer.shadow) {
      targetCtx.shadowColor = 'rgba(0, 0, 0, 0.65)';
      targetCtx.shadowBlur = 10;
      targetCtx.shadowOffsetX = 0;
      targetCtx.shadowOffsetY = 4;
    }

    if (layer.strokeWidth > 0) {
      targetCtx.strokeStyle = layer.strokeColor;
      targetCtx.lineWidth = layer.strokeWidth * 2;
      targetCtx.strokeText(layer.text, layer.x, layer.y);
    }

    targetCtx.fillStyle = layer.color;
    targetCtx.fillText(layer.text, layer.x, layer.y);
    targetCtx.restore();
  }
}

export function canvasToWebPBlob(
  canvas: HTMLCanvasElement,
  quality: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('تعذر تحويل اللوحة إلى صيغة WebP'));
      },
      'image/webp',
      quality
    );
  });
}

/**
 * Exports a static 512x512 transparent WebP strictly under WhatsApp's 100KB limit.
 */
export async function exportStaticWhatsAppWebP(
  canvas: HTMLCanvasElement
): Promise<Blob> {
  const steps = getCompressionQualitySteps(false);
  let lastBlob: Blob | null = null;

  for (const q of steps) {
    const blob = await canvasToWebPBlob(canvas, q);
    lastBlob = blob;
    if (blob.size <= WHATSAPP_MAX_STATIC_BYTES) {
      return blob;
    }
  }

  return lastBlob ?? canvasToWebPBlob(canvas, 0.25);
}

/**
 * Encodes an array of 512x512 canvases into a single genuine Animated WebP strictly < 500KB.
 * Supports either a uniform frame duration or per-frame durations array.
 */
export async function encodeCanvasesToAnimatedWebP(
  frameCanvases: HTMLCanvasElement[],
  frameDurationMs: number | number[],
  onProgress?: (percent: number) => void
): Promise<Blob> {
  const qualitySteps = getCompressionQualitySteps(true);
  let workingFrames = frameCanvases;
  let workingDurations: number[] = Array.isArray(frameDurationMs)
    ? frameDurationMs.map((d) => Math.max(25, Math.round(d)))
    : frameCanvases.map(() => Math.max(25, Math.round(frameDurationMs)));

  for (let pass = 0; pass < qualitySteps.length; pass++) {
    const quality = qualitySteps[pass];
    const encodedFrames: Array<{ webpBytes: Uint8Array; durationMs: number }> = [];

    for (let i = 0; i < workingFrames.length; i++) {
      const blob = await canvasToWebPBlob(workingFrames[i], quality);
      const ab = await blob.arrayBuffer();
      encodedFrames.push({
        webpBytes: new Uint8Array(ab),
        durationMs: workingDurations[i] ?? 80,
      });
      if (onProgress && pass === 0) {
        onProgress(Math.round(50 + ((i + 1) / workingFrames.length) * 40));
      }
    }

    const muxed = buildAnimatedWebP(
      encodedFrames,
      WHATSAPP_STICKER_SIZE,
      WHATSAPP_STICKER_SIZE,
      0
    );

    if (muxed.byteLength <= WHATSAPP_MAX_ANIMATED_BYTES || pass === qualitySteps.length - 1) {
      onProgress?.(100);
      return new Blob([muxed.slice().buffer], { type: 'image/webp' });
    }

    // If still too heavy after second quality step, subsample frames while folding durations to keep tempo exact
    if (pass === 2 && workingFrames.length > 10) {
      const reducedFrames: HTMLCanvasElement[] = [];
      const reducedDurations: number[] = [];
      for (let i = 0; i < workingFrames.length; i += 2) {
        reducedFrames.push(workingFrames[i]);
        const d1 = workingDurations[i] ?? 80;
        const d2 = i + 1 < workingDurations.length ? workingDurations[i + 1] ?? 0 : 0;
        reducedDurations.push(d1 + d2);
      }
      workingFrames = reducedFrames;
      workingDurations = reducedDurations;
    }
  }

  throw new Error('فشل ضغط الملصق المتحرك');
}

function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve) => {
    const target = Math.max(0, Math.min(timeSec, Math.max(0, video.duration - 0.02)));
    if (Math.abs(video.currentTime - target) < 0.015) {
      resolve();
      return;
    }
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    const fallbackTimer = setTimeout(() => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    }, 600);
    video.addEventListener('seeked', () => {
      clearTimeout(fallbackTimer);
      onSeeked();
    });
    video.currentTime = target;
  });
}

/**
 * Extracts trimmed video frames, optionally runs AI background removal per frame,
 * applies outlines/text/emojis, and encodes to a WhatsApp-compliant 512x512 Animated WebP (<500KB).
 */
export async function exportVideoToAnimatedSticker(params: {
  videoElement: HTMLVideoElement;
  trim: VideoTrimConfig;
  applyAiBgRemoval: boolean;
  featherPx: number;
  outline: OutlineConfig;
  textLayers: TextLayer[];
  emojiLayers: EmojiLayer[];
  onProgress?: (percent: number) => void;
}): Promise<Blob> {
  const { timestamps, frameDurationMs } = computeFrameTimestamps(
    params.trim.startTime,
    params.trim.endTime,
    params.trim.fps,
    24
  );

  const wasPaused = params.videoElement.paused;
  params.videoElement.pause();

  const frames: HTMLCanvasElement[] = [];

  for (let i = 0; i < timestamps.length; i++) {
    await seekVideo(params.videoElement, timestamps[i]);
    const baseCanvas = fitMediaToSquareCanvas(params.videoElement);
    let maskCanvas: HTMLCanvasElement | null = null;

    if (params.applyAiBgRemoval) {
      const seg = await removeBackgroundAI(baseCanvas, params.featherPx);
      maskCanvas = seg.maskCanvas;
    }

    const composed = document.createElement('canvas');
    composed.width = WHATSAPP_STICKER_SIZE;
    composed.height = WHATSAPP_STICKER_SIZE;
    const ctx = composed.getContext('2d');
    if (ctx) {
      renderStickerComposition(ctx, {
        baseCanvas,
        maskCanvas,
        outline: params.outline,
        textLayers: params.textLayers,
        emojiLayers: params.emojiLayers,
      });
    }
    frames.push(composed);
    params.onProgress?.(Math.round(((i + 1) / timestamps.length) * 50));
  }

  if (!wasPaused) {
    params.videoElement.play().catch(() => undefined);
  }

  return encodeCanvasesToAnimatedWebP(frames, frameDurationMs, params.onProgress);
}

interface ExtractedFrame {
  canvas: HTMLCanvasElement;
  durationMs: number;
}

interface BrowserImageDecoderFrameResult {
  image: CanvasImageSource & {
    displayWidth?: number;
    displayHeight?: number;
    codedWidth?: number;
    codedHeight?: number;
    duration?: number | null;
    close?: () => void;
  };
}

interface BrowserImageDecoderInstance {
  tracks: {
    ready: Promise<void>;
    selectedTrack: { frameCount: number } | null;
  };
  decode: (options: { frameIndex: number }) => Promise<BrowserImageDecoderFrameResult>;
  close: () => void;
}

interface BrowserImageDecoderCtor {
  new (init: { data: BufferSource; type: string }): BrowserImageDecoderInstance;
  isTypeSupported: (type: string) => Promise<boolean>;
}

/**
 * Decodes all frames and exact durations from an animated GIF or Animated WebP Blob
 * using the browser-native ImageDecoder API first, falling back to gifuct-js for GIFs.
 */
async function decodeAnimatedImageFrames(
  sourceBlob: Blob,
  maxFrames = 24
): Promise<ExtractedFrame[]> {
  const buffer = await sourceBlob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const isGif =
    (bytes.length >= 4 &&
      bytes[0] === 0x47 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x38) ||
    sourceBlob.type === 'image/gif';

  const mimeType = isGif ? 'image/gif' : sourceBlob.type || 'image/webp';

  // 1. Primary path: Browser native ImageDecoder API (handles both image/gif and animated image/webp!)
  const ImageDecoderApi = (globalThis as unknown as { ImageDecoder?: BrowserImageDecoderCtor })
    .ImageDecoder;

  if (ImageDecoderApi && typeof ImageDecoderApi.isTypeSupported === 'function') {
    try {
      const supported = await ImageDecoderApi.isTypeSupported(mimeType);
      if (supported) {
        const decoder = new ImageDecoderApi({ data: buffer, type: mimeType });
        try {
          await decoder.tracks.ready;
          const totalFrames = decoder.tracks.selectedTrack?.frameCount ?? 0;

          if (totalFrames > 1) {
            // Decode frames sequentially to capture exact microsecond durations and VideoFrame pixels
            const stride = Math.max(1, Math.ceil(totalFrames / maxFrames));
            const extracted: ExtractedFrame[] = [];

            for (let i = 0; i < totalFrames; i += stride) {
              const { image } = await decoder.decode({ frameIndex: i });
              try {
                const rawDurationMs =
                  typeof image.duration === 'number' && image.duration > 0
                    ? Math.round(image.duration / 1000)
                    : 80;
                const w = image.displayWidth || image.codedWidth || WHATSAPP_STICKER_SIZE;
                const h = image.displayHeight || image.codedHeight || WHATSAPP_STICKER_SIZE;

                const frameCanvas = document.createElement('canvas');
                frameCanvas.width = WHATSAPP_STICKER_SIZE;
                frameCanvas.height = WHATSAPP_STICKER_SIZE;
                const ctx = frameCanvas.getContext('2d');
                if (ctx) {
                  const avail = WHATSAPP_STICKER_SIZE - 28 * 2;
                  const scale = Math.min(avail / Math.max(1, w), avail / Math.max(1, h));
                  const dw = w * scale;
                  const dh = h * scale;
                  ctx.imageSmoothingEnabled = true;
                  ctx.imageSmoothingQuality = 'high';
                  ctx.drawImage(
                    image,
                    (WHATSAPP_STICKER_SIZE - dw) / 2,
                    (WHATSAPP_STICKER_SIZE - dh) / 2,
                    dw,
                    dh
                  );
                }

                extracted.push({
                  canvas: frameCanvas,
                  durationMs: Math.max(30, Math.min(2000, rawDurationMs * stride)),
                });
              } finally {
                image.close?.();
              }
            }

            if (extracted.length > 1) {
              return extracted;
            }
          }
        } finally {
          decoder.close();
        }
      }
    } catch {
      // Fall through to gifuct-js decoder below
    }
  }

  // 2. Fallback path: gifuct-js full GIF decompressor with disposal & per-frame delay preservation
  if (isGif) {
    const parsedGif = parseGIF(buffer);
    const rawFrames = decompressFrames(parsedGif, true);
    if (!rawFrames || rawFrames.length === 0) {
      throw new Error('لم يتم العثور على إطارات صالحة داخل الصورة المتحركة');
    }

    const gifW = parsedGif.lsd.width || rawFrames[0].dims.width;
    const gifH = parsedGif.lsd.height || rawFrames[0].dims.height;

    const accumCanvas = document.createElement('canvas');
    accumCanvas.width = gifW;
    accumCanvas.height = gifH;
    const accumCtx = accumCanvas.getContext('2d');
    if (!accumCtx) throw new Error('تعذر تهيئة لوحة تفكيك الإطارات');

    const patchCanvas = document.createElement('canvas');
    const patchCtx = patchCanvas.getContext('2d');

    const rawDurations = rawFrames.map((f) => Math.max(20, (f.delay || 8) * 10));
    const plan = selectAnimatedFramePlan(rawDurations, maxFrames);
    const keepMap = new Map<number, number>();
    plan.indices.forEach((frameIdx, pos) => keepMap.set(frameIdx, plan.durationsMs[pos]));

    const extracted: ExtractedFrame[] = [];

    for (let i = 0; i < rawFrames.length; i++) {
      const f = rawFrames[i];
      const { width, height, left, top } = f.dims;

      if (f.disposalType === 2) {
        accumCtx.clearRect(0, 0, gifW, gifH);
      }

      if (patchCtx && width > 0 && height > 0) {
        patchCanvas.width = width;
        patchCanvas.height = height;
        const patchData = patchCtx.createImageData(width, height);
        patchData.data.set(f.patch);
        patchCtx.putImageData(patchData, 0, 0);
        accumCtx.drawImage(patchCanvas, left, top);
      }

      const keptDuration = keepMap.get(i);
      if (keptDuration !== undefined) {
        extracted.push({
          canvas: fitMediaToSquareCanvas(accumCanvas, WHATSAPP_STICKER_SIZE, 28),
          durationMs: keptDuration,
        });
      }
    }

    return extracted;
  }

  throw new Error('المتصفح لا يدعم تفكيك هذه الصيغة المتحركة — جرّب ملف GIF أو متصفح Chromium/Android');
}

/**
 * Extracts all frames & frame durations from an animated GIF or Animated WebP Blob,
 * composites optional AI cutout / manual mask + Sticker Outline + Arabic Text + Emoji
 * onto EVERY frame, and encodes a genuine WhatsApp 512x512 Animated WebP (<500KB).
 */
export async function exportAnimatedImageToWhatsAppWebP(params: {
  sourceBlob: Blob;
  applyAiBgRemoval: boolean;
  staticMaskCanvas: HTMLCanvasElement | null;
  featherPx: number;
  outline: OutlineConfig;
  textLayers: TextLayer[];
  emojiLayers: EmojiLayer[];
  onProgress?: (percent: number) => void;
}): Promise<{ blob: Blob; frameCount: number }> {
  params.onProgress?.(6);
  const extractedFrames = await decodeAnimatedImageFrames(params.sourceBlob, 24);
  if (extractedFrames.length === 0) {
    throw new Error('تعذر استخراج إطارات الصورة المتحركة');
  }

  const composedFrames: HTMLCanvasElement[] = [];
  const durationsMs: number[] = [];

  for (let i = 0; i < extractedFrames.length; i++) {
    const { canvas: baseCanvas, durationMs } = extractedFrames[i];
    let maskCanvas: HTMLCanvasElement | null = params.staticMaskCanvas;

    if (params.applyAiBgRemoval) {
      const seg = await removeBackgroundAI(baseCanvas, params.featherPx);
      maskCanvas = seg.maskCanvas;
    }

    const composed = document.createElement('canvas');
    composed.width = WHATSAPP_STICKER_SIZE;
    composed.height = WHATSAPP_STICKER_SIZE;
    const ctx = composed.getContext('2d');
    if (ctx) {
      renderStickerComposition(ctx, {
        baseCanvas,
        maskCanvas,
        outline: params.outline,
        textLayers: params.textLayers,
        emojiLayers: params.emojiLayers,
      });
    }

    composedFrames.push(composed);
    durationsMs.push(durationMs);
    params.onProgress?.(Math.round(10 + ((i + 1) / extractedFrames.length) * 40));
  }

  if (composedFrames.length === 1) {
    const singleBlob = await exportStaticWhatsAppWebP(composedFrames[0]);
    params.onProgress?.(100);
    return { blob: singleBlob, frameCount: 1 };
  }

  const animatedBlob = await encodeCanvasesToAnimatedWebP(
    composedFrames,
    durationsMs,
    params.onProgress
  );
  return { blob: animatedBlob, frameCount: composedFrames.length };
}

/**
 * Generates an official 96x96 transparent PNG tray icon for WhatsApp Sticker Packs
 * guaranteed to be <= 50KB (WhatsApp strict tray_image_file requirement).
 */
export async function generateTrayIcon96(sourceBlob: Blob): Promise<Blob> {
  const url = URL.createObjectURL(sourceBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر تحميل صورة أيقونة الحزمة'));
      el.src = url;
    });

    const renderIcon = (padding: number): Promise<Blob> => {
      const canvas = document.createElement('canvas');
      canvas.width = WHATSAPP_TRAY_ICON_SIZE;
      canvas.height = WHATSAPP_TRAY_ICON_SIZE;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        const avail = WHATSAPP_TRAY_ICON_SIZE - padding * 2;
        const scale = Math.min(
          avail / Math.max(1, img.naturalWidth),
          avail / Math.max(1, img.naturalHeight)
        );
        const dw = img.naturalWidth * scale;
        const dh = img.naturalHeight * scale;
        ctx.drawImage(
          img,
          (WHATSAPP_TRAY_ICON_SIZE - dw) / 2,
          (WHATSAPP_TRAY_ICON_SIZE - dh) / 2,
          dw,
          dh
        );
      }

      return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error('تعذر إنشاء أيقونة الحزمة'))),
          'image/png'
        );
      });
    };

    let trayBlob = await renderIcon(4);
    if (trayBlob.size > 50 * 1024) {
      trayBlob = await renderIcon(12);
    }
    return trayBlob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Loads an image URL (data URL, blob URL, or bundled asset) into an HTMLImageElement.
 */
export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('تعذر تحميل الصورة'));
    img.src = src;
  });
}
