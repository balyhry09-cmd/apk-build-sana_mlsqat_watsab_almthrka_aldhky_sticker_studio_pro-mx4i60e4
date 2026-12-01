import React, { useState } from 'react';
import { Moon, Smartphone, Sun, X } from 'lucide-react';
import { AppSettings, WhatsAppTargetApp } from '../types/sticker';
import {
  isCapacitorNativeAvailable,
  isNativeWhatsAppStickerApiAvailable,
} from '../services/whatsappBridge';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: AppSettings;
  onSaveSettings: (updated: AppSettings) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  settings,
  onSaveSettings,
}) => {
  const [draft, setDraft] = useState<AppSettings>(settings);

  React.useEffect(() => {
    setDraft(settings);
  }, [settings, isOpen]);

  if (!isOpen) return null;

  const hasNativeWhatsAppApi = isNativeWhatsAppStickerApiAvailable();
  const hasCapacitorShare = isCapacitorNativeAvailable();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveSettings(draft);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/60 backdrop-blur-sm p-0 md:p-4"
    >
      <div className="w-full md:max-w-lg rounded-t-3xl md:rounded-3xl bg-white dark:bg-[#131A22] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="md:hidden w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mt-3" />

        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 id="settings-modal-title" className="font-display text-lg font-bold text-slate-900 dark:text-white">
            إعدادات التطبيق وربط واتساب
          </h2>
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              onClose();
            }}
            aria-label="إغلاق الإعدادات"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-5 overflow-y-auto">
          {/* Theme Switch */}
          <div>
            <label className="block text-sm font-semibold text-slate-800 dark:text-slate-200 mb-2">
              مظهر التطبيق
            </label>
            <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  setDraft({ ...draft, theme: 'dark' });
                }}
                className={`min-h-[44px] rounded-lg text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                  draft.theme === 'dark'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Moon className="w-4 h-4" />
                <span>الوضع الليلي</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  setDraft({ ...draft, theme: 'light' });
                }}
                className={`min-h-[44px] rounded-lg text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                  draft.theme === 'light'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Sun className="w-4 h-4" />
                <span>الوضع النهاري</span>
              </button>
            </div>
          </div>

          {/* Target WhatsApp App for Native Intent */}
          <div>
            <label className="block text-sm font-semibold text-slate-800 dark:text-slate-200 mb-2">
              تطبيق واتساب المستهدف (عند التشغيل كـ APK)
            </label>
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800">
              {(
                [
                  { id: 'both', label: 'تلقائي (الاثنين)' },
                  { id: 'com.whatsapp', label: 'WhatsApp' },
                  { id: 'com.whatsapp.w4b', label: 'WA Business' },
                ] as Array<{ id: WhatsAppTargetApp; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    setDraft({ ...draft, whatsappTarget: opt.id });
                  }}
                  className={`min-h-[42px] px-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                    draft.whatsappTarget === opt.id
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Native StickerContentProvider Authority */}
          <div>
            <label
              htmlFor="provider-authority-input"
              className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5"
            >
              معرف مزوّد الملصقات للأندرويد (StickerContentProvider Authority)
            </label>
            <input
              id="provider-authority-input"
              type="text"
              dir="ltr"
              value={draft.stickerProviderAuthority}
              onChange={(e) =>
                setDraft({ ...draft, stickerProviderAuthority: e.target.value })
              }
              className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
            />
          </div>

          {/* Native Bridge Status Info */}
          <div className="p-3.5 rounded-2xl bg-slate-100/80 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 flex items-start gap-3">
            <Smartphone className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              <p className="font-semibold text-slate-800 dark:text-slate-200 mb-0.5">
                {hasNativeWhatsAppApi
                  ? 'جسر WhatsApp Native Sticker Pack API نشط'
                  : hasCapacitorShare
                  ? 'وضع Capacitor نشط — تصدير .wastickers عبر المشاركة الأصلية'
                  : 'وضع المتصفح — تصدير .wastickers مع contents.json + دعم APK كامل'}
              </p>
              <p>
                يتم تجهيز ملف <code>contents.json</code> وأيقونة <code>tray.png</code> (96×96 أقل
                من 50KB) وإرسال Intent <code>ENABLE_STICKER_PACK</code> إلى WhatsApp و WhatsApp
                Business مباشرة عند البناء بـ Capacitor 6.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 pt-1">
            <button
              type="submit"
              className="flex-1 min-h-[48px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm transition-colors cursor-pointer"
            >
              حفظ الإعدادات
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                onClose();
              }}
              className="min-h-[48px] px-5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-semibold text-sm hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              إلغاء
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
