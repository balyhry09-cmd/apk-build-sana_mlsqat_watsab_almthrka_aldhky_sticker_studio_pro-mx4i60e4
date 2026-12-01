import { decompressFrames, parseGIF } from 'gifuct-js';
import { parseGiphyOrMediaUrl, ParsedMediaUrl } from '../utils/giphyUrlParser';
import { WHATSAPP_STICKER_SIZE } from '../utils/stickerRules';
import {
  encodeCanvasesToAnimatedWebP,
  exportStaticWhatsAppWebP,
  fitMediaToSquareCanvas,
} from './stickerProcessor';

export const GIPHY_OFFICIAL_LINKS = [
  { id: 'home', label: 'الرئيسية', url: 'https://giphy.com' },
  { id: 'trending', label: 'الرائج الآن', url: 'https://giphy.com/trending-gifs' },
  { id: 'stickers', label: 'ملصقات', url: 'https://giphy.com/stickers' },
  { id: 'reactions', label: 'رياكشنات', url: 'https://giphy.com/reactions' },
];

export const GIPHY_ARABIC_EXPLORE_LINKS = [
  {
    id: 'arabic-stickers',
    label: 'قروبات وملصقات عربية',
    url: 'https://giphy.com/explore/arabic-stickers',
  },
  {
    id: 'arabic-memes',
    label: 'رياكشنات وذبات عربية',
    url: 'https://giphy.com/explore/arabic-memes',
  },
  {
    id: 'arabic-text',
    label: 'كلمات وعبارات عربية',
    url: 'https://giphy.com/explore/arabic-text',
  },
  {
    id: 'islamic-stickers',
    label: 'ملصقات إسلامية وتهاني',
    url: 'https://giphy.com/explore/islamic-stickers',
  },
];

export interface ImportedGifResult {
  blob: Blob;
  name: string;
  isAnimated: boolean;
  resolvedUrl: string;
}

/**
 * Opens an official GIPHY URL inside Capacitor's native In-App Browser (Custom Tabs on Android).
 * Returns true if Capacitor Browser handled it; false if the caller should let native <a target="_blank"> navigate.
 */
export async function tryOpenWithCapacitorBrowser(url: string): Promise<boolean> {
  const browserPlugin = window.Capacitor?.Plugins?.Browser;
  if (!browserPlugin || typeof browserPlugin.open !== 'function') {
    return false;
  }
  await browserPlugin.open({
    url,
    toolbarColor: '#0B0F14',
  });
  return true;
}

/**
 * Reads plain text from the device clipboard using Capacitor Clipboard plugin (Android)
 * or standard Web Clipboard API, returning null silently if permission is denied.
 */
export async function readClipboardTextSafely(): Promise<string | null> {
  try {
    const capClipboard = window.Capacitor?.Plugins?.Clipboard;
    if (capClipboard && typeof capClipboard.read === 'function') {
      const res = await capClipboard.read();
      if (res?.value && typeof res.value === 'string') {
        return res.value.trim();
      }
    }
  } catch {
    // Fall through to web clipboard API
  }

  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.readText === 'function'
    ) {
      const text = await navigator.clipboard.readText();
      return text.trim() || null;
    }
  } catch {
    // Browser requires user gesture or permission denied
  }

  return null;
}

/**
 * Builds candidate direct media URLs for a parsed GIPHY or direct GIF/WebP link
 * to maximize reliable CORS fetch across GIPHY CDN mirrors.
 */
function buildFetchCandidates(parsed: ParsedMediaUrl): string[] {
  if (parsed.giphyId) {
    const id = parsed.giphyId;
    return Array.from(
      new Set([
        parsed.mediaUrl,
        `https://media.giphy.com/media/${id}/giphy.gif`,
        `https://media.giphy.com/media/${id}/giphy.webp`,
        `https://i.giphy.com/media/${id}/giphy.gif`,
        `https://media0.giphy.com/media/${id}/giphy.gif`,
      ])
    );
  }
  return [parsed.mediaUrl];
}

async function fetchMediaBinary(parsed: ParsedMediaUrl): Promise<{
  buffer: ArrayBuffer;
  contentType: string;
  resolvedUrl: string;
}> {
  const candidates = buildFetchCandidates(parsed);
  let lastError: Error | null = null;

  for (const url of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(url, { mode: 'cors', signal: controller.signal });
      if (!res.ok) {
        lastError = new Error(`HTTP ${res.status}`);
        continue;
      }
      const buffer = await res.arrayBuffer();
      if (buffer.byteLength < 32) {
        lastError = new Error('ملف الصورة فارغ');
        continue;
      }
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      return { buffer, contentType, resolvedUrl: url };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error('تعذر جلب الرابط');
    } finally {
      clearTimeout(timer);
    }
  }

  throw (
    lastError ??
    new Error('تعذر تحميل الصورة من الرابط — تأكد من أن الرابط مباشر من GIPHY أو بصيغة GIF/WebP')
  );
}

function isGifSignature(bytes: Uint8Array): boolean {
  // "GIF87a" or "GIF89a"
  return (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  );
}

function isAnimatedWebPSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 22) return false;
  const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  const vp8x = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  return riff === 'RIFF' && webp === 'WEBP' && vp8x === 'VP8X' && (bytes[20] & 0x02) !== 0;
}

/**
 * Decodes an animated GIF binary into 512x512 canvases and muxes into an Animated WebP (<500KB).
 */
async function convertGifBufferToAnimatedWebP(
  buffer: ArrayBuffer,
  onProgress?: (percent: number) => void
): Promise<{ blob: Blob; isAnimated: boolean }> {
  const parsedGif = parseGIF(buffer);
  const rawFrames = decompressFrames(parsedGif, true);

  if (!rawFrames || rawFrames.length === 0) {
    throw new Error('لم يتم العثور على إطارات صالحة داخل ملف GIF');
  }

  const gifW = parsedGif.lsd.width || rawFrames[0].dims.width;
  const gifH = parsedGif.lsd.height || rawFrames[0].dims.height;

  const accumCanvas = document.createElement('canvas');
  accumCanvas.width = gifW;
  accumCanvas.height = gifH;
  const accumCtx = accumCanvas.getContext('2d');
  if (!accumCtx) throw new Error('تعذر تهيئة لوحة التحويل');

  const patchCanvas = document.createElement('canvas');
  const patchCtx = patchCanvas.getContext('2d');

  const stride = Math.max(1, Math.ceil(rawFrames.length / 20));
  const outFrames: HTMLCanvasElement[] = [];
  let totalDelayMs = 0;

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

    if (i % stride === 0) {
      const square = document.createElement('canvas');
      square.width = WHATSAPP_STICKER_SIZE;
      square.height = WHATSAPP_STICKER_SIZE;
      const sCtx = square.getContext('2d');
      if (sCtx) {
        const scale = Math.min(
          (WHATSAPP_STICKER_SIZE - 16) / Math.max(1, gifW),
          (WHATSAPP_STICKER_SIZE - 16) / Math.max(1, gifH)
        );
        const dw = gifW * scale;
        const dh = gifH * scale;
        sCtx.imageSmoothingEnabled = true;
        sCtx.imageSmoothingQuality = 'high';
        sCtx.drawImage(
          accumCanvas,
          (WHATSAPP_STICKER_SIZE - dw) / 2,
          (WHATSAPP_STICKER_SIZE - dh) / 2,
          dw,
          dh
        );
      }
      outFrames.push(square);
      totalDelayMs += Math.max(40, (f.delay || 8) * 10 * stride);
      onProgress?.(Math.min(48, Math.round(((i + 1) / rawFrames.length) * 48)));
    }
  }

  if (outFrames.length === 1) {
    const staticBlob = await exportStaticWhatsAppWebP(outFrames[0]);
    onProgress?.(100);
    return { blob: staticBlob, isAnimated: false };
  }

  const avgDuration = Math.max(
    55,
    Math.min(250, Math.round(totalDelayMs / Math.max(1, outFrames.length)))
  );
  const animatedBlob = await encodeCanvasesToAnimatedWebP(outFrames, avgDuration, onProgress);
  return { blob: animatedBlob, isAnimated: true };
}

/**
 * Fetches a copied GIPHY / GIF / WebP URL and converts it directly into a
 * WhatsApp-compliant 512x512 WebP sticker (animated <500KB or static <100KB).
 */
export async function importUrlToWhatsAppWebP(
  rawUrlOrText: string,
  onProgress?: (percent: number) => void
): Promise<ImportedGifResult> {
  const parsed = parseGiphyOrMediaUrl(rawUrlOrText);
  if (!parsed) {
    throw new Error(
      'الرابط غير صالح — انسخ رابطاً من موقع giphy.com أو رابط صورة مباشر بصيغة .gif أو .webp'
    );
  }

  onProgress?.(10);
  const { buffer, contentType, resolvedUrl } = await fetchMediaBinary(parsed);
  onProgress?.(25);

  const bytes = new Uint8Array(buffer);

  // 1. GIF binary (standard GIPHY media.giphy.com/media/<id>/giphy.gif or direct .gif)
  if (isGifSignature(bytes) || contentType.includes('image/gif')) {
    const converted = await convertGifBufferToAnimatedWebP(buffer, onProgress);
    return {
      blob: converted.blob,
      name: parsed.suggestedName,
      isAnimated: converted.isAnimated,
      resolvedUrl,
    };
  }

  // 2. WebP / Image binary
  const rawBlob = new Blob([buffer], { type: contentType || 'image/webp' });
  const isAnimWebP = isAnimatedWebPSignature(bytes);

  // If it's already a compliant <= 500KB animated WebP, check dimensions; if 512x512 keep directly
  const imgUrl = URL.createObjectURL(rawBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر فك تشفير الصورة من الرابط'));
      el.src = imgUrl;
    });

    if (
      isAnimWebP &&
      img.naturalWidth === WHATSAPP_STICKER_SIZE &&
      img.naturalHeight === WHATSAPP_STICKER_SIZE &&
      rawBlob.size <= 500 * 1024
    ) {
      onProgress?.(100);
      return {
        blob: rawBlob,
        name: parsed.suggestedName,
        isAnimated: true,
        resolvedUrl,
      };
    }

    const square = fitMediaToSquareCanvas(img, WHATSAPP_STICKER_SIZE, 12);
    const staticWebP = await exportStaticWhatsAppWebP(square);
    onProgress?.(100);
    return {
      blob: staticWebP,
      name: parsed.suggestedName,
      isAnimated: false,
      resolvedUrl,
    };
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}

/**
 * Inspects a GIF or WebP Blob binary signature to determine whether it contains multiple animation frames.
 */
export async function detectAnimatedImageBlob(blob: Blob): Promise<boolean> {
  try {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (isAnimatedWebPSignature(bytes)) {
      return true;
    }
    if (isGifSignature(bytes) || blob.type === 'image/gif') {
      const parsedGif = parseGIF(buffer);
      const rawFrames = decompressFrames(parsedGif, false);
      return rawFrames.length > 1;
    }
  } catch {
    // Fall back to static
  }
  return false;
}

/**
 * Fetches a GIPHY / GIF / WebP URL over CORS.
 * - If the source is an animated GIF or Animated WebP, preserves the ORIGINAL animated Blob
 *   (`image/gif` or `image/webp`) with `isAnimated: true` so Studio plays it live and exports all frames!
 * - If the source is a static image, returns a clean CORS-safe Blob with `isAnimated: false`.
 */
export async function fetchMediaForStudioEditor(
  rawUrlOrText: string,
  onProgress?: (percent: number) => void
): Promise<ImportedGifResult> {
  const parsed = parseGiphyOrMediaUrl(rawUrlOrText);
  if (!parsed) {
    throw new Error(
      'الرابط غير صالح — انسخ رابطاً من موقع giphy.com أو رابط صورة مباشر بصيغة .gif أو .webp'
    );
  }

  onProgress?.(15);
  const { buffer, contentType, resolvedUrl } = await fetchMediaBinary(parsed);
  onProgress?.(65);

  const bytes = new Uint8Array(buffer);

  // 1. GIF binary: inspect frame count and preserve original animated GIF Blob!
  if (isGifSignature(bytes) || contentType.includes('image/gif')) {
    let frameCount = 1;
    try {
      const parsedGif = parseGIF(buffer);
      const rawFrames = decompressFrames(parsedGif, false);
      frameCount = rawFrames.length;
    } catch {
      frameCount = 2; // Treat valid GIF signature safely as animated if parser fails
    }

    const gifBlob = new Blob([buffer], { type: 'image/gif' });
    onProgress?.(100);
    return {
      blob: gifBlob,
      name: parsed.suggestedName,
      isAnimated: frameCount > 1,
      resolvedUrl,
    };
  }

  // 2. Animated WebP binary: preserve original animated WebP Blob!
  if (isAnimatedWebPSignature(bytes)) {
    const animWebpBlob = new Blob([buffer], { type: 'image/webp' });
    onProgress?.(100);
    return {
      blob: animWebpBlob,
      name: parsed.suggestedName,
      isAnimated: true,
      resolvedUrl,
    };
  }

  // 3. Static WebP / PNG / JPEG binary: return clean CORS-safe Blob
  const staticBlob = new Blob([buffer], { type: contentType || 'image/webp' });
  onProgress?.(100);
  return {
    blob: staticBlob,
    name: parsed.suggestedName,
    isAnimated: false,
    resolvedUrl,
  };
}
