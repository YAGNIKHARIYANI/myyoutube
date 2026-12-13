# YouTube Watcher

A lightweight, zero-dependency Node.js web application for tracking YouTube video views with **hourly JSON snapshots**, **daily comparison matching**, **live difference analytics**, and **auto-adapting Mobile & Desktop views**.

## Features

- **Direct Live Fetching (No API Key Required):** Paste any YouTube link (`youtu.be/...?si=...`, `watch?v=...`, `/shorts/`, `/live/`, or video IDs) to fetch live views, title, channel name, thumbnail, and duration.
- **Hourly Server Collector:** Runs automatically every hour in the background (`POLL_INTERVAL_MINUTES=60` by default) with low CPU and memory footprint.
- **Hourly & Daily JSON Storage:** Stores a summary registry in `data/videos.json` and per-video hourly + daily logs in `data/history/<videoId>.json`.
- **Difference & Growth Analytics:**
  - Last-hour view delta, daily gain (matched against previous day's closing views), day-over-day delta, 24h velocity, and projected +24h / +7d views
  - Portfolio comparison leaderboard & fastest-growing video indicator
  - Next view milestone progress bar with ETA
  - Peak hour & best day insights
  - Interactive SVG charts (`Hourly Views`, `Hourly Δ`, `Daily Gain`) and raw JSON viewer/exporter
- **Auto Mobile View & View Mode Switcher:** Automatically switches to a dedicated Mobile App UI on phones/narrow screens, with an in-app `Auto / Mobile / Desktop` switcher and LAN phone access URL modal.

## Quick Start

```bash
npm start
```

Open `http://127.0.0.1:3000` (or the LAN IP printed in the console for mobile devices on the same Wi-Fi).

### Environment Variables

- `PORT` — HTTP server port (default: `3000`)
- `HOST` — Bind address (default: `0.0.0.0`)
- `POLL_INTERVAL_MINUTES` — Auto-fetch interval in minutes (default: `60`)

## Tests

```bash
node --test
```
