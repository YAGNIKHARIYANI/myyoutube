'use strict';

const { collectAllVideos } = require('./collector');

const DEFAULT_INTERVAL_MINUTES = Number(process.env.POLL_INTERVAL_MINUTES || 60);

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

  _computeNextDelayMs() {
    if (this.intervalMinutes === 60) {
      const now = new Date();
      const next = new Date(now);
      next.setMinutes(60, 5, 0);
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
      } catch (err) {
        console.warn(`[hourly-cron] Transient error (will retry next hour): ${err.message}`);
      } finally {
        this._scheduleNext();
      }
    }, delayMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  async runCollectionCycle(source = 'manual-sync') {
    if (this.isRunning) {
      return { skipped: true, reason: 'Collection cycle already in progress' };
    }

    this.isRunning = true;
    try {
      const outcome = await collectAllVideos(source);
      this.lastRunAt = outcome.summary.ranAt;
      this.lastRunDurationMs = outcome.durationMs;
      this.lastRunSummary = outcome.summary;
      return outcome;
    } finally {
      this.isRunning = false;
    }
  }

  getStatus() {
    return {
      mode: 'local-daemon',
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
