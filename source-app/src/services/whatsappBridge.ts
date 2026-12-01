import JSZip from 'jszip';
import { AppSettings, StickerItem, StickerPack } from '../types/sticker';
import {
  buildNativeStickerPackPayload,
  buildWhatsAppContentsJson,
  extractNativeErrorMessage,
  MISSING_STICKER_PACK_PLUGIN_ERROR,
  sanitizeExportFilename,
  sanitizePackIdentifier,
  stripDataUrlPrefix,
  validateNativeAddToWhatsAppResponse,
} from '../utils/stickerRules';
import { generateTrayIcon96 } from './stickerProcessor';

export interface ExportOutcome {
  method: 'whatsapp-native-intent' | 'capacitor-wastickers-share' | 'web-share' | 'direct-download';
  message: string;
  filename: string;
}

function blobToCleanBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = String(reader.result ?? '');
      resolve(stripDataUrlPrefix(dataUrl));
    };
    reader.onerror = () => reject(reader.error ?? new Error('فشل قراءة الملف'));
    reader.readAsDataURL(blob);
  });
}

function triggerDirectDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Checks strictly whether the app is running inside a native Capacitor Android/iOS shell.
 */
export function isCapacitorNativePlatform(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      window.Capacitor &&
      typeof window.Capacitor.isNativePlatform === 'function' &&
      window.Capacitor.isNativePlatform()
  );
}

/**
 * Prepares the strict official WhatsApp Sticker Pack payload:
 * - contents.json (WhatsApp StickerContentProvider schema)
 * - tray.png (96x96 transparent PNG <= 50KB)
 * - 01.webp .. N.webp (512x512 transparent WebP, static <= 100KB / animated <= 500KB)
 */
export async function prepareWhatsAppPackBundle(
  pack: StickerPack,
  stickers: StickerItem[]
): Promise<{
  identifier: string;
  contentsJsonString: string;
  trayBlob: Blob;
  numberedStickers: Array<{ filename: string; blob: Blob; isAnimated: boolean }>;
}> {
  if (stickers.length === 0) {
    throw new Error('الحزمة فارغة — أضف ملصقاً واحداً على الأقل قبل الإضافة إلى واتساب');
  }

  const limited = stickers.slice(0, 30);
  const trayBlob = pack.trayIconBlob ?? (await generateTrayIcon96(limited[0].blob));
  const numberedStickers = limited.map((s, idx) => ({
    filename: `${String(idx + 1).padStart(2, '0')}.webp`,
    blob: s.blob,
    isAnimated: s.isAnimated,
  }));

  const identifier = sanitizePackIdentifier(pack.id);
  const manifest = buildWhatsAppContentsJson({
    packId: identifier,
    name: pack.name,
    author: pack.author,
    stickers: numberedStickers.map((s) => ({
      filename: s.filename,
      isAnimated: s.isAnimated,
    })),
    imageDataVersion: String(Math.max(1, Math.floor(Date.now() / 1000) % 100000)),
  });

  return {
    identifier,
    contentsJsonString: JSON.stringify(manifest, null, 2),
    trayBlob,
    numberedStickers,
  };
}

/**
 * Builds an official `.wastickers` ZIP archive containing `contents.json`, `title.txt`,
 * `author.txt`, `tray.png` (96x96 < 50KB), and numbered 512x512 `.webp` stickers.
 * Used ONLY when opened in a regular web browser outside the installed Android APK.
 */
export async function buildWaStickersPackArchive(
  pack: StickerPack,
  stickers: StickerItem[]
): Promise<{ blob: Blob; filename: string; contentsJsonString: string }> {
  const bundle = await prepareWhatsAppPackBundle(pack, stickers);

  const zip = new JSZip();
  zip.file('contents.json', bundle.contentsJsonString);
  zip.file('title.txt', pack.name.trim() || 'حزمة ملصقات');
  zip.file('author.txt', pack.author.trim() || 'Sticker Studio Pro');
  zip.file('tray.png', bundle.trayBlob);

  for (const st of bundle.numberedStickers) {
    zip.file(st.filename, st.blob);
  }

  const archiveBlob = await zip.generateAsync({
    type: 'blob',
    mimeType: 'application/octet-stream',
    compression: 'STORE',
  });

  const safeName = sanitizeExportFilename(pack.name, 'whatsapp-pack');
  return {
    blob: archiveBlob,
    filename: `${safeName}.wastickers`,
    contentsJsonString: bundle.contentsJsonString,
  };
}

/**
 * Strict entry point for "إضافة الحزمة إلى واتساب مباشرة":
 *
 * 1) Checks FIRST whether `window.Capacitor?.Plugins?.StickerPack` actually exists.
 *    If missing (`undefined`), immediately throws the clear Arabic APK integration error
 *    instead of showing any default success message or silently downloading `.wastickers`.
 * 2) When present, converts tray.png (96x96) and all 512x512 WebP stickers to clean Base64
 *    and invokes `window.Capacitor.Plugins.StickerPack.addToWhatsApp(payload)` inside `try / catch`:
 *    - Only returns the green success outcome AFTER Android resolves cleanly.
 *    - On any Android rejection/error, surfaces the exact `err.message` in red.
 */
export async function exportPackToWhatsApp(
  pack: StickerPack,
  stickers: StickerItem[],
  _settings?: Pick<AppSettings, 'whatsappTarget' | 'stickerProviderAuthority'>
): Promise<ExportOutcome> {
  if (stickers.length === 0) {
    throw new Error('الحزمة فارغة — أضف ملصقاً واحداً على الأقل قبل الإضافة إلى واتساب');
  }

  // 1. Strict check: verify native StickerPack plugin is actually compiled into the APK
  const stickerPackPlugin =
    typeof window !== 'undefined' ? window.Capacitor?.Plugins?.StickerPack : undefined;
  if (!stickerPackPlugin || typeof stickerPackPlugin.addToWhatsApp !== 'function') {
    throw new Error(MISSING_STICKER_PACK_PLUGIN_ERROR);
  }

  // 2. Prepare clean Base64 payload and invoke addToWhatsApp strictly inside try / catch
  const limited = stickers.slice(0, 30);
  const trayBlob = pack.trayIconBlob ?? (await generateTrayIcon96(limited[0].blob));
  const trayBase64 = await blobToCleanBase64(trayBlob);
  const stickersBase64 = await Promise.all(limited.map((s) => blobToCleanBase64(s.blob)));

  const payload = buildNativeStickerPackPayload({
    identifier: pack.id,
    name: pack.name,
    publisher: pack.author || 'Sticker Studio Pro',
    trayImageBase64: trayBase64,
    stickersBase64,
  });

  try {
    const nativeResponse = await stickerPackPlugin.addToWhatsApp(payload);
    validateNativeAddToWhatsAppResponse(nativeResponse);
    return {
      method: 'whatsapp-native-intent',
      filename: payload.identifier,
      message: `تم فتح نافذة إضافة الملصقات في واتساب لحزمة "${pack.name}"`,
    };
  } catch (err) {
    throw new Error(extractNativeErrorMessage(err));
  }
}

/**
 * Fallback Capacitor Filesystem + Share for single `.webp` sticker sharing.
 */
async function shareSingleViaCapacitor(params: {
  blob: Blob;
  filename: string;
  title: string;
  text: string;
  dialogTitle: string;
}): Promise<ExportOutcome | null> {
  const filesystem = window.Capacitor?.Plugins?.Filesystem;
  const sharePlugin = window.Capacitor?.Plugins?.Share;

  if (!filesystem || !sharePlugin) {
    return null;
  }

  const base64Data = await blobToCleanBase64(params.blob);
  const targetPath = `StickerStudioPro/${params.filename}`;

  const writeRes = await filesystem.writeFile({
    path: targetPath,
    data: base64Data,
    directory: 'DOCUMENTS',
    recursive: true,
  });

  await sharePlugin.share({
    title: params.title,
    text: params.text,
    url: writeRes.uri,
    files: [writeRes.uri],
    dialogTitle: params.dialogTitle,
  });

  return {
    method: 'capacitor-wastickers-share',
    filename: params.filename,
    message: `تم فتح نافذة مشاركة الملصق "${params.filename}"`,
  };
}

/**
 * Shares or downloads a single 512x512 WebP sticker.
 */
export async function shareSingleSticker(sticker: StickerItem): Promise<ExportOutcome> {
  const safeName = sanitizeExportFilename(sticker.name, 'sticker');
  const filename = `${safeName}.webp`;

  try {
    const capRes = await shareSingleViaCapacitor({
      blob: sticker.blob,
      filename,
      title: sticker.name,
      text: 'ملصق واتساب من Sticker Studio Pro',
      dialogTitle: 'مشاركة الملصق',
    });
    if (capRes) return capRes;
  } catch {
    // Fall through
  }

  try {
    const file = new File([sticker.blob], filename, { type: 'image/webp' });
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [file] })
    ) {
      await navigator.share({
        title: sticker.name,
        files: [file],
      });
      return {
        method: 'web-share',
        filename,
        message: 'تمت مشاركة الملصق بنجاح',
      };
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return {
        method: 'web-share',
        filename,
        message: 'تم إلغاء المشاركة',
      };
    }
  }

  triggerDirectDownload(sticker.blob, filename);
  return {
    method: 'direct-download',
    filename,
    message: `تم تنزيل الملصق "${filename}" (512×512 WebP)`,
  };
}

export function downloadSingleStickerFile(sticker: StickerItem): void {
  const safeName = sanitizeExportFilename(sticker.name, 'sticker');
  triggerDirectDownload(sticker.blob, `${safeName}.webp`);
}

export function isNativeWhatsAppStickerApiAvailable(): boolean {
  return Boolean(
    isCapacitorNativePlatform() &&
      typeof window.Capacitor?.Plugins?.StickerPack?.addToWhatsApp === 'function'
  );
}

export function isCapacitorNativeAvailable(): boolean {
  return isCapacitorNativePlatform();
}
