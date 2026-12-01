import { AppSettings, StickerItem, StickerPack } from '../types/sticker';
import { DEFAULT_STICKER_PROVIDER_AUTHORITY } from '../utils/stickerRules';

const DB_NAME = 'StickerStudioProDB';
const DB_VERSION = 1;
const PACKS_STORE = 'packs';
const STICKERS_STORE = 'stickers';
const SETTINGS_KEY = 'sticker_studio_pro_settings_v2';

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  whatsappTarget: 'both',
  stickerProviderAuthority: DEFAULT_STICKER_PROVIDER_AUTHORITY,
  activePackId: 'pack-default-arabic',
};

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB غير مدعوم في هذا المتصفح'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PACKS_STORE)) {
        db.createObjectStore(PACKS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STICKERS_STORE)) {
        const store = db.createObjectStore(STICKERS_STORE, { keyPath: 'id' });
        store.createIndex('by_pack', 'packId', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('فشل فتح قاعدة البيانات'));
  });
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      theme: parsed.theme === 'light' ? 'light' : 'dark',
      whatsappTarget:
        parsed.whatsappTarget === 'com.whatsapp' ||
        parsed.whatsappTarget === 'com.whatsapp.w4b'
          ? parsed.whatsappTarget
          : 'both',
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore private browsing quota errors
  }
}

export async function getAllPacks(): Promise<StickerPack[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PACKS_STORE, 'readonly');
    const store = tx.objectStore(PACKS_STORE);
    const req = store.getAll();
    req.onsuccess = () => {
      const list = (req.result as StickerPack[]) ?? [];
      list.sort((a, b) => a.createdAt - b.createdAt);
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function putPack(pack: StickerPack): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PACKS_STORE, 'readwrite');
    tx.objectStore(PACKS_STORE).put(pack);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deletePackAndStickers(packId: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([PACKS_STORE, STICKERS_STORE], 'readwrite');
    tx.objectStore(PACKS_STORE).delete(packId);

    const stickerStore = tx.objectStore(STICKERS_STORE);
    const index = stickerStore.index('by_pack');
    const cursorReq = index.openCursor(IDBKeyRange.only(packId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllStickers(): Promise<StickerItem[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STICKERS_STORE, 'readonly');
    const req = tx.objectStore(STICKERS_STORE).getAll();
    req.onsuccess = () => {
      const list = (req.result as StickerItem[]) ?? [];
      list.sort((a, b) => b.createdAt - a.createdAt);
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function putSticker(sticker: StickerItem): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STICKERS_STORE, 'readwrite');
    tx.objectStore(STICKERS_STORE).put(sticker);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteStickerById(stickerId: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STICKERS_STORE, 'readwrite');
    tx.objectStore(STICKERS_STORE).delete(stickerId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
