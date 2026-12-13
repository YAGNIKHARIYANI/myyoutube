'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const { parseBulkInputs, extractVideoId, fetchVideoLive } = require('./lib/youtube');
const {
  hasVideosFile,
  getAllVideos,
  getVideoHistory,
  recordSnapshot,
  removeVideo,
  getStorageFootprint,
  exportAllData
} = require('./lib/storage');
const { buildVideoAnalytics, buildOverviewMetrics } = require('./lib/analytics');
const { HourlyScheduler } = require('./lib/scheduler');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

function getLanUrls(port = PORT) {
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const info of entries || []) {
      if (info.family === 'IPv4' && !info.internal) {
        urls.push(`http://${info.address}:${port}`);
      }
    }
  }
  return urls;
}

const SEED_URLS = [
  'https://youtu.be/vBk5QPlcLzs?si=qohasTVsgtGNSN2k',
  'https://youtu.be/vvHv9vL9ocg?si=YprDm1cRmUB-Rzqy'
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const scheduler = new HourlyScheduler();

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

async function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(reqPath, res) {
  const cleanPath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, cleanPath);

  if (!resolved.startsWith(PUBLIC_DIR)) {
    return sendError(res, 403, 'Forbidden');
  }

  try {
    const content = await fs.readFile(resolved);
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
    });
    res.end(content);
  } catch (err) {
    if (err.code === 'ENOENT') {
      return sendError(res, 404, 'Not found');
    }
    return sendError(res, 500, 'Failed to read static asset');
  }
}

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;
  const method = req.method;

  // GET /api/overview
  if (method === 'GET' && pathname === '/api/overview') {
    const [videos, footprint] = await Promise.all([getAllVideos(), getStorageFootprint()]);
    const mem = process.memoryUsage();
    return sendJson(res, 200, {
      overview: buildOverviewMetrics(videos),
      videos,
      scheduler: scheduler.getStatus(),
      serverStats: {
        rssMB: Number((mem.rss / (1024 * 1024)).toFixed(1)),
        heapUsedMB: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
        uptimeSec: Math.round(process.uptime()),
        storageBytes: footprint.totalBytes,
        storageFiles: footprint.fileCount,
        localUrl: `http://127.0.0.1:${PORT}`,
        lanUrls: getLanUrls(PORT)
      }
    });
  }

  // POST /api/videos
  if (method === 'POST' && pathname === '/api/videos') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendError(res, 400, err.message);
    }

    const rawInput = body.url || body.urls || '';
    const parsedList = parseBulkInputs(String(rawInput));
    if (parsedList.length === 0) {
      return sendError(
        res,
        400,
        'No valid YouTube video URL or video ID found. Paste a link like https://youtu.be/...'
      );
    }

    const added = [];
    const errors = [];

    for (const item of parsedList) {
      try {
        const live = await fetchVideoLive(item.videoId);
        const { video, liveDiff } = await recordSnapshot(live, item.originalUrl, 'add-live');
        added.push({ video, liveDiff });
      } catch (err) {
        errors.push({ videoId: item.videoId, url: item.originalUrl, error: err.message });
      }
    }

    if (added.length === 0) {
      return sendJson(res, 422, {
        error: errors[0]?.error || 'Failed to fetch video data from YouTube',
        errors
      });
    }

    return sendJson(res, 201, { added, errors });
  }

  // POST /api/fetch-all
  if (method === 'POST' && pathname === '/api/fetch-all') {
    const result = await scheduler.runCollectionCycle('manual-sync-all');
    return sendJson(res, 200, result);
  }

  // GET /api/export
  if (method === 'GET' && pathname === '/api/export') {
    const bundle = await exportAllData();
    const headers =
      urlObj.searchParams.get('download') === '1'
        ? { 'Content-Disposition': 'attachment; filename="youtube-watcher-export.json"' }
        : {};
    return sendJson(res, 200, bundle, headers);
  }

  // Video-specific routes: /api/videos/:id/...
  const match = pathname.match(/^\/api\/videos\/([^/]+)(?:\/(fetch|analytics|json))?$/);
  if (match) {
    const videoId = extractVideoId(decodeURIComponent(match[1])) || decodeURIComponent(match[1]);
    const action = match[2] || null;

    if (method === 'POST' && action === 'fetch') {
      const videos = await getAllVideos();
      const existing = videos.find((v) => v.videoId === videoId);
      try {
        const live = await fetchVideoLive(videoId);
        const { video, history, liveDiff } = await recordSnapshot(
          live,
          existing?.originalUrl,
          'manual-live'
        );
        return sendJson(res, 200, {
          video,
          liveDiff,
          analytics: buildVideoAnalytics(video, history)
        });
      } catch (err) {
        return sendError(res, 502, err.message);
      }
    }

    if (method === 'GET' && action === 'analytics') {
      const [videos, history] = await Promise.all([getAllVideos(), getVideoHistory(videoId)]);
      const video = videos.find((v) => v.videoId === videoId);
      if (!video || !history) {
        return sendError(res, 404, `Video ${videoId} not found`);
      }
      return sendJson(res, 200, buildVideoAnalytics(video, history));
    }

    if (method === 'GET' && action === 'json') {
      const history = await getVideoHistory(videoId);
      if (!history) {
        return sendError(res, 404, `JSON history for ${videoId} not found`);
      }
      const headers =
        urlObj.searchParams.get('download') === '1'
          ? { 'Content-Disposition': `attachment; filename="${videoId}-hourly.json"` }
          : {};
      return sendJson(res, 200, history, headers);
    }

    if (method === 'DELETE' && !action) {
      const removed = await removeVideo(videoId, true);
      if (!removed) {
        return sendError(res, 404, `Video ${videoId} not found`);
      }
      return sendJson(res, 200, { removed: true, videoId });
    }
  }

  return sendError(res, 404, 'API route not found');
}

async function seedInitialVideosIfNeeded() {
  if (await hasVideosFile()) return;
  for (const url of SEED_URLS) {
    const videoId = extractVideoId(url);
    if (!videoId) continue;
    try {
      const live = await fetchVideoLive(videoId);
      await recordSnapshot(live, url, 'initial-seed');
    } catch (err) {
      console.warn(`[seed] Could not fetch ${videoId}: ${err.message}`);
    }
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      await serveStatic(urlObj.pathname, res);
    } else {
      sendError(res, 405, 'Method not allowed');
    }
  } catch (err) {
    console.error('[server error]', err);
    if (!res.headersSent) {
      sendError(res, 500, 'Internal server error');
    }
  }
});

async function startServer() {
  await seedInitialVideosIfNeeded();
  scheduler.start();

  server.listen(PORT, HOST, () => {
    const lanUrls = getLanUrls(PORT);
    console.log(`YouTube Watcher running at http://127.0.0.1:${PORT}`);
    if (lanUrls.length > 0) {
      console.log(`Mobile / LAN access: ${lanUrls.join('  |  ')}`);
    }
    console.log(
      `Hourly server collector active (every ${scheduler.intervalMinutes} min, next run: ${scheduler.nextRunAt})`
    );
  });
}

if (require.main === module) {
  startServer();
}

module.exports = { server, scheduler, startServer };
