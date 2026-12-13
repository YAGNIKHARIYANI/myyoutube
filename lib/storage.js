'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const IS_VERCEL = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
const LOCAL_DATA_DIR = path.join(__dirname, '..', 'data');
const TMP_DATA_DIR = path.join('/tmp', 'youtube-watcher-data');

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const HAS_KV = Boolean(KV_URL && KV_TOKEN);

const DATA_DIR = IS_VERCEL ? TMP_DATA_DIR : LOCAL_DATA_DIR;
const HISTORY_DIR = path.join(DATA_DIR, 'history');
const VIDEOS_FILE = path.join(DATA_DIR, 'videos.json');

const KV_VIDEOS_KEY = 'ytw:videos';
const kvHistoryKey = (videoId) => `ytw:history:${videoId}`;

// Lightweight in-process promise queue to serialize writes cleanly
let writeQueue = Promise.resolve();
function enqueueWrite(task) {
  const run = writeQueue.then(task, task);
  writeQueue = run.catch(() => {});
  return run;
}

function getStorageMode() {
  if (HAS_KV) {
    return {
      mode: 'vercel-kv',
      persistent: true,
      label: 'Vercel KV / Upstash JSON (Persistent)'
    };
  }
  if (IS_VERCEL) {
    return {
      mode: 'vercel-tmp',
      persistent: false,
      label: 'Vercel /tmp (Ephemeral — add Upstash Redis in Vercel Storage for permanent history)'
    };
  }
  return {
    mode: 'local-disk',
    persistent: true,
    label: 'Local JSON (data/history/*.json)'
  };
}

async function kvCommand(args) {
  const res = await fetch(KV_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${KV_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(10000)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`KV REST HTTP ${res.status}: ${errText || res.statusText}`);
  }
  const data = await res.json();
  if (data.error) {
    throw new Error(`KV Error: ${data.error}`);
  }
  return data.result;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Formats local calendar date YYYY-MM-DD and local hour key YYYY-MM-DDTHH:00.
 */
function getTimeKeys(date = new Date()) {
  const year = date.getFullYear();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const hour = pad2(date.getHours());
  const dateKey = `${year}-${month}-${day}`;
  const hourKey = `${dateKey}T${hour}:00`;
  return { dateKey, hourKey, iso: date.toISOString() };
}

async function ensureDirs() {
  if (HAS_KV) return;
  await fs.mkdir(HISTORY_DIR, { recursive: true });
}

async function readJsonSafe(filePath, fallback, kvKey = null) {
  if (HAS_KV && kvKey) {
    const raw = await kvCommand(['GET', kvKey]);
    if (!raw) return fallback;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  }

  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

async function writeJsonAtomic(filePath, data, kvKey = null) {
  if (HAS_KV && kvKey) {
    await kvCommand(['SET', kvKey, JSON.stringify(data)]);
    return;
  }

  await ensureDirs();
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpPath, filePath);
}

async function hasVideosFile() {
  if (HAS_KV) {
    const raw = await kvCommand(['GET', KV_VIDEOS_KEY]);
    return raw !== null && raw !== undefined;
  }

  try {
    await fs.access(VIDEOS_FILE);
    return true;
  } catch {
    return false;
  }
}

async function getAllVideos() {
  const store = await readJsonSafe(VIDEOS_FILE, { videos: [] }, KV_VIDEOS_KEY);
  return Array.isArray(store.videos) ? store.videos : [];
}

async function getVideoHistory(videoId) {
  const filePath = path.join(HISTORY_DIR, `${videoId}.json`);
  return readJsonSafe(filePath, null, kvHistoryKey(videoId));
}

/**
 * Rebuilds daily summaries from the hourly array so day-matching is always consistent.
 */
function computeDailyMap(hourly) {
  const daily = {};
  let prevDayEndViews = null;

  for (const entry of hourly) {
    const dKey = entry.dateKey;
    if (!daily[dKey]) {
      daily[dKey] = {
        date: dKey,
        firstViews: entry.views,
        previousDayEndViews: prevDayEndViews,
        endViews: entry.views,
        minViews: entry.views,
        maxViews: entry.views,
        dailyGain: 0,
        hourlyCount: 0,
        lastUpdatedAt: entry.updatedAt || entry.timestamp
      };
    }

    const day = daily[dKey];
    day.endViews = entry.views;
    day.minViews = Math.min(day.minViews, entry.views);
    day.maxViews = Math.max(day.maxViews, entry.views);
    day.hourlyCount += 1;
    day.lastUpdatedAt = entry.updatedAt || entry.timestamp;

    const baseline = day.previousDayEndViews !== null ? day.previousDayEndViews : day.firstViews;
    day.dailyGain = day.endViews - baseline;
  }

  const sortedDates = Object.keys(daily).sort();
  let runningPrevEnd = null;
  for (const dKey of sortedDates) {
    const day = daily[dKey];
    day.previousDayEndViews = runningPrevEnd;
    const baseline = runningPrevEnd !== null ? runningPrevEnd : day.firstViews;
    day.dailyGain = day.endViews - baseline;
    runningPrevEnd = day.endViews;
  }

  return daily;
}

/**
 * Records a live fetch snapshot into both history JSON (hourly & daily)
 * and videos registry JSON (summary card metadata).
 */
function recordSnapshot(liveData, originalUrl = null, source = 'manual') {
  return enqueueWrite(async () => {
    await ensureDirs();

    const now = liveData.fetchedAt ? new Date(liveData.fetchedAt) : new Date();
    const { dateKey, hourKey, iso } = getTimeKeys(now);
    const historyPath = path.join(HISTORY_DIR, `${liveData.videoId}.json`);
    const histKey = kvHistoryKey(liveData.videoId);

    let history = await readJsonSafe(historyPath, null, histKey);
    if (!history) {
      history = {
        videoId: liveData.videoId,
        title: liveData.title,
        author: liveData.author,
        canonicalUrl: liveData.canonicalUrl,
        originalUrl: originalUrl || liveData.canonicalUrl,
        createdAt: iso,
        updatedAt: iso,
        hourly: [],
        daily: {}
      };
    } else {
      history.title = liveData.title;
      history.author = liveData.author;
      history.canonicalUrl = liveData.canonicalUrl;
      if (originalUrl && !history.originalUrl) {
        history.originalUrl = originalUrl;
      }
      history.updatedAt = iso;
    }

    const hourly = Array.isArray(history.hourly) ? history.hourly : [];
    const lastEntry = hourly[hourly.length - 1] || null;
    const previousStoredViews = lastEntry ? lastEntry.views : null;

    if (lastEntry && lastEntry.hourKey === hourKey) {
      const prevHourEntry = hourly.length >= 2 ? hourly[hourly.length - 2] : null;
      const deltaFromPrev = prevHourEntry ? liveData.views - prevHourEntry.views : 0;
      const hoursSincePrev = prevHourEntry
        ? Math.max(1, Math.round((new Date(iso) - new Date(prevHourEntry.timestamp)) / 3600000))
        : 0;

      lastEntry.views = liveData.views;
      lastEntry.updatedAt = iso;
      lastEntry.minViews = Math.min(lastEntry.minViews ?? liveData.views, liveData.views);
      lastEntry.maxViews = Math.max(lastEntry.maxViews ?? liveData.views, liveData.views);
      lastEntry.deltaFromPrev = deltaFromPrev;
      lastEntry.hoursSincePrev = hoursSincePrev;
      lastEntry.ratePerHour =
        hoursSincePrev > 0 ? Number((deltaFromPrev / hoursSincePrev).toFixed(2)) : 0;
      lastEntry.fetchesInHour = (lastEntry.fetchesInHour || 1) + 1;
      lastEntry.lastSource = source;
    } else {
      const deltaFromPrev = lastEntry ? liveData.views - lastEntry.views : 0;
      const hoursSincePrev = lastEntry
        ? Math.max(1, Math.round((new Date(iso) - new Date(lastEntry.timestamp)) / 3600000))
        : 0;

      hourly.push({
        hourKey,
        dateKey,
        timestamp: iso,
        updatedAt: iso,
        views: liveData.views,
        minViews: liveData.views,
        maxViews: liveData.views,
        deltaFromPrev,
        hoursSincePrev,
        ratePerHour:
          hoursSincePrev > 0 ? Number((deltaFromPrev / hoursSincePrev).toFixed(2)) : 0,
        fetchesInHour: 1,
        lastSource: source
      });
    }

    history.hourly = hourly;
    history.daily = computeDailyMap(hourly);
    await writeJsonAtomic(historyPath, history, histKey);

    const store = await readJsonSafe(VIDEOS_FILE, { videos: [] }, KV_VIDEOS_KEY);
    const videos = Array.isArray(store.videos) ? store.videos : [];
    const idx = videos.findIndex((v) => v.videoId === liveData.videoId);

    const existing = idx !== -1 ? videos[idx] : null;
    const latestHour = hourly[hourly.length - 1];
    const todaySummary = history.daily[dateKey];
    const initialViews = hourly[0]?.views ?? liveData.views;
    const liveDiffSinceLastFetch =
      existing && typeof existing.latestViews === 'number'
        ? liveData.views - existing.latestViews
        : previousStoredViews !== null
          ? liveData.views - previousStoredViews
          : 0;

    const record = {
      videoId: liveData.videoId,
      originalUrl: originalUrl || existing?.originalUrl || liveData.canonicalUrl,
      canonicalUrl: liveData.canonicalUrl,
      title: liveData.title,
      author: liveData.author,
      thumbnail: liveData.thumbnail,
      fallbackThumbnail: liveData.fallbackThumbnail,
      durationSeconds: liveData.durationSeconds,
      publishedAt: liveData.publishedAt,
      isLive: liveData.isLive,
      addedAt: existing?.addedAt || iso,
      lastFetchedAt: iso,
      initialViews,
      previousFetchViews: existing?.latestViews ?? liveData.views,
      latestViews: liveData.views,
      liveDiff: liveDiffSinceLastFetch,
      hourlyDelta: latestHour?.deltaFromPrev ?? 0,
      hourlyRate: latestHour?.ratePerHour ?? 0,
      dailyGain: todaySummary?.dailyGain ?? 0,
      totalTrackedGain: liveData.views - initialViews,
      snapshotsCount: hourly.length,
      daysTracked: Object.keys(history.daily).length
    };

    if (idx !== -1) {
      videos[idx] = record;
    } else {
      videos.unshift(record);
    }

    await writeJsonAtomic(VIDEOS_FILE, { updatedAt: iso, videos }, KV_VIDEOS_KEY);
    return { video: record, history, liveDiff: liveDiffSinceLastFetch };
  });
}

function removeVideo(videoId, deleteHistory = true) {
  return enqueueWrite(async () => {
    const store = await readJsonSafe(VIDEOS_FILE, { videos: [] }, KV_VIDEOS_KEY);
    const videos = Array.isArray(store.videos) ? store.videos : [];
    const filtered = videos.filter((v) => v.videoId !== videoId);
    const removed = filtered.length !== videos.length;

    if (removed) {
      await writeJsonAtomic(
        VIDEOS_FILE,
        { updatedAt: new Date().toISOString(), videos: filtered },
        KV_VIDEOS_KEY
      );
    }

    if (deleteHistory) {
      if (HAS_KV) {
        await kvCommand(['DEL', kvHistoryKey(videoId)]);
      } else {
        const historyPath = path.join(HISTORY_DIR, `${videoId}.json`);
        await fs.rm(historyPath, { force: true });
      }
    }

    return removed;
  });
}

async function getStorageFootprint() {
  if (HAS_KV) {
    const videos = await getAllVideos();
    let totalBytes = Buffer.byteLength(JSON.stringify(videos), 'utf8');
    for (const v of videos) {
      const h = await getVideoHistory(v.videoId);
      if (h) totalBytes += Buffer.byteLength(JSON.stringify(h), 'utf8');
    }
    return { totalBytes, fileCount: videos.length + 1 };
  }

  let totalBytes = 0;
  let fileCount = 0;

  try {
    const vStat = await fs.stat(VIDEOS_FILE);
    totalBytes += vStat.size;
    fileCount += 1;
  } catch {
    // ignore if missing
  }

  try {
    const entries = await fs.readdir(HISTORY_DIR);
    for (const name of entries) {
      if (!name.endsWith('.json')) continue;
      const st = await fs.stat(path.join(HISTORY_DIR, name));
      totalBytes += st.size;
      fileCount += 1;
    }
  } catch {
    // ignore if missing
  }

  return { totalBytes, fileCount };
}

async function exportAllData() {
  const videos = await getAllVideos();
  const histories = {};
  for (const v of videos) {
    histories[v.videoId] = await getVideoHistory(v.videoId);
  }
  return {
    exportedAt: new Date().toISOString(),
    storageMode: getStorageMode(),
    videosCount: videos.length,
    videos,
    histories
  };
}

module.exports = {
  DATA_DIR,
  HISTORY_DIR,
  getStorageMode,
  getTimeKeys,
  hasVideosFile,
  getAllVideos,
  getVideoHistory,
  recordSnapshot,
  removeVideo,
  getStorageFootprint,
  exportAllData
};
