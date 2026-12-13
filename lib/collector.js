'use strict';

const { getAllVideos, recordSnapshot } = require('./storage');
const { fetchVideoLive } = require('./youtube');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function collectAllVideos(source = 'manual-sync') {
  const startedAt = Date.now();
  const videos = await getAllVideos();
  const results = [];
  let succeeded = 0;
  let failed = 0;

  for (let i = 0; i < videos.length; i++) {
    const video = videos[i];
    try {
      const live = await fetchVideoLive(video.videoId);
      const { liveDiff } = await recordSnapshot(live, video.originalUrl, source);
      succeeded++;
      results.push({
        videoId: video.videoId,
        title: live.title,
        views: live.views,
        liveDiff,
        ok: true
      });
    } catch (err) {
      failed++;
      results.push({
        videoId: video.videoId,
        title: video.title,
        error: err.message,
        ok: false
      });
    }

    if (i < videos.length - 1) {
      await sleep(250);
    }
  }

  const ranAt = new Date().toISOString();
  return {
    skipped: false,
    durationMs: Date.now() - startedAt,
    summary: {
      source,
      total: videos.length,
      succeeded,
      failed,
      ranAt
    },
    results
  };
}

module.exports = { collectAllVideos };
