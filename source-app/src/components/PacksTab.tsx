import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Film,
  FolderPlus,
  Image as ImageIcon,
  Loader2,
  Send,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { AppSettings, PackType, StickerItem, StickerPack } from '../types/sticker';
import {
  checkWhatsAppCompliance,
  formatFileSizeKB,
  resolvePackType,
  WHATSAPP_MAX_PACK_STICKERS,
  WHATSAPP_MIN_PACK_STICKERS,
} from '../utils/stickerRules';
import { generateTrayIcon96 } from '../services/stickerProcessor';
import {
  downloadSingleStickerFile,
  exportPackToWhatsApp,
  shareSingleSticker,
} from '../services/whatsappBridge';

interface PacksTabProps {
  settings: AppSettings;
  packs: StickerPack[];
  stickers: StickerItem[];
  activePackId: string;
  onSelectPack: (packId: string) => void;
  onCreatePack: (pack: {
    name: string;
    author: string;
    packType: PackType;
    trayIconBlob?: Blob | null;
  }) => Promise<void>;
  onUpdatePackIcon: (packId: string, trayIconBlob: Blob) => Promise<void>;
  onDeletePack: (packId: string) => Promise<void>;
  onDeleteSticker: (stickerId: string) => Promise<void>;
  onGoToStudio: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const BlobImagePreview: React.FC<{
  blob: Blob;
  alt: string;
  className?: string;
}> = ({ blob, alt, className }) => {
  const [url, setUrl] = useState<string>('');

  useEffect(() => {
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [blob]);

  if (!url) return null;

  return <img src={url} alt={alt} className={className} />;
};

export const PacksTab: React.FC<PacksTabProps> = ({
  settings,
  packs,
  stickers,
  activePackId,
  onSelectPack,
  onCreatePack,
  onUpdatePackIcon,
  onDeletePack,
  onDeleteSticker,
  onGoToStudio,
  onNotify,
}) => {
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newPackName, setNewPackName] = useState('');
  const [newPackAuthor, setNewPackAuthor] = useState('Sticker Studio Pro');
  const [newPackType, setNewPackType] = useState<PackType>('static');
  const [creatingPack, setCreatingPack] = useState(false);
  const [packFormError, setPackFormError] = useState('');
  const [exportingPack, setExportingPack] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const trayFileInputRef = useRef<HTMLInputElement | null>(null);
  const newPackNameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setExportError(null);
  }, [activePackId]);

  const activePack = useMemo(
    () => packs.find((p) => p.id === activePackId) ?? packs[0] ?? null,
    [packs, activePackId]
  );

  const stickersByPackId = useMemo(() => {
    const grouped: Record<string, StickerItem[]> = {};
    for (const s of stickers) {
      if (!grouped[s.packId]) grouped[s.packId] = [];
      grouped[s.packId].push(s);
    }
    return grouped;
  }, [stickers]);

  const activePackStickers = useMemo(
    () => (activePack ? stickersByPackId[activePack.id] ?? [] : []),
    [stickersByPackId, activePack]
  );

  const activePackResolvedType = useMemo<PackType>(
    () => (activePack ? resolvePackType(activePack, activePackStickers) : 'static'),
    [activePack, activePackStickers]
  );

  const handleOpenCreateModal = () => {
    setNewPackName('');
    setNewPackAuthor('Sticker Studio Pro');
    setNewPackType('static');
    setPackFormError('');
    setShowCreateModal(true);
  };

  const handleCreatePackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingPack) return;

    // Fallback to DOM ref protects against Android Arabic IME uncommitted composition text
    const trimmedName = (newPackName || newPackNameInputRef.current?.value || '').trim();
    if (!trimmedName) {
      setPackFormError('يرجى إدخال اسم الحزمة');
      newPackNameInputRef.current?.focus();
      return;
    }

    const finalAuthor = newPackAuthor.trim() || 'Sticker Studio Pro';

    setPackFormError('');
    setCreatingPack(true);
    try {
      await onCreatePack({
        name: trimmedName,
        author: finalAuthor,
        packType: newPackType,
      });
      setNewPackName('');
      setNewPackAuthor('Sticker Studio Pro');
      setNewPackType('static');
      setShowCreateModal(false);
      onNotify('تم إنشاء الحزمة وتفعيلها', 'success');
    } catch {
      setPackFormError('تعذر إنشاء الحزمة، يرجى المحاولة مرة أخرى');
    } finally {
      setCreatingPack(false);
    }
  };

  const handleTrayIconUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activePack) return;
    try {
      const icon96 = await generateTrayIcon96(file);
      await onUpdatePackIcon(activePack.id, icon96);
      onNotify('تم تحديث أيقونة الحزمة بمقاس 96×96 بكسل', 'success');
    } catch {
      onNotify('تعذر تحديث أيقونة الحزمة', 'error');
    }
  };

  const handleExportPack = async () => {
    if (!activePack || exportingPack) return;
    setExportError(null);
    if (activePackStickers.length === 0) {
      const emptyMsg = 'الحزمة فارغة — أضف ملصقاً واحداً على الأقل أولاً';
      setExportError(emptyMsg);
      onNotify(emptyMsg, 'error');
      return;
    }
    setExportingPack(true);
    try {
      const outcome = await exportPackToWhatsApp(activePack, activePackStickers, settings);
      setExportError(null);
      onNotify(outcome.message, 'success');
    } catch (err) {
      const exactMsg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر إضافة الحزمة إلى واتساب';
      setExportError(exactMsg);
      onNotify(exactMsg, 'error');
    } finally {
      setExportingPack(false);
    }
  };

  const handleShareSticker = async (sticker: StickerItem) => {
    if (sharingId) return;
    setSharingId(sticker.id);
    try {
      const outcome = await shareSingleSticker(sticker);
      onNotify(outcome.message, 'success');
    } catch {
      onNotify('تعذر مشاركة الملصق', 'error');
    } finally {
      setSharingId(null);
    }
  };

  const activeTrayBlob =
    activePack?.trayIconBlob ?? activePackStickers[0]?.blob ?? null;

  return (
    <section className="max-w-7xl mx-auto px-4 md:px-6 pt-4 pb-24 md:pb-10 space-y-5">
      <input
        ref={trayFileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={handleTrayIconUpload}
        className="hidden"
        aria-label="تغيير أيقونة الحزمة"
      />

      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl md:text-3xl font-extrabold text-slate-900 dark:text-white">
            حزم الملصقات وواتساب
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            تجهيز رسمي مع contents.json وأيقونة tray.png (96×96 أقل من 50KB) وملصقات 512×512 لواتساب وواتساب للأعمال
          </p>
        </div>

        <button
          type="button"
          data-testid="open-create-pack-btn"
          onClick={(e) => {
            e.preventDefault();
            handleOpenCreateModal();
          }}
          className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A22] text-slate-900 dark:text-white text-sm font-bold flex items-center gap-2 hover:border-emerald-500 transition-colors whitespace-nowrap cursor-pointer"
        >
          <FolderPlus className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          <span>حزمة جديدة</span>
        </button>
      </div>

      {/* Horizontal Pack Selector */}
      <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar pb-1">
        {packs.map((pack) => {
          const isSelected = activePack?.id === pack.id;
          const packStickers = stickersByPackId[pack.id] ?? [];
          const count = packStickers.length;
          const resolvedType = resolvePackType(pack, packStickers);
          return (
            <button
              key={pack.id}
              type="button"
              data-testid={`pack-tab-${pack.id}`}
              onClick={(e) => {
                e.preventDefault();
                onSelectPack(pack.id);
              }}
              className={`min-h-[54px] px-4 py-2 rounded-2xl border text-right shrink-0 transition-colors cursor-pointer ${
                isSelected
                  ? 'bg-emerald-600 border-emerald-600 text-white'
                  : 'bg-white dark:bg-[#131A22] border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 hover:border-emerald-500/50'
              }`}
            >
              <div className="text-sm font-bold whitespace-nowrap">{pack.name}</div>
              <div
                className={`text-[11px] tabular-nums ${
                  isSelected ? 'text-emerald-100' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {count} / {WHATSAPP_MAX_PACK_STICKERS} ملصق ·{' '}
                {resolvedType === 'animated' ? 'متحركة' : 'ثابتة'}
              </div>
            </button>
          );
        })}
      </div>

      {/* Active Pack Command Card */}
      {activePack && (
        <div className="rounded-3xl bg-white dark:bg-[#131A22] border border-slate-200 dark:border-slate-800 p-4 md:p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              {/* 96x96 Tray Icon Box */}
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  trayFileInputRef.current?.click();
                }}
                title="تغيير أيقونة الحزمة (96×96)"
                aria-label="تغيير أيقونة الحزمة بمقاس 96×96"
                className="w-16 h-16 md:w-20 md:h-20 rounded-2xl sticker-checkerboard border border-slate-200 dark:border-slate-700 overflow-hidden shrink-0 flex items-center justify-center relative group cursor-pointer"
              >
                {activeTrayBlob ? (
                  <BlobImagePreview
                    blob={activeTrayBlob}
                    alt={`أيقونة حزمة ${activePack.name}`}
                    className="w-full h-full object-contain p-1"
                  />
                ) : (
                  <ImageIcon className="w-6 h-6 text-slate-400" />
                )}
                <span className="absolute inset-x-0 bottom-0 bg-black/65 text-[10px] text-white py-0.5 text-center font-semibold">
                  96×96
                </span>
              </button>

              <div className="min-w-0">
                <h2
                  data-testid="active-pack-title"
                  className="font-display text-xl font-extrabold text-slate-900 dark:text-white truncate"
                >
                  {activePack.name}
                </h2>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                  <span
                    data-testid="active-pack-type"
                    className="font-bold text-slate-700 dark:text-slate-200"
                  >
                    {activePackResolvedType === 'animated'
                      ? 'حزمة متحركة (Animated)'
                      : 'حزمة ثابتة (Static)'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>المؤلف: {activePack.author}</span>
                  <span aria-hidden="true">·</span>
                  <span data-testid="active-pack-count">
                    {activePackStickers.length} من {WHATSAPP_MAX_PACK_STICKERS} ملصق
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                    {activePackStickers.length >= WHATSAPP_MIN_PACK_STICKERS
                      ? 'جاهزة للنشر على واتساب'
                      : `يُفضل ${WHATSAPP_MIN_PACK_STICKERS} ملصقات فأكثر لواتساب`}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                data-testid="add-to-whatsapp-btn"
                disabled={exportingPack || activePackStickers.length === 0}
                onClick={(e) => {
                  e.preventDefault();
                  handleExportPack();
                }}
                className="flex-1 md:flex-none min-h-[48px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-display font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20 transition-colors cursor-pointer disabled:opacity-50"
              >
                {exportingPack ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>جاري الاتصال بواتساب...</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>إضافة الحزمة إلى واتساب مباشرة</span>
                  </>
                )}
              </button>

              {packs.length > 1 && (
                <button
                  type="button"
                  data-testid="delete-pack-btn"
                  aria-label={`حذف حزمة ${activePack.name} بالكامل`}
                  onClick={(e) => {
                    e.preventDefault();
                    onDeletePack(activePack.id);
                  }}
                  className="min-h-[48px] px-4 rounded-xl border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-4 h-4 shrink-0" />
                  <span>حذف الحزمة بالكامل</span>
                </button>
              )}
            </div>
          </div>

          {exportError && (
            <div
              role="alert"
              data-testid="whatsapp-export-error"
              className="rounded-2xl bg-rose-500/15 border border-rose-500/40 px-4 py-3 flex items-start justify-between gap-3 text-xs sm:text-sm font-bold text-rose-700 dark:text-rose-200 leading-relaxed"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                <span className="break-words">{exportError}</span>
              </div>
              <button
                type="button"
                aria-label="إغلاق رسالة الخطأ"
                onClick={(e) => {
                  e.preventDefault();
                  setExportError(null);
                }}
                className="min-h-[32px] min-w-[32px] rounded-lg hover:bg-rose-500/20 text-rose-500 flex items-center justify-center shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Stickers Grid inside Pack */}
          {activePackStickers.length === 0 ? (
            <div className="py-12 text-center space-y-3 border-t border-slate-200 dark:border-slate-800">
              <p className="font-display text-base font-bold text-slate-800 dark:text-slate-200">
                لا توجد ملصقات في هذه الحزمة بعد
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {activePackResolvedType === 'animated'
                  ? 'أضف ملصقات متحركة من استوديو الفيديو أو مكتبة GIPHY لتظهر هنا'
                  : 'صمّم أول ملصق ثابت من الاستوديو ليظهر داخل هذه الحزمة'}
              </p>
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  onGoToStudio();
                }}
                className="min-h-[44px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold cursor-pointer"
              >
                الانتقال إلى استوديو التصميم
              </button>
            </div>
          ) : (
            <div
              data-testid="pack-stickers-grid"
              className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5 pt-4 border-t border-slate-200 dark:border-slate-800"
            >
              {activePackStickers.map((sticker) => {
                const compliance = checkWhatsAppCompliance({
                  width: sticker.width,
                  height: sticker.height,
                  sizeBytes: sticker.sizeBytes,
                  isAnimated: sticker.isAnimated,
                });

                return (
                  <article
                    key={sticker.id}
                    data-testid={`sticker-card-${sticker.id}`}
                    className="rounded-2xl bg-slate-50 dark:bg-[#0B0F14] border border-slate-200/80 dark:border-slate-800 overflow-hidden flex flex-col"
                  >
                    <div className="relative aspect-square sticker-checkerboard p-2.5 flex items-center justify-center">
                      {/* Clear, prominent red Delete button in top-left corner for effortless mobile tapping */}
                      <button
                        type="button"
                        data-testid={`delete-sticker-${sticker.id}`}
                        aria-label={`حذف ملصق ${sticker.name}`}
                        title="حذف الملصق من الحزمة"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onDeleteSticker(sticker.id);
                        }}
                        className="absolute top-2 left-2 z-10 min-h-[36px] px-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 active:scale-95 text-white text-xs font-bold shadow-md flex items-center gap-1 transition-all cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5 shrink-0" />
                        <span>حذف</span>
                      </button>

                      <BlobImagePreview
                        blob={sticker.blob}
                        alt={sticker.name}
                        className="w-full h-full object-contain"
                      />
                    </div>

                    <div className="p-3 space-y-2.5">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                          {sticker.name}
                        </h3>
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                          <span>{sticker.isAnimated ? 'متحرك' : 'ثابت'}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatFileSizeKB(sticker.sizeBytes)}</span>
                          <span aria-hidden="true">·</span>
                          <span>512×512</span>
                        </div>
                        {compliance.isCompliant && (
                          <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1 mt-1">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>متوافق مع واتساب</span>
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={sharingId === sticker.id}
                          onClick={(e) => {
                            e.preventDefault();
                            handleShareSticker(sticker);
                          }}
                          aria-label={`مشاركة ملصق ${sticker.name}`}
                          className="flex-1 min-h-[42px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          <span>مشاركة</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            downloadSingleStickerFile(sticker);
                            onNotify(`تم تنزيل "${sticker.name}.webp"`, 'info');
                          }}
                          aria-label={`تنزيل ملصق ${sticker.name}`}
                          className="min-h-[42px] min-w-[42px] rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Create New Pack Modal */}
      {showCreateModal && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="create-pack-modal"
          aria-labelledby="new-pack-modal-title"
          className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/60 backdrop-blur-sm p-0 md:p-4"
        >
          <div className="w-full md:max-w-md rounded-t-3xl md:rounded-3xl bg-white dark:bg-[#131A22] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="md:hidden w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mt-3" />
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2
                id="new-pack-modal-title"
                className="font-display text-lg font-bold text-slate-900 dark:text-white"
              >
                إنشاء حزمة ملصقات جديدة
              </h2>
              <button
                type="button"
                aria-label="إغلاق نافذة الحزمة الجديدة"
                onClick={(e) => {
                  e.preventDefault();
                  setShowCreateModal(false);
                }}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreatePackSubmit} className="p-5 space-y-4">
              <div>
                <label
                  htmlFor="new-pack-name"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  اسم الحزمة
                </label>
                <input
                  ref={newPackNameInputRef}
                  id="new-pack-name"
                  data-testid="new-pack-name-input"
                  type="text"
                  autoFocus
                  value={newPackName}
                  onChange={(e) => {
                    setNewPackName(e.target.value);
                    if (packFormError) setPackFormError('');
                  }}
                  onInput={(e) => {
                    setNewPackName((e.target as HTMLInputElement).value);
                    if (packFormError) setPackFormError('');
                  }}
                  placeholder="مثال: ذبات الشباب 2026"
                  className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              {/* Pack Type Selection (WhatsApp Static vs Animated Compliance) */}
              <div>
                <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  نوع الحزمة (متطلبات واتساب الرسمية)
                </span>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    data-testid="pack-type-static"
                    aria-pressed={newPackType === 'static'}
                    onClick={(e) => {
                      e.preventDefault();
                      setNewPackType('static');
                    }}
                    className={`min-h-[56px] px-3 py-2 rounded-xl border text-right flex items-center gap-2.5 transition-colors cursor-pointer ${
                      newPackType === 'static'
                        ? 'bg-emerald-600/15 border-emerald-500 text-emerald-700 dark:text-emerald-300'
                        : 'bg-slate-50 dark:bg-[#0B0F14] border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <ImageIcon className="w-4 h-4 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-extrabold">ملصقات ثابتة</div>
                      <div className="text-[10px] opacity-80">Static · أقل من 100KB</div>
                    </div>
                  </button>

                  <button
                    type="button"
                    data-testid="pack-type-animated"
                    aria-pressed={newPackType === 'animated'}
                    onClick={(e) => {
                      e.preventDefault();
                      setNewPackType('animated');
                    }}
                    className={`min-h-[56px] px-3 py-2 rounded-xl border text-right flex items-center gap-2.5 transition-colors cursor-pointer ${
                      newPackType === 'animated'
                        ? 'bg-emerald-600/15 border-emerald-500 text-emerald-700 dark:text-emerald-300'
                        : 'bg-slate-50 dark:bg-[#0B0F14] border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Film className="w-4 h-4 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-extrabold">ملصقات متحركة</div>
                      <div className="text-[10px] opacity-80">Animated · فيديو / GIF</div>
                    </div>
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
                  واتساب يشترط فصل الملصقات الثابتة والمتحركة في حزم مستقلة لضمان قبول الإضافة.
                </p>
              </div>

              <div>
                <label
                  htmlFor="new-pack-author"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  اسم المؤلف (اختياري)
                </label>
                <input
                  id="new-pack-author"
                  data-testid="new-pack-author-input"
                  type="text"
                  value={newPackAuthor}
                  onChange={(e) => setNewPackAuthor(e.target.value)}
                  onInput={(e) => setNewPackAuthor((e.target as HTMLInputElement).value)}
                  placeholder="Sticker Studio Pro"
                  className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              {packFormError && (
                <p role="alert" className="text-xs font-semibold text-rose-500">
                  {packFormError}
                </p>
              )}

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="submit"
                  data-testid="confirm-create-pack-btn"
                  disabled={creatingPack}
                  className="flex-1 min-h-[48px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm cursor-pointer disabled:opacity-60"
                >
                  {creatingPack ? 'جاري الإنشاء...' : 'إنشاء الحزمة'}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    setShowCreateModal(false);
                  }}
                  className="min-h-[48px] px-5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-semibold text-sm cursor-pointer"
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};
