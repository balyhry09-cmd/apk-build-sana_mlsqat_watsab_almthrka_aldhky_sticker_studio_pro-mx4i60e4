import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAnimatedWebP,
  extractWebPFrameBitstream,
  inspectWebPBuffer,
} from './webpMuxer';
import {
  buildNativeStickerPackPayload,
  buildWhatsAppContentsJson,
  checkStickerPackTypeCompatibility,
  checkTrayIconCompliance,
  checkWhatsAppCompliance,
  clampVideoTrimRange,
  computeFrameTimestamps,
  extractNativeErrorMessage,
  formatFileSizeKB,
  MISSING_STICKER_PACK_PLUGIN_ERROR,
  resolvePackType,
  sanitizeExportFilename,
  sanitizePackIdentifier,
  selectAnimatedFramePlan,
  stripDataUrlPrefix,
  validateNativeAddToWhatsAppResponse,
  WHATSAPP_MAX_ANIMATED_BYTES,
  WHATSAPP_MAX_STATIC_BYTES,
  WHATSAPP_MAX_TRAY_BYTES,
} from './stickerRules';
import { extractFirstUrl, parseGiphyOrMediaUrl } from './giphyUrlParser';

/**
 * Creates a minimal valid single-frame RIFF WEBP (VP8L lossless with alpha flag) for testing.
 */
function makeSyntheticSingleWebP(payloadByte: number, withAlpha = true): Uint8Array {
  const vp8lPayload = new Uint8Array([
    0x2f,
    0x00,
    0x00,
    0x00,
    withAlpha ? 0x10 : 0x00,
    payloadByte,
    0xaa,
    0xbb,
  ]);
  const chunkSize = vp8lPayload.length;
  const totalSize = 12 + 8 + chunkSize;
  const buf = new Uint8Array(totalSize);

  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  const riffSize = totalSize - 8;
  buf[4] = riffSize & 0xff;
  buf[5] = (riffSize >>> 8) & 0xff;
  buf[6] = (riffSize >>> 16) & 0xff;
  buf[7] = (riffSize >>> 24) & 0xff;
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP

  buf.set([0x56, 0x50, 0x38, 0x4c], 12); // VP8L
  buf[16] = chunkSize & 0xff;
  buf[17] = (chunkSize >>> 8) & 0xff;
  buf[18] = (chunkSize >>> 16) & 0xff;
  buf[19] = (chunkSize >>> 24) & 0xff;
  buf.set(vp8lPayload, 20);
  return buf;
}

test('extractWebPFrameBitstream extracts VP8L payload and alpha flag', () => {
  const single = makeSyntheticSingleWebP(0x42, true);
  const parsed = extractWebPFrameBitstream(single);
  assert.equal(parsed.hasAlpha, true);
  assert.equal(parsed.bitstream.length, 16);
});

test('buildAnimatedWebP creates valid RIFF/WEBP/VP8X/ANIM/ANMF binary with 512x512 dimensions', () => {
  const f1 = makeSyntheticSingleWebP(0x11, true);
  const f2 = makeSyntheticSingleWebP(0x22, true);
  const f3 = makeSyntheticSingleWebP(0x33, true);

  const animated = buildAnimatedWebP(
    [
      { webpBytes: f1, durationMs: 83 },
      { webpBytes: f2, durationMs: 83 },
      { webpBytes: f3, durationMs: 83 },
    ],
    512,
    512,
    0
  );

  const info = inspectWebPBuffer(animated);
  assert.equal(info.isValidWebP, true);
  assert.equal(info.isAnimated, true);
  assert.equal(info.hasAlpha, true);
  assert.equal(info.width, 512);
  assert.equal(info.height, 512);
  assert.equal(info.frameCount, 3);
});

test('clampVideoTrimRange enforces WhatsApp 1s to 5s duration bounds', () => {
  const tooLong = clampVideoTrimRange(1, 9, 12);
  assert.equal(tooLong.startTime, 1);
  assert.equal(tooLong.endTime, 6);

  const tooShort = clampVideoTrimRange(2, 2.2, 10);
  assert.equal(tooShort.startTime, 2);
  assert.equal(tooShort.endTime, 3);

  const tinyVideo = clampVideoTrimRange(0, 0.8, 0.8);
  assert.equal(tinyVideo.startTime, 0);
  assert.equal(tinyVideo.endTime, 0.8);
});

test('computeFrameTimestamps respects fps and maxFrames cap', () => {
  const result = computeFrameTimestamps(1, 4, 12, 30);
  assert.equal(result.timestamps.length, 30);
  assert.equal(result.timestamps[0], 1);
  assert.equal(result.frameDurationMs, 100);
});

test('checkWhatsAppCompliance enforces 512x512, 100KB static, 500KB animated, and 50KB tray icon limits', () => {
  const validStatic = checkWhatsAppCompliance({
    width: 512,
    height: 512,
    sizeBytes: WHATSAPP_MAX_STATIC_BYTES - 1024,
    isAnimated: false,
  });
  assert.equal(validStatic.isCompliant, true);

  const oversizedStatic = checkWhatsAppCompliance({
    width: 512,
    height: 512,
    sizeBytes: WHATSAPP_MAX_STATIC_BYTES + 1024,
    isAnimated: false,
  });
  assert.equal(oversizedStatic.isCompliant, false);

  const validAnimated = checkWhatsAppCompliance({
    width: 512,
    height: 512,
    sizeBytes: WHATSAPP_MAX_ANIMATED_BYTES - 5000,
    isAnimated: true,
  });
  assert.equal(validAnimated.isCompliant, true);

  assert.equal(checkTrayIconCompliance(WHATSAPP_MAX_TRAY_BYTES - 512), true);
  assert.equal(checkTrayIconCompliance(WHATSAPP_MAX_TRAY_BYTES + 512), false);
});

test('buildWhatsAppContentsJson produces valid official StickerContentProvider manifest', () => {
  const manifest = buildWhatsAppContentsJson({
    packId: 'pack-arabic 2026!',
    name: 'حزمة الضحك',
    author: 'أبو محمد',
    stickers: [
      { filename: '01.webp', isAnimated: false },
      { filename: '02.webp', isAnimated: true, emojis: ['🤣'] },
    ],
  });

  assert.equal(manifest.sticker_packs.length, 1);
  const pack = manifest.sticker_packs[0];
  assert.equal(pack.identifier, 'pack-arabic_2026_');
  assert.equal(pack.name, 'حزمة الضحك');
  assert.equal(pack.publisher, 'أبو محمد');
  assert.equal(pack.tray_image_file, 'tray.png');
  assert.equal(pack.animated_sticker_pack, true);
  assert.equal(pack.stickers.length, 2);
  assert.equal(pack.stickers[0].image_file, '01.webp');
  assert.deepEqual(pack.stickers[1].emojis, ['🤣']);
});

test('sanitizeExportFilename, sanitizePackIdentifier, and formatFileSizeKB handle Arabic names', () => {
  assert.equal(sanitizeExportFilename('حزمة رياكشنات 2026!'), 'حزمة_رياكشنات_2026!');
  assert.equal(sanitizeExportFilename('///:::*'), 'sticker-pack');
  assert.equal(sanitizePackIdentifier('pack-123/test'), 'pack-123_test');
  assert.equal(formatFileSizeKB(51200), '50.0 KB');
  assert.equal(formatFileSizeKB(204800), '200 KB');
});

test('extractFirstUrl and parseGiphyOrMediaUrl handle GIPHY pages, stickers, CDN, share text, and direct media', () => {
  assert.equal(
    extractFirstUrl('شوف هذا الملصق https://giphy.com/gifs/funny-cat-JIX9t2j0ZTN9S!'),
    'https://giphy.com/gifs/funny-cat-JIX9t2j0ZTN9S'
  );

  const giphyPage = parseGiphyOrMediaUrl('https://giphy.com/gifs/funny-cat-JIX9t2j0ZTN9S');
  assert.ok(giphyPage);
  assert.equal(giphyPage.source, 'giphy-page');
  assert.equal(giphyPage.giphyId, 'JIX9t2j0ZTN9S');
  assert.equal(giphyPage.mediaUrl, 'https://media.giphy.com/media/JIX9t2j0ZTN9S/giphy.gif');
  assert.equal(giphyPage.suggestedName, 'funny cat');

  const giphySticker = parseGiphyOrMediaUrl('https://giphy.com/stickers/happy-eid-AbCdEf123456');
  assert.ok(giphySticker);
  assert.equal(giphySticker.giphyId, 'AbCdEf123456');
  assert.equal(giphySticker.mediaUrl, 'https://media.giphy.com/media/AbCdEf123456/giphy.gif');

  const giphyCdn = parseGiphyOrMediaUrl(
    'https://media2.giphy.com/media/v1.abc123/JIX9t2j0ZTN9S/giphy.gif'
  );
  assert.ok(giphyCdn);
  assert.equal(giphyCdn.source, 'giphy-cdn');
  assert.equal(giphyCdn.giphyId, 'JIX9t2j0ZTN9S');

  const directGif = parseGiphyOrMediaUrl('https://cdn.example.com/stickers/coffee-time.gif');
  assert.ok(directGif);
  assert.equal(directGif.source, 'direct-gif');
  assert.equal(directGif.suggestedName, 'coffee-time');

  const directWebp = parseGiphyOrMediaUrl('https://cdn.example.com/stickers/reaction.webp');
  assert.ok(directWebp);
  assert.equal(directWebp.source, 'direct-webp');

  assert.equal(parseGiphyOrMediaUrl('https://example.com/just-a-webpage'), null);
  assert.equal(parseGiphyOrMediaUrl('نص عادي بدون روابط'), null);
});

test('selectAnimatedFramePlan caps frame count while preserving exact total animation duration', () => {
  const shortDurations = [50, 100, 75, 125];
  const shortPlan = selectAnimatedFramePlan(shortDurations, 24);
  assert.deepEqual(shortPlan.indices, [0, 1, 2, 3]);
  assert.deepEqual(shortPlan.durationsMs, [50, 100, 75, 125]);

  const longDurations = Array.from({ length: 48 }, () => 50); // 2400ms total
  const capped = selectAnimatedFramePlan(longDurations, 24);
  assert.equal(capped.indices.length, 24);
  const totalMs = capped.durationsMs.reduce((sum, d) => sum + d, 0);
  assert.equal(totalMs, 2400);
});

test('stripDataUrlPrefix and buildNativeStickerPackPayload produce exact clean Base64 payload for StickerPack.addToWhatsApp', () => {
  assert.equal(
    stripDataUrlPrefix('data:image/png;base64,iVBORw0KGgo=\n'),
    'iVBORw0KGgo='
  );
  assert.equal(
    stripDataUrlPrefix('data:image/webp;base64,UklGRh4AAABXRUJQ'),
    'UklGRh4AAABXRUJQ'
  );
  assert.equal(stripDataUrlPrefix('  AAAA==  '), 'AAAA==');

  const payload = buildNativeStickerPackPayload({
    identifier: 'pack-default-arabic',
    name: 'رياكشنات عربية',
    publisher: '',
    trayImageBase64: 'data:image/png;base64,TRAYDATA==',
    stickersBase64: [
      'data:image/webp;base64,STK1DATA==',
      'STK2DATA==',
    ],
  });

  assert.equal(payload.identifier, 'pack-default-arabic');
  assert.equal(payload.name, 'رياكشنات عربية');
  assert.equal(payload.publisher, 'Sticker Studio Pro');
  assert.equal(payload.trayImageBase64, 'TRAYDATA==');
  assert.deepEqual(payload.stickers, [
    { fileName: 'sticker_1.webp', dataBase64: 'STK1DATA==', emojis: ['😀'] },
    { fileName: 'sticker_2.webp', dataBase64: 'STK2DATA==', emojis: ['😀'] },
  ]);
});

test('resolvePackType and checkStickerPackTypeCompatibility separate static and animated packs for WhatsApp', () => {
  const staticPack = { id: 'p-static', name: 'ثابتة', packType: 'static' as const };
  const animPack = { id: 'p-anim', name: 'متحركة', packType: 'animated' as const };
  const legacyPack = { id: 'p-legacy', name: 'قديمة' };

  assert.equal(resolvePackType(legacyPack, [{ isAnimated: true }]), 'animated');
  assert.equal(resolvePackType(legacyPack, []), 'static');

  const okStatic = checkStickerPackTypeCompatibility({
    stickerIsAnimated: false,
    targetPack: staticPack,
    allPacks: [staticPack, animPack],
    stickersByPackId: {},
  });
  assert.equal(okStatic.compatible, true);

  const mismatchToAnim = checkStickerPackTypeCompatibility({
    stickerIsAnimated: true,
    targetPack: staticPack,
    allPacks: [staticPack, animPack],
    stickersByPackId: {},
  });
  assert.equal(mismatchToAnim.compatible, false);
  assert.equal(mismatchToAnim.stickerType, 'animated');
  assert.equal(mismatchToAnim.targetPackType, 'static');
  assert.deepEqual(mismatchToAnim.suggestedPack, {
    id: 'p-anim',
    name: 'متحركة',
    packType: 'animated',
  });

  const mismatchNoCandidate = checkStickerPackTypeCompatibility({
    stickerIsAnimated: true,
    targetPack: staticPack,
    allPacks: [staticPack],
    stickersByPackId: {},
  });
  assert.equal(mismatchNoCandidate.compatible, false);
  assert.equal(mismatchNoCandidate.suggestedPack, null);
});

test('extractNativeErrorMessage and validateNativeAddToWhatsAppResponse surface exact Android errors', () => {
  assert.equal(
    MISSING_STICKER_PACK_PLUGIN_ERROR,
    'خطأ: إضافة StickerPack غير مدمجة في ملف الـ APK من المحوّل'
  );
  assert.equal(
    extractNativeErrorMessage(new Error('WhatsApp is not installed on this device')),
    'WhatsApp is not installed on this device'
  );
  assert.equal(
    extractNativeErrorMessage({ code: 'E_PACK_INVALID', message: 'Sticker pack requires at least 3 stickers' }),
    '[E_PACK_INVALID] Sticker pack requires at least 3 stickers'
  );
  assert.doesNotThrow(() => validateNativeAddToWhatsAppResponse({ success: true }));
  assert.doesNotThrow(() => validateNativeAddToWhatsAppResponse(undefined));
  assert.throws(
    () => validateNativeAddToWhatsAppResponse({ success: false, message: 'Intent rejected by WhatsApp' }),
    /Intent rejected by WhatsApp/
  );
});
