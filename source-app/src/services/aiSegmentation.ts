import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';

export type SegmentationEngineUsed = 'mediapipe-selfie-segmenter';

export interface SegmentationResult {
  /** Alpha mask canvas of size 512x512 where opaque white = isolated person, transparent = background */
  maskCanvas: HTMLCanvasElement;
  engine: SegmentationEngineUsed;
  coverageRatio: number;
}

let cachedSegmenter: ImageSegmenter | null = null;
let segmenterInitPromise: Promise<ImageSegmenter> | null = null;
let cachedObjectSegmenter: ImageSegmenter | null = null;
let objectSegmenterInitPromise: Promise<ImageSegmenter | null> | null = null;

// Official Google MediaPipe Tasks Vision WASM + Selfie Segmenter & DeepLabV3 AI models
const MEDIAPIPE_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm';
const MEDIAPIPE_SELFIE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite';
const MEDIAPIPE_OBJECT_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/deeplab_v3/float32/latest/deeplab_v3.tflite';

/**
 * Lazily initializes and caches Google's MediaPipe ImageSegmenter (selfie_segmenter.tflite).
 */
export async function initMediaPipeSelfieSegmenter(): Promise<ImageSegmenter> {
  if (cachedSegmenter) return cachedSegmenter;
  if (segmenterInitPromise) return segmenterInitPromise;

  segmenterInitPromise = (async () => {
    try {
      const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
      const segmenter = await ImageSegmenter.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: MEDIAPIPE_SELFIE_MODEL_URL,
          delegate: 'CPU',
        },
        runningMode: 'IMAGE',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      });
      cachedSegmenter = segmenter;
      return segmenter;
    } catch (err) {
      segmenterInitPromise = null;
      throw err;
    }
  })();

  return segmenterInitPromise;
}

async function initMediaPipeObjectSegmenter(): Promise<ImageSegmenter | null> {
  if (cachedObjectSegmenter) return cachedObjectSegmenter;
  if (objectSegmenterInitPromise) return objectSegmenterInitPromise;

  objectSegmenterInitPromise = (async () => {
    try {
      const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
      const segmenter = await ImageSegmenter.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: MEDIAPIPE_OBJECT_MODEL_URL,
          delegate: 'CPU',
        },
        runningMode: 'IMAGE',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      });
      cachedObjectSegmenter = segmenter;
      return segmenter;
    } catch {
      objectSegmenterInitPromise = null;
      return null;
    }
  })();

  return objectSegmenterInitPromise;
}

/**
 * Fills any enclosed interior gaps inside the AI person mask by flood-filling transparent
 * background strictly from the outer border. Guarantees the face, eyes, glasses, and clothes
 * stay 100% solid with zero white blotches or holes.
 */
function fillInteriorPersonHoles(alphaBytes: Uint8Array, w: number, h: number): Uint8Array {
  const exteriorBg = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const isBackground = (pos: number) => alphaBytes[pos] < 115;

  const pushIfBg = (x: number, y: number) => {
    const pos = y * w + x;
    if (exteriorBg[pos] || !isBackground(pos)) return;
    exteriorBg[pos] = 1;
    queue[tail++] = pos;
  };

  for (let x = 0; x < w; x++) {
    pushIfBg(x, 0);
    pushIfBg(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    pushIfBg(0, y);
    pushIfBg(w - 1, y);
  }

  while (head < tail) {
    const pos = queue[head++];
    const x = pos % w;
    const y = (pos - x) / w;
    if (x > 0) pushIfBg(x - 1, y);
    if (x < w - 1) pushIfBg(x + 1, y);
    if (y > 0) pushIfBg(x, y - 1);
    if (y < h - 1) pushIfBg(x, y + 1);
  }

  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    out[i] = exteriorBg[i] ? alphaBytes[i] : 255;
  }
  return out;
}

/**
 * Applies smooth smart feathering (default 2px Gaussian blur + Hermite S-curve edge contrast)
 * around the isolated person's boundary so hair, shoulders, and face edges look clean and natural.
 */
export function applySmoothFeather(
  rawMaskCanvas: HTMLCanvasElement,
  featherPx = 2.0
): HTMLCanvasElement {
  const w = rawMaskCanvas.width;
  const h = rawMaskCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) return rawMaskCanvas;

  const blurAmount = Math.max(0, Math.min(8, featherPx));
  if (blurAmount > 0.1) {
    ctx.filter = `blur(${blurAmount.toFixed(1)}px)`;
  }
  ctx.drawImage(rawMaskCanvas, 0, 0);
  ctx.filter = 'none';

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    let refined: number;
    if (a <= 0.2) {
      refined = 0;
    } else if (a >= 0.78) {
      refined = 255;
    } else {
      const t = (a - 0.2) / 0.58;
      const smooth = t * t * (3 - 2 * t);
      refined = Math.round(smooth * 255);
    }
    d[i] = 255;
    d[i + 1] = 255;
    d[i + 2] = 255;
    d[i + 3] = refined;
  }
  ctx.putImageData(imgData, 0, 0);
  return out;
}

/**
 * Determines which confidence mask channel corresponds to the human foreground
 * in MediaPipe's selfie_segmenter model (supports both 1-channel and 2-channel outputs).
 */
function extractPersonConfidenceArray(
  segmenter: ImageSegmenter,
  confidenceMasks: Array<{ width: number; height: number; getAsFloat32Array: () => Float32Array }>
): { floats: Float32Array; width: number; height: number; invert: boolean } {
  const labels = typeof segmenter.getLabels === 'function' ? segmenter.getLabels() : [];
  const lowerLabels = labels.map((l) => l.toLowerCase());

  if (confidenceMasks.length >= 2) {
    // Prefer explicit selfie/person/foreground index, else index 1 (since index 0 is background)
    const personIdx = lowerLabels.findIndex(
      (l) => l.includes('selfie') || l.includes('person') || l.includes('foreground')
    );
    const chosen = confidenceMasks[personIdx >= 0 ? personIdx : 1];
    return {
      floats: chosen.getAsFloat32Array(),
      width: chosen.width,
      height: chosen.height,
      invert: false,
    };
  }

  // Single-channel confidence mask: check label polarity first, then verify border vs center
  const mask = confidenceMasks[0];
  const floats = mask.getAsFloat32Array();
  const w = mask.width;
  const h = mask.height;

  if (lowerLabels[0]?.includes('background')) {
    return { floats, width: w, height: h, invert: true };
  }
  if (
    lowerLabels[0]?.includes('selfie') ||
    lowerLabels[0]?.includes('person') ||
    lowerLabels[0]?.includes('foreground')
  ) {
    return { floats, width: w, height: h, invert: false };
  }

  // Fallback polarity verification using corners vs center region
  let borderSum = 0;
  let borderCount = 0;
  for (let x = 0; x < w; x += 4) {
    borderSum += floats[x] + floats[(h - 1) * w + x];
    borderCount += 2;
  }
  let centerSum = 0;
  let centerCount = 0;
  const cx0 = Math.floor(w * 0.3);
  const cx1 = Math.floor(w * 0.7);
  const cy0 = Math.floor(h * 0.3);
  const cy1 = Math.floor(h * 0.7);
  for (let y = cy0; y < cy1; y += 4) {
    for (let x = cx0; x < cx1; x += 4) {
      centerSum += floats[y * w + x];
      centerCount++;
    }
  }

  const avgBorder = borderSum / Math.max(1, borderCount);
  const avgCenter = centerSum / Math.max(1, centerCount);
  return {
    floats,
    width: w,
    height: h,
    invert: avgBorder > avgCenter,
  };
}

/**
 * Pure MediaPipe AI Person Isolation (selfie_segmenter.tflite) for both still images and video frames.
 * Zero color-keying or naive white-color deletion: isolates head, face, hair, and clothing cleanly,
 * fills interior gaps, and applies smooth feathering (default 2px).
 */
export async function removeBackgroundAI(
  sourceCanvas: HTMLCanvasElement,
  featherPx = 2.0
): Promise<SegmentationResult> {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;

  const segmenter = await initMediaPipeSelfieSegmenter();
  const result = segmenter.segment(sourceCanvas);

  try {
    const confidenceMasks = result.confidenceMasks;
    if (!confidenceMasks || confidenceMasks.length === 0) {
      throw new Error('لم يُرجع نموذج MediaPipe قناع عزل صالح');
    }

    const { floats, width: maskW, height: maskH, invert } =
      extractPersonConfidenceArray(segmenter, confidenceMasks);

    let fgCount = 0;
    const rawAlpha = new Uint8Array(maskW * maskH);

    for (let i = 0; i < floats.length; i++) {
      const prob = invert ? 1 - floats[i] : floats[i];
      if (prob >= 0.42) fgCount++;
      // Gentle boost in high-confidence person zones to keep face/hair solid
      let alpha: number;
      if (prob <= 0.22) {
        alpha = 0;
      } else if (prob >= 0.68) {
        alpha = 255;
      } else {
        const t = (prob - 0.22) / 0.46;
        alpha = Math.round(t * 255);
      }
      rawAlpha[i] = alpha;
    }

    let coverageRatio = fgCount / Math.max(1, floats.length);
    let finalMaskW = maskW;
    let finalMaskH = maskH;
    let finalAlpha = rawAlpha;

    // If Selfie Segmenter detects < 4% human pixels (e.g., a pet or object), run MediaPipe DeepLabV3 AI
    if (coverageRatio < 0.04) {
      const objSegmenter = await initMediaPipeObjectSegmenter();
      if (objSegmenter) {
        const objRes = objSegmenter.segment(sourceCanvas);
        try {
          const objMasks = objRes.confidenceMasks;
          if (objMasks && objMasks.length > 0) {
            // Class 0 in DeepLabV3 is background probability
            const bgMask = objMasks[0];
            const bgFloats = bgMask.getAsFloat32Array();
            const objAlpha = new Uint8Array(bgMask.width * bgMask.height);
            let objFg = 0;
            for (let i = 0; i < bgFloats.length; i++) {
              const prob = 1 - bgFloats[i];
              if (prob >= 0.42) objFg++;
              objAlpha[i] =
                prob <= 0.22
                  ? 0
                  : prob >= 0.68
                  ? 255
                  : Math.round(((prob - 0.22) / 0.46) * 255);
            }
            const objCov = objFg / Math.max(1, bgFloats.length);
            if (objCov > coverageRatio) {
              coverageRatio = objCov;
              finalMaskW = bgMask.width;
              finalMaskH = bgMask.height;
              finalAlpha = objAlpha;
            }
          }
        } finally {
          objRes.close();
        }
      }
    }

    const solidAlpha = fillInteriorPersonHoles(finalAlpha, finalMaskW, finalMaskH);

    const smallCanvas = document.createElement('canvas');
    smallCanvas.width = finalMaskW;
    smallCanvas.height = finalMaskH;
    const sCtx = smallCanvas.getContext('2d', { willReadFrequently: true });
    if (!sCtx) {
      throw new Error('تعذر إنشاء سياق قناع العزل');
    }

    const imgData = sCtx.createImageData(finalMaskW, finalMaskH);
    const d = imgData.data;
    for (let i = 0; i < solidAlpha.length; i++) {
      const p = i * 4;
      d[p] = 255;
      d[p + 1] = 255;
      d[p + 2] = 255;
      d[p + 3] = solidAlpha[i];
    }
    sCtx.putImageData(imgData, 0, 0);

    // Upscale smoothly to 512x512 and preserve original transparent padding if present
    const scaledMask = document.createElement('canvas');
    scaledMask.width = w;
    scaledMask.height = h;
    const scCtx = scaledMask.getContext('2d', { willReadFrequently: true });
    if (!scCtx) {
      throw new Error('تعذر تحجيم قناع العزل');
    }

    scCtx.imageSmoothingEnabled = true;
    scCtx.imageSmoothingQuality = 'high';
    scCtx.drawImage(smallCanvas, 0, 0, w, h);

    // Intersect with source alpha so canvas padding around non-square images stays transparent
    scCtx.globalCompositeOperation = 'destination-in';
    scCtx.drawImage(sourceCanvas, 0, 0, w, h);
    scCtx.globalCompositeOperation = 'source-over';

    return {
      maskCanvas: applySmoothFeather(scaledMask, featherPx),
      engine: 'mediapipe-selfie-segmenter',
      coverageRatio,
    };
  } finally {
    result.close();
  }
}
