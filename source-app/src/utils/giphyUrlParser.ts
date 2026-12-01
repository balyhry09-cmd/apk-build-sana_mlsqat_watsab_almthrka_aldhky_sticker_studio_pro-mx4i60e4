/**
 * Pure parser & normalizer for GIPHY page links, GIPHY CDN links,
 * Android share text snippets, and direct .gif / .webp media URLs.
 */

export interface ParsedMediaUrl {
  originalUrl: string;
  mediaUrl: string;
  source: 'giphy-page' | 'giphy-cdn' | 'direct-gif' | 'direct-webp';
  suggestedName: string;
  giphyId?: string;
}

const URL_IN_TEXT_REGEX = /https?:\/\/[^\s"'<>]+/i;

/**
 * Extracts the first HTTP(S) URL from raw clipboard text (handles Android Share text + URL).
 */
export function extractFirstUrl(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const match = trimmed.match(URL_IN_TEXT_REGEX);
  if (!match) return null;
  // Strip trailing punctuation often appended by messaging apps
  return match[0].replace(/[),.;!?]+$/, '');
}

/**
 * Parses a clipboard string or pasted URL and resolves GIPHY page URLs into direct media.giphy.com GIF URLs.
 * Returns null if the URL is not a supported GIPHY, .gif, or .webp link.
 */
export function parseGiphyOrMediaUrl(rawInput: string): ParsedMediaUrl | null {
  const extracted = extractFirstUrl(rawInput);
  if (!extracted) return null;

  let parsed: URL;
  try {
    parsed = new URL(extracted);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;

  // 1. Direct GIPHY Media CDN (media.giphy.com, media0..media4.giphy.com, i.giphy.com)
  if (
    host === 'i.giphy.com' ||
    host === 'media.giphy.com' ||
    /^media\d+\.giphy\.com$/.test(host)
  ) {
    const mediaMatch = pathname.match(/\/media\/(?:v1\.[^/]+\/)?([a-zA-Z0-9]+)\//);
    const iGiphyMatch = pathname.match(/^\/([a-zA-Z0-9]+)\.(gif|webp)$/i);
    const id = mediaMatch?.[1] ?? iGiphyMatch?.[1];

    if (/\.(gif|webp)$/i.test(pathname)) {
      return {
        originalUrl: extracted,
        mediaUrl: extracted,
        source: 'giphy-cdn',
        giphyId: id,
        suggestedName: id ? `GIPHY ${id.slice(0, 8)}` : 'ملصق GIPHY',
      };
    }
    if (id) {
      return {
        originalUrl: extracted,
        mediaUrl: `https://media.giphy.com/media/${id}/giphy.gif`,
        source: 'giphy-cdn',
        giphyId: id,
        suggestedName: `GIPHY ${id.slice(0, 8)}`,
      };
    }
  }

  // 2. GIPHY Website Page URLs:
  //    https://giphy.com/gifs/funny-cat-JIX9t2j0ZTN9S
  //    https://giphy.com/stickers/cute-heart-abc123XYZ
  //    https://giphy.com/embed/JIX9t2j0ZTN9S
  //    https://www.giphy.com/gifs/JIX9t2j0ZTN9S
  if (host === 'giphy.com' || host === 'www.giphy.com' || host === 'm.giphy.com') {
    const cleanPath = pathname.replace(/\/+$/, '');
    const segments = cleanPath.split('/').filter(Boolean);

    if (segments.length >= 2) {
      const section = segments[0].toLowerCase();
      if (section === 'gifs' || section === 'stickers' || section === 'embed' || section === 'clips') {
        const lastSegment = segments[segments.length - 1];
        // GIPHY slugs end with `-<ID>` or are just `<ID>`
        const parts = lastSegment.split('-').filter(Boolean);
        const candidateId = parts[parts.length - 1] ?? '';

        if (/^[a-zA-Z0-9]{6,32}$/.test(candidateId)) {
          const slugTitle = parts.length > 1 ? parts.slice(0, -1).join(' ') : '';
          return {
            originalUrl: extracted,
            mediaUrl: `https://media.giphy.com/media/${candidateId}/giphy.gif`,
            source: 'giphy-page',
            giphyId: candidateId,
            suggestedName: slugTitle
              ? slugTitle.slice(0, 28)
              : `GIPHY ${candidateId.slice(0, 8)}`,
          };
        }
      }
    }
    return null;
  }

  // 3. Direct .gif or .webp URL from any host
  if (/\.gif$/i.test(pathname)) {
    const fileStem = pathname.split('/').pop()?.replace(/\.gif$/i, '') || 'ملصق GIF';
    return {
      originalUrl: extracted,
      mediaUrl: extracted,
      source: 'direct-gif',
      suggestedName: decodeURIComponent(fileStem).slice(0, 28) || 'ملصق GIF',
    };
  }

  if (/\.webp$/i.test(pathname)) {
    const fileStem = pathname.split('/').pop()?.replace(/\.webp$/i, '') || 'ملصق WebP';
    return {
      originalUrl: extracted,
      mediaUrl: extracted,
      source: 'direct-webp',
      suggestedName: decodeURIComponent(fileStem).slice(0, 28) || 'ملصق WebP',
    };
  }

  return null;
}
