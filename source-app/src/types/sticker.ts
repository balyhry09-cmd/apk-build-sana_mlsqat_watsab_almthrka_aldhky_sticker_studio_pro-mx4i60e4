export type TabId = 'studio' | 'gif' | 'packs';

export type MediaType = 'image' | 'animated-image' | 'video';

export type BrushMode = 'none' | 'erase' | 'restore';

export type StudioToolPanel = 'media' | 'ai' | 'brush' | 'outline' | 'text' | 'emoji';

export type WhatsAppTargetApp = 'both' | 'com.whatsapp' | 'com.whatsapp.w4b';

export interface TextLayer {
  id: string;
  text: string;
  fontFamily: string;
  fontSize: number;
  color: string;
  strokeColor: string;
  strokeWidth: number;
  shadow: boolean;
  x: number; // 0..512
  y: number; // 0..512
}

export interface EmojiLayer {
  id: string;
  emoji: string;
  size: number;
  x: number; // 0..512
  y: number; // 0..512
  rotation: number;
}

export interface OutlineConfig {
  enabled: boolean;
  width: number; // 0..24
  color: string;
}

export interface VideoTrimConfig {
  duration: number;
  startTime: number;
  endTime: number;
  fps: 8 | 12 | 15;
}

export interface StickerItem {
  id: string;
  packId: string;
  name: string;
  isAnimated: boolean;
  width: number;
  height: number;
  sizeBytes: number;
  createdAt: number;
  blob: Blob;
  sourceType: 'studio-image' | 'studio-video' | 'gif';
}

export type PackType = 'static' | 'animated';

export interface StickerPack {
  id: string;
  name: string;
  author: string;
  createdAt: number;
  packType?: PackType;
  trayIconBlob?: Blob | null;
}

export interface StudioImportedMedia {
  id: string;
  blob: Blob;
  name: string;
  isAnimated: boolean;
}

export interface AppSettings {
  theme: 'dark' | 'light';
  whatsappTarget: WhatsAppTargetApp;
  stickerProviderAuthority: string;
  activePackId: string;
}

export interface CapacitorFilesystemPlugin {
  writeFile: (options: {
    path: string;
    data: string;
    directory?: string;
    encoding?: string;
    recursive?: boolean;
  }) => Promise<{ uri: string }>;
  getUri?: (options: {
    path: string;
    directory?: string;
  }) => Promise<{ uri: string }>;
}

export interface CapacitorSharePlugin {
  share: (options: {
    title?: string;
    text?: string;
    url?: string;
    files?: string[];
    dialogTitle?: string;
  }) => Promise<unknown>;
}

export interface CapacitorBrowserPlugin {
  open: (options: {
    url: string;
    presentationStyle?: 'fullscreen' | 'popover';
    toolbarColor?: string;
  }) => Promise<void>;
}

export interface CapacitorClipboardPlugin {
  read: () => Promise<{ value: string; type?: string }>;
}

export interface CapacitorAppPlugin {
  addListener: (
    eventName: 'appStateChange',
    listenerFunc: (state: { isActive: boolean }) => void
  ) => Promise<{ remove: () => Promise<void> }> | { remove: () => void };
}

export interface CapacitorStickerPackStickerPayload {
  fileName: string;
  dataBase64: string;
  emojis: string[];
}

export interface CapacitorStickerPackPlugin {
  addToWhatsApp: (options: {
    identifier: string;
    name: string;
    publisher: string;
    trayImageBase64: string;
    stickers: CapacitorStickerPackStickerPayload[];
  }) => Promise<unknown>;
}

export interface CapacitorWhatsAppStickersPlugin {
  addStickerPack: (options: {
    identifier: string;
    name: string;
    authority: string;
    intentAction: string;
    targetPackage?: 'com.whatsapp' | 'com.whatsapp.w4b' | 'both';
  }) => Promise<{ launched?: boolean; target?: string }>;
}

export interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: {
    Filesystem?: CapacitorFilesystemPlugin;
    Share?: CapacitorSharePlugin;
    Browser?: CapacitorBrowserPlugin;
    Clipboard?: CapacitorClipboardPlugin;
    App?: CapacitorAppPlugin;
    StickerPack?: CapacitorStickerPackPlugin;
    WhatsAppStickers?: CapacitorWhatsAppStickersPlugin;
  };
}

declare global {
  interface Window {
    Capacitor?: CapacitorGlobal;
    WhatsAppStickerBridge?: {
      addStickerPack: (
        identifier: string,
        name: string,
        authority: string,
        targetPackage: string
      ) => void;
    };
  }
}
