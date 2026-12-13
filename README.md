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
- `KV_REST_API_URL` & `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN`) — Persistent Upstash/KV REST JSON store for Vercel
- `REDIS_URL` or `KV_URL` — Persistent Redis TCP/TLS JSON store
- `BLOB_READ_WRITE_TOKEN` — Persistent Vercel Blob JSON store
- `CRON_SECRET` — Optional bearer token protecting `/api/cron`

## Deploy on Vercel (Hobby & Pro)

1. Import this repository in Vercel (`vercel.json` automatically serves `public/` and routes `/api/*` to `api/index.js`).
2. **Persistent JSON Data Storage (No Data Loss):** In your Vercel project, go to **Storage → Create Database** and connect **either**:
   - **Vercel Blob** (automatically injects `BLOB_READ_WRITE_TOKEN`), **OR**
   - **Upstash Redis / Redis** (automatically injects `KV_REST_API_URL` / `UPSTASH_REDIS_REST_URL` or `REDIS_URL`),
   then **Redeploy** once. All hourly & daily JSON files will then persist permanently on Vercel across deployments and devices.
3. **Hourly Auto-Sync on Vercel Hobby:**
   - `vercel.json` configures a Hobby-compatible daily cron (`0 0 * * *`) at `/api/cron`.
   - For **hourly** automatic snapshots on Vercel Hobby, set a repository Variable `VERCEL_APP_URL` (e.g. `https://your-project.vercel.app`) in GitHub **Settings → Secrets and variables → Actions → Variables** to enable the included `.github/workflows/hourly-sync.yml` workflow.

## Tests

```bash
node --test
```
