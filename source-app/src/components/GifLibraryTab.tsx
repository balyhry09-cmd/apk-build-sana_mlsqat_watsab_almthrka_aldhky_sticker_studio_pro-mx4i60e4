import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  ExternalLink,
  FolderPlus,
  Loader2,
  Scissors,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import {
  fetchMediaForStudioEditor,
  GIPHY_ARABIC_EXPLORE_LINKS,
  GIPHY_OFFICIAL_LINKS,
  ImportedGifResult,
  importUrlToWhatsAppWebP,
  readClipboardTextSafely,
  tryOpenWithCapacitorBrowser,
} from '../services/gifService';
import { StickerPack, StudioImportedMedia } from '../types/sticker';
import { parseGiphyOrMediaUrl } from '../utils/giphyUrlParser';
import { formatFileSizeKB } from '../utils/stickerRules';

interface GifLibraryTabProps {
  packs: StickerPack[];
  activePackId: string;
  onChangeActivePack: (packId: string) => void;
  caughtClipboardUrl: { url: string; ts: number } | null;
  onClearCaughtUrl: () => void;
  onMarkUrlHandled: (url: string) => void;
  onAddSticker: (params: {
    blob: Blob;
    name: string;
    isAnimated: boolean;
    packId: string;
  }) => Promise<boolean | void>;
  onOpenInStudio: (media: StudioImportedMedia) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

interface PreviewStickerState {
  result: ImportedGifResult;
  previewUrl: string;
  sourceLabel: 'auto-catch' | 'quick-paste';
  savedToPack: boolean;
}

export const GifLibraryTab: React.FC<GifLibraryTabProps> = ({
  packs,
  activePackId,
  onChangeActivePack,
  caughtClipboardUrl,
  onClearCaughtUrl,
  onMarkUrlHandled,
  onAddSticker,
  onOpenInStudio,
  onNotify,
}) => {
  const [urlInput, setUrlInput] = useState('');
  const [busyMode, setBusyMode] = useState<'none' | 'import' | 'studio' | 'auto-catch'>('none');
  const [progress, setProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewState, setPreviewState] = useState<PreviewStickerState | null>(null);
  const [savingPreview, setSavingPreview] = useState(false);

  const previewUrlRef = useRef<string | null>(null);
  const lastProcessedCaughtTsRef = useRef<number>(0);

  const replacePreview = useCallback((next: PreviewStickerState | null) => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    if (next) {
      previewUrlRef.current = next.previewUrl;
    }
    setPreviewState(next);
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  // Auto-Catch handler: whenever App.tsx detects a copied GIPHY/GIF/WebP link on resume,
  // automatically fetch & convert it into a live 512x512 WebP preview card ready for 1-tap save or Studio editing.
  useEffect(() => {
    if (!caughtClipboardUrl || caughtClipboardUrl.ts === lastProcessedCaughtTsRef.current) {
      return;
    }
    lastProcessedCaughtTsRef.current = caughtClipboardUrl.ts;

    let cancelled = false;
    const runAutoCatch = async () => {
      setErrorMsg(null);
      setUrlInput(caughtClipboardUrl.url);
      setBusyMode('auto-catch');
      setProgress(12);
      try {
        const result = await importUrlToWhatsAppWebP(caughtClipboardUrl.url, (p) => {
          if (!cancelled) setProgress(p);
        });
        if (cancelled) return;
        const previewUrl = URL.createObjectURL(result.blob);
        replacePreview({
          result,
          previewUrl,
          sourceLabel: 'auto-catch',
          savedToPack: false,
        });
        onNotify('تم التقاط رابط GIPHY تلقائياً — جاهز للإضافة أو التعديل في الاستوديو', 'success');
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : 'تعذر سحب الصورة تلقائياً — يمكنك الضغط على "لصق واستيراد فوري" لإعادة المحاولة'
          );
        }
      } finally {
        if (!cancelled) {
          setBusyMode('none');
          setProgress(0);
          onClearCaughtUrl();
        }
      }
    };

    runAutoCatch();
    return () => {
      cancelled = true;
    };
  }, [caughtClipboardUrl, onClearCaughtUrl, onNotify, replacePreview]);

  const handleOpenGiphyLink = async (
    e: React.MouseEvent<HTMLAnchorElement>,
    targetUrl: string
  ) => {
    // On Android Capacitor APK, intercept and launch inside native In-App Browser (Custom Tabs).
    // On standard web browsers, allow native <a target="_blank" rel="noopener noreferrer"> without calling window.open.
    if (window.Capacitor?.Plugins?.Browser?.open) {
      e.preventDefault();
      try {
        await tryOpenWithCapacitorBrowser(targetUrl);
      } catch {
        onNotify('تعذر فتح المتصفح المدمج', 'error');
      }
    }
  };

  /**
   * Resolves URL from the input box or automatically reads from device clipboard if input is empty.
   */
  const resolveTargetUrl = async (): Promise<string | null> => {
    const typed = urlInput.trim();
    if (typed) return typed;

    const clip = await readClipboardTextSafely();
    if (clip) {
      setUrlInput(clip);
      return clip;
    }

    setErrorMsg(
      'الحافظة فارغة أو لم يُسمح بقراءتها — الصق رابط GIPHY أو رابط .gif / .webp داخل الخانة أولاً'
    );
    return null;
  };

  /**
   * Quick Paste & Import: reads clipboard (if needed), converts to 512x512 WebP,
   * and immediately saves the sticker into the active WhatsApp pack.
   */
  const handleQuickPasteAndImport = async () => {
    if (busyMode !== 'none') return;
    setErrorMsg(null);

    const targetText = await resolveTargetUrl();
    if (!targetText) return;

    const parsed = parseGiphyOrMediaUrl(targetText);
    if (!parsed) {
      setErrorMsg(
        'الرابط غير مدعوم — يرجى نسخ رابط مباشر من موقع giphy.com أو رابط صورة بصيغة .gif أو .webp'
      );
      return;
    }

    onMarkUrlHandled(parsed.originalUrl);
    setBusyMode('import');
    setProgress(8);

    try {
      const result = await importUrlToWhatsAppWebP(parsed.originalUrl, (p) => setProgress(p));
      const saved = await onAddSticker({
        blob: result.blob,
        name: result.name,
        isAnimated: result.isAnimated,
        packId: activePackId,
      });

      const previewUrl = URL.createObjectURL(result.blob);
      replacePreview({
        result,
        previewUrl,
        sourceLabel: 'quick-paste',
        savedToPack: saved !== false,
      });

      if (saved !== false) {
        const sizeText = formatFileSizeKB(result.blob.size);
        onNotify(
          `تم تحويل وإضافة "${result.name}" إلى حزمتك فوراً (${sizeText} · WebP 512×512)`,
          'success'
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'تعذر تحميل الرابط وتحويله إلى ملصق — تأكد من صحة الرابط وحاول مجدداً'
      );
    } finally {
      setBusyMode('none');
      setProgress(0);
    }
  };

  /**
   * Imports the pasted/clipboard link and opens it directly inside the StudioTab canvas for custom cutting/text.
   */
  const handleFetchToStudio = async () => {
    if (busyMode !== 'none') return;
    setErrorMsg(null);

    const targetText = await resolveTargetUrl();
    if (!targetText) return;

    const parsed = parseGiphyOrMediaUrl(targetText);
    if (!parsed) {
      setErrorMsg(
        'الرابط غير مدعوم — يرجى نسخ رابط مباشر من موقع giphy.com أو رابط صورة بصيغة .gif أو .webp'
      );
      return;
    }

    onMarkUrlHandled(parsed.originalUrl);
    setBusyMode('studio');
    setProgress(12);

    try {
      const result = await fetchMediaForStudioEditor(parsed.originalUrl, (p) => setProgress(p));
      onOpenInStudio({
        id: `giphy-studio-${Date.now()}`,
        blob: result.blob,
        name: result.name,
        isAnimated: result.isAnimated,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'تعذر تحميل الصورة لفتحها في الاستوديو'
      );
    } finally {
      setBusyMode('none');
      setProgress(0);
    }
  };

  const handleSavePreviewToPack = async () => {
    if (!previewState || savingPreview || previewState.savedToPack) return;
    setSavingPreview(true);
    try {
      const saved = await onAddSticker({
        blob: previewState.result.blob,
        name: previewState.result.name,
        isAnimated: previewState.result.isAnimated,
        packId: activePackId,
      });
      if (saved !== false) {
        setPreviewState((prev) => (prev ? { ...prev, savedToPack: true } : null));
        onNotify(
          `تمت إضافة "${previewState.result.name}" إلى الحزمة (${formatFileSizeKB(
            previewState.result.blob.size
          )})`,
          'success'
        );
      }
    } catch {
      onNotify('تعذر حفظ الملصق في الحزمة', 'error');
    } finally {
      setSavingPreview(false);
    }
  };

  const handleSendPreviewToStudio = () => {
    if (!previewState) return;
    onOpenInStudio({
      id: `giphy-caught-${Date.now()}`,
      blob: previewState.result.blob,
      name: previewState.result.name,
      isAnimated: previewState.result.isAnimated,
    });
  };

  const isBusy = busyMode !== 'none';

  return (
    <section className="max-w-5xl mx-auto px-4 md:px-6 pt-4 pb-24 md:pb-12 space-y-5">
      {/* Header & Target Pack Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl md:text-2xl font-extrabold text-slate-900 dark:text-white">
            استيراد مباشر من GIPHY
          </h1>
          <p className="text-xs md:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            تصفح موقع GIPHY الأصلي وانسخ أي رابط ليتم تحويله تلقائياً إلى ملصق واتساب 512×512
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label
            htmlFor="gif-target-pack"
            className="text-xs font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap"
          >
            الحزمة المستهدفة:
          </label>
          <select
            id="gif-target-pack"
            value={activePackId}
            onChange={(e) => onChangeActivePack(e.target.value)}
            className="min-h-[44px] px-3 rounded-xl bg-white dark:bg-[#131A22] border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-900 dark:text-white cursor-pointer"
          >
            {packs.map((pack) => (
              <option key={pack.id} value={pack.id}>
                {pack.name} ({pack.packType === 'animated' ? 'متحركة' : 'ثابتة'})
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Live Preview Banner (Auto-Catch on Resume OR Freshly Converted Quick Paste) */}
      {previewState && (
        <div
          data-testid="giphy-caught-preview"
          className="rounded-3xl bg-emerald-500/10 border border-emerald-500/35 p-4 md:p-5 flex flex-col sm:flex-row items-center gap-4"
        >
          <div className="w-28 h-28 shrink-0 rounded-2xl overflow-hidden sticker-checkerboard border border-emerald-500/30 flex items-center justify-center p-1.5">
            <img
              src={previewState.previewUrl}
              alt={previewState.result.name}
              className="w-full h-full object-contain"
            />
          </div>

          <div className="flex-1 min-w-0 text-center sm:text-right space-y-2">
            <div className="flex items-center justify-center sm:justify-between gap-2">
              <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 text-sm font-extrabold">
                {previewState.savedToPack ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <Sparkles className="w-4 h-4 shrink-0" />
                )}
                <span>
                  {previewState.savedToPack
                    ? 'تم حفظ الملصق في حزمتك بنجاح!'
                    : 'تم التقاط رابط GIPHY تلقائياً!'}
                </span>
              </div>
              <button
                type="button"
                aria-label="إغلاق المعاينة"
                onClick={(e) => {
                  e.preventDefault();
                  replacePreview(null);
                }}
                className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-emerald-500/15 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-700 dark:text-slate-200 font-semibold truncate">
              {previewState.result.name} ·{' '}
              <span className="tabular-nums">
                {formatFileSizeKB(previewState.result.blob.size)} · 512×512 WebP{' '}
                {previewState.result.isAnimated ? '(متحرك)' : '(ثابت)'}
              </span>
            </p>

            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1">
              {!previewState.savedToPack && (
                <button
                  type="button"
                  disabled={savingPreview}
                  onClick={(e) => {
                    e.preventDefault();
                    handleSavePreviewToPack();
                  }}
                  className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  {savingPreview ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <FolderPlus className="w-4 h-4" />
                  )}
                  <span>إضافة للحزمة فوراً</span>
                </button>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  handleSendPreviewToStudio();
                }}
                className="min-h-[44px] px-4 rounded-xl bg-white dark:bg-[#131A22] border border-slate-200 dark:border-slate-700 hover:border-emerald-500 text-slate-800 dark:text-slate-100 text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Scissors className="w-4 h-4 text-emerald-500" />
                <span>فتح في استوديو القص</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Two-Card Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-stretch">
        {/* Card 1: Launch Official GIPHY Browser + 2-Step Visual Guide */}
        <div className="rounded-3xl bg-white dark:bg-[#131A22] border border-slate-200 dark:border-slate-800 p-5 md:p-6 flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <h2 className="font-display text-lg font-extrabold text-slate-900 dark:text-white">
                تصفح موقع GIPHY الأصلي
              </h2>
              <p className="text-xs md:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                افتح الموقع الرسمي مباشرة للوصول إلى ملايين الصور المتحركة والملصقات الشفافة، وعند عودتك للتطبيق سيتم التقاط الرابط المنسوخ تلقائياً.
              </p>
            </div>

            {/* Primary CTA Button */}
            <a
              href="https://giphy.com"
              target="_blank"
              rel="noopener noreferrer"
              data-testid="open-giphy-btn"
              onClick={(e) => handleOpenGiphyLink(e, 'https://giphy.com')}
              className="w-full min-h-[54px] px-5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-display text-base font-extrabold flex items-center justify-center gap-2.5 shadow-lg shadow-emerald-600/20 transition-colors"
            >
              <ExternalLink className="w-5 h-5" />
              <span>تصفح موقع GIPHY الآن</span>
            </a>

            {/* Quick Section Shortcuts */}
            <div className="grid grid-cols-3 gap-2">
              {GIPHY_OFFICIAL_LINKS.filter((l) => l.id !== 'home').map((link) => (
                <a
                  key={link.id}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => handleOpenGiphyLink(e, link.url)}
                  className="min-h-[42px] px-2.5 rounded-xl bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 hover:border-emerald-500/60 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors text-center"
                >
                  <span className="truncate">{link.label}</span>
                  <ExternalLink className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                </a>
              ))}
            </div>

            {/* Arabic Groups & Stickers (GIPHY Explore) */}
            <div
              data-testid="arabic-giphy-section"
              className="pt-3 border-t border-slate-200/80 dark:border-slate-800/80 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-xs sm:text-sm font-extrabold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 shrink-0" />
                  <span>قروبات وملصقات عربية</span>
                </h3>
                <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  أقسام GIPHY العربية
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {GIPHY_ARABIC_EXPLORE_LINKS.map((item) => (
                  <a
                    key={item.id}
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid={`arabic-giphy-${item.id}`}
                    onClick={(e) => handleOpenGiphyLink(e, item.url)}
                    className="min-h-[46px] px-3 py-2 rounded-xl bg-emerald-500/5 dark:bg-emerald-500/10 border border-emerald-500/25 hover:border-emerald-500 hover:bg-emerald-500/15 text-slate-800 dark:text-slate-100 text-xs font-bold flex items-center justify-between gap-2 transition-colors"
                  >
                    <span className="leading-snug">{item.label}</span>
                    <ExternalLink className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  </a>
                ))}
              </div>
            </div>
          </div>

          {/* 2-Step Clear Visual Instructions */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
            <p className="text-xs font-extrabold text-slate-500 dark:text-slate-400">
              كيف تستورد أي ملصق في خطوتين؟
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F14] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1.5">
                <span className="inline-block font-display text-sm font-black text-emerald-600 dark:text-emerald-400 tabular-nums">
                  الخطوة 1
                </span>
                <p className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed font-medium">
                  اختر أي صورة متحركة أو ملصق يعجبك في GIPHY واضغط{' '}
                  <strong className="text-slate-900 dark:text-white">Copy Link (نسخ الرابط)</strong>{' '}
                  أو <strong className="text-slate-900 dark:text-white">مشاركة</strong>.
                </p>
              </div>

              <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F14] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1.5">
                <span className="inline-block font-display text-sm font-black text-emerald-600 dark:text-emerald-400 tabular-nums">
                  الخطوة 2
                </span>
                <p className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed font-medium">
                  ارجع للتطبيق ليتم سحبه تلقائياً وتحويله إلى ملصق واتساب{' '}
                  <strong className="text-slate-900 dark:text-white tabular-nums">512×512</strong>{' '}
                  بضغطة واحدة!
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Card 2: Quick Paste & Instant Import */}
        <div className="rounded-3xl bg-white dark:bg-[#131A22] border border-slate-200 dark:border-slate-800 p-5 md:p-6 flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <h2 className="font-display text-lg font-extrabold text-slate-900 dark:text-white">
                لصق سريع واستيراد فوري
              </h2>
              <p className="text-xs md:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                لديك رابط منسوخ من GIPHY أو رابط مباشر لصورة{' '}
                <span dir="ltr" className="font-semibold text-emerald-600 dark:text-emerald-400">
                  .gif / .webp
                </span>
                ؟ الصقه هنا أو اضغط مباشرة لقراءته من الحافظة وتحويله فوراً.
              </p>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="quick-paste-url"
                className="block text-xs font-bold text-slate-700 dark:text-slate-300"
              >
                رابط الصورة المتحركة أو صفحة GIPHY
              </label>
              <div className="relative">
                <input
                  id="quick-paste-url"
                  data-testid="quick-paste-input"
                  type="url"
                  dir="ltr"
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder="https://giphy.com/gifs/... أو رابط .gif / .webp"
                  className="w-full min-h-[48px] px-3.5 pl-10 rounded-xl bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-700 text-xs sm:text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                />
                {urlInput && (
                  <button
                    type="button"
                    aria-label="مسح الرابط"
                    onClick={(e) => {
                      e.preventDefault();
                      setUrlInput('');
                      setErrorMsg(null);
                    }}
                    className="absolute left-2 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Inline Validation / Fetch Error */}
            {errorMsg && (
              <div
                role="alert"
                data-testid="quick-paste-error"
                className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 flex items-start gap-2.5 text-xs text-rose-700 dark:text-rose-200 leading-relaxed"
              >
                <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Progress indicator */}
            {isBusy && (
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                <div className="flex items-center justify-between text-xs font-bold text-emerald-600 dark:text-emerald-400">
                  <span className="flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {busyMode === 'auto-catch'
                      ? 'جاري التقاط الرابط تلقائياً وتحويله...'
                      : busyMode === 'studio'
                      ? 'جاري تحميل الملصق إلى الاستوديو...'
                      : 'جاري التحويل إلى WebP 512×512 وإضافته للحزمة...'}
                  </span>
                  <span className="tabular-nums">{progress}%</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-200"
                    style={{ width: `${Math.max(8, progress)}%` }}
                  />
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                data-testid="quick-paste-import-btn"
                disabled={isBusy}
                onClick={(e) => {
                  e.preventDefault();
                  handleQuickPasteAndImport();
                }}
                className="w-full min-h-[50px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-extrabold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
              >
                {busyMode === 'import' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ClipboardPaste className="w-4 h-4" />
                )}
                <span>لصق واستيراد فوري</span>
              </button>

              <button
                type="button"
                data-testid="quick-paste-studio-btn"
                disabled={isBusy}
                onClick={(e) => {
                  e.preventDefault();
                  handleFetchToStudio();
                }}
                className="w-full min-h-[44px] px-4 rounded-xl bg-slate-100 dark:bg-[#0B0F14] hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
              >
                {busyMode === 'studio' ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>جاري تحميل الملصق إلى الاستوديو...</span>
                  </>
                ) : (
                  <>
                    <Wand2 className="w-4 h-4 text-emerald-500" />
                    <span>سحب إلى استوديو القص والتزيين</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Automatic Resume Detection Info Note */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 leading-relaxed flex items-start gap-2.5">
            <Sparkles className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
            <span>
              ميزة الالتقاط التلقائي مفعّلة: بمجرد نسخ رابط من GIPHY والعودة للتطبيق، يتم التعرف عليه وتجهيزه بصيغة واتساب الرسمية (<span className="tabular-nums">512×512 WebP</span>) تلقائياً.
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};
