(() => {
  'use strict';

  const VIEW_PREF_KEY = 'ytw_view_pref';
  const COOKIE_MAX_AGE = 31536000; // 1 year
  const COOKIE_CHUNK_SIZE = 2800;
  const COOKIE_MAX_CHUNKS = 3;
  const HISTORY_CACHE_KEY = 'ytw_history_cache';

  const BrowserCookieStore = {
    setCookie(name, value, maxAgeSec = COOKIE_MAX_AGE) {
      const secure = window.location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${maxAgeSec}; SameSite=Lax${secure}`;
    },
    getCookie(name) {
      const prefix = `${name}=`;
      const parts = document.cookie ? document.cookie.split('; ') : [];
      for (const part of parts) {
        if (part.startsWith(prefix)) {
          try {
            return decodeURIComponent(part.slice(prefix.length));
          } catch {
            return null;
          }
        }
      }
      return null;
    },
    deleteCookie(name) {
      document.cookie = `${name}=; path=/; max-age=0; SameSite=Lax`;
    },
    loadPrefs() {
      try {
        const raw = this.getCookie('ytw_prefs');
        return raw ? JSON.parse(raw) : {};
      } catch {
        return {};
      }
    },
    savePrefs(prefs) {
      try {
        this.setCookie('ytw_prefs', JSON.stringify(prefs));
      } catch {
        // ignore cookie write errors
      }
    },
    saveWatchlist(videos) {
      const compact = (videos || []).map((v) => ({
        id: v.videoId,
        u: v.originalUrl || v.canonicalUrl,
        t: String(v.title || '').slice(0, 60),
        a: String(v.author || '').slice(0, 32),
        iv: v.initialViews || 0,
        lv: v.latestViews || 0,
        hd: v.hourlyDelta || 0,
        dg: v.dailyGain || 0,
        lf: v.lastFetchedAt || ''
      }));

      const json = JSON.stringify(compact);
      let chunkIdx = 0;
      for (let i = 0; i < json.length && chunkIdx < COOKIE_MAX_CHUNKS; i += COOKIE_CHUNK_SIZE) {
        this.setCookie(`ytw_v${chunkIdx}`, json.slice(i, i + COOKIE_CHUNK_SIZE));
        chunkIdx++;
      }
      for (let j = chunkIdx; j < 6; j++) {
        this.deleteCookie(`ytw_v${j}`);
      }

      try {
        localStorage.setItem('ytw_videos_backup', JSON.stringify(videos || []));
      } catch {
        // ignore storage quota
      }
    },
    loadWatchlist() {
      let combined = '';
      for (let i = 0; i < COOKIE_MAX_CHUNKS; i++) {
        const part = this.getCookie(`ytw_v${i}`);
        if (!part) break;
        combined += part;
      }
      if (!combined) return [];
      try {
        const parsed = JSON.parse(combined);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    },
    saveVideoHistory(videoId, history) {
      if (!videoId || !history) return;
      try {
        const cache = JSON.parse(localStorage.getItem(HISTORY_CACHE_KEY) || '{}');
        cache[videoId] = history;
        localStorage.setItem(HISTORY_CACHE_KEY, JSON.stringify(cache));
      } catch {
        // ignore quota
      }
    },
    getByteSize() {
      return new Blob([document.cookie || '']).size;
    },
    clearAll() {
      this.deleteCookie('ytw_prefs');
      for (let i = 0; i < 6; i++) {
        this.deleteCookie(`ytw_v${i}`);
      }
      try {
        localStorage.removeItem(VIEW_PREF_KEY);
        localStorage.removeItem('ytw_videos_backup');
        localStorage.removeItem(HISTORY_CACHE_KEY);
      } catch {
        // ignore
      }
    }
  };

  const savedPrefs = BrowserCookieStore.loadPrefs();

  const state = {
    videos: [],
    overview: null,
    scheduler: null,
    serverStats: null,
    selectedVideoId: savedPrefs.selectedVideoId || null,
    selectedAnalytics: null,
    selectedRawJson: null,
    chartMode: savedPrefs.chartMode || 'hourly-views',
    activeTab: 'hourly',
    searchQuery: '',
    sortBy: savedPrefs.sortBy || 'added',
    viewPref: savedPrefs.viewPref || localStorage.getItem(VIEW_PREF_KEY) || 'auto',
    resolvedMode: 'desktop',
    mobileTab: 'feed',
    hasSyncedCookies: false
  };

  const els = {
    activeModeBadge: document.getElementById('activeModeBadge'),
    serverStatsText: document.getElementById('serverStatsText'),
    schedulerStatusText: document.getElementById('schedulerStatusText'),
    cookieStatusText: document.getElementById('cookieStatusText'),
    clearCookiesBtn: document.getElementById('clearCookiesBtn'),
    syncAllBtn: document.getElementById('syncAllBtn'),
    addVideoForm: document.getElementById('addVideoForm'),
    videoUrlInput: document.getElementById('videoUrlInput'),
    pasteLinkBtn: document.getElementById('pasteLinkBtn'),
    addVideoBtn: document.getElementById('addVideoBtn'),
    kpiVideosCount: document.getElementById('kpiVideosCount'),
    kpiTotalViews: document.getElementById('kpiTotalViews'),
    kpiHourlyDelta: document.getElementById('kpiHourlyDelta'),
    kpiFastestSub: document.getElementById('kpiFastestSub'),
    kpiDailyGain: document.getElementById('kpiDailyGain'),
    searchInput: document.getElementById('searchInput'),
    sortSelect: document.getElementById('sortSelect'),
    videosGrid: document.getElementById('videosGrid'),
    leaderboardSection: document.getElementById('leaderboardSection'),
    leaderboardBody: document.getElementById('leaderboardBody'),
    fastestLeaderPill: document.getElementById('fastestLeaderPill'),
    inspectorSection: document.getElementById('inspectorSection'),
    inspectorThumb: document.getElementById('inspectorThumb'),
    inspectorTitle: document.getElementById('inspectorTitle'),
    inspectorAuthor: document.getElementById('inspectorAuthor'),
    inspectorLink: document.getElementById('inspectorLink'),
    inspectorFetchBtn: document.getElementById('inspectorFetchBtn'),
    inspectorDownloadBtn: document.getElementById('inspectorDownloadBtn'),
    velocityTrendPill: document.getElementById('velocityTrendPill'),
    milestoneLabel: document.getElementById('milestoneLabel'),
    milestoneEta: document.getElementById('milestoneEta'),
    milestoneFill: document.getElementById('milestoneFill'),
    milestoneSub: document.getElementById('milestoneSub'),
    inspectorMetrics: document.getElementById('inspectorMetrics'),
    chartContainer: document.getElementById('chartContainer'),
    hourlyTableBody: document.getElementById('hourlyTableBody'),
    dailyTableBody: document.getElementById('dailyTableBody'),
    rawJsonViewer: document.getElementById('rawJsonViewer'),
    jsonFileLabel: document.getElementById('jsonFileLabel'),
    copyJsonBtn: document.getElementById('copyJsonBtn'),
    mobileToolsTelemetry: document.getElementById('mobileToolsTelemetry'),
    mobileOpenJsonBtn: document.getElementById('mobileOpenJsonBtn'),
    mobileClearCookiesBtn: document.getElementById('mobileClearCookiesBtn'),
    mobileConnectBtn: document.getElementById('mobileConnectBtn'),
    phoneModal: document.getElementById('phoneModal'),
    closePhoneModalBtn: document.getElementById('closePhoneModalBtn'),
    lanUrlsList: document.getElementById('lanUrlsList'),
    previewMobileBtn: document.getElementById('previewMobileBtn'),
    toastContainer: document.getElementById('toastContainer')
  };

  const numFmt = new Intl.NumberFormat('en-US');

  function fmtNum(n) {
    return typeof n === 'number' && Number.isFinite(n) ? numFmt.format(n) : '0';
  }

  function fmtDelta(n) {
    if (typeof n !== 'number' || !Number.isFinite(n)) return '0';
    if (n > 0) return `+${numFmt.format(n)}`;
    return numFmt.format(n);
  }

  function deltaClass(n) {
    if (n > 0) return 'delta-pos';
    if (n < 0) return 'delta-neg';
    return 'delta-zero';
  }

  function fmtDuration(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function fmtBytes(bytes) {
    if (!bytes) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function fmtRelative(iso) {
    if (!iso) return 'Never';
    const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 15) return 'Just now';
    if (diffSec < 60) return `${diffSec}s ago`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return `${Math.floor(diffSec / 86400)}d ago`;
  }

  function fmtLocalTime(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    els.toastContainer.appendChild(toast);
    setTimeout(() => toast.remove(), 4200);
  }

  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // fallback below
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  // =========================================================================
  // View Mode Management (Auto-detect Mobile + Manual Override Option)
  // =========================================================================
  function isMobileDeviceOrViewport() {
    const isNarrow = window.matchMedia('(max-width: 768px)').matches;
    const isMobileUA = /Android|iPhone|iPad|iPod|Mobi|BlackBerry|IEMobile/i.test(
      navigator.userAgent
    );
    return isNarrow || (isMobileUA && window.innerWidth <= 920);
  }

  function applyViewMode(pref = state.viewPref) {
    state.viewPref = pref;
    localStorage.setItem(VIEW_PREF_KEY, pref);

    const resolved =
      pref === 'auto' ? (isMobileDeviceOrViewport() ? 'mobile' : 'desktop') : pref;
    const changed = state.resolvedMode !== resolved;
    state.resolvedMode = resolved;

    document.body.dataset.viewMode = resolved;
    document.querySelectorAll('.view-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.viewPref === pref);
    });

    const label =
      pref === 'auto'
        ? `${resolved === 'mobile' ? 'Mobile' : 'Desktop'} (Auto)`
        : resolved === 'mobile'
          ? 'Mobile View'
          : 'Desktop View';
    els.activeModeBadge.textContent = label;

    if (changed && !els.inspectorSection.hidden) {
      renderChart();
    }
    if (els.cookieStatusText) {
      persistBrowserState();
    }
  }

  function persistBrowserState() {
    BrowserCookieStore.savePrefs({
      viewPref: state.viewPref,
      chartMode: state.chartMode,
      sortBy: state.sortBy,
      selectedVideoId: state.selectedVideoId
    });
    if (state.hasLoadedOverview && Array.isArray(state.videos)) {
      BrowserCookieStore.saveWatchlist(state.videos);
    }
    if (els.cookieStatusText) {
      const bytes = BrowserCookieStore.getByteSize();
      els.cookieStatusText.textContent = `Browser Cookie: ${fmtBytes(bytes)} (${state.videos.length} videos)`;
    }
  }

  function setMobileTab(tabName) {
    state.mobileTab = tabName;
    document.body.dataset.mobileTab = tabName;
    document.querySelectorAll('.mob-nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mobNav === tabName);
    });
    if (tabName === 'analytics' && !els.inspectorSection.hidden) {
      requestAnimationFrame(() => renderChart());
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function apiJson(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  async function addLinksToServer(rawLinks, switchToFeedOnMobile = true) {
    const res = await apiJson('/api/videos', {
      method: 'POST',
      body: JSON.stringify({ urls: rawLinks })
    });
    const count = res.added?.length || 0;
    const first = res.added?.[0]?.video;
    showToast(
      count === 1 && first
        ? `Added "${first.title}" (${fmtNum(first.latestViews)} views)`
        : `Added/updated ${count} video(s) on server`,
      'success'
    );
    if (res.errors?.length) {
      showToast(`Failed ${res.errors.length} link(s): ${res.errors[0].error}`, 'error');
    }
    await loadOverview(false);
    if (first?.videoId) {
      await loadInspector(first.videoId, false);
    }
    if (switchToFeedOnMobile && state.resolvedMode === 'mobile') {
      setMobileTab('feed');
    }
  }

  async function loadOverview(autoSelectFirst = false) {
    let data = await apiJson('/api/overview');

    // On first load of session, restore any video links saved in browser cookies if missing on server
    if (!state.hasSyncedCookies) {
      state.hasSyncedCookies = true;
      const cookieList = BrowserCookieStore.loadWatchlist();
      const serverIds = new Set((data.videos || []).map((v) => v.videoId));
      const missingLinks = cookieList
        .filter((item) => item && item.id && item.u && !serverIds.has(item.id))
        .map((item) => item.u);

      if (missingLinks.length > 0) {
        try {
          await apiJson('/api/videos', {
            method: 'POST',
            body: JSON.stringify({ urls: missingLinks.join('\n') })
          });
          data = await apiJson('/api/overview');
          showToast(`Restored ${missingLinks.length} video(s) from browser cookie`, 'info');
        } catch {
          // ignore restore failure
        }
      }
    }

    state.hasLoadedOverview = true;
    state.videos = data.videos || [];
    state.overview = data.overview;
    state.scheduler = data.scheduler;
    state.serverStats = data.serverStats;

    renderHeaderAndKpis();
    renderVideosGrid();
    renderLeaderboard();
    persistBrowserState();

    if (state.selectedVideoId && state.videos.some((v) => v.videoId === state.selectedVideoId)) {
      await loadInspector(state.selectedVideoId, false);
    } else if (autoSelectFirst && state.videos.length > 0) {
      await loadInspector(state.videos[0].videoId, false);
    } else if (state.videos.length === 0) {
      state.selectedVideoId = null;
      els.inspectorSection.hidden = true;
    }
  }

  function renderHeaderAndKpis() {
    const ov = state.overview || {};
    const stats = state.serverStats || {};
    const sched = state.scheduler || {};

    els.kpiVideosCount.textContent = fmtNum(ov.videosCount || 0);
    els.kpiTotalViews.textContent = fmtNum(ov.totalViews || 0);

    els.kpiHourlyDelta.textContent = fmtDelta(ov.totalHourlyDelta || 0);
    els.kpiHourlyDelta.className = `kpi-value ${deltaClass(ov.totalHourlyDelta || 0)}`;
    if (ov.fastestVideo) {
      els.kpiFastestSub.textContent = `Top: ${ov.fastestVideo.title.slice(0, 26)}`;
    }

    els.kpiDailyGain.textContent = fmtDelta(ov.totalDailyGain || 0);
    els.kpiDailyGain.className = `kpi-value ${deltaClass(ov.totalDailyGain || 0)}`;

    const storageMode = stats.storageMode;
    const storeTag =
      storageMode?.mode === 'vercel-kv'
        ? 'Vercel KV'
        : storageMode?.mode === 'vercel-tmp'
          ? 'Vercel /tmp (ephemeral)'
          : 'Local JSON';

    const telemetry = `${storeTag} • RAM ${stats.rssMB ?? 0} MB • ${fmtBytes(
      stats.storageBytes || 0
    )} (${stats.storageFiles || 0} files)`;
    els.serverStatsText.textContent = telemetry;
    els.mobileToolsTelemetry.textContent = `${
      storageMode?.label || telemetry
    } • Uptime ${stats.uptimeSec ?? 0}s`;

    updateSchedulerLabel(sched, storageMode);
  }

  function updateSchedulerLabel(sched = state.scheduler, storageMode = state.serverStats?.storageMode) {
    if (!sched) return;
    if (sched.mode === 'vercel-serverless') {
      const lastTxt = sched.lastRunAt ? `Last sync: ${fmtRelative(sched.lastRunAt)}` : 'Ready';
      const warn =
        storageMode && !storageMode.persistent
          ? ' • Connect Upstash Redis in Vercel Storage for permanent hourly JSON'
          : ' • Persistent Vercel KV active';
      els.schedulerStatusText.textContent = `Vercel Serverless (/api/cron) • ${lastTxt}${warn}`;
      return;
    }

    const nextMs = sched.nextRunAt ? new Date(sched.nextRunAt).getTime() - Date.now() : null;
    let nextTxt = 'scheduled';
    if (nextMs !== null) {
      const mins = Math.max(0, Math.ceil(nextMs / 60000));
      nextTxt = mins >= 60 ? `in ~${Math.floor(mins / 60)}h ${mins % 60}m` : `in ${mins}m`;
    }
    const lastTxt = sched.lastRunAt
      ? `Last auto-sync: ${fmtRelative(sched.lastRunAt)}`
      : 'Hourly auto-sync active';
    els.schedulerStatusText.textContent = `Hourly server collector: every ${sched.intervalMinutes}m • Next ${nextTxt} • ${lastTxt}`;
  }

  function getFilteredVideos() {
    const q = state.searchQuery.trim().toLowerCase();
    let list = state.videos.filter((v) => {
      if (!q) return true;
      return (
        v.title.toLowerCase().includes(q) ||
        v.author.toLowerCase().includes(q) ||
        v.videoId.toLowerCase().includes(q)
      );
    });

    list = [...list].sort((a, b) => {
      switch (state.sortBy) {
        case 'views':
          return (b.latestViews || 0) - (a.latestViews || 0);
        case 'hourly':
          return (b.hourlyDelta || 0) - (a.hourlyDelta || 0);
        case 'daily':
          return (b.dailyGain || 0) - (a.dailyGain || 0);
        case 'added':
        default:
          return new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime();
      }
    });

    return list;
  }

  function renderVideosGrid() {
    const list = getFilteredVideos();

    if (state.videos.length === 0) {
      els.videosGrid.innerHTML = `
        <div class="empty-state card">
          No videos tracked yet. Paste a YouTube link above to start hourly JSON tracking!
        </div>
      `;
      return;
    }

    if (list.length === 0) {
      els.videosGrid.innerHTML = `
        <div class="empty-state card">
          No videos match "<strong>${escHtml(state.searchQuery)}</strong>".
        </div>
      `;
      return;
    }

    els.videosGrid.innerHTML = list
      .map((v) => {
        const isSelected = v.videoId === state.selectedVideoId;
        const dur = fmtDuration(v.durationSeconds);
        const liveDiffPill =
          v.liveDiff > 0
            ? `<span class="pill pill-green">${fmtDelta(v.liveDiff)} live</span>`
            : `<span class="pill pill-muted">${fmtDelta(v.liveDiff || 0)} Δ</span>`;

        return `
          <article class="card video-card ${isSelected ? 'selected' : ''}" data-video-id="${escHtml(
          v.videoId
        )}">
            <div class="thumb-wrap">
              <img
                src="${escHtml(v.thumbnail || v.fallbackThumbnail)}"
                alt="${escHtml(v.title)}"
                loading="lazy"
                onerror="if(this.src!=='${escHtml(v.fallbackThumbnail)}')this.src='${escHtml(
          v.fallbackThumbnail
        )}'"
              >
              ${v.isLive ? '<span class="live-badge">LIVE</span>' : ''}
              ${dur ? `<span class="duration-badge">${dur}</span>` : ''}
            </div>

            <div class="video-body">
              <h3 class="video-title" title="${escHtml(v.title)}">${escHtml(v.title)}</h3>
              <div class="video-channel">
                <span>${escHtml(v.author)}</span>
                <a class="video-link" href="${escHtml(
                  v.originalUrl || v.canonicalUrl
                )}" target="_blank" rel="noopener noreferrer" title="Open link">
                  youtu.be/${escHtml(v.videoId)} ↗
                </a>
              </div>

              <div class="views-hero">
                <div>
                  <div class="views-label">Current Live Views</div>
                  <div class="views-count">${fmtNum(v.latestViews)}</div>
                </div>
                ${liveDiffPill}
              </div>

              <div class="stats-row">
                <div class="stat-box">
                  <span>Last Hour</span>
                  <strong class="${deltaClass(v.hourlyDelta)}">${fmtDelta(v.hourlyDelta)}</strong>
                </div>
                <div class="stat-box">
                  <span>Today Gain</span>
                  <strong class="${deltaClass(v.dailyGain)}">${fmtDelta(v.dailyGain)}</strong>
                </div>
                <div class="stat-box">
                  <span>Total Gain</span>
                  <strong class="${deltaClass(v.totalTrackedGain)}">${fmtDelta(
          v.totalTrackedGain
        )}</strong>
                </div>
              </div>

              <div class="video-meta-foot">
                <span>${v.snapshotsCount || 1} hourly pts • ${v.daysTracked || 1} day(s)</span>
                <span title="${escHtml(v.lastFetchedAt)}">Fetched ${fmtRelative(v.lastFetchedAt)}</span>
              </div>

              <div class="video-actions">
                <button type="button" class="btn btn-primary btn-sm" data-action="fetch">Fetch Live</button>
                <button type="button" class="btn btn-secondary btn-sm" data-action="inspect">Analytics</button>
                <button type="button" class="btn btn-ghost btn-sm" data-action="json">JSON</button>
                <button type="button" class="btn btn-danger btn-sm" data-action="delete" title="Stop tracking">✕</button>
              </div>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function renderLeaderboard() {
    const comp = state.overview?.comparison || [];
    if (comp.length === 0) {
      els.leaderboardSection.hidden = true;
      return;
    }
    els.leaderboardSection.hidden = false;

    const leader = state.overview?.fastestVideo;
    els.fastestLeaderPill.textContent = leader
      ? `Top Mover: ${leader.title} (${fmtDelta(leader.hourlyDelta)}/hr)`
      : 'Top Mover: —';

    els.leaderboardBody.innerHTML = comp
      .map(
        (item) => `
      <tr class="leader-row" data-video-id="${escHtml(item.videoId)}" style="cursor:pointer;">
        <td>
          <div class="leader-video-cell">
            <img class="leader-thumb" src="${escHtml(item.thumbnail)}" alt="">
            <div>
              <div><strong>${escHtml(item.title)}</strong></div>
              <div class="muted" style="font-size:0.73rem;">${escHtml(item.author)}</div>
            </div>
          </div>
        </td>
        <td class="num"><strong>${fmtNum(item.latestViews)}</strong></td>
        <td class="num">
          <div class="share-bar-wrap">
            <span class="share-bar"><i style="width:${item.sharePct}%"></i></span>
            <span>${item.sharePct}%</span>
          </div>
        </td>
        <td class="num ${deltaClass(item.hourlyDelta)}">${fmtDelta(item.hourlyDelta)}</td>
        <td class="num ${deltaClass(item.dailyGain)}">${fmtDelta(item.dailyGain)}</td>
        <td class="num ${deltaClass(item.totalTrackedGain)}">${fmtDelta(
          item.totalTrackedGain
        )} (${item.growthPct}%)</td>
        <td class="num">${fmtNum(item.hourlyRate)}/hr</td>
      </tr>
    `
      )
      .join('');
  }

  async function loadInspector(videoId, scrollIntoView = true, openTab = null) {
    state.selectedVideoId = videoId;
    if (openTab) setActiveTab(openTab);
    renderVideosGrid();

    const [analytics, rawJson] = await Promise.all([
      apiJson(`/api/videos/${encodeURIComponent(videoId)}/analytics`),
      apiJson(`/api/videos/${encodeURIComponent(videoId)}/json`)
    ]);

    state.selectedAnalytics = analytics;
    state.selectedRawJson = rawJson;
    BrowserCookieStore.saveVideoHistory(videoId, rawJson);
    persistBrowserState();

    renderInspector();

    if (scrollIntoView && state.resolvedMode === 'desktop') {
      els.inspectorSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function renderInspector() {
    const data = state.selectedAnalytics;
    if (!data || !data.video) {
      els.inspectorSection.hidden = true;
      return;
    }

    const { video, summary, hourly, daily } = data;
    els.inspectorSection.hidden = false;

    els.inspectorThumb.src = video.thumbnail || video.fallbackThumbnail;
    els.inspectorTitle.textContent = video.title;
    els.inspectorAuthor.textContent = video.author;
    els.inspectorLink.href = video.originalUrl || video.canonicalUrl;
    els.inspectorLink.textContent = video.originalUrl || video.canonicalUrl;
    els.inspectorDownloadBtn.href = `/api/videos/${encodeURIComponent(
      video.videoId
    )}/json?download=1`;
    els.inspectorDownloadBtn.download = `${video.videoId}-hourly.json`;

    // Velocity Trend Pill
    const trend = summary.velocityTrend || 'steady';
    els.velocityTrendPill.textContent =
      trend === 'accelerating'
        ? 'Accelerating ▲'
        : trend === 'slowing'
          ? 'Slowing ▼'
          : 'Steady ●';
    els.velocityTrendPill.className = `pill ${
      trend === 'accelerating'
        ? 'pill-green'
        : trend === 'slowing'
          ? 'pill-amber'
          : 'pill-blue'
    }`;

    // Milestone Progress
    const ms = summary.milestone;
    if (ms) {
      els.milestoneLabel.textContent = `Next Milestone: ${fmtNum(ms.nextMilestone)} views (${ms.progressPct}%)`;
      els.milestoneFill.style.width = `${ms.progressPct}%`;
      let etaTxt = 'Collecting hourly velocity...';
      if (ms.estHoursToMilestone !== null) {
        etaTxt =
          ms.estHoursToMilestone >= 48
            ? `ETA ~${Math.round(ms.estHoursToMilestone / 24)} days`
            : `ETA ~${ms.estHoursToMilestone} hrs`;
      }
      els.milestoneEta.textContent = etaTxt;
      els.milestoneSub.textContent = `${fmtNum(ms.remainingViews)} views remaining from ${fmtNum(
        summary.latestViews
      )} (since ${fmtNum(ms.prevMilestone)})`;
    }

    const peakText = summary.peakHour
      ? `${fmtDelta(summary.peakHour.delta)} (${summary.peakHour.hourKey.slice(5)})`
      : '—';
    const bestDayText = summary.bestDay
      ? `${fmtDelta(summary.bestDay.dailyGain)} (${summary.bestDay.date})`
      : '—';

    els.inspectorMetrics.innerHTML = `
      <div class="mini-kpi">
        <span>Current Views</span>
        <strong>${fmtNum(summary.latestViews)}</strong>
      </div>
      <div class="mini-kpi">
        <span>Last Hour Δ</span>
        <strong class="${deltaClass(summary.lastHourDelta)}">${fmtDelta(summary.lastHourDelta)}</strong>
      </div>
      <div class="mini-kpi">
        <span>Today's Gain</span>
        <strong class="${deltaClass(summary.todayGain)}">${fmtDelta(summary.todayGain)}</strong>
      </div>
      <div class="mini-kpi">
        <span>24h Gain</span>
        <strong class="${deltaClass(summary.gain24h)}">${fmtDelta(summary.gain24h)}</strong>
      </div>
      <div class="mini-kpi">
        <span>Avg Rate / Hour</span>
        <strong>${fmtNum(summary.avgPerHour)}/hr</strong>
      </div>
      <div class="mini-kpi">
        <span>Projected +24h / +7d</span>
        <strong class="${deltaClass(summary.projectedNext24h)}">${fmtDelta(
      summary.projectedNext24h
    )} / ${fmtDelta(summary.projectedNext7d)}</strong>
      </div>
      <div class="mini-kpi">
        <span>Peak Hour</span>
        <strong>${escHtml(peakText)}</strong>
      </div>
      <div class="mini-kpi">
        <span>Best Day</span>
        <strong>${escHtml(bestDayText)}</strong>
      </div>
    `;

    renderChart();
    renderHourlyTable(hourly);
    renderDailyTable(daily);
    els.jsonFileLabel.textContent = `data/history/${video.videoId}.json`;
    els.rawJsonViewer.textContent = JSON.stringify(state.selectedRawJson, null, 2);
  }

  function renderChart() {
    const data = state.selectedAnalytics;
    if (!data) return;

    const container = els.chartContainer;
    const isMob = state.resolvedMode === 'mobile';
    const width = Math.max(container.clientWidth || (isMob ? 340 : 720), 300);
    const height = isMob ? 195 : 230;
    const pad = { top: 18, right: 14, bottom: 32, left: isMob ? 48 : 64 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    let points = [];
    let isBar = false;
    let color = '#3b82f6';

    if (state.chartMode === 'hourly-views') {
      points = data.hourly.map((h) => ({
        label: h.hourKey.slice(5),
        value: h.views,
        meta: `${h.hourKey} • ${fmtNum(h.views)} views (${fmtDelta(h.deltaFromPrev)} Δ)`
      }));
      color = '#60a5fa';
    } else if (state.chartMode === 'hourly-delta') {
      isBar = true;
      points = data.hourly.map((h) => ({
        label: h.hourKey.slice(5),
        value: h.deltaFromPrev,
        meta: `${h.hourKey} • ${fmtDelta(h.deltaFromPrev)} views (${fmtNum(h.views)} total)`
      }));
      color = '#10b981';
    } else {
      isBar = true;
      points = data.daily.map((d) => ({
        label: d.date.slice(5),
        value: d.dailyGain,
        meta: `${d.date} • ${fmtDelta(d.dailyGain)} daily gain (End: ${fmtNum(d.endViews)})`
      }));
      color = '#f59e0b';
    }

    if (points.length === 0) {
      container.innerHTML = `<div class="empty-state">No snapshots yet.</div>`;
      return;
    }

    const values = points.map((p) => p.value);
    let minVal = Math.min(...values);
    let maxVal = Math.max(...values);

    if (isBar) {
      minVal = Math.min(0, minVal);
      if (maxVal === minVal) maxVal = minVal + 10;
    } else if (maxVal === minVal) {
      minVal = Math.max(0, minVal - 5);
      maxVal = maxVal + 5;
    } else {
      const margin = (maxVal - minVal) * 0.12;
      minVal = Math.max(0, Math.floor(minVal - margin));
      maxVal = Math.ceil(maxVal + margin);
    }

    const scaleX = (i) =>
      points.length === 1 ? pad.left + plotW / 2 : pad.left + (i / (points.length - 1)) * plotW;
    const scaleY = (v) => pad.top + plotH - ((v - minVal) / (maxVal - minVal || 1)) * plotH;

    const gridLines = [];
    for (let g = 0; g <= 3; g++) {
      const frac = g / 3;
      const val = Math.round(minVal + frac * (maxVal - minVal));
      const y = scaleY(val);
      gridLines.push(`
        <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="rgba(255,255,255,0.07)" />
        <text x="${pad.left - 6}" y="${y + 4}" text-anchor="end" fill="#94a3b8" font-size="10">${fmtNum(
        val
      )}</text>
      `);
    }

    let seriesSvg = '';
    const hitTargets = [];

    if (isBar) {
      const barWidth = Math.max(8, Math.min(44, plotW / Math.max(points.length, 1) - 8));
      const step = plotW / Math.max(points.length, 1);
      const zeroY = scaleY(0);

      points.forEach((pt, i) => {
        const cx = points.length === 1 ? pad.left + plotW / 2 : pad.left + step * i + step / 2;
        const valY = scaleY(pt.value);
        const y = pt.value >= 0 ? valY : zeroY;
        const h = Math.max(3, Math.abs(zeroY - valY));
        const fill = pt.value >= 0 ? color : '#ef4444';

        seriesSvg += `<rect x="${cx - barWidth / 2}" y="${y}" width="${barWidth}" height="${h}" rx="4" fill="${fill}" opacity="0.88" />`;
        hitTargets.push({ cx, cy: y, meta: pt.meta });

        if (points.length <= 10 || i % Math.ceil(points.length / 6) === 0 || i === points.length - 1) {
          seriesSvg += `<text x="${cx}" y="${height - 10}" text-anchor="middle" fill="#94a3b8" font-size="10">${escHtml(
            pt.label
          )}</text>`;
        }
      });
    } else {
      const coords = points.map((pt, i) => ({ x: scaleX(i), y: scaleY(pt.value), pt }));
      const pathD = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x} ${c.y}`).join(' ');
      const areaD = `${pathD} L ${coords[coords.length - 1].x} ${pad.top + plotH} L ${
        coords[0].x
      } ${pad.top + plotH} Z`;

      seriesSvg += `
        <defs>
          <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${color}" stop-opacity="0.32" />
            <stop offset="100%" stop-color="${color}" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        <path d="${areaD}" fill="url(#areaGrad)" />
        <path d="${pathD}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" />
      `;

      coords.forEach((c, i) => {
        seriesSvg += `<circle cx="${c.x}" cy="${c.y}" r="4.2" fill="#0b0e14" stroke="${color}" stroke-width="2.2" />`;
        hitTargets.push({ cx: c.x, cy: c.y, meta: c.pt.meta });
        if (points.length <= 8 || i % Math.ceil(points.length / 6) === 0 || i === points.length - 1) {
          seriesSvg += `<text x="${c.x}" y="${height - 10}" text-anchor="middle" fill="#94a3b8" font-size="10">${escHtml(
            c.pt.label
          )}</text>`;
        }
      });
    }

    const hitsSvg = hitTargets
      .map(
        (h, idx) =>
          `<circle class="chart-hit" data-idx="${idx}" cx="${h.cx}" cy="${h.cy}" r="16" fill="transparent" style="cursor:pointer" />`
      )
      .join('');

    container.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Views analytics chart">
        ${gridLines.join('')}
        ${seriesSvg}
        ${hitsSvg}
      </svg>
      <div class="chart-tooltip" id="chartTooltip" hidden></div>
    `;

    const tooltip = document.getElementById('chartTooltip');
    const showTip = (node) => {
      const idx = Number(node.getAttribute('data-idx'));
      const item = hitTargets[idx];
      if (!item) return;
      tooltip.textContent = item.meta;
      tooltip.hidden = false;
      const left = Math.min(width - 210, Math.max(8, item.cx - 80));
      const top = Math.max(4, item.cy - 34);
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
    };

    container.querySelectorAll('.chart-hit').forEach((node) => {
      node.addEventListener('mouseenter', () => showTip(node));
      node.addEventListener('click', () => showTip(node));
      node.addEventListener('mouseleave', () => {
        tooltip.hidden = true;
      });
    });
  }

  function renderHourlyTable(hourly) {
    if (!hourly || hourly.length === 0) {
      els.hourlyTableBody.innerHTML =
        '<tr><td colspan="7" class="muted">No hourly snapshots recorded yet.</td></tr>';
      return;
    }

    const rows = [...hourly].reverse();
    els.hourlyTableBody.innerHTML = rows
      .map(
        (h) => `
      <tr>
        <td class="num">${escHtml(h.hourKey)}</td>
        <td>${escHtml(fmtLocalTime(h.updatedAt || h.timestamp))}</td>
        <td class="num"><strong>${fmtNum(h.views)}</strong></td>
        <td class="num ${deltaClass(h.deltaFromPrev)}">${fmtDelta(h.deltaFromPrev)}</td>
        <td class="num ${deltaClass(h.pctChange)}">${h.pctChange > 0 ? '+' : ''}${h.pctChange}%</td>
        <td class="num">${fmtNum(h.ratePerHour)}/hr</td>
        <td><span class="pill pill-muted">${escHtml(h.lastSource || 'cron')} (${
          h.fetchesInHour || 1
        }x)</span></td>
      </tr>
    `
      )
      .join('');
  }

  function renderDailyTable(daily) {
    if (!daily || daily.length === 0) {
      els.dailyTableBody.innerHTML =
        '<tr><td colspan="8" class="muted">No daily summaries yet.</td></tr>';
      return;
    }

    const rows = [...daily].reverse();
    els.dailyTableBody.innerHTML = rows
      .map(
        (d) => `
      <tr>
        <td class="num"><strong>${escHtml(d.date)}</strong></td>
        <td class="num">${d.previousDayEndViews === null ? '—' : fmtNum(d.previousDayEndViews)}</td>
        <td class="num">${fmtNum(d.firstViews)}</td>
        <td class="num"><strong>${fmtNum(d.endViews)}</strong></td>
        <td class="num ${deltaClass(d.dailyGain)}"><strong>${fmtDelta(d.dailyGain)}</strong></td>
        <td class="num ${deltaClass(d.dayOverDayDiff)}">${
          d.dayOverDayDiff === null ? '—' : fmtDelta(d.dayOverDayDiff)
        }</td>
        <td class="num ${deltaClass(d.dayPct)}">${d.dayPct > 0 ? '+' : ''}${d.dayPct ?? 0}%</td>
        <td class="num">${fmtNum(d.hourlyCount)}</td>
      </tr>
    `
      )
      .join('');
  }

  function setActiveTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tabName);
    });
    document.getElementById('tabHourly').classList.toggle('active', tabName === 'hourly');
    document.getElementById('tabDaily').classList.toggle('active', tabName === 'daily');
    document.getElementById('tabJson').classList.toggle('active', tabName === 'json');
  }

  function openPhoneModal() {
    const lanUrls = state.serverStats?.lanUrls || [];
    const localUrl = state.serverStats?.localUrl || window.location.origin;
    const allUrls = lanUrls.length > 0 ? lanUrls : [localUrl];
    const canShare = typeof navigator.share === 'function';

    els.lanUrlsList.innerHTML = allUrls
      .map(
        (url) => `
      <div class="lan-url-row">
        <code>${escHtml(url)}</code>
        <div style="display:flex;gap:6px;">
          ${
            canShare
              ? `<button type="button" class="btn btn-secondary btn-sm" data-share-url="${escHtml(
                  url
                )}">Share</button>`
              : ''
          }
          <button type="button" class="btn btn-primary btn-sm" data-copy-url="${escHtml(url)}">Copy</button>
        </div>
      </div>
    `
      )
      .join('');

    els.phoneModal.hidden = false;
  }

  // Event Listeners
  document.querySelectorAll('.view-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyViewMode(btn.dataset.viewPref));
  });

  document.querySelectorAll('.mob-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => setMobileTab(btn.dataset.mobNav));
  });

  els.pasteLinkBtn.addEventListener('click', async () => {
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          els.videoUrlInput.value = text.trim();
          els.videoUrlInput.focus();
          showToast('Pasted link from clipboard', 'info');
          return;
        }
      } catch {
        // fallback below
      }
    }
    els.videoUrlInput.focus();
    els.videoUrlInput.select();
    showToast('Tap and hold the input box -> Paste your YouTube link', 'info');
  });

  els.addVideoForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = els.videoUrlInput.value.trim();
    if (!raw) return;

    els.addVideoBtn.disabled = true;
    els.addVideoBtn.textContent = 'Fetching Live...';

    try {
      await addLinksToServer(raw, true);
      els.videoUrlInput.value = '';
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      els.addVideoBtn.disabled = false;
      els.addVideoBtn.textContent = 'Add & Fetch Live';
    }
  });

  els.syncAllBtn.addEventListener('click', async () => {
    els.syncAllBtn.disabled = true;
    els.syncAllBtn.textContent = 'Syncing...';
    try {
      const res = await apiJson('/api/fetch-all', { method: 'POST' });
      if (res.skipped) {
        showToast(res.reason, 'info');
      } else {
        const totalDiff = (res.results || []).reduce((acc, r) => acc + (r.liveDiff || 0), 0);
        showToast(
          `Synced ${res.summary.succeeded}/${res.summary.total} videos (${fmtDelta(totalDiff)} live)`,
          'success'
        );
      }
      await loadOverview(false);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      els.syncAllBtn.disabled = false;
      els.syncAllBtn.textContent = 'Sync All Live';
    }
  });

  els.videosGrid.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    const card = e.target.closest('.video-card');
    if (!btn || !card) return;

    const videoId = card.dataset.videoId;
    const action = btn.dataset.action;

    if (action === 'inspect') {
      await loadInspector(videoId, true, 'hourly');
      if (state.resolvedMode === 'mobile') setMobileTab('analytics');
    } else if (action === 'json') {
      await loadInspector(videoId, true, 'json');
      if (state.resolvedMode === 'mobile') setMobileTab('analytics');
    } else if (action === 'fetch') {
      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Fetching...';
      try {
        const res = await apiJson(`/api/videos/${encodeURIComponent(videoId)}/fetch`, {
          method: 'POST'
        });
        showToast(
          `${res.video.title}: ${fmtNum(res.video.latestViews)} views (${fmtDelta(res.liveDiff)} live Δ)`,
          'success'
        );
        await loadOverview(false);
        if (state.selectedVideoId === videoId) {
          state.selectedAnalytics = res.analytics;
          await loadInspector(videoId, false);
        }
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = prevText;
      }
    } else if (action === 'delete') {
      const video = state.videos.find((v) => v.videoId === videoId);
      if (!confirm(`Stop tracking "${video?.title || videoId}" and delete its JSON history?`)) {
        return;
      }
      try {
        await apiJson(`/api/videos/${encodeURIComponent(videoId)}`, { method: 'DELETE' });
        showToast(`Removed ${video?.title || videoId}`, 'info');
        if (state.selectedVideoId === videoId) state.selectedVideoId = null;
        await loadOverview(true);
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  });

  els.leaderboardBody.addEventListener('click', async (e) => {
    const row = e.target.closest('tr[data-video-id]');
    if (!row) return;
    await loadInspector(row.dataset.videoId, true, 'hourly');
  });

  els.inspectorFetchBtn.addEventListener('click', async () => {
    if (!state.selectedVideoId) return;
    els.inspectorFetchBtn.disabled = true;
    els.inspectorFetchBtn.textContent = 'Fetching...';
    try {
      const res = await apiJson(
        `/api/videos/${encodeURIComponent(state.selectedVideoId)}/fetch`,
        { method: 'POST' }
      );
      showToast(
        `${res.video.title}: ${fmtNum(res.video.latestViews)} views (${fmtDelta(res.liveDiff)} live Δ)`,
        'success'
      );
      await loadOverview(false);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      els.inspectorFetchBtn.disabled = false;
      els.inspectorFetchBtn.textContent = 'Fetch Live Now';
    }
  });

  els.mobileOpenJsonBtn.addEventListener('click', async () => {
    if (!state.selectedVideoId && state.videos.length > 0) {
      await loadInspector(state.videos[0].videoId, false, 'json');
    } else {
      setActiveTab('json');
    }
    setMobileTab('analytics');
    els.rawJsonViewer.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  els.mobileConnectBtn.addEventListener('click', openPhoneModal);
  els.closePhoneModalBtn.addEventListener('click', () => {
    els.phoneModal.hidden = true;
  });
  els.phoneModal.addEventListener('click', (e) => {
    if (e.target === els.phoneModal) els.phoneModal.hidden = true;
  });
  els.lanUrlsList.addEventListener('click', async (e) => {
    const shareBtn = e.target.closest('button[data-share-url]');
    if (shareBtn) {
      try {
        await navigator.share({
          title: 'YouTube Watcher',
          url: shareBtn.dataset.shareUrl
        });
      } catch {
        // user cancelled share
      }
      return;
    }

    const btn = e.target.closest('button[data-copy-url]');
    if (!btn) return;
    const ok = await copyText(btn.dataset.copyUrl);
    showToast(
      ok ? `Copied ${btn.dataset.copyUrl}` : 'Copy failed — select URL manually',
      ok ? 'success' : 'error'
    );
  });
  els.previewMobileBtn.addEventListener('click', () => {
    els.phoneModal.hidden = true;
    applyViewMode('mobile');
  });

  function handleClearCookies() {
    BrowserCookieStore.clearAll();
    if (els.cookieStatusText) {
      els.cookieStatusText.textContent = 'Browser Cookie: 0 B (cleared)';
    }
    showToast('Cleared browser cookies & local cache', 'info');
  }

  if (els.clearCookiesBtn) {
    els.clearCookiesBtn.addEventListener('click', handleClearCookies);
  }
  if (els.mobileClearCookiesBtn) {
    els.mobileClearCookiesBtn.addEventListener('click', handleClearCookies);
  }

  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.chartMode === state.chartMode);
    btn.addEventListener('click', () => {
      state.chartMode = btn.dataset.chartMode;
      document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      persistBrowserState();
      renderChart();
    });
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => setActiveTab(btn.dataset.tab));
  });

  els.copyJsonBtn.addEventListener('click', async () => {
    const ok = await copyText(els.rawJsonViewer.textContent);
    showToast(
      ok ? 'Copied JSON to clipboard' : 'Could not copy automatically — select and copy manually',
      ok ? 'success' : 'error'
    );
  });

  els.searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderVideosGrid();
  });

  els.sortSelect.value = state.sortBy;
  els.sortSelect.addEventListener('change', (e) => {
    state.sortBy = e.target.value;
    persistBrowserState();
    renderVideosGrid();
  });

  window.addEventListener('resize', () => {
    if (state.viewPref === 'auto') {
      applyViewMode('auto');
    } else if (!els.inspectorSection.hidden) {
      renderChart();
    }
  });

  // Boot: apply view mode (auto-sets Mobile View on phones), handle ?add= URLs, and load overview
  applyViewMode(state.viewPref);

  (async () => {
    try {
      const params = new URLSearchParams(window.location.search);
      const addParam = params.get('add') || params.get('url') || params.get('text');
      if (addParam) {
        window.history.replaceState({}, '', window.location.pathname);
        await addLinksToServer(addParam, false);
      } else {
        await loadOverview(true);
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  })();

  setInterval(() => {
    loadOverview(false).catch(() => {});
  }, 60000);
  setInterval(() => updateSchedulerLabel(), 15000);
})();
