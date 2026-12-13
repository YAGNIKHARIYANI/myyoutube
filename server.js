'use strict';

const fsSync = require('node:fs');
const path = require('node:path');

// Load local .env if present (ignored by git; Vercel injects env vars automatically)
try {
  const envPath = path.join(__dirname, '.env');
  if (fsSync.existsSync(envPath)) {
    for (const line of fsSync.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      const val = m[2].replace(/^["']|["']$/g, '');
      if (process.env[m[1]] === undefined) process.env[m[1]] = val;
    }
  }
} catch {
  // ignore
}

const http = require('node:http');
const fs = require('node:fs/promises');

const { HourlyScheduler } = require('./lib/scheduler');
const { getLanUrls, sendError, ensureSeeded, handleApiRequest } = require('./lib/apiHandler');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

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

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApiRequest(req, res, { scheduler, port: PORT });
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
  await ensureSeeded();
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
