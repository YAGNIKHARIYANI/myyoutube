'use strict';

const { getAllVideos, recordSnapshot } = require('./storage');
const { fetchVideoLive } = require('./youtube');

const DEFAULT_INTERVAL_MINUTES = Number(process.env.POLL_INTERVAL_MINUTES || 60);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class HourlyScheduler {
  constructor(intervalMinutes = DEFAULT_INTERVAL_MINUTES) {
    this.intervalMinutes = Math.max(1, intervalMinutes);
    this.timer = null;
    this.isRunning = false;
    this.lastRunAt = null;
    this.nextRunAt = null;
    this.lastRunDurationMs = null;
    this.lastRunSummary = null;
  }

  /**
   * Computes milliseconds until next top-of-hour (when interval === 60)
   * or intervalMinutes * 60s otherwise.
   */
  _computeNextDelayMs() {
    if (this.intervalMinutes === 60) {
      const now = new Date();
      const next = new Date(now);
      next.setMinutes(60, 5, 0); // 5 seconds past the top of the next hour
      return Math.max(5000, next.getTime() - now.getTime());
    }
    return this.intervalMinutes * 60 * 1000;
  }

  start() {
    this.stop();
    this._scheduleNext();
  }

  stop() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextRunAt = null;
  }

  _scheduleNext() {
    const delayMs = this._computeNextDelayMs();
    this.nextRunAt = new Date(Date.now() + delayMs).toISOString();
    this.timer = setTimeout(async () => {
      try {
        await this.runCollectionCycle('hourly-cron');
      } finally {
        this._scheduleNext();
      }
    }, delayMs);
    // Allow process to exit cleanly if only timer remains
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  async runCollectionCycle(source = 'manual-sync') {
    if (this.isRunning) {
      return { skipped: true, reason: 'Collection cycle already in progress' };
    }

    this.isRunning = true;
    const startedAt = Date.now();
    const results = [];
    let succeeded = 0;
    let failed = 0;

    try {
      const videos = await getAllVideos();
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

        // Polite stagger between requests to keep server & network lightweight
        if (i < videos.length - 1) {
          await sleep(350);
        }
      }

      this.lastRunAt = new Date().toISOString();
      this.lastRunDurationMs = Date.now() - startedAt;
      this.lastRunSummary = {
        source,
        total: videos.length,
        succeeded,
        failed,
        ranAt: this.lastRunAt
      };

      return {
        skipped: false,
        summary: this.lastRunSummary,
        results
      };
    } finally {
      this.isRunning = false;
    }
  }

  getStatus() {
    return {
      intervalMinutes: this.intervalMinutes,
      isRunning: this.isRunning,
      lastRunAt: this.lastRunAt,
      nextRunAt: this.nextRunAt,
      lastRunDurationMs: this.lastRunDurationMs,
      lastRunSummary: this.lastRunSummary
    };
  }
}

module.exports = { HourlyScheduler };
