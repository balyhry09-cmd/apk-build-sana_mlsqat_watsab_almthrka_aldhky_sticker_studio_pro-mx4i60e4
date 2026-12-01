import coffeeSampleImg from '../assets/images/sample_arabic_coffee_1796035495403.jpg';
import catSampleImg from '../assets/images/sample_meme_cat_1796035496718.jpg';
import heroSampleImg from '../assets/images/sample_reaction_hero_1796035496831.jpg';

export interface StudioSampleTemplate {
  id: string;
  title: string;
  subtitle: string;
  src: string;
  defaultCaption: string;
}

export const STUDIO_SAMPLE_TEMPLATES: StudioSampleTemplate[] = [
  {
    id: 'tpl-reaction-hero',
    title: 'كفو والله',
    subtitle: 'شخصية رياكشن',
    src: heroSampleImg,
    defaultCaption: 'كفو والله!',
  },
  {
    id: 'tpl-meme-cat',
    title: 'قطة مصدومة',
    subtitle: 'ميمز مضحك',
    src: catSampleImg,
    defaultCaption: 'وش السالفة؟',
  },
  {
    id: 'tpl-arabic-coffee',
    title: 'قهوة عربية',
    subtitle: 'دلة وفنجان',
    src: coffeeSampleImg,
    defaultCaption: 'حياك على القهوة',
  },
];

export const ARABIC_STICKER_FONTS: Array<{ id: string; label: string; sample: string }> = [
  { id: 'Cairo', label: 'كايرو العصري', sample: 'يا هلا' },
  { id: 'Changa', label: 'شانجا عريض', sample: 'كفو!' },
  { id: 'Marhey', label: 'مرحي فكاهي', sample: 'ههههه' },
  { id: 'Amiri', label: 'أميري كلاسيكي', sample: 'مساء النور' },
  { id: 'Aref Ruqaa', label: 'رقعة عربي', sample: 'صباح الخير' },
];

export const OUTLINE_COLOR_PRESETS = [
  { label: 'أبيض', value: '#ffffff' },
  { label: 'زمردي', value: '#10b981' },
  { label: 'ذهبي', value: '#fbbf24' },
  { label: 'أحمر', value: '#f43f5e' },
  { label: 'سماوي', value: '#38bdf8' },
  { label: 'أسود', value: '#0f172a' },
];

export const TEXT_COLOR_PRESETS = [
  '#ffffff',
  '#fbbf24',
  '#34d399',
  '#fb7185',
  '#38bdf8',
  '#0f172a',
];

export const STICKER_EMOJIS = [
  '😂', '🤣', '🔥', '❤️', '👑', '😎',
  '😱', '💀', '🫡', '👏', '☕', '🌹',
  '✨', '🤲', '💯', '🎉', '😤', '🥳',
];

/**
 * Generates a short 3.2-second synthetic animated WebM video blob using a clean studio backdrop
 * so users can immediately test the Video Trimmer, FPS selector, AI frame cutout, and Animated WebP export.
 */
export async function createDemoAnimatedVideoBlob(): Promise<Blob | null> {
  if (typeof MediaRecorder === 'undefined') return null;

  const mimeCandidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  const supportedMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m));
  if (!supportedMime) return null;

  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 480;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const stream = canvas.captureStream(24);
  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType: supportedMime,
    videoBitsPerSecond: 1_500_000,
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };

  const recordingDone = new Promise<Blob>((resolve) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: supportedMime }));
    };
  });

  recorder.start();

  const durationMs = 2800;
  const start = performance.now();

  await new Promise<void>((resolve) => {
    const drawFrame = (now: number) => {
      const elapsed = now - start;
      const t = Math.min(1, elapsed / durationMs);
      const angle = t * Math.PI * 4;

      // Clean mint studio background (ideal for AI/Edge background removal demo!)
      ctx.fillStyle = '#a7f3d0';
      ctx.fillRect(0, 0, 480, 480);

      // Animated circular character badge bouncing cleanly in center
      const bounceY = Math.sin(angle) * 28;
      const scale = 1 + Math.cos(angle) * 0.08;

      ctx.save();
      ctx.translate(240, 240 + bounceY);
      ctx.scale(scale, scale);

      ctx.beginPath();
      ctx.arc(0, 0, 130, 0, Math.PI * 2);
      ctx.fillStyle = '#065f46';
      ctx.fill();
      ctx.lineWidth = 10;
      ctx.strokeStyle = '#fbbf24';
      ctx.stroke();

      ctx.font = '130px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('🥳', 0, -10);

      ctx.direction = 'rtl';
      ctx.font = '800 38px "Cairo", sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText('ألف مبروك!', 0, 82);

      ctx.restore();

      if (elapsed < durationMs) {
        requestAnimationFrame(drawFrame);
      } else {
        recorder.stop();
        resolve();
      }
    };
    requestAnimationFrame(drawFrame);
  });

  return recordingDone;
}
