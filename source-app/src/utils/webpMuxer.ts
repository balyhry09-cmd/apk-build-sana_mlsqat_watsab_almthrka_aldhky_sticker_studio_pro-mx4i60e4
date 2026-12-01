/**
 * Pure TypeScript RIFF Extended Animated WebP Muxer.
 * Assembles single-frame WebP buffers (encoded via canvas.toBlob('image/webp'))
 * into a spec-compliant Animated WebP (VP8X + ANIM + ANMF chunks) accepted by WhatsApp.
 */

export interface AnimatedWebPFrame {
  webpBytes: Uint8Array;
  durationMs: number;
}

export interface ParsedWebPFrameChunks {
  bitstream: Uint8Array;
  hasAlpha: boolean;
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0
  );
}

function writeFourCC(target: Uint8Array, offset: number, fourCC: string): void {
  for (let i = 0; i < 4; i++) {
    target[offset + i] = fourCC.charCodeAt(i);
  }
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function writeUint32LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

function writeUint24LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
}

function writeUint16LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
}

/**
 * Extracts ALPH + VP8 / VP8L payload chunks from a single-frame WebP RIFF container.
 */
export function extractWebPFrameBitstream(webpBytes: Uint8Array): ParsedWebPFrameChunks {
  if (
    webpBytes.length < 12 ||
    readFourCC(webpBytes, 0) !== 'RIFF' ||
    readFourCC(webpBytes, 8) !== 'WEBP'
  ) {
    throw new Error('Invalid WebP container: missing RIFF/WEBP header');
  }

  const keptChunks: Uint8Array[] = [];
  let hasAlpha = false;
  let offset = 12;

  while (offset + 8 <= webpBytes.length) {
    const fourCC = readFourCC(webpBytes, offset);
    const chunkSize = readUint32LE(webpBytes, offset + 4);
    const paddedSize = chunkSize + (chunkSize & 1);
    const chunkEnd = Math.min(webpBytes.length, offset + 8 + paddedSize);

    if (fourCC === 'ALPH') {
      hasAlpha = true;
      keptChunks.push(webpBytes.subarray(offset, chunkEnd));
    } else if (fourCC === 'VP8L') {
      // VP8L supports alpha natively; inspect bitstream alpha flag bit (byte 4 of payload, bit 4)
      if (offset + 12 < webpBytes.length && (webpBytes[offset + 12] & 0x10) !== 0) {
        hasAlpha = true;
      }
      keptChunks.push(webpBytes.subarray(offset, chunkEnd));
    } else if (fourCC === 'VP8 ') {
      keptChunks.push(webpBytes.subarray(offset, chunkEnd));
    } else if (fourCC === 'VP8X') {
      if (offset + 8 < webpBytes.length && (webpBytes[offset + 8] & 0x10) !== 0) {
        hasAlpha = true;
      }
    }

    offset += 8 + paddedSize;
    if (chunkSize === 0 && paddedSize === 0 && offset + 8 > webpBytes.length) {
      break;
    }
  }

  if (keptChunks.length === 0) {
    throw new Error('Invalid WebP container: no VP8/VP8L frame payload found');
  }

  const totalLen = keptChunks.reduce((sum, c) => sum + c.length, 0);
  const bitstream = new Uint8Array(totalLen);
  let pos = 0;
  for (const chunk of keptChunks) {
    bitstream.set(chunk, pos);
    pos += chunk.length;
  }

  return { bitstream, hasAlpha };
}

/**
 * Builds a complete RIFF Extended Animated WebP binary from an array of single-frame WebPs.
 */
export function buildAnimatedWebP(
  frames: AnimatedWebPFrame[],
  width: number,
  height: number,
  loopCount = 0
): Uint8Array {
  if (frames.length === 0) {
    throw new Error('Cannot build animated WebP with zero frames');
  }
  if (width < 1 || height < 1 || width > 16777215 || height > 16777215) {
    throw new Error(`Invalid canvas dimensions: ${width}x${height}`);
  }

  const parsedFrames = frames.map((frame) => ({
    ...extractWebPFrameBitstream(frame.webpBytes),
    durationMs: Math.max(10, Math.min(65535, Math.round(frame.durationMs))),
  }));

  const anyAlpha = parsedFrames.some((f) => f.hasAlpha);

  // Build VP8X chunk (18 bytes)
  const vp8x = new Uint8Array(18);
  writeFourCC(vp8x, 0, 'VP8X');
  writeUint32LE(vp8x, 4, 10);
  // Bit 1 = Animation (0x02), Bit 4 = Alpha (0x10)
  vp8x[8] = 0x02 | (anyAlpha ? 0x10 : 0x00);
  vp8x[9] = 0;
  vp8x[10] = 0;
  vp8x[11] = 0;
  writeUint24LE(vp8x, 12, width - 1);
  writeUint24LE(vp8x, 15, height - 1);

  // Build ANIM chunk (14 bytes)
  const anim = new Uint8Array(14);
  writeFourCC(anim, 0, 'ANIM');
  writeUint32LE(anim, 4, 6);
  // Transparent background BGRA = 0,0,0,0
  anim[8] = 0;
  anim[9] = 0;
  anim[10] = 0;
  anim[11] = 0;
  writeUint16LE(anim, 12, loopCount & 0xffff);

  // Build ANMF chunks
  const anmfChunks: Uint8Array[] = parsedFrames.map((frame) => {
    const payloadSize = 16 + frame.bitstream.length;
    const paddedPayloadSize = payloadSize + (payloadSize & 1);
    const chunk = new Uint8Array(8 + paddedPayloadSize);

    writeFourCC(chunk, 0, 'ANMF');
    writeUint32LE(chunk, 4, payloadSize);
    // Frame X / 2 (0), Frame Y / 2 (0)
    writeUint24LE(chunk, 8, 0);
    writeUint24LE(chunk, 11, 0);
    // Frame Width - 1, Height - 1
    writeUint24LE(chunk, 14, width - 1);
    writeUint24LE(chunk, 17, height - 1);
    // Duration in ms (24-bit LE)
    writeUint24LE(chunk, 20, frame.durationMs);
    // Flags: bit 0 = dispose to background (1), bit 1 = do not blend (1) => 0x03
    chunk[23] = 0x03;
    chunk.set(frame.bitstream, 24);
    return chunk;
  });

  const bodySize =
    4 + // 'WEBP'
    vp8x.length +
    anim.length +
    anmfChunks.reduce((sum, c) => sum + c.length, 0);

  const output = new Uint8Array(8 + bodySize);
  writeFourCC(output, 0, 'RIFF');
  writeUint32LE(output, 4, bodySize);
  writeFourCC(output, 8, 'WEBP');

  let cursor = 12;
  output.set(vp8x, cursor);
  cursor += vp8x.length;
  output.set(anim, cursor);
  cursor += anim.length;
  for (const chunk of anmfChunks) {
    output.set(chunk, cursor);
    cursor += chunk.length;
  }

  return output;
}

/**
 * Inspects a WebP byte array and returns metadata for verification.
 */
export function inspectWebPBuffer(bytes: Uint8Array): {
  isValidWebP: boolean;
  isAnimated: boolean;
  hasAlpha: boolean;
  width: number;
  height: number;
  frameCount: number;
} {
  if (
    bytes.length < 12 ||
    readFourCC(bytes, 0) !== 'RIFF' ||
    readFourCC(bytes, 8) !== 'WEBP'
  ) {
    return {
      isValidWebP: false,
      isAnimated: false,
      hasAlpha: false,
      width: 0,
      height: 0,
      frameCount: 0,
    };
  }

  let isAnimated = false;
  let hasAlpha = false;
  let width = 0;
  let height = 0;
  let frameCount = 0;
  let offset = 12;

  while (offset + 8 <= bytes.length) {
    const fourCC = readFourCC(bytes, offset);
    const size = readUint32LE(bytes, offset + 4);
    const padded = size + (size & 1);

    if (fourCC === 'VP8X' && offset + 18 <= bytes.length) {
      const flags = bytes[offset + 8];
      isAnimated = (flags & 0x02) !== 0;
      hasAlpha = (flags & 0x10) !== 0;
      width = 1 + (bytes[offset + 12] | (bytes[offset + 13] << 8) | (bytes[offset + 14] << 16));
      height = 1 + (bytes[offset + 15] | (bytes[offset + 16] << 8) | (bytes[offset + 17] << 16));
    } else if (fourCC === 'ANMF') {
      frameCount++;
    } else if (fourCC === 'VP8 ' || fourCC === 'VP8L') {
      if (frameCount === 0) frameCount = 1;
    }

    offset += 8 + padded;
  }

  return {
    isValidWebP: true,
    isAnimated,
    hasAlpha,
    width,
    height,
    frameCount,
  };
}
