import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowRightLeft, X } from 'lucide-react';
import { BottomNav } from './components/BottomNav';
import { GifLibraryTab } from './components/GifLibraryTab';
import { Header } from './components/Header';
import { PacksTab } from './components/PacksTab';
import { SettingsModal } from './components/SettingsModal';
import { StudioTab } from './components/StudioTab';
import { STUDIO_SAMPLE_TEMPLATES } from './data/samples';
import { removeBackgroundAI } from './services/aiSegmentation';
import { readClipboardTextSafely } from './services/gifService';
import {
  exportStaticWhatsAppWebP,
  fitMediaToSquareCanvas,
  generateTrayIcon96,
  loadImageElement,
  renderStickerComposition,
} from './services/stickerProcessor';
import {
  deletePackAndStickers,
  deleteStickerById,
  getAllPacks,
  getAllStickers,
  loadSettings,
  putPack,
  putSticker,
  saveSettings,
} from './services/storage';
import {
  AppSettings,
  PackType,
  StickerItem,
  StickerPack,
  StudioImportedMedia,
  TabId,
} from './types/sticker';
import { parseGiphyOrMediaUrl } from './utils/giphyUrlParser';
import {
  checkStickerPackTypeCompatibility,
  WHATSAPP_STICKER_SIZE,
} from './utils/stickerRules';

interface ToastState {
  id: number;
  message: string;
  tone: 'success' | 'error' | 'info';
}

interface SaveStickerParams {
  blob: Blob;
  name: string;
  isAnimated: boolean;
  packId: string;
  sourceType: 'studio-image' | 'studio-video' | 'gif';
}

interface PendingMismatchState {
  params: SaveStickerParams;
  targetPackName: string;
  stickerType: PackType;
  targetPackType: PackType;
  suggestedPack: { id: string; name: string; packType: PackType } | null;
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [activeTab, setActiveTab] = useState<TabId>('studio');
  const [packs, setPacks] = useState<StickerPack[]>([
    {
      id: 'pack-default-arabic',
      name: 'رياكشنات عربية يومية',
      author: 'Sticker Studio Pro',
      packType: 'static',
      createdAt: 0,
    },
  ]);
  const [stickers, setStickers] = useState<StickerItem[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [activeEditorMedia, setActiveEditorMedia] = useState<StudioImportedMedia | null>(null);
  const [pendingMismatch, setPendingMismatch] = useState<PendingMismatchState | null>(null);
  const [resolvingMismatch, setResolvingMismatch] = useState(false);
  const [caughtClipboardUrl, setCaughtClipboardUrl] = useState<{
    url: string;
    ts: number;
  } | null>(null);
  const lastHandledClipboardUrlRef = useRef<string>('');

  const handleConsumeEditorMedia = useCallback(() => {
    setActiveEditorMedia(null);
  }, []);

  const notify = useCallback(
    (message: string, tone: 'success' | 'error' | 'info' = 'info') => {
      const id = Date.now();
      setToast({ id, message, tone });
    },
    []
  );

  useEffect(() => {
    if (!toast) return;
    const duration = toast.tone === 'error' ? 6500 : 3800;
    const t = setTimeout(() => setToast(null), duration);
    return () => clearTimeout(t);
  }, [toast]);

  // Sync Tailwind dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    saveSettings(settings);
  }, [settings]);

  // Auto-Catch on App Resume (visibilitychange, window focus, Capacitor App appStateChange)
  const checkClipboardForGiphyOnResume = useCallback(async () => {
    const text = await readClipboardTextSafely();
    if (!text) return;
    const parsed = parseGiphyOrMediaUrl(text);
    if (!parsed) return;
    if (parsed.originalUrl === lastHandledClipboardUrlRef.current) return;

    lastHandledClipboardUrlRef.current = parsed.originalUrl;
    setCaughtClipboardUrl({ url: parsed.originalUrl, ts: Date.now() });
    setActiveTab('gif');
  }, []);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void checkClipboardForGiphyOnResume();
      }
    };
    const onWindowFocus = () => {
      void checkClipboardForGiphyOnResume();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onWindowFocus);

    let removeCapListener: (() => void) | null = null;
    const capApp = window.Capacitor?.Plugins?.App;
    if (capApp && typeof capApp.addListener === 'function') {
      const handlePromise = capApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          void checkClipboardForGiphyOnResume();
        }
      });
      Promise.resolve(handlePromise)
        .then((handle) => {
          if (handle && typeof handle.remove === 'function') {
            removeCapListener = () => {
              void handle.remove();
            };
          }
        })
        .catch(() => undefined);
    }

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onWindowFocus);
      removeCapListener?.();
    };
  }, [checkClipboardForGiphyOnResume]);

  // Hydrate packs & stickers from IndexedDB (and seed starter pack on very first run)
  useEffect(() => {
    let cancelled = false;

    const hydrate = async () => {
      try {
        const storedPacks = await getAllPacks();
        const storedStickers = await getAllStickers();

        if (storedPacks.length > 0) {
          if (!cancelled) {
            setPacks(storedPacks);
            setStickers(storedStickers);
            if (!storedPacks.some((p) => p.id === settings.activePackId)) {
              setSettings((prev) => ({ ...prev, activePackId: storedPacks[0].id }));
            }
            setHydrated(true);
          }
          return;
        }

        // First-run deterministic seed pack so user immediately has a rich WhatsApp pack to explore
        const defaultPackId = 'pack-default-arabic';
        const seededStickers: StickerItem[] = [];

        for (let i = 0; i < 2; i++) {
          const tpl = STUDIO_SAMPLE_TEMPLATES[i];
          try {
            const img = await loadImageElement(tpl.src);
            const base = fitMediaToSquareCanvas(img, WHATSAPP_STICKER_SIZE, 28);
            const seg = await removeBackgroundAI(base, 2);
            const outCanvas = document.createElement('canvas');
            outCanvas.width = WHATSAPP_STICKER_SIZE;
            outCanvas.height = WHATSAPP_STICKER_SIZE;
            const ctx = outCanvas.getContext('2d');
            if (ctx) {
              renderStickerComposition(ctx, {
                baseCanvas: base,
                maskCanvas: seg.maskCanvas,
                outline: { enabled: true, width: 10, color: '#ffffff' },
                textLayers: [
                  {
                    id: `seed-txt-${i}`,
                    text: tpl.defaultCaption,
                    fontFamily: 'Cairo',
                    fontSize: 52,
                    color: '#ffffff',
                    strokeColor: '#0f172a',
                    strokeWidth: 4,
                    shadow: true,
                    x: 256,
                    y: 446,
                  },
                ],
                emojiLayers: [],
              });
            }
            const blob = await exportStaticWhatsAppWebP(outCanvas);
            const item: StickerItem = {
              id: `seed-sticker-${i + 1}`,
              packId: defaultPackId,
              name: tpl.title,
              isAnimated: false,
              width: WHATSAPP_STICKER_SIZE,
              height: WHATSAPP_STICKER_SIZE,
              sizeBytes: blob.size,
              createdAt: Date.now() - (2 - i) * 1000,
              blob,
              sourceType: 'studio-image',
            };
            await putSticker(item);
            seededStickers.push(item);
          } catch {
            // Skip individual seed failure gracefully
          }
        }

        const trayIconBlob =
          seededStickers[0] ? await generateTrayIcon96(seededStickers[0].blob) : null;

        const defaultPack: StickerPack = {
          id: defaultPackId,
          name: 'رياكشنات عربية يومية',
          author: 'Sticker Studio Pro',
          packType: 'static',
          createdAt: Date.now(),
          trayIconBlob,
        };

        await putPack(defaultPack);

        if (!cancelled) {
          setPacks([defaultPack]);
          setStickers(seededStickers);
          setSettings((prev) => ({ ...prev, activePackId: defaultPack.id }));
          setHydrated(true);
        }
      } catch {
        // Fallback in-memory pack if IndexedDB unavailable
        const fallbackPack: StickerPack = {
          id: 'pack-default-arabic',
          name: 'رياكشنات عربية يومية',
          author: 'Sticker Studio Pro',
          packType: 'static',
          createdAt: Date.now(),
        };
        if (!cancelled) {
          setPacks([fallbackPack]);
          setHydrated(true);
        }
      }
    };

    hydrate();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleToggleTheme = () => {
    setSettings((prev) => ({
      ...prev,
      theme: prev.theme === 'dark' ? 'light' : 'dark',
    }));
  };

  const handleChangeActivePack = (packId: string) => {
    setSettings((prev) => ({ ...prev, activePackId: packId }));
  };

  const persistStickerToPack = async (
    params: SaveStickerParams,
    targetPackOverride?: StickerPack
  ) => {
    const newSticker: StickerItem = {
      id: `stk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      packId: params.packId,
      name: params.name,
      isAnimated: params.isAnimated,
      width: WHATSAPP_STICKER_SIZE,
      height: WHATSAPP_STICKER_SIZE,
      sizeBytes: params.blob.size,
      createdAt: Date.now(),
      blob: params.blob,
      sourceType: params.sourceType,
    };

    await putSticker(newSticker);
    setStickers((prev) => [newSticker, ...prev]);

    // If the target pack doesn't have a tray icon yet, auto-generate its 96x96 tray icon
    const targetPack = targetPackOverride ?? packs.find((p) => p.id === params.packId);
    if (targetPack && !targetPack.trayIconBlob) {
      try {
        const icon96 = await generateTrayIcon96(params.blob);
        const updatedPack: StickerPack = { ...targetPack, trayIconBlob: icon96 };
        await putPack(updatedPack);
        setPacks((prev) => prev.map((p) => (p.id === updatedPack.id ? updatedPack : p)));
      } catch {
        // Non-critical
      }
    }
  };

  const handleSaveSticker = async (params: SaveStickerParams): Promise<boolean> => {
    const targetPack = packs.find((p) => p.id === params.packId) ?? packs[0];
    if (targetPack) {
      const stickersByPackId: Record<string, StickerItem[]> = {};
      for (const s of stickers) {
        if (!stickersByPackId[s.packId]) stickersByPackId[s.packId] = [];
        stickersByPackId[s.packId].push(s);
      }

      const compat = checkStickerPackTypeCompatibility({
        stickerIsAnimated: params.isAnimated,
        targetPack,
        allPacks: packs,
        stickersByPackId,
      });

      if (!compat.compatible) {
        setPendingMismatch({
          params,
          targetPackName: targetPack.name,
          stickerType: compat.stickerType,
          targetPackType: compat.targetPackType,
          suggestedPack: compat.suggestedPack,
        });
        return false;
      }
    }

    await persistStickerToPack(
      { ...params, packId: targetPack ? targetPack.id : params.packId },
      targetPack
    );
    return true;
  };

  const handleCreatePack = async (input: {
    name: string;
    author: string;
    packType: PackType;
    trayIconBlob?: Blob | null;
  }): Promise<void> => {
    const newPack: StickerPack = {
      id: `pack-${Date.now()}`,
      name: input.name,
      author: input.author,
      packType: input.packType,
      createdAt: Date.now(),
      trayIconBlob: input.trayIconBlob ?? null,
    };
    await putPack(newPack);
    setPacks((prev) => [...prev, newPack]);
    setSettings((prev) => ({ ...prev, activePackId: newPack.id }));
  };

  const handleConfirmMismatchMove = async () => {
    if (!pendingMismatch || resolvingMismatch) return;
    setResolvingMismatch(true);
    try {
      const { params, stickerType, suggestedPack } = pendingMismatch;

      if (suggestedPack) {
        const destPack = packs.find((p) => p.id === suggestedPack.id);
        await persistStickerToPack({ ...params, packId: suggestedPack.id }, destPack);
        setSettings((prev) => ({ ...prev, activePackId: suggestedPack.id }));
        setPendingMismatch(null);
        notify(
          `تم نقل وحفظ "${params.name}" داخل حزمة "${suggestedPack.name}" المتوافقة بنجاح`,
          'success'
        );
      } else {
        const autoPack: StickerPack = {
          id: `pack-${Date.now()}`,
          name: stickerType === 'animated' ? 'ملصقاتي المتحركة' : 'ملصقاتي الثابتة',
          author: 'Sticker Studio Pro',
          packType: stickerType,
          createdAt: Date.now(),
          trayIconBlob: null,
        };
        await putPack(autoPack);
        setPacks((prev) => [...prev, autoPack]);
        setSettings((prev) => ({ ...prev, activePackId: autoPack.id }));
        await persistStickerToPack({ ...params, packId: autoPack.id }, autoPack);
        setPendingMismatch(null);
        notify(
          `تم إنشاء حزمة "${autoPack.name}" وتفعيلها وحفظ الملصق بداخلها تلقائياً`,
          'success'
        );
      }
    } catch {
      notify('تعذر نقل الملصق إلى الحزمة المتوافقة', 'error');
    } finally {
      setResolvingMismatch(false);
    }
  };

  const handleUpdatePackIcon = async (packId: string, trayIconBlob: Blob) => {
    const target = packs.find((p) => p.id === packId);
    if (!target) return;
    const updated = { ...target, trayIconBlob };
    await putPack(updated);
    setPacks((prev) => prev.map((p) => (p.id === packId ? updated : p)));
  };

  const handleDeletePack = async (packId: string) => {
    if (packs.length <= 1) return;
    await deletePackAndStickers(packId);
    const remaining = packs.filter((p) => p.id !== packId);
    setPacks(remaining);
    setStickers((prev) => prev.filter((s) => s.packId !== packId));
    if (settings.activePackId === packId && remaining[0]) {
      setSettings((prev) => ({ ...prev, activePackId: remaining[0].id }));
    }
    notify('تم حذف الحزمة وملصقاتها', 'info');
  };

  const handleDeleteSticker = async (stickerId: string) => {
    await deleteStickerById(stickerId);
    setStickers((prev) => prev.filter((s) => s.id !== stickerId));
    notify('تم حذف الملصق من الحزمة', 'info');
  };

  const resolvedPackId =
    packs.some((p) => p.id === settings.activePackId)
      ? settings.activePackId
      : packs[0]?.id ?? 'pack-default-arabic';

  return (
    <div
      dir="rtl"
      data-hydrated={hydrated ? 'true' : 'false'}
      className="min-h-screen bg-slate-50 dark:bg-[#0B0F14] text-slate-900 dark:text-slate-100 transition-colors"
    >
      <Header
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        theme={settings.theme}
        onToggleTheme={handleToggleTheme}
        onOpenSettings={() => setSettingsOpen(true)}
        totalStickers={stickers.length}
      />

      <main className="w-full">
        {activeTab === 'studio' && (
          <StudioTab
            packs={packs}
            activePackId={resolvedPackId}
            onChangeActivePack={handleChangeActivePack}
            onSaveSticker={handleSaveSticker}
            onNotify={notify}
            activeEditorMedia={activeEditorMedia}
            onConsumeEditorMedia={handleConsumeEditorMedia}
          />
        )}

        {activeTab === 'gif' && (
          <GifLibraryTab
            packs={packs}
            activePackId={resolvedPackId}
            onChangeActivePack={handleChangeActivePack}
            caughtClipboardUrl={caughtClipboardUrl}
            onClearCaughtUrl={() => setCaughtClipboardUrl(null)}
            onMarkUrlHandled={(url) => {
              lastHandledClipboardUrlRef.current = url;
            }}
            onAddSticker={async ({ blob, name, isAnimated, packId }) => {
              return handleSaveSticker({
                blob,
                name,
                isAnimated,
                packId,
                sourceType: 'gif',
              });
            }}
            onOpenInStudio={(media) => {
              setActiveEditorMedia(media);
              setActiveTab('studio');
            }}
            onNotify={notify}
          />
        )}

        {activeTab === 'packs' && (
          <PacksTab
            settings={settings}
            packs={packs}
            stickers={stickers}
            activePackId={resolvedPackId}
            onSelectPack={handleChangeActivePack}
            onCreatePack={handleCreatePack}
            onUpdatePackIcon={handleUpdatePackIcon}
            onDeletePack={handleDeletePack}
            onDeleteSticker={handleDeleteSticker}
            onGoToStudio={() => setActiveTab('studio')}
            onNotify={notify}
          />
        )}
      </main>

      <BottomNav
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        totalStickers={stickers.length}
      />

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onSaveSettings={(next) => {
          setSettings(next);
          notify('تم حفظ الإعدادات بنجاح', 'success');
        }}
      />

      {/* Static vs Animated WhatsApp Compliance Mismatch Dialog */}
      {pendingMismatch && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="pack-type-mismatch-dialog"
          aria-labelledby="mismatch-dialog-title"
          className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/65 backdrop-blur-sm p-0 md:p-4"
        >
          <div className="w-full md:max-w-md rounded-t-3xl md:rounded-3xl bg-white dark:bg-[#131A22] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="md:hidden w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mt-3" />
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-500 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <h2
                  id="mismatch-dialog-title"
                  className="font-display text-base font-extrabold text-slate-900 dark:text-white"
                >
                  فصل الحزم الثابتة والمتحركة لواتساب
                </h2>
              </div>
              <button
                type="button"
                aria-label="إغلاق التنبيه"
                onClick={(e) => {
                  e.preventDefault();
                  setPendingMismatch(null);
                }}
                className="min-h-[40px] min-w-[40px] rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <p className="text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
                واتساب لا يسمح بخلط الملصقات{' '}
                <strong className="text-slate-900 dark:text-white">المتحركة</strong> و
                <strong className="text-slate-900 dark:text-white">الثابتة</strong> في نفس
                الحزمة. الملصق الذي تحفظه الآن{' '}
                <strong className="text-emerald-600 dark:text-emerald-400">
                  {pendingMismatch.stickerType === 'animated' ? 'متحرك' : 'ثابت'}
                </strong>
                ، بينما الحزمة المختارة ({pendingMismatch.targetPackName}) مخصصة للملصقات{' '}
                <strong>
                  {pendingMismatch.targetPackType === 'animated' ? 'المتحركة' : 'الثابتة'}
                </strong>
                .
              </p>

              <div className="flex flex-col gap-2.5 pt-1">
                <button
                  type="button"
                  data-testid="confirm-mismatch-move-btn"
                  disabled={resolvingMismatch}
                  onClick={(e) => {
                    e.preventDefault();
                    handleConfirmMismatchMove();
                  }}
                  className="w-full min-h-[48px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-display font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <ArrowRightLeft className="w-4 h-4 shrink-0" />
                  <span>
                    {pendingMismatch.suggestedPack
                      ? `حفظ تلقائي في حزمة "${pendingMismatch.suggestedPack.name}"`
                      : pendingMismatch.stickerType === 'animated'
                      ? 'إنشاء حزمة "ملصقاتي المتحركة" وحفظه فيها'
                      : 'إنشاء حزمة "ملصقاتي الثابتة" وحفظه فيها'}
                  </span>
                </button>

                <button
                  type="button"
                  data-testid="cancel-mismatch-btn"
                  onClick={(e) => {
                    e.preventDefault();
                    setPendingMismatch(null);
                  }}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-semibold text-sm cursor-pointer"
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Non-blocking Toast Feedback */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="app-toast"
          className={`fixed bottom-20 md:bottom-6 left-4 right-4 md:left-auto md:right-6 md:max-w-md z-50 pointer-events-none px-4 py-3 rounded-2xl shadow-xl border text-sm font-semibold flex items-center justify-between gap-3 ${
            toast.tone === 'error'
              ? 'bg-rose-950/95 border-rose-500/40 text-rose-100'
              : toast.tone === 'success'
              ? 'bg-emerald-950/95 border-emerald-500/40 text-emerald-100'
              : 'bg-slate-900/95 border-slate-700 text-slate-100'
          }`}
        >
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  );
}
