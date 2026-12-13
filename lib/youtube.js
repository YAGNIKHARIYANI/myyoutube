'use strict';

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/**
 * Extracts an 11-character YouTube video ID from a URL or raw ID string.
 * Supports youtu.be, watch?v=, shorts/, live/, embed/, and bare IDs.
 */
function extractVideoId(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (VIDEO_ID_RE.test(trimmed)) {
    return trimmed;
  }

  let parsed;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    parsed = new URL(withProto);
  } catch {
    return null;
  }

  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  if (host === 'youtu.be') {
    const seg = parsed.pathname.split('/').filter(Boolean)[0];
    return seg && VIDEO_ID_RE.test(seg) ? seg : null;
  }

  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    const vParam = parsed.searchParams.get('v');
    if (vParam && VIDEO_ID_RE.test(vParam)) {
      return vParam;
    }
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(parts[0])) {
      return VIDEO_ID_RE.test(parts[1]) ? parts[1] : null;
    }
  }

  return null;
}

/**
 * Splits multi-line, comma-separated, or space-separated URLs/IDs into unique entries.
 */
function parseBulkInputs(rawInput) {
  if (!rawInput || typeof rawInput !== 'string') return [];
  const tokens = rawInput
    .split(/[\r\n,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const seen = new Set();
  const results = [];
  for (const token of tokens) {
    const videoId = extractVideoId(token);
    if (videoId && !seen.has(videoId)) {
      seen.add(videoId);
      results.push({ videoId, originalUrl: token });
    }
  }
  return results;
}

/**
 * Extracts a JSON object assigned after one of the known ytInitialPlayerResponse markers.
 */
function extractJsonObject(html, markers) {
  for (const marker of markers) {
    const idx = html.indexOf(marker);
    if (idx === -1) continue;

    let start = idx + marker.length;
    while (start < html.length && html[start] !== '{') {
      if (html[start] === ';' || html[start] === '\n') break;
      start++;
    }
    if (html[start] !== '{') continue;

    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < html.length; i++) {
      const ch = html[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            try {
              return JSON.parse(html.slice(start, i + 1));
            } catch {
              break;
            }
          }
        }
      }
    }
  }
  return null;
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

function pickBestThumbnail(thumbnails, videoId) {
  if (Array.isArray(thumbnails) && thumbnails.length > 0) {
    const sorted = [...thumbnails].sort((a, b) => (b.width || 0) - (a.width || 0));
    if (sorted[0]?.url) return sorted[0].url;
  }
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

/**
 * Fetches live YouTube video metadata & exact view count directly with minimal overhead.
 */
async function fetchVideoLive(videoId) {
  if (!VIDEO_ID_RE.test(videoId)) {
    throw new Error(`Invalid YouTube video ID: ${videoId}`);
  }

  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const response = await fetch(canonicalUrl, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
      Accept: 'text/html,application/xhtml+xml'
    },
    signal: AbortSignal.timeout(15000)
  });

  if (!response.ok) {
    throw new Error(`YouTube HTTP ${response.status} for ${videoId}`);
  }

  const html = await response.text();
  const playerResponse = extractJsonObject(html, [
    'var ytInitialPlayerResponse = ',
    'ytInitialPlayerResponse = ',
    'window["ytInitialPlayerResponse"] = '
  ]);

  const details = playerResponse?.videoDetails;
  const micro = playerResponse?.microformat?.playerMicroformatRenderer;
  const playability = playerResponse?.playabilityStatus;

  if (playability?.status === 'ERROR' && !details) {
    throw new Error(playability.reason || `Video ${videoId} unavailable`);
  }

  let title = details?.title;
  let author = details?.author;
  let rawViewCount = details?.viewCount;
  let durationSeconds = details?.lengthSeconds ? Number(details.lengthSeconds) : null;
  let thumbnail = pickBestThumbnail(details?.thumbnail?.thumbnails, videoId);
  let publishedAt = micro?.publishDate || micro?.uploadDate || null;
  const isLive = Boolean(details?.isLiveContent && details?.isLive);

  // Regex fallback if ytInitialPlayerResponse layout shifts
  if (!rawViewCount) {
    const vcMatch = html.match(/"viewCount":"(\d+)"/);
    if (vcMatch) rawViewCount = vcMatch[1];
  }
  if (!title) {
    const titleMatch =
      html.match(/<meta name="title" content="([^"]*)">/) ||
      html.match(/<title>(.*?) - YouTube<\/title>/);
    if (titleMatch) title = decodeHtmlEntities(titleMatch[1]);
  }
  if (!author) {
    const authorMatch = html.match(/"author":"([^"]*)"/);
    if (authorMatch) author = authorMatch[1];
  }

  const views = rawViewCount !== undefined && rawViewCount !== null ? Number(rawViewCount) : NaN;
  if (!Number.isFinite(views)) {
    throw new Error(`Could not extract view count for ${videoId}`);
  }

  return {
    videoId,
    canonicalUrl,
    title: title || `Video ${videoId}`,
    author: author || 'Unknown Channel',
    views,
    thumbnail,
    fallbackThumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : null,
    publishedAt,
    isLive,
    fetchedAt: new Date().toISOString()
  };
}

module.exports = {
  extractVideoId,
  parseBulkInputs,
  fetchVideoLive
};
