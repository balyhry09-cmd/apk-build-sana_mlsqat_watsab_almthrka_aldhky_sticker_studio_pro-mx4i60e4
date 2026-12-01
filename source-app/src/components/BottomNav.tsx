import React from 'react';
import { Clapperboard, PackageCheck, Wand2 } from 'lucide-react';
import { TabId } from '../types/sticker';

interface BottomNavProps {
  activeTab: TabId;
  onSelectTab: (tab: TabId) => void;
  totalStickers: number;
}

export const BottomNav: React.FC<BottomNavProps> = ({
  activeTab,
  onSelectTab,
  totalStickers,
}) => {
  const tabs: Array<{
    id: TabId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'studio', label: 'استوديو التصميم', icon: Wand2 },
    { id: 'gif', label: 'مكتبة GIF', icon: Clapperboard },
    { id: 'packs', label: 'حزمي وواتساب', icon: PackageCheck },
  ];

  return (
    <nav
      aria-label="التنقل السفلي"
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-[#0D131A]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-safe"
    >
      <div className="grid grid-cols-3 h-16 items-center px-2">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={(e) => {
                e.preventDefault();
                onSelectTab(tab.id);
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`min-h-[48px] flex flex-col items-center justify-center gap-1 rounded-xl transition-colors cursor-pointer ${
                isActive
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <div className="relative flex items-center justify-center">
                <Icon className="w-[22px] h-[22px]" />
                {tab.id === 'packs' && totalStickers > 0 && (
                  <span className="absolute -top-1.5 -left-3 text-[10px] font-bold tabular-nums px-1 min-w-[16px] text-center rounded-full bg-emerald-600 text-white leading-4">
                    {totalStickers}
                  </span>
                )}
              </div>
              <span className="text-[11px] font-semibold whitespace-nowrap leading-none">
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
