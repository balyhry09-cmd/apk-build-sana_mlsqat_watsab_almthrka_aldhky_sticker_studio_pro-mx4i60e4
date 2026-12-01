import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Eraser,
  Film,
  ImagePlus,
  Loader2,
  Paintbrush,
  Pause,
  Play,
  RotateCcw,
  Save,
  Scissors,
  Smile,
  Sparkles,
  Square,
  Trash2,
  Type,
  Undo2,
  Upload,
} from 'lucide-react';
import {
  BrushMode,
  EmojiLayer,
  MediaType,
  OutlineConfig,
  StickerPack,
  StudioImportedMedia,
  StudioToolPanel,
  TextLayer,
  VideoTrimConfig,
} from '../types/sticker';
import {
  ARABIC_STICKER_FONTS,
  createDemoAnimatedVideoBlob,
  OUTLINE_COLOR_PRESETS,
  STICKER_EMOJIS,
  STUDIO_SAMPLE_TEMPLATES,
  TEXT_COLOR_PRESETS,
} from '../data/samples';
import { removeBackgroundAI } from '../services/aiSegmentation';
import { detectAnimatedImageBlob } from '../services/gifService';
import {
  exportAnimatedImageToWhatsAppWebP,
  exportStaticWhatsAppWebP,
  exportVideoToAnimatedSticker,
  fitMediaToSquareCanvas,
  loadImageElement,
  renderStickerComposition,
  renderStickerOverlayOnly,
} from '../services/stickerProcessor';
import { clampVideoTrimRange, WHATSAPP_STICKER_SIZE } from '../utils/stickerRules';

interface StudioTabProps {
  packs: StickerPack[];
  activePackId: string;
  onChangeActivePack: (packId: string) => void;
  onSaveSticker: (params: {
    blob: Blob;
    name: string;
    isAnimated: boolean;
    packId: string;
    sourceType: 'studio-image' | 'studio-video' | 'gif';
  }) => Promise<boolean | void>;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  activeEditorMedia?: StudioImportedMedia | null;
  onConsumeEditorMedia?: () => void;
}

const TOOL_TABS: Array<{
  id: StudioToolPanel;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'media', label: 'الوسائط', icon: ImagePlus },
  { id: 'ai', label: 'قص ذكي', icon: Sparkles },
  { id: 'brush', label: 'فرشاة', icon: Eraser },
  { id: 'outline', label: 'حدود', icon: Square },
  { id: 'text', label: 'نص عربي', icon: Type },
  { id: 'emoji', label: 'إيموجي', icon: Smile },
];

export const StudioTab: React.FC<StudioTabProps> = ({
  packs,
  activePackId,
  onChangeActivePack,
  onSaveSticker,
  onNotify,
  activeEditorMedia,
  onConsumeEditorMedia,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskHistoryRef = useRef<ImageData[]>([]);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const animatedBlobRef = useRef<Blob | null>(null);
  const animatedUrlRef = useRef<string | null>(null);

  const [activeTool, setActiveTool] = useState<StudioToolPanel>('ai');
  const [mediaType, setMediaType] = useState<MediaType>('image');
  const [animatedPreviewUrl, setAnimatedPreviewUrl] = useState<string | null>(null);
  const [stickerName, setStickerName] = useState('كفو والله');
  const [hasMedia, setHasMedia] = useState(false);
  const [mediaRevision, setMediaRevision] = useState(0);
  const loadRequestIdRef = useRef(0);
  const consumedEditorMediaIdRef = useRef<string | null>(null);

  // AI Background removal state
  const [aiProcessing, setAiProcessing] = useState(false);
  const [bgRemoved, setBgRemoved] = useState(false);
  const [applyAiToVideo, setApplyAiToVideo] = useState(true);
  const [featherPx, setFeatherPx] = useState(2);
  const [engineLabel, setEngineLabel] = useState<string>('');

  // Manual Brush state
  const [brushMode, setBrushMode] = useState<BrushMode>('none');
  const [brushSize, setBrushSize] = useState(28);
  const [historyDepth, setHistoryDepth] = useState(0);

  // Outline / Stroke state (enabled automatically upon background cutout)
  const [outline, setOutline] = useState<OutlineConfig>({
    enabled: false,
    width: 10,
    color: '#ffffff',
  });

  // Text & Emoji Layers
  const [textLayers, setTextLayers] = useState<TextLayer[]>([]);
  const [selectedTextId, setSelectedTextId] = useState<string | null>(null);
  const [newTextDraft, setNewTextDraft] = useState('');
  const [textFont, setTextFont] = useState('Cairo');
  const [textSize, setTextSize] = useState(56);
  const [textColor, setTextColor] = useState('#ffffff');
  const [textStrokeColor, setTextStrokeColor] = useState('#0f172a');
  const [textShadow, setTextShadow] = useState(true);

  const [emojiLayers, setEmojiLayers] = useState<EmojiLayer[]>([]);
  const [selectedEmojiId, setSelectedEmojiId] = useState<string | null>(null);

  // Video Trimmer state
  const [videoTrim, setVideoTrim] = useState<VideoTrimConfig>({
    duration: 3,
    startTime: 0,
    endTime: 3,
    fps: 12,
  });
  const [isVideoPlaying, setIsVideoPlaying] = useState(false);
  const [demoVideoBusy, setDemoVideoBusy] = useState(false);

  // Export state
  const [saving, setSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState(0);

  // Pointer interaction refs
  const isDrawingRef = useRef(false);
  const draggingLayerRef = useRef<{
    kind: 'text' | 'emoji';
    id: string;
    offsetX: number;
    offsetY: number;
  } | null>(null);

  const useLiveAnimatedImg =
    mediaType === 'animated-image' &&
    Boolean(animatedPreviewUrl) &&
    !bgRemoved &&
    brushMode === 'none' &&
    historyDepth === 0;

  const liveOutlineFilter =
    useLiveAnimatedImg && outline.enabled && outline.width > 0
      ? (() => {
          const px = Math.max(1, Math.round(outline.width * 0.55));
          const c = outline.color;
          return `drop-shadow(${px}px 0 0 ${c}) drop-shadow(-${px}px 0 0 ${c}) drop-shadow(0 ${px}px 0 ${c}) drop-shadow(0 -${px}px 0 ${c}) drop-shadow(${px}px ${px}px 0 ${c}) drop-shadow(-${px}px -${px}px 0 ${c}) drop-shadow(${px}px -${px}px 0 ${c}) drop-shadow(-${px}px ${px}px 0 ${c})`;
        })()
      : undefined;

  const clearAnimatedMedia = useCallback(() => {
    if (animatedUrlRef.current) {
      URL.revokeObjectURL(animatedUrlRef.current);
      animatedUrlRef.current = null;
    }
    animatedBlobRef.current = null;
    setAnimatedPreviewUrl(null);
  }, []);

  const redrawCanvas = useCallback(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // In live animated GIF/WebP mode, keep the canvas transparent and draw ONLY text & emoji overlays
    // while the real animated <img src={animatedPreviewUrl} /> plays smoothly underneath!
    if (useLiveAnimatedImg) {
      renderStickerOverlayOnly(ctx, {
        textLayers,
        emojiLayers,
        clearFirst: true,
      });
      return;
    }

    const baseCanvas = baseCanvasRef.current;
    if (!baseCanvas) return;

    renderStickerComposition(ctx, {
      baseCanvas,
      maskCanvas: maskCanvasRef.current,
      outline,
      textLayers,
      emojiLayers,
    });
  }, [useLiveAnimatedImg, outline, textLayers, emojiLayers]);

  useEffect(() => {
    redrawCanvas();
  }, [redrawCanvas, bgRemoved, hasMedia, mediaRevision]);

  // Load static image into the 512x512 Studio Canvas with stale-request protection
  const loadImageFromUrl = useCallback(
    async (
      url: string,
      label: string,
      options?: { defaultCaption?: string; clearLayers?: boolean }
    ): Promise<boolean> => {
      const reqId = ++loadRequestIdRef.current;
      try {
        if (videoUrlRef.current) {
          URL.revokeObjectURL(videoUrlRef.current);
          videoUrlRef.current = null;
        }
        clearAnimatedMedia();
        const img = await loadImageElement(url);
        if (reqId !== loadRequestIdRef.current) {
          return false;
        }

        const fitted = fitMediaToSquareCanvas(img, WHATSAPP_STICKER_SIZE, 28);
        baseCanvasRef.current = fitted;
        maskCanvasRef.current = null;
        maskHistoryRef.current = [];
        setHistoryDepth(0);
        setMediaType('image');
        setBgRemoved(false);
        setEngineLabel('');
        setBrushMode('none');
        setStickerName(label);
        setHasMedia(true);

        let nextTextLayers = textLayers;
        let nextEmojiLayers = emojiLayers;

        if (options?.defaultCaption) {
          const initialLayer: TextLayer = {
            id: 'txt-initial',
            text: options.defaultCaption,
            fontFamily: 'Cairo',
            fontSize: 54,
            color: '#ffffff',
            strokeColor: '#0f172a',
            strokeWidth: 4,
            shadow: true,
            x: 256,
            y: 446,
          };
          nextTextLayers = [initialLayer];
          setTextLayers(nextTextLayers);
          setSelectedTextId(initialLayer.id);
        } else if (options?.clearLayers) {
          nextTextLayers = [];
          nextEmojiLayers = [];
          setTextLayers([]);
          setEmojiLayers([]);
          setSelectedTextId(null);
          setSelectedEmojiId(null);
        }

        const canvas = previewCanvasRef.current;
        if (canvas && baseCanvasRef.current) {
          const ctx = canvas.getContext('2d');
          if (ctx) {
            renderStickerComposition(ctx, {
              baseCanvas: baseCanvasRef.current,
              maskCanvas: null,
              outline,
              textLayers: nextTextLayers,
              emojiLayers: nextEmojiLayers,
            });
          }
        }
        setMediaRevision((r) => r + 1);
        return true;
      } catch {
        if (reqId === loadRequestIdRef.current) {
          onNotify('تعذر تحميل الصورة في الاستوديو', 'error');
        }
        return false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clearAnimatedMedia, onNotify]
  );

  // Load animated GIF / Animated WebP Blob into Live Studio Mode (<img> animation + transparent Overlay Canvas)
  const loadAnimatedImageBlob = useCallback(
    async (
      blob: Blob,
      label: string,
      options?: { clearLayers?: boolean }
    ): Promise<boolean> => {
      const reqId = ++loadRequestIdRef.current;
      const liveUrl = URL.createObjectURL(blob);
      try {
        if (videoUrlRef.current) {
          URL.revokeObjectURL(videoUrlRef.current);
          videoUrlRef.current = null;
        }
        const img = await loadImageElement(liveUrl);
        if (reqId !== loadRequestIdRef.current) {
          URL.revokeObjectURL(liveUrl);
          return false;
        }

        if (animatedUrlRef.current) {
          URL.revokeObjectURL(animatedUrlRef.current);
        }
        animatedUrlRef.current = liveUrl;
        animatedBlobRef.current = blob;
        setAnimatedPreviewUrl(liveUrl);

        // Keep frame 0 in baseCanvasRef so AI Background Removal / Brush preview works seamlessly too
        baseCanvasRef.current = fitMediaToSquareCanvas(img, WHATSAPP_STICKER_SIZE, 28);
        maskCanvasRef.current = null;
        maskHistoryRef.current = [];
        setHistoryDepth(0);
        setMediaType('animated-image');
        setBgRemoved(false);
        setEngineLabel('');
        setBrushMode('none');
        setStickerName(label);
        setHasMedia(true);

        if (options?.clearLayers) {
          setTextLayers([]);
          setEmojiLayers([]);
          setSelectedTextId(null);
          setSelectedEmojiId(null);
        }

        // Clear overlay canvas immediately so animated <img> underneath shines through cleanly
        const canvas = previewCanvasRef.current;
        if (canvas) {
          const ctx = canvas.getContext('2d');
          ctx?.clearRect(0, 0, canvas.width, canvas.height);
        }
        setMediaRevision((r) => r + 1);
        return true;
      } catch {
        URL.revokeObjectURL(liveUrl);
        if (reqId === loadRequestIdRef.current) {
          onNotify('تعذر تحميل الصورة المتحركة في الاستوديو', 'error');
        }
        return false;
      }
    },
    [onNotify]
  );

  // On mount, only load the starter template if no imported GIPHY/external media is queued
  useEffect(() => {
    if (!activeEditorMedia) {
      const first = STUDIO_SAMPLE_TEMPLATES[0];
      void loadImageFromUrl(first.src, first.title, {
        defaultCaption: first.defaultCaption,
      });
    }
    return () => {
      if (videoUrlRef.current) {
        URL.revokeObjectURL(videoUrlRef.current);
      }
      if (animatedUrlRef.current) {
        URL.revokeObjectURL(animatedUrlRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load activeEditorMedia imported from GIPHY / Quick Paste directly onto the 512x512 Studio stage
  useEffect(() => {
    if (!activeEditorMedia) return;
    if (consumedEditorMediaIdRef.current === activeEditorMedia.id) return;
    consumedEditorMediaIdRef.current = activeEditorMedia.id;

    const mediaToLoad = activeEditorMedia;

    const loadMedia = async () => {
      const isAnim =
        mediaToLoad.isAnimated || (await detectAnimatedImageBlob(mediaToLoad.blob));

      if (isAnim) {
        const ok = await loadAnimatedImageBlob(mediaToLoad.blob, mediaToLoad.name, {
          clearLayers: true,
        });
        if (ok) {
          setActiveTool('ai');
          onNotify(
            `تم فتح الملصق المتحرك "${mediaToLoad.name}" بحركته الكاملة — أضف النص أو الحدود واحفظه كملصق WebP متحرك`,
            'success'
          );
        }
      } else {
        const objectUrl = URL.createObjectURL(mediaToLoad.blob);
        try {
          const ok = await loadImageFromUrl(objectUrl, mediaToLoad.name, {
            clearLayers: true,
          });
          if (ok) {
            setActiveTool('ai');
            onNotify(
              `تم فتح "${mediaToLoad.name}" في استوديو القص — يمكنك التعديل وإضافة النص والحدود الآن`,
              'success'
            );
          }
        } finally {
          URL.revokeObjectURL(objectUrl);
        }
      }
      onConsumeEditorMedia?.();
    };

    void loadMedia();
  }, [
    activeEditorMedia,
    loadAnimatedImageBlob,
    loadImageFromUrl,
    onConsumeEditorMedia,
    onNotify,
  ]);

  // Video live preview loop synced with trim start/end
  useEffect(() => {
    if (mediaType !== 'video') return;
    const video = videoRef.current;
    if (!video) return;

    let rafId = 0;
    const renderFrame = () => {
      if (video.readyState >= 2) {
        if (!video.paused && video.currentTime >= videoTrim.endTime) {
          video.currentTime = videoTrim.startTime;
        }
        baseCanvasRef.current = fitMediaToSquareCanvas(video, WHATSAPP_STICKER_SIZE, 28);
        redrawCanvas();
      }
      if (isVideoPlaying) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    if (isVideoPlaying) {
      rafId = requestAnimationFrame(renderFrame);
    } else if (video.readyState >= 2) {
      baseCanvasRef.current = fitMediaToSquareCanvas(video, WHATSAPP_STICKER_SIZE, 28);
      redrawCanvas();
    }

    return () => cancelAnimationFrame(rafId);
  }, [mediaType, isVideoPlaying, videoTrim.startTime, videoTrim.endTime, redrawCanvas]);

  const loadVideoBlob = useCallback(
    (blob: Blob, name: string) => {
      clearAnimatedMedia();
      if (videoUrlRef.current) {
        URL.revokeObjectURL(videoUrlRef.current);
      }
      const url = URL.createObjectURL(blob);
      videoUrlRef.current = url;
      setMediaType('video');
      setStickerName(name);
      setBgRemoved(false);
      maskCanvasRef.current = null;
      maskHistoryRef.current = [];
      setHistoryDepth(0);
      setBrushMode('none');
      setHasMedia(true);
      setActiveTool('media');

      requestAnimationFrame(() => {
        const video = videoRef.current;
        if (!video) return;
        video.src = url;
        video.muted = true;
        video.playsInline = true;
        video.load();
        video.onloadedmetadata = () => {
          const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 3;
          const clamped = clampVideoTrimRange(0, Math.min(dur, 4), dur);
          setVideoTrim({
            duration: dur,
            startTime: clamped.startTime,
            endTime: clamped.endTime,
            fps: 12,
          });
          video.currentTime = clamped.startTime;
        };
        video.onloadeddata = () => {
          baseCanvasRef.current = fitMediaToSquareCanvas(video, WHATSAPP_STICKER_SIZE, 28);
          redrawCanvas();
        };
      });
    },
    [clearAnimatedMedia, redrawCanvas]
  );

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    const cleanTitle = file.name.replace(/\.[^/.]+$/, '').slice(0, 28) || 'ملصق جديد';

    if (file.type.startsWith('video/')) {
      loadVideoBlob(file, cleanTitle);
      onNotify('تم استيراد الفيديو — استخدم أداة القص الزمني لتحديد المقطع (1-5 ثوانٍ)', 'info');
      return;
    }

    if (file.type.startsWith('image/')) {
      const isAnim =
        file.type === 'image/gif' || file.type === 'image/webp'
          ? await detectAnimatedImageBlob(file)
          : false;

      if (isAnim) {
        const ok = await loadAnimatedImageBlob(file, cleanTitle);
        if (ok) {
          setActiveTool('text');
          onNotify(
            'تم استيراد الصورة المتحركة بكامل حركتها — أضف النصوص أو الحدود ثم احفظها كملصق متحرك',
            'success'
          );
        }
        return;
      }

      const url = URL.createObjectURL(file);
      await loadImageFromUrl(url, cleanTitle);
      URL.revokeObjectURL(url);
      setActiveTool('ai');
      onNotify('تم استيراد الصورة بنجاح — يمكنك إزالة الخلفية الآن', 'success');
      return;
    }

    onNotify('صيغة الملف غير مدعومة، يرجى اختيار صورة أو فيديو', 'error');
  };

  const handleLoadDemoVideo = async () => {
    if (demoVideoBusy) return;
    setDemoVideoBusy(true);
    try {
      const blob = await createDemoAnimatedVideoBlob();
      if (!blob) {
        onNotify('متصفحك لا يدعم تسجيل الفيديو التجريبي، يمكنك رفع ملف MP4 مباشرة', 'error');
        return;
      }
      loadVideoBlob(blob, 'ملصق تهنئة متحرك');
      onNotify('تم تجهيز مقطع فيديو تجريبي في أداة القص الزمني', 'success');
    } catch {
      onNotify('تعذر إنشاء الفيديو التجريبي', 'error');
    } finally {
      setDemoVideoBusy(false);
    }
  };

  const handleRunAiBgRemoval = async () => {
    const baseCanvas = baseCanvasRef.current;
    if (!baseCanvas || aiProcessing) return;

    setAiProcessing(true);
    try {
      const result = await removeBackgroundAI(baseCanvas, featherPx);
      maskCanvasRef.current = result.maskCanvas;
      maskHistoryRef.current = [];
      setHistoryDepth(0);
      setBgRemoved(true);
      setOutline((prev) => ({ ...prev, enabled: true, color: prev.color || '#ffffff' }));
      setEngineLabel('Google MediaPipe Selfie Segmentation (AI)');
      redrawCanvas();
      onNotify(
        'تم عزل الشخص بنجاح عبر MediaPipe AI مع تنعيم الحواف وحدود بيضاء',
        'success'
      );
    } catch {
      onNotify(
        'تعذر تحميل نموذج MediaPipe AI — تأكد من الاتصال بالإنترنت ثم حاول مرة أخرى',
        'error'
      );
    } finally {
      setAiProcessing(false);
    }
  };

  const handleRestoreBackground = () => {
    maskCanvasRef.current = null;
    maskHistoryRef.current = [];
    setHistoryDepth(0);
    setBgRemoved(false);
    setEngineLabel('');
    redrawCanvas();
  };

  // Ensure an editable opaque mask exists before brushing
  const ensureMaskCanvas = (): HTMLCanvasElement => {
    if (!maskCanvasRef.current) {
      const mask = document.createElement('canvas');
      mask.width = WHATSAPP_STICKER_SIZE;
      mask.height = WHATSAPP_STICKER_SIZE;
      const ctx = mask.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, WHATSAPP_STICKER_SIZE, WHATSAPP_STICKER_SIZE);
      }
      maskCanvasRef.current = mask;
    }
    return maskCanvasRef.current;
  };

  const pushMaskUndoSnapshot = () => {
    const mask = ensureMaskCanvas();
    const ctx = mask.getContext('2d');
    if (!ctx) return;
    const snap = ctx.getImageData(0, 0, WHATSAPP_STICKER_SIZE, WHATSAPP_STICKER_SIZE);
    maskHistoryRef.current = [...maskHistoryRef.current.slice(-14), snap];
    setHistoryDepth(maskHistoryRef.current.length);
  };

  const handleUndoBrush = () => {
    const mask = maskCanvasRef.current;
    if (!mask || maskHistoryRef.current.length === 0) return;
    const prev = maskHistoryRef.current.pop();
    setHistoryDepth(maskHistoryRef.current.length);
    if (prev) {
      const ctx = mask.getContext('2d');
      ctx?.putImageData(prev, 0, 0);
      redrawCanvas();
    }
  };

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return { x: 256, y: 256 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * WHATSAPP_STICKER_SIZE,
      y: ((e.clientY - rect.top) / rect.height) * WHATSAPP_STICKER_SIZE,
    };
  };

  const paintBrushAt = (x: number, y: number) => {
    const mask = ensureMaskCanvas();
    const ctx = mask.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, brushSize / 2, 0, Math.PI * 2);
    if (brushMode === 'erase') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#ffffff';
    }
    ctx.fill();
    ctx.restore();
    redrawCanvas();
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getCanvasPoint(e);

    if (brushMode !== 'none') {
      pushMaskUndoSnapshot();
      isDrawingRef.current = true;
      paintBrushAt(pt.x, pt.y);
      return;
    }

    // Check hit on text layers (top-most first)
    for (let i = textLayers.length - 1; i >= 0; i--) {
      const layer = textLayers[i];
      if (Math.abs(pt.x - layer.x) < 150 && Math.abs(pt.y - layer.y) < layer.fontSize * 0.8) {
        setSelectedTextId(layer.id);
        draggingLayerRef.current = {
          kind: 'text',
          id: layer.id,
          offsetX: pt.x - layer.x,
          offsetY: pt.y - layer.y,
        };
        return;
      }
    }

    // Check hit on emoji layers
    for (let i = emojiLayers.length - 1; i >= 0; i--) {
      const item = emojiLayers[i];
      if (Math.hypot(pt.x - item.x, pt.y - item.y) < item.size * 0.65) {
        setSelectedEmojiId(item.id);
        draggingLayerRef.current = {
          kind: 'emoji',
          id: item.id,
          offsetX: pt.x - item.x,
          offsetY: pt.y - item.y,
        };
        return;
      }
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getCanvasPoint(e);

    if (isDrawingRef.current && brushMode !== 'none') {
      paintBrushAt(pt.x, pt.y);
      return;
    }

    const drag = draggingLayerRef.current;
    if (!drag) return;

    const nx = Math.max(24, Math.min(WHATSAPP_STICKER_SIZE - 24, pt.x - drag.offsetX));
    const ny = Math.max(24, Math.min(WHATSAPP_STICKER_SIZE - 24, pt.y - drag.offsetY));

    if (drag.kind === 'text') {
      setTextLayers((prev) =>
        prev.map((l) => (l.id === drag.id ? { ...l, x: nx, y: ny } : l))
      );
    } else {
      setEmojiLayers((prev) =>
        prev.map((em) => (em.id === drag.id ? { ...em, x: nx, y: ny } : em))
      );
    }
  };

  const handleCanvasPointerUp = () => {
    isDrawingRef.current = false;
    draggingLayerRef.current = null;
  };

  const handleAddTextLayer = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newTextDraft.trim();
    if (!cleaned) {
      onNotify('اكتب النص العربي أولاً قبل الإضافة', 'error');
      return;
    }
    const created: TextLayer = {
      id: `txt-${Date.now()}`,
      text: cleaned,
      fontFamily: textFont,
      fontSize: textSize,
      color: textColor,
      strokeColor: textStrokeColor,
      strokeWidth: 4,
      shadow: textShadow,
      x: 256,
      y: textLayers.length === 0 ? 440 : 96,
    };
    setTextLayers((prev) => [...prev, created]);
    setSelectedTextId(created.id);
    setNewTextDraft('');
    setBrushMode('none');
  };

  const selectedTextLayer = textLayers.find((t) => t.id === selectedTextId) ?? null;

  const updateSelectedText = (patch: Partial<TextLayer>) => {
    if (!selectedTextId) return;
    setTextLayers((prev) =>
      prev.map((l) => (l.id === selectedTextId ? { ...l, ...patch } : l))
    );
  };

  const handleAddEmoji = (emoji: string) => {
    const created: EmojiLayer = {
      id: `em-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      emoji,
      size: 92,
      x: 110 + ((emojiLayers.length * 70) % 280),
      y: 110 + ((emojiLayers.length * 50) % 220),
      rotation: 0,
    };
    setEmojiLayers((prev) => [...prev, created]);
    setSelectedEmojiId(created.id);
    setBrushMode('none');
  };

  const selectedEmojiLayer = emojiLayers.find((em) => em.id === selectedEmojiId) ?? null;

  const handleTogglePlayVideo = () => {
    const video = videoRef.current;
    if (!video) return;
    if (isVideoPlaying) {
      video.pause();
      setIsVideoPlaying(false);
    } else {
      if (video.currentTime < videoTrim.startTime || video.currentTime >= videoTrim.endTime) {
        video.currentTime = videoTrim.startTime;
      }
      video.play().catch(() => undefined);
      setIsVideoPlaying(true);
    }
  };

  const handleUpdateTrimStart = (val: number) => {
    const clamped = clampVideoTrimRange(val, videoTrim.endTime, videoTrim.duration);
    setVideoTrim((prev) => ({ ...prev, ...clamped }));
    if (videoRef.current) {
      videoRef.current.currentTime = clamped.startTime;
    }
  };

  const handleUpdateTrimEnd = (val: number) => {
    const clamped = clampVideoTrimRange(videoTrim.startTime, val, videoTrim.duration);
    setVideoTrim((prev) => ({ ...prev, ...clamped }));
    if (videoRef.current) {
      videoRef.current.currentTime = clamped.endTime;
    }
  };

  const handleSaveToPack = async () => {
    if (!hasMedia || saving) return;
    setSaving(true);
    setSaveProgress(10);

    try {
      const cleanName = stickerName.trim() || 'ملصق جديد';

      if (mediaType === 'animated-image' && animatedBlobRef.current) {
        const exported = await exportAnimatedImageToWhatsAppWebP({
          sourceBlob: animatedBlobRef.current,
          applyAiBgRemoval: bgRemoved,
          staticMaskCanvas: !bgRemoved ? maskCanvasRef.current : null,
          featherPx,
          outline,
          textLayers,
          emojiLayers,
          onProgress: (p) => setSaveProgress(p),
        });

        const saved = await onSaveSticker({
          blob: exported.blob,
          name: cleanName,
          isAnimated: exported.frameCount > 1,
          packId: activePackId,
          sourceType: 'gif',
        });

        if (saved !== false) {
          const sizeKb = (exported.blob.size / 1024).toFixed(1);
          onNotify(
            `تم حفظ الملصق المتحرك "${cleanName}" (${exported.frameCount} إطار · ${sizeKb} KB · WebP 512×512)`,
            'success'
          );
        }
      } else if (mediaType === 'video' && videoRef.current) {
        setIsVideoPlaying(false);
        const animatedBlob = await exportVideoToAnimatedSticker({
          videoElement: videoRef.current,
          trim: videoTrim,
          applyAiBgRemoval: applyAiToVideo,
          featherPx,
          outline,
          textLayers,
          emojiLayers,
          onProgress: (p) => setSaveProgress(p),
        });

        const saved = await onSaveSticker({
          blob: animatedBlob,
          name: cleanName,
          isAnimated: true,
          packId: activePackId,
          sourceType: 'studio-video',
        });

        if (saved !== false) {
          const sizeKb = (animatedBlob.size / 1024).toFixed(1);
          onNotify(`تم حفظ الملصق المتحرك "${cleanName}" (${sizeKb} KB · WebP 512×512)`, 'success');
        }
      } else if (previewCanvasRef.current) {
        redrawCanvas();
        setSaveProgress(55);
        const staticBlob = await exportStaticWhatsAppWebP(previewCanvasRef.current);
        setSaveProgress(95);

        const saved = await onSaveSticker({
          blob: staticBlob,
          name: cleanName,
          isAnimated: false,
          packId: activePackId,
          sourceType: 'studio-image',
        });

        if (saved !== false) {
          const sizeKb = (staticBlob.size / 1024).toFixed(1);
          onNotify(`تم حفظ الملصق "${cleanName}" (${sizeKb} KB · WebP 512×512)`, 'success');
        }
      }
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'حدث خطأ أثناء تصدير الملصق',
        'error'
      );
    } finally {
      setSaving(false);
      setSaveProgress(0);
    }
  };

  return (
    <section className="max-w-7xl mx-auto px-4 md:px-6 pt-3 pb-24 md:pb-10">
      {/* Hidden native file input & video decoding element */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/gif,image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm"
        onChange={handleFileChange}
        className="hidden"
        aria-label="استيراد صورة أو فيديو"
      />
      <video ref={videoRef} muted playsInline className="hidden" />

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_420px] gap-5 items-start">
        {/* Right/Primary Column (RTL): Interactive 512x512 Sticker Stage */}
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="font-display text-xl md:text-2xl font-extrabold text-slate-900 dark:text-white">
                استوديو تصميم الملصقات
              </h1>
              <p className="text-xs md:text-sm text-slate-500 dark:text-slate-400 tabular-nums">
                مقاس واتساب الرسمي 512×512 ·{' '}
                {mediaType === 'video' || mediaType === 'animated-image'
                  ? 'ملصق متحرك < 500 KB'
                  : 'ملصق شفاف < 100 KB'}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }}
                className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs md:text-sm font-bold flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                <span>استيراد صورة / فيديو</span>
              </button>
            </div>
          </div>

          {/* 512x512 Live Canvas Stage */}
          <div className="rounded-3xl bg-white dark:bg-[#131A22] border border-slate-200 dark:border-slate-800 p-3 md:p-5">
            <div className="relative mx-auto w-full max-w-[285px] sm:max-w-[360px] lg:max-w-[430px] aspect-square rounded-2xl overflow-hidden sticker-checkerboard border border-slate-300/70 dark:border-slate-700/80 shadow-inner">
              {/* Live Animated GIF / WebP Layer underneath the transparent Overlay Canvas */}
              {useLiveAnimatedImg && animatedPreviewUrl && (
                <img
                  src={animatedPreviewUrl}
                  alt={stickerName}
                  data-testid="studio-animated-preview"
                  style={liveOutlineFilter ? { filter: liveOutlineFilter } : undefined}
                  className="absolute inset-0 w-full h-full object-contain p-[5.47%] pointer-events-none select-none"
                />
              )}

              <canvas
                ref={previewCanvasRef}
                data-testid="studio-canvas"
                width={WHATSAPP_STICKER_SIZE}
                height={WHATSAPP_STICKER_SIZE}
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={handleCanvasPointerUp}
                onPointerCancel={handleCanvasPointerUp}
                className={`relative z-10 w-full h-full touch-none select-none ${
                  brushMode !== 'none' ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'
                }`}
              />

              {aiProcessing && (
                <div className="absolute inset-0 z-20 bg-slate-950/70 backdrop-blur-sm flex flex-col items-center justify-center gap-3 text-white p-4 text-center">
                  <Loader2 className="w-8 h-8 text-emerald-400 animate-spin" />
                  <p className="font-display font-bold text-sm">
                    جاري عزل العنصر بالذكاء الاصطناعي...
                  </p>
                </div>
              )}
            </div>

            {/* Canvas contextual hint bar */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>
                {brushMode === 'erase'
                  ? 'وضع الممحاة نشط: اسحب بإصبعك لمسح الزوائد'
                  : brushMode === 'restore'
                  ? 'وضع الاستعادة نشط: اسحب لاسترجاع الأجزاء الممسوحة'
                  : 'اسحب النصوص أو الإيموجي مباشرة على اللوحة لتحريكها'}
              </span>
              {mediaType === 'animated-image' && !engineLabel && (
                <span
                  data-testid="studio-animated-badge"
                  className="font-semibold text-emerald-600 dark:text-emerald-400"
                >
                  حركة حية · تصدير Animated WebP 512×512
                </span>
              )}
              {engineLabel && (
                <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                  {engineLabel}
                </span>
              )}
            </div>

            {/* Inline Video Trimmer (visible immediately when video is loaded) */}
            {mediaType === 'video' && (
              <div
                data-testid="video-trimmer"
                className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        handleTogglePlayVideo();
                      }}
                      aria-label={isVideoPlaying ? 'إيقاف المعاينة' : 'تشغيل معاينة الفيديو'}
                      className="min-h-[44px] min-w-[44px] rounded-xl bg-emerald-600 text-white flex items-center justify-center hover:bg-emerald-500 cursor-pointer"
                    >
                      {isVideoPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                    </button>
                    <div>
                      <p className="text-sm font-bold text-slate-900 dark:text-white">
                        قص الفيديو الزمني (1–5 ثوانٍ)
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        من {videoTrim.startTime.toFixed(1)}ث إلى {videoTrim.endTime.toFixed(1)}ث · المدة:{' '}
                        {(videoTrim.endTime - videoTrim.startTime).toFixed(1)}ث
                      </p>
                    </div>
                  </div>

                  {/* FPS Selector */}
                  <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800">
                    {([8, 12, 15] as const).map((fpsVal) => (
                      <button
                        key={fpsVal}
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          setVideoTrim((prev) => ({ ...prev, fps: fpsVal }));
                        }}
                        className={`min-h-[36px] px-2.5 rounded-lg text-xs font-bold tabular-nums transition-colors cursor-pointer ${
                          videoTrim.fps === fpsVal
                            ? 'bg-emerald-600 text-white'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {fpsVal} FPS
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="trim-start-range"
                      className="flex justify-between text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1"
                    >
                      <span>بداية المقطع</span>
                      <span className="tabular-nums">{videoTrim.startTime.toFixed(1)}s</span>
                    </label>
                    <input
                      id="trim-start-range"
                      type="range"
                      min={0}
                      max={Math.max(0.5, videoTrim.duration - 0.5)}
                      step={0.1}
                      value={videoTrim.startTime}
                      onChange={(e) => handleUpdateTrimStart(Number(e.target.value))}
                      className="w-full accent-emerald-500 cursor-pointer"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="trim-end-range"
                      className="flex justify-between text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1"
                    >
                      <span>نهاية المقطع</span>
                      <span className="tabular-nums">{videoTrim.endTime.toFixed(1)}s</span>
                    </label>
                    <input
                      id="trim-end-range"
                      type="range"
                      min={0.5}
                      max={videoTrim.duration}
                      step={0.1}
                      value={videoTrim.endTime}
                      onChange={(e) => handleUpdateTrimEnd(Number(e.target.value))}
                      className="w-full accent-emerald-500 cursor-pointer"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyAiToVideo}
                    onChange={(e) => setApplyAiToVideo(e.target.checked)}
                    className="w-4 h-4 accent-emerald-600 rounded"
                  />
                  <span>تطبيق إزالة الخلفية بالذكاء الاصطناعي على إطارات الفيديو تلقائياً</span>
                </label>
              </div>
            )}
          </div>
        </div>

        {/* Left/Inspector Column (RTL): Studio Tools + Save Action */}
        <div className="rounded-3xl bg-white dark:bg-[#131A22] border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col">
          {/* Tool Switcher Strip */}
          <div
            role="tablist"
            aria-label="أدوات التصميم"
            className="grid grid-cols-6 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D131A]"
          >
            {TOOL_TABS.map((tool) => {
              const Icon = tool.icon;
              const active = activeTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={(e) => {
                    e.preventDefault();
                    setActiveTool(tool.id);
                    if (tool.id !== 'brush') {
                      setBrushMode('none');
                    }
                  }}
                  className={`min-h-[56px] flex flex-col items-center justify-center gap-1 px-1 text-[11px] font-bold transition-colors cursor-pointer relative ${
                    active
                      ? 'text-emerald-600 dark:text-emerald-400 bg-white dark:bg-[#131A22]'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" />
                  <span className="whitespace-nowrap">{tool.label}</span>
                  {active && (
                    <span className="absolute bottom-0 right-2 left-2 h-0.5 bg-emerald-500 rounded-full" />
                  )}
                </button>
              );
            })}
          </div>

          {/* Active Tool Panel Body */}
          <div className="p-4 md:p-5 space-y-4">
            {/* 1. MEDIA IMPORT & TEMPLATES */}
            {activeTool === 'media' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }}
                    className="min-h-[48px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    <span>رفع من الجهاز</span>
                  </button>

                  <button
                    type="button"
                    disabled={demoVideoBusy}
                    onClick={(e) => {
                      e.preventDefault();
                      handleLoadDemoVideo();
                    }}
                    className="min-h-[48px] px-3 rounded-xl border border-emerald-500/50 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {demoVideoBusy ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Film className="w-4 h-4" />
                    )}
                    <span>تجربة فيديو متحرك</span>
                  </button>
                </div>

                <div>
                  <p className="text-xs font-bold text-slate-600 dark:text-slate-400 mb-2.5">
                    قوالب جاهزة للتجربة الفورية
                  </p>
                  <div className="grid grid-cols-3 gap-2.5">
                    {STUDIO_SAMPLE_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          void loadImageFromUrl(tpl.src, tpl.title, {
                            defaultCaption: tpl.defaultCaption,
                          });
                        }}
                        className="group rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 hover:border-emerald-500 bg-slate-50 dark:bg-[#0B0F14] text-right transition-colors cursor-pointer"
                      >
                        <div className="aspect-square overflow-hidden">
                          <img
                            src={tpl.src}
                            alt={tpl.title}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                          />
                        </div>
                        <div className="p-1.5">
                          <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                            {tpl.title}
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* 2. AI BACKGROUND REMOVER */}
            {activeTool === 'ai' && (
              <div className="space-y-4">
                <div>
                  <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                    عزل الأشخاص بالذكاء الاصطناعي (MediaPipe AI)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                    يستخدم نموذج Google MediaPipe Selfie Segmenter لعزل الرأس والوجه والشعر والملابس بدقة عالية مع تنعيم 2px وحدود بيضاء تلقائية للصور والفيديو.
                  </p>
                </div>

                <button
                  type="button"
                  disabled={aiProcessing || !hasMedia}
                  onClick={(e) => {
                    e.preventDefault();
                    handleRunAiBgRemoval();
                  }}
                  className="w-full min-h-[48px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  {aiProcessing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>جاري العزل الذكي...</span>
                    </>
                  ) : (
                    <>
                      <Scissors className="w-4 h-4" />
                      <span>إزالة الخلفية بالذكاء الاصطناعي</span>
                    </>
                  )}
                </button>

                <div>
                  <label
                    htmlFor="feather-slider"
                    className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    <span>نعومة الحواف (Smooth Feathering)</span>
                    <span className="tabular-nums">{featherPx.toFixed(1)} px</span>
                  </label>
                  <input
                    id="feather-slider"
                    type="range"
                    min={0}
                    max={5}
                    step={0.5}
                    value={featherPx}
                    onChange={(e) => setFeatherPx(Number(e.target.value))}
                    className="w-full accent-emerald-500 cursor-pointer"
                  />
                </div>

                {bgRemoved && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      handleRestoreBackground();
                    }}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold flex items-center justify-center gap-2 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>استرجاع الخلفية الأصلية</span>
                  </button>
                )}
              </div>
            )}

            {/* 3. MANUAL BRUSH (ERASE / RESTORE) */}
            {activeTool === 'brush' && (
              <div className="space-y-4">
                <div>
                  <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                    فرشاة التعديل اليدوي
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    استخدم الممحاة لإزالة أي جزء زائد أو الاستعادة لإرجاع التفاصيل الدقيقة بإصبعك.
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      setBrushMode('erase');
                    }}
                    className={`min-h-[46px] rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 border transition-colors cursor-pointer ${
                      brushMode === 'erase'
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <Eraser className="w-4 h-4" />
                    <span>ممحاة</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      setBrushMode('restore');
                    }}
                    className={`min-h-[46px] rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 border transition-colors cursor-pointer ${
                      brushMode === 'restore'
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <Paintbrush className="w-4 h-4" />
                    <span>استعادة</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      setBrushMode('none');
                    }}
                    className={`min-h-[46px] rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 border transition-colors cursor-pointer ${
                      brushMode === 'none'
                        ? 'bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 border-transparent'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <Check className="w-4 h-4" />
                    <span>إنهاء</span>
                  </button>
                </div>

                <div>
                  <label
                    htmlFor="brush-size-slider"
                    className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    <span>حجم الفرشاة</span>
                    <span className="tabular-nums">{brushSize} px</span>
                  </label>
                  <input
                    id="brush-size-slider"
                    type="range"
                    min={8}
                    max={80}
                    value={brushSize}
                    onChange={(e) => setBrushSize(Number(e.target.value))}
                    className="w-full accent-emerald-500 cursor-pointer"
                  />
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={historyDepth === 0}
                    onClick={(e) => {
                      e.preventDefault();
                      handleUndoBrush();
                    }}
                    className="flex-1 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer"
                  >
                    <Undo2 className="w-4 h-4" />
                    <span>تراجع ({historyDepth})</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      handleRestoreBackground();
                    }}
                    className="flex-1 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>مسح التعديلات</span>
                  </button>
                </div>
              </div>
            )}

            {/* 4. STICKER OUTLINE / STROKE */}
            {activeTool === 'outline' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                      حدود الملصق (Sticker Outline)
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      إطار أبيض أو ملون حول العنصر المفرّغ كملصقات تليجرام وواتساب
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={outline.enabled}
                    aria-label="تفعيل حدود الملصق"
                    onClick={(e) => {
                      e.preventDefault();
                      setOutline((prev) => ({ ...prev, enabled: !prev.enabled }));
                    }}
                    className={`w-12 h-7 rounded-full transition-colors p-1 cursor-pointer shrink-0 ${
                      outline.enabled ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                        outline.enabled ? '-translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div>
                  <label
                    htmlFor="outline-width-slider"
                    className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    <span>سُمك الحد</span>
                    <span className="tabular-nums">{outline.width} px</span>
                  </label>
                  <input
                    id="outline-width-slider"
                    type="range"
                    min={0}
                    max={24}
                    value={outline.width}
                    onChange={(e) =>
                      setOutline((prev) => ({
                        ...prev,
                        enabled: true,
                        width: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-emerald-500 cursor-pointer"
                  />
                </div>

                <div>
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                    لون الحدود
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    {OUTLINE_COLOR_PRESETS.map((preset) => (
                      <button
                        key={preset.value}
                        type="button"
                        aria-label={`لون الحد ${preset.label}`}
                        onClick={(e) => {
                          e.preventDefault();
                          setOutline((prev) => ({
                            ...prev,
                            enabled: true,
                            color: preset.value,
                          }));
                        }}
                        style={{ backgroundColor: preset.value }}
                        className={`w-9 h-9 rounded-full border-2 cursor-pointer transition-transform ${
                          outline.color === preset.value
                            ? 'border-emerald-500 scale-110'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      />
                    ))}
                    <label className="w-9 h-9 rounded-full border border-slate-300 dark:border-slate-600 overflow-hidden cursor-pointer flex items-center justify-center text-[10px] font-bold">
                      <input
                        type="color"
                        aria-label="اختيار لون مخصص للحدود"
                        value={outline.color}
                        onChange={(e) =>
                          setOutline((prev) => ({
                            ...prev,
                            enabled: true,
                            color: e.target.value,
                          }))
                        }
                        className="w-12 h-12 cursor-pointer"
                      />
                    </label>
                  </div>
                </div>
              </div>
            )}

            {/* 5. ARABIC TEXT DECORATION */}
            {activeTool === 'text' && (
              <div className="space-y-4">
                <form onSubmit={handleAddTextLayer} className="flex gap-2">
                  <input
                    type="text"
                    value={newTextDraft}
                    onChange={(e) => setNewTextDraft(e.target.value)}
                    placeholder="اكتب نصاً عربياً مضحكاً..."
                    aria-label="نص الملصق العربي"
                    className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                  />
                  <button
                    type="submit"
                    className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                  >
                    إضافة
                  </button>
                </form>

                {/* Active Text Layers List */}
                {textLayers.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      النصوص على الملصق (اضغط للتعديل أو اسحبها على اللوحة)
                    </p>
                    <div className="space-y-1.5">
                      {textLayers.map((layer) => (
                        <div
                          key={layer.id}
                          className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border ${
                            selectedTextId === layer.id
                              ? 'border-emerald-500 bg-emerald-500/10'
                              : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              setSelectedTextId(layer.id);
                            }}
                            className="flex-1 text-right text-sm font-bold text-slate-900 dark:text-white truncate cursor-pointer"
                          >
                            {layer.text}
                          </button>
                          <button
                            type="button"
                            aria-label={`حذف النص ${layer.text}`}
                            onClick={(e) => {
                              e.preventDefault();
                              setTextLayers((prev) => prev.filter((t) => t.id !== layer.id));
                              if (selectedTextId === layer.id) setSelectedTextId(null);
                            }}
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Font selector */}
                <div>
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    الخط العربي
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {ARABIC_STICKER_FONTS.map((f) => {
                      const activeFont = selectedTextLayer?.fontFamily ?? textFont;
                      const isSel = activeFont === f.id;
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            setTextFont(f.id);
                            updateSelectedText({ fontFamily: f.id });
                          }}
                          style={{ fontFamily: `"${f.id}", sans-serif` }}
                          className={`min-h-[40px] px-2.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                            isSel
                              ? 'bg-emerald-600 border-emerald-600 text-white'
                              : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {f.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Size & Colors */}
                <div className="grid grid-cols-2 gap-3 items-center">
                  <div>
                    <label
                      htmlFor="text-size-range"
                      className="flex justify-between text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1"
                    >
                      <span>الحجم</span>
                      <span className="tabular-nums">
                        {selectedTextLayer?.fontSize ?? textSize}
                      </span>
                    </label>
                    <input
                      id="text-size-range"
                      type="range"
                      min={24}
                      max={96}
                      value={selectedTextLayer?.fontSize ?? textSize}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setTextSize(v);
                        updateSelectedText({ fontSize: v });
                      }}
                      className="w-full accent-emerald-500 cursor-pointer"
                    />
                  </div>

                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer pt-3">
                    <input
                      type="checkbox"
                      checked={selectedTextLayer?.shadow ?? textShadow}
                      onChange={(e) => {
                        setTextShadow(e.target.checked);
                        updateSelectedText({ shadow: e.target.checked });
                      }}
                      className="w-4 h-4 accent-emerald-600 rounded"
                    />
                    <span>ظل بارز للنص</span>
                  </label>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                    لون النص:
                  </span>
                  <div className="flex items-center gap-1.5">
                    {TEXT_COLOR_PRESETS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        aria-label={`لون النص ${c}`}
                        onClick={(e) => {
                          e.preventDefault();
                          setTextColor(c);
                          updateSelectedText({ color: c });
                        }}
                        style={{ backgroundColor: c }}
                        className={`w-7 h-7 rounded-full border-2 cursor-pointer ${
                          (selectedTextLayer?.color ?? textColor) === c
                            ? 'border-emerald-500 scale-110'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      />
                    ))}
                    <input
                      type="color"
                      aria-label="لون إطار النص"
                      title="لون تحديد النص"
                      value={selectedTextLayer?.strokeColor ?? textStrokeColor}
                      onChange={(e) => {
                        setTextStrokeColor(e.target.value);
                        updateSelectedText({ strokeColor: e.target.value });
                      }}
                      className="w-7 h-7 rounded-full cursor-pointer border-0"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* 6. EMOJI DECORATIONS */}
            {activeTool === 'emoji' && (
              <div className="space-y-4">
                <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                  اضغط لإضافة إيموجي تزييني ثم اسحبه على الملصق
                </p>
                <div className="grid grid-cols-6 gap-2">
                  {STICKER_EMOJIS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      aria-label={`إضافة إيموجي ${em}`}
                      onClick={(e) => {
                        e.preventDefault();
                        handleAddEmoji(em);
                      }}
                      className="min-h-[44px] rounded-xl bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 hover:border-emerald-500 text-2xl flex items-center justify-center transition-transform active:scale-95 cursor-pointer"
                    >
                      {em}
                    </button>
                  ))}
                </div>

                {selectedEmojiLayer && (
                  <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                        تعديل الإيموجي المحدد {selectedEmojiLayer.emoji}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          setEmojiLayers((prev) =>
                            prev.filter((item) => item.id !== selectedEmojiLayer.id)
                          );
                          setSelectedEmojiId(null);
                        }}
                        className="text-xs font-bold text-rose-500 hover:underline cursor-pointer"
                      >
                        حذف
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-[11px] text-slate-500 block mb-1">
                          الحجم ({selectedEmojiLayer.size})
                        </label>
                        <input
                          type="range"
                          min={40}
                          max={170}
                          value={selectedEmojiLayer.size}
                          onChange={(e) =>
                            setEmojiLayers((prev) =>
                              prev.map((item) =>
                                item.id === selectedEmojiLayer.id
                                  ? { ...item, size: Number(e.target.value) }
                                  : item
                              )
                            )
                          }
                          className="w-full accent-emerald-500"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-500 block mb-1">
                          تدوير ({selectedEmojiLayer.rotation}°)
                        </label>
                        <input
                          type="range"
                          min={-45}
                          max={45}
                          value={selectedEmojiLayer.rotation}
                          onChange={(e) =>
                            setEmojiLayers((prev) =>
                              prev.map((item) =>
                                item.id === selectedEmojiLayer.id
                                  ? { ...item, rotation: Number(e.target.value) }
                                  : item
                              )
                            )
                          }
                          className="w-full accent-emerald-500"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Save to Pack Footer */}
          <div className="p-4 md:p-5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D131A] space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor="studio-sticker-name"
                  className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1"
                >
                  اسم الملصق
                </label>
                <input
                  id="studio-sticker-name"
                  type="text"
                  value={stickerName}
                  onChange={(e) => setStickerName(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl bg-white dark:bg-[#131A22] border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label
                  htmlFor="studio-pack-select"
                  className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1"
                >
                  الحزمة المستهدفة
                </label>
                <select
                  id="studio-pack-select"
                  value={activePackId}
                  onChange={(e) => onChangeActivePack(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl bg-white dark:bg-[#131A22] border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                >
                  {packs.map((pack) => (
                    <option key={pack.id} value={pack.id}>
                      {pack.name} ({pack.packType === 'animated' ? 'متحركة' : 'ثابتة'})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <button
              type="button"
              data-testid="studio-save-sticker-btn"
              disabled={!hasMedia || saving}
              onClick={(e) => {
                e.preventDefault();
                handleSaveToPack();
              }}
              className="w-full min-h-[50px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-display font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20 active:scale-[0.99] transition-all cursor-pointer disabled:opacity-60"
            >
              {saving ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span className="tabular-nums">
                    جاري التحويل إلى WebP ({saveProgress}%)...
                  </span>
                </>
              ) : (
                <>
                  <Save className="w-5 h-5" />
                  <span>
                    {mediaType === 'video' || mediaType === 'animated-image'
                      ? 'حفظ كملصق متحرك في الحزمة'
                      : 'حفظ الملصق في الحزمة (512×512)'}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
