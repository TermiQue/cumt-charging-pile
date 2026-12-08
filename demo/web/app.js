(() => {
  'use strict';

  const DATA = window.CUMT_DASHBOARD_DATA || { devices: [], billing_templates: {}, nanhu_map: null };
  const API_URL = 'https://api.powerliber.com/client/1/device/detail';
  const FAULT_KEYS = ['flag_over_load', 'flag_over_current', 'flag_over_temperature'];

  const MAP_VIEWS = {
    all:     [75, 130, 1600, 1480],
    lan3:    [275, 1340, 215, 195],
    west:    [140, 770, 680, 540],
    tao:     [545, 435, 275, 240],
    acad:    [1015, 345, 505, 745],
    kuangke: [1405, 490, 235, 215],
  };

  // Persistent user state
  const state = {
    campus: 'nh',          // 'nh' | 'wc' | 'all' | 'fav'
    region: 'ALL',
    search: '',
    onlyFree: false,
    onlySoon: false,
    sortBy: 'default',
    mapOpen: true,
    mapColorMode: 'live',  // 'live' | 'region'
    mapCleanMode: false,
    mapVb: [...MAP_VIEWS.all],
    selectedMapSuid: null,
    highlightedSuid: null,
    useLocalServer: null,  // null = unknown, true = local /api/status, false = direct powerliber
    isFetching: false,
    autoRefreshSec: 30,
    autoTimer: null,
    favorites: new Set(JSON.parse(localStorage.getItem('cumt_fav_suids') || '[]')),
     watching: new Set(JSON.parse(localStorage.getItem('cumt_watch_suids') || '[]')),
    liveBySuid: {},        // suid -> normalized live status
    prevFreeBySuid: {},    // suid -> previous free count for alert transition
  };

  const devicesBySuid = {};
  DATA.devices.forEach((d) => { devicesBySuid[d.suid] = d; });
  const nanhuDevicesByIdx = {};
  DATA.devices.forEach((d) => {
    if (d.map && d.map.map_idx) nanhuDevicesByIdx[d.map.map_idx] = d;
  });

  // DOM Elements
  const el = {
    connModeBadge: document.getElementById('connModeBadge'),
    favCountTab: document.getElementById('favCountTab'),
    toggleMapBtn: document.getElementById('toggleMapBtn'),
    autoRefreshSelect: document.getElementById('autoRefreshSelect'),
    refreshNowBtn: document.getElementById('refreshNowBtn'),
    refreshBtnText: document.getElementById('refreshBtnText'),
    themeToggleBtn: document.getElementById('themeToggleBtn'),
    fetchProgressBar: document.getElementById('fetchProgressBar'),

    kpiFreeRate: document.getElementById('kpiFreeRate'),
    kpiFreePorts: document.getElementById('kpiFreePorts'),
    kpiTotalPorts: document.getElementById('kpiTotalPorts'),
    meterFree: document.getElementById('meterFree'),
    meterSoon: document.getElementById('meterSoon'),
    meterBusy: document.getElementById('meterBusy'),
    kpiOnlineInfo: document.getElementById('kpiOnlineInfo'),
    kpiAvailablePiles: document.getElementById('kpiAvailablePiles'),
    kpiTotalPiles: document.getElementById('kpiTotalPiles'),
    kpiFullPilesNote: document.getElementById('kpiFullPilesNote'),
    kpiSoonCard: document.getElementById('kpiSoonCard'),
    kpiSoonPorts: document.getElementById('kpiSoonPorts'),
    kpiBusyPorts: document.getElementById('kpiBusyPorts'),
    kpiTotalKw: document.getElementById('kpiTotalKw'),
    kpiAvgWatts: document.getElementById('kpiAvgWatts'),
    lastRefreshTime: document.getElementById('lastRefreshTime'),

    mapPanel: document.getElementById('mapPanel'),
    mapLegendLive: document.getElementById('mapLegendLive'),
    mapColorModeBtn: document.getElementById('mapColorModeBtn'),
    mapCleanModeBtn: document.getElementById('mapCleanModeBtn'),
    mapSvg: document.getElementById('nanhuMapSvg'),
    mapZoomIn: document.getElementById('mapZoomIn'),
    mapZoomOut: document.getElementById('mapZoomOut'),
    mapResetBtn: document.getElementById('mapResetBtn'),
    mapSelectedInfo: document.getElementById('mapSelectedInfo'),
    mapSelectedActions: document.getElementById('mapSelectedActions'),
    mapScrollCardBtn: document.getElementById('mapScrollCardBtn'),
    mapOpenModalBtn: document.getElementById('mapOpenModalBtn'),
    mapCopySuidBtn: document.getElementById('mapCopySuidBtn'),

    regionBar: document.getElementById('regionBar'),
    searchInput: document.getElementById('searchInput'),
    searchClearBtn: document.getElementById('searchClearBtn'),
    filterFreeBtn: document.getElementById('filterFreeBtn'),
    filterSoonBtn: document.getElementById('filterSoonBtn'),
    sortSelect: document.getElementById('sortSelect'),
    cardsGrid: document.getElementById('cardsGrid'),

    detailModal: document.getElementById('detailModal'),
    modalTitle: document.getElementById('modalTitle'),
    modalSubtitle: document.getElementById('modalSubtitle'),
    modalBody: document.getElementById('modalBody'),
    modalCloseBtn: document.getElementById('modalCloseBtn'),
    toastStack: document.getElementById('toastStack'),
  };

  function escHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatDurationShort(mins) {
    if (mins == null || isNaN(mins)) return '';
    const m = Math.max(0, Math.round(Number(mins)));
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return h > 0 ? `${h}h${String(rem).padStart(2, '0')}m` : `${rem}m`;
  }

  function formatDurationCn(mins) {
    if (mins == null || isNaN(mins)) return '—';
    const m = Math.max(0, Math.round(Number(mins)));
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return (h > 0 ? `${h}小时` : '') + `${rem}分钟`;
  }

  function formatTsTime(ts) {
    if (!ts) return '未知';
    const d = new Date(Number(ts) * 1000);
    if (isNaN(d.getTime())) return String(ts);
    return d.toLocaleString('zh-CN', { hour12: false });
  }

  function showToast(msg) {
    const div = document.createElement('div');
    div.className = 'toast';
    div.textContent = msg;
    el.toastStack.appendChild(div);
    setTimeout(() => {
      div.style.opacity = '0';
      div.style.transition = 'opacity 0.25s ease';
      setTimeout(() => div.remove(), 260);
    }, 3400);
  }

  function copyText(text, label) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        showToast(`已复制 ${label || 'suid'}：${text}`);
      }).catch(() => fallbackCopy(text, label));
    } else {
      fallbackCopy(text, label);
    }
  }

  function fallbackCopy(text, label) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); showToast(`已复制 ${label || 'suid'}：${text}`); } catch (_) {}
    ta.remove();
  }

  // Theme handling
  function initTheme() {
    const saved = localStorage.getItem('cumt_theme');
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const theme = saved || (prefersDark ? 'dark' : 'light');
    applyTheme(theme);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    el.themeToggleBtn.textContent = theme === 'dark' ? '☀️' : '🌙';
    localStorage.setItem('cumt_theme', theme);
    renderMap();
  }

  // Normalize raw Powerliber device payload (from either direct API or local proxy)
  function normalizeDevicePayload(suid, rawDev) {
    let ports = rawDev.port_list;
    if (typeof ports === 'string') {
      try { ports = JSON.parse(ports); } catch (_) { ports = []; }
    }
    if (!Array.isArray(ports)) ports = [];

    const devOnline = Number(rawDev.online_status) === 1;
    const normPorts = ports
      .slice()
      .sort((a, b) => (a.port_index || 0) - (b.port_index || 0))
      .map((p) => {
        const portNum = Number(p.port_index) + 1;
        const pOnline = devOnline && Number(p.online) === 1;
        const hasFault = FAULT_KEYS.some((k) => Boolean(p[k]));
        const powerW = p.power != null ? Number(p.power) : null;
        const mins = Number(p.charge_status) === 1 && p.time_consumed != null ? Number(p.time_consumed) : null;

        let kind = 'off';
        let label = '离线';
        if (!pOnline) {
          kind = 'off';
          label = '离线';
        } else if (hasFault) {
          kind = 'fault';
          label = '故障';
        } else if (Number(p.charge_status) === 0) {
          kind = 'free';
          label = '空闲';
        } else if (Number(p.charge_status) === 1) {
          if (powerW != null && powerW < 35 && ((mins != null && mins >= 30) || powerW < 15)) {
            kind = 'soon';
            label = '将满';
          } else {
            kind = 'busy';
            label = '充电';
          }
        }
        return {
          port: portNum,
          kind,
          label,
          power_w: powerW,
          minutes: mins,
          last_active_time: p.last_active_time || rawDev.last_active_time || null,
        };
      });

    const freePorts = normPorts.filter((p) => p.kind === 'free').map((p) => p.port);
    const soonPorts = normPorts.filter((p) => p.kind === 'soon').map((p) => p.port);
    const busyPorts = normPorts.filter((p) => p.kind === 'busy' || p.kind === 'soon');
    const totalPowerW = busyPorts.reduce((acc, p) => acc + (p.power_w && p.power_w > 0 ? p.power_w : 0), 0);

    return {
      suid,
      online: devOnline,
      rssi: rawDev.rssi != null ? Number(rawDev.rssi) : null,
      port_count: normPorts.length || (devicesBySuid[suid] ? devicesBySuid[suid].port_count : 12),
      free_ports: freePorts,
      soon_ports: soonPorts,
      busy_count: busyPorts.length,
      total_power_w: Math.round(totalPowerW * 10) / 10,
      last_active_time: rawDev.last_active_time || null,
      ports: normPorts,
      fetched_at: Date.now(),
    };
  }

  function checkWatchAlerts(suid, norm) {
    const prev = state.prevFreeBySuid[suid];
    const curr = norm.free_ports.length;
    state.prevFreeBySuid[suid] = curr;
    if (state.watching.has(suid) && prev === 0 && curr > 0) {
      const meta = devicesBySuid[suid];
      const title = meta ? `[${meta.region}] ${meta.name}` : suid;
      const body = `空出 ${curr} 个端口（#${norm.free_ports.join('、#')}），可前往充电！`;
      showToast(`🔔 ${title} ${body}`);
      if ('Notification' in window && Notification.permission === 'granted') {
        try { new Notification(`⚡ 空位提醒：${title}`, { body }); } catch (_) {}
      }
    }
  }

  // Fetch single device directly from Powerliber API
  async function fetchDirectOne(suid) {
    const body = new URLSearchParams({
      client_id: '1',
      app_id: 'dd',
      base_app_uid: 'dd',
      suid,
    });
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: body.toString(),
    });
    const json = await res.json();
    if (json && json.code === 0 && json.data && json.data.device) {
      return normalizeDevicePayload(suid, json.data.device);
    }
    throw new Error(`code=${json ? json.code : 'unknown'}`);
  }

  function setProgress(ratio, visible) {
    el.fetchProgressBar.style.opacity = visible ? '1' : '0';
    el.fetchProgressBar.style.width = `${Math.min(100, Math.max(0, ratio * 100)).toFixed(1)}%`;
  }

  function getActiveScopeDevices() {
    if (state.campus === 'nh') return DATA.devices.filter((d) => d.campus_code === 'nh');
    if (state.campus === 'wc') return DATA.devices.filter((d) => d.campus_code === 'wc');
    if (state.campus === 'fav') return DATA.devices.filter((d) => state.favorites.has(d.suid));
    return DATA.devices;
  }

  async function refreshLiveStatus(forceFresh = false) {
    if (state.isFetching) return;
    const scopeDevs = getActiveScopeDevices();
    // Always include watched devices so idle notifications keep working across tabs!
    const targetSuids = Array.from(new Set([
      ...scopeDevs.map((d) => d.suid),
      ...Array.from(state.watching),
    ]));
    if (targetSuids.length === 0) {
      renderAll();
      return;
    }

    state.isFetching = true;
    el.refreshNowBtn.disabled = true;
    el.refreshBtnText.textContent = `刷新中 0/${targetSuids.length}`;
    setProgress(0.06, true);

    try {
      // Try local accelerated server first if running over http/https
      if (state.useLocalServer !== false && (location.protocol === 'http:' || location.protocol === 'https:')) {
        try {
          const campusParam = (state.campus === 'nh' || state.campus === 'wc') && state.watching.size === 0
            ? state.campus
            : 'all';
          const resp = await fetch(`/api/status?campus=${campusParam}&refresh=${forceFresh ? '1' : '0'}`);
          if (resp.ok) {
            const payload = await resp.json();
            if (payload && payload.devices) {
              state.useLocalServer = true;
              el.connModeBadge.textContent = '⚡ 本地并发加速';
              Object.entries(payload.devices).forEach(([suid, rawOrNorm]) => {
                const norm = rawOrNorm.ports && Array.isArray(rawOrNorm.ports)
                  ? rawOrNorm
                  : normalizeDevicePayload(suid, rawOrNorm);
                state.liveBySuid[suid] = norm;
                checkWatchAlerts(suid, norm);
              });
              setProgress(1, true);
              updateTimestamp();
              renderAll();
              return;
            }
          } else {
            state.useLocalServer = false;
          }
        } catch (_) {
          state.useLocalServer = false;
        }
      }

      // Direct Browser Concurrent Fetch Mode
      state.useLocalServer = false;
      el.connModeBadge.textContent = '🌐 浏览器直连实时接口';

      let completed = 0;
      const concurrency = 10;
      let cursor = 0;

      async function worker() {
        while (cursor < targetSuids.length) {
          const idx = cursor++;
          const suid = targetSuids[idx];
          try {
            const norm = await fetchDirectOne(suid);
            state.liveBySuid[suid] = norm;
            checkWatchAlerts(suid, norm);
          } catch (err) {
            state.liveBySuid[suid] = {
              suid,
              online: false,
              error: String(err.message || err),
              port_count: devicesBySuid[suid] ? devicesBySuid[suid].port_count : 12,
              free_ports: [],
              soon_ports: [],
              busy_count: 0,
              total_power_w: 0,
              ports: [],
              fetched_at: Date.now(),
            };
          }
          completed++;
          el.refreshBtnText.textContent = `刷新中 ${completed}/${targetSuids.length}`;
          setProgress(completed / targetSuids.length, true);
          if (completed % 10 === 0 || completed === targetSuids.length) {
            renderKPIs();
            renderRegionBar();
            renderCards();
            if (state.mapOpen) renderMap();
          }
        }
      }

      await Promise.all(Array.from({ length: Math.min(concurrency, targetSuids.length) }, () => worker()));
      updateTimestamp();
      renderAll();
    } finally {
      state.isFetching = false;
      el.refreshNowBtn.disabled = false;
      el.refreshBtnText.textContent = '立即刷新';
      setTimeout(() => setProgress(0, false), 350);
    }
  }

  function updateTimestamp() {
    const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    el.lastRefreshTime.textContent = `更新于 ${nowStr}`;
  }

  function setupAutoRefresh() {
    if (state.autoTimer) {
      clearInterval(state.autoTimer);
      state.autoTimer = null;
    }
    if (state.autoRefreshSec > 0) {
      state.autoTimer = setInterval(() => {
        if (!document.hidden) refreshLiveStatus(true);
      }, state.autoRefreshSec * 1000);
    }
  }

  // Filtering & Sorting
  function getFilteredDevices() {
    let list = getActiveScopeDevices();

    if (state.region !== 'ALL') {
      list = list.filter((d) => d.region === state.region);
    }

    if (state.search.trim()) {
      const q = state.search.trim().toLowerCase();
      list = list.filter((d) => {
        const hay = [
          d.suid,
          String(d.device_id || ''),
          d.campus || '',
          d.region || '',
          d.name || '',
          d.backend_name || '',
          ...(d.aliases || []),
        ].join(' ').toLowerCase();
        return hay.includes(q);
      });
    }

    if (state.onlyFree) {
      list = list.filter((d) => {
        const live = state.liveBySuid[d.suid];
        return live && live.free_ports.length > 0;
      });
    }

    if (state.onlySoon) {
      list = list.filter((d) => {
        const live = state.liveBySuid[d.suid];
        return live && (live.soon_ports.length > 0 || live.free_ports.length > 0);
      });
    }

    const sorted = list.slice();
    sorted.sort((a, b) => {
      // Pin favorites first within non-default or fav mode? Keep favorites pinned at top if starred!
      const favDiff = (state.favorites.has(b.suid) ? 1 : 0) - (state.favorites.has(a.suid) ? 1 : 0);
      const la = state.liveBySuid[a.suid];
      const lb = state.liveBySuid[b.suid];
      if (state.sortBy === 'free_desc') {
        const fa = la ? la.free_ports.length : -1;
        const fb = lb ? lb.free_ports.length : -1;
        if (fb !== fa) return fb - fa;
      } else if (state.sortBy === 'soon_desc') {
        const sa = la ? la.soon_ports.length : -1;
        const sb = lb ? lb.soon_ports.length : -1;
        if (sb !== sa) return sb - sa;
        const fa = la ? la.free_ports.length : -1;
        const fb = lb ? lb.free_ports.length : -1;
        if (fb !== fa) return fb - fa;
      } else if (state.sortBy === 'power_desc') {
        const pa = la ? la.total_power_w : -1;
        const pb = lb ? lb.total_power_w : -1;
        if (pb !== pa) return pb - pa;
      } else if (favDiff !== 0) {
        return favDiff;
      }
      return 0;
    });

    return sorted;
  }

  // Render KPIs
  function renderKPIs() {
    const scopeDevs = getActiveScopeDevices();
    let totalPiles = scopeDevs.length;
    let loadedPiles = 0;
    let onlinePiles = 0;
    let availPiles = 0;
    let fullPiles = 0;
    let offlinePiles = 0;
    let totalPorts = 0;
    let freePorts = 0;
    let soonPorts = 0;
    let busyPorts = 0;
    let totalWatts = 0;

    scopeDevs.forEach((d) => {
      const live = state.liveBySuid[d.suid];
      totalPorts += live ? live.port_count : (d.port_count || 12);
      if (!live) return;
      loadedPiles++;
      if (live.online) {
        onlinePiles++;
        const fc = live.free_ports.length;
        freePorts += fc;
        soonPorts += live.soon_ports.length;
        busyPorts += live.busy_count;
        totalWatts += live.total_power_w || 0;
        if (fc > 0) availPiles++;
        else fullPiles++;
      } else {
        offlinePiles++;
      }
    });

    el.favCountTab.textContent = String(state.favorites.size);
    el.kpiTotalPorts.textContent = `/ ${totalPorts} 端口`;
    el.kpiTotalPiles.textContent = `/ ${totalPiles} 台`;

    if (loadedPiles === 0) {
      el.kpiFreePorts.textContent = '--';
      el.kpiFreeRate.textContent = '加载中...';
      el.kpiAvailablePiles.textContent = '--';
      el.kpiOnlineInfo.textContent = `共 ${totalPiles} 台`;
      el.kpiFullPilesNote.textContent = '正在请求实时端口状态...';
      el.kpiSoonPorts.textContent = '--';
      el.kpiTotalKw.textContent = '--';
      el.kpiBusyPorts.textContent = '-- 端口充电中';
      el.kpiAvgWatts.textContent = '均功率 -- W';
      return;
    }

    const freePct = totalPorts > 0 ? (freePorts / totalPorts) * 100 : 0;
    const soonPct = totalPorts > 0 ? (soonPorts / totalPorts) * 100 : 0;
    const pureBusyPct = totalPorts > 0 ? (Math.max(0, busyPorts - soonPorts) / totalPorts) * 100 : 0;

    el.kpiFreePorts.textContent = String(freePorts);
    el.kpiFreeRate.textContent = `${freePct.toFixed(1)}% 空闲`;
    el.meterFree.style.width = `${freePct.toFixed(1)}%`;
    el.meterSoon.style.width = `${soonPct.toFixed(1)}%`;
    el.meterBusy.style.width = `${pureBusyPct.toFixed(1)}%`;

    el.kpiAvailablePiles.textContent = String(availPiles);
    el.kpiOnlineInfo.textContent = `在线 ${onlinePiles}/${loadedPiles} 台`;
    el.kpiFullPilesNote.textContent = `满载 ${fullPiles} 台 · 离线/异常 ${offlinePiles} 台`;

    el.kpiSoonPorts.textContent = String(soonPorts);
    el.kpiTotalKw.textContent = (totalWatts / 1000).toFixed(2);
    el.kpiBusyPorts.textContent = `${busyPorts} 端口充电中`;
    el.kpiAvgWatts.textContent = busyPorts > 0 ? `均功率 ${Math.round(totalWatts / busyPorts)} W/车` : '当前无负载';
  }

  // Render Region Pills with live free port counts
  function renderRegionBar() {
    const scopeDevs = getActiveScopeDevices();
    const regionStats = new Map();
    let allFree = 0;
    let anyLoaded = false;

    scopeDevs.forEach((d) => {
      const reg = state.campus === 'all' ? `${d.campus.replace('校区', '')}·${d.region}` : d.region;
      const key = d.region;
      if (!regionStats.has(key)) {
        regionStats.set(key, { key, label: state.campus === 'all' ? reg : key, piles: 0, free: 0, loaded: 0 });
      }
      const st = regionStats.get(key);
      st.piles++;
      const live = state.liveBySuid[d.suid];
      if (live && live.online) {
        st.loaded++;
        anyLoaded = true;
        st.free += live.free_ports.length;
        allFree += live.free_ports.length;
      }
    });

    // If current selected region doesn't exist in new campus scope, reset to ALL
    if (state.region !== 'ALL' && !regionStats.has(state.region)) {
      state.region = 'ALL';
    }

    let html = `<button class="region-pill ${state.region === 'ALL' ? 'active' : ''}" data-reg="ALL">
      <span>全部 (${scopeDevs.length}台)</span>
      ${anyLoaded ? `<span class="pill-count">${allFree}空</span>` : ''}
    </button>`;

    regionStats.forEach((st) => {
      const badge = st.loaded > 0 ? `<span class="pill-count">${st.free}空</span>` : '';
      html += `<button class="region-pill ${state.region === st.key ? 'active' : ''}" data-reg="${escHtml(st.key)}">
        <span>${escHtml(st.key)} (${st.piles})</span>
        ${badge}
      </button>`;
    });

    el.regionBar.innerHTML = html;
    el.regionBar.querySelectorAll('.region-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.region = btn.getAttribute('data-reg');
        renderRegionBar();
        renderCards();
      });
    });
  }

  // Render 12-Port Device Cards
  function renderCards() {
    const list = getFilteredDevices();
    if (list.length === 0) {
      el.cardsGrid.innerHTML = `<div class="empty-state" style="grid-column: 1 / -1;">
        <div style="font-size:15px; font-weight:700; margin-bottom:6px;">没有符合当前筛选条件的充电桩</div>
        <div style="font-size:13px;">可尝试取消“仅看有空位”、清空搜索词或切换其他校区/分区。</div>
      </div>`;
      return;
    }

    const html = list.map((d) => {
      const live = state.liveBySuid[d.suid];
      const isFav = state.favorites.has(d.suid);
      const isWatch = state.watching.has(d.suid);
      const isHighlighted = state.highlightedSuid === d.suid;
      const showAlias = d.backend_name && d.backend_name !== d.name;
      const mapIdxBadge = d.map && d.map.map_idx ? `<span class="campus-mini">#${String(d.map.map_idx).padStart(2, '0')}</span>` : '';

      let freeBadgeClass = 'free-off';
      let freeBadgeText = '加载中...';
      let metricsRight = `机号 ${d.node_index}/${d.station_device_count}`;

      if (live) {
        if (!live.online) {
          freeBadgeClass = 'free-off';
          freeBadgeText = live.error ? '请求失败' : '设备离线';
        } else {
          const fc = live.free_ports.length;
          if (fc >= 4) freeBadgeClass = 'free-plenty';
          else if (fc >= 1) freeBadgeClass = 'free-tight';
          else freeBadgeClass = 'free-none';
          freeBadgeText = `空闲 ${fc} / ${live.port_count}`;
          const soonNote = live.soon_ports.length > 0 ? `⚡将满 ${live.soon_ports.length} · ` : '';
          metricsRight = `${soonNote}${live.total_power_w}W`;
        }
      }

      const totalSlots = live && live.ports.length ? live.ports.length : (d.port_count || 12);
      let portsHtml = '';
      if (live && live.ports.length > 0) {
        portsHtml = live.ports.map((p) => {
          const cls = `port-${p.kind}`;
          let sub = p.label;
          let dur = '';
          if (p.kind === 'free') {
            sub = '空闲';
          } else if (p.kind === 'soon' || p.kind === 'busy') {
            sub = p.power_w != null ? `${Math.round(p.power_w)}W` : p.label;
            dur = p.minutes != null ? formatDurationShort(p.minutes) : '';
          }
          const tip = `端口 #${p.port}：${p.label}${p.power_w != null ? ` | 功率 ${p.power_w}W` : ''}${p.minutes != null ? ` | 已充 ${formatDurationCn(p.minutes)}` : ''}`;
          return `<div class="port-tile ${cls}" title="${escHtml(tip)}">
            <div class="port-num">#${p.port}${p.kind === 'soon' ? '⚡' : ''}</div>
            <div class="port-sub">${escHtml(sub)}</div>
            ${dur ? `<div class="port-dur">${escHtml(dur)}</div>` : ''}
          </div>`;
        }).join('');
      } else {
        portsHtml = Array.from({ length: totalSlots }, (_, i) => (
          `<div class="port-tile port-off">
            <div class="port-num">#${i + 1}</div>
            <div class="port-sub">${live ? '离线' : '...'}</div>
          </div>`
        )).join('');
      }

      return `<article id="card-${d.suid}" class="device-card ${isHighlighted ? 'highlighted' : ''}" data-suid="${d.suid}">
        <div class="card-top">
          <div class="card-title-wrap">
            <div class="card-badges-line">
              <span class="reg-tag">${escHtml(d.region)}</span>
              <span class="campus-mini">${escHtml(d.campus)}</span>
              ${mapIdxBadge}
            </div>
            <div class="card-name">
              <span>${escHtml(d.name)}</span>
              ${showAlias ? `<span class="card-alias">（后台：${escHtml(d.backend_name)}）</span>` : ''}
            </div>
          </div>
          <div class="card-actions">
            ${d.campus_code === 'nh' && d.map ? `<button class="icon-btn act-locate" data-suid="${d.suid}" title="在南湖实时分布图上定位该桩">📍</button>` : ''}
            <button class="icon-btn act-watch ${isWatch ? 'watch-active' : ''}" data-suid="${d.suid}" title="订阅空位提醒（当端口从满载变为空闲时弹窗通知）">🔔</button>
            <button class="icon-btn act-fav ${isFav ? 'fav-active' : ''}" data-suid="${d.suid}" title="收藏置顶该充电桩">${isFav ? '★' : '☆'}</button>
          </div>
        </div>

        <div class="card-summary">
          <span class="free-badge ${freeBadgeClass}">${escHtml(freeBadgeText)}</span>
          <div class="card-metrics-inline">
            <span>${escHtml(metricsRight)}</span>
          </div>
        </div>

        <div class="ports-grid">${portsHtml}</div>

        <div class="card-foot">
          <span class="mono suid-copy act-copy" data-suid="${d.suid}" title="点击复制二维码编号 suid">suid: ${d.suid}</span>
          <button class="detail-link act-detail" data-suid="${d.suid}">详情 / 计费分档 ›</button>
        </div>
      </article>`;
    }).join('');

    el.cardsGrid.innerHTML = html;
  }

  // Interactive Live Nanhu Vector Map
  function getPileLiveColor(suid, fallbackRegionColor) {
    if (state.mapColorMode === 'region') return fallbackRegionColor;
    const live = state.liveBySuid[suid];
    if (!live || !live.online) return '#94a3b8';
    const fc = live.free_ports.length;
    if (fc >= 4) return '#10b981';
    if (fc >= 1) return '#f59e0b';
    return '#f43f5e';
  }

  function renderMap() {
    const M = DATA.nanhu_map;
    if (!M) return;

    const showPanel = state.mapOpen && (state.campus === 'nh' || state.campus === 'all' || state.campus === 'fav');
    el.mapPanel.classList.toggle('hidden', !showPanel);
    el.toggleMapBtn.classList.toggle('active', showPanel);
    if (!showPanel) return;

    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const pal = isDark ? {
      bg: '#0d1627', campus: '#152033', campusStroke: '#475569',
      pitch: '#133125', pitchStroke: '#22543d',
      water: '#15385c', waterStroke: '#2b6cb0',
      roadCase: '#1e293b', roadFill: '#334155', majorFill: '#475569',
      bldg: '#243247', bldgStroke: '#475569',
      host: '#78350f', hostStroke: '#f59e0b',
      halo: '#0d1627', text: '#cbd5e1',
    } : {
      bg: '#eef2ec', campus: '#fcfbf7', campusStroke: '#86a397',
      pitch: '#d8f0de', pitchStroke: '#9ad0a8',
      water: '#bae6fd', waterStroke: '#60a5fa',
      roadCase: '#cbd5e1', roadFill: '#ffffff', majorFill: '#fef9c3',
      bldg: '#e2e8f0', bldgStroke: '#94a3b8',
      host: '#fde68a', hostStroke: '#d97706',
      halo: '#ffffff', text: '#334155',
    };

    const vb = state.mapVb;
    el.mapSvg.setAttribute('viewBox', vb.map((n) => n.toFixed(1)).join(' '));
    const scaleFactor = Math.max(0.24, Math.min(1.0, vb[2] / 1250));
    const clusterView = vb[2] > 760;

    let svgHtml = `
      <defs>
        <clipPath id="nhViewportClip">
          <rect x="32" y="96" width="1690" height="1540" rx="14"/>
        </clipPath>
      </defs>
      <rect x="-6000" y="-4000" width="14000" height="10000" fill="${pal.bg}"/>
      <g clip-path="url(#nhViewportClip)">
        <path d="${M.c}" fill="${pal.campus}" stroke="${pal.campusStroke}" stroke-width="2.5" stroke-dasharray="8 4"/>
        <path d="${M.p}" fill="${pal.pitch}" stroke="${pal.pitchStroke}" stroke-width="1"/>
        <path d="${M.w}" fill="${pal.water}" stroke="${pal.waterStroke}" stroke-width="1.2"/>
        <path d="${M.cr}" fill="none" stroke="${pal.roadCase}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="${M.mr}" fill="none" stroke="${pal.roadCase}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="${M.cr}" fill="none" stroke="${pal.roadFill}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="${M.mr}" fill="none" stroke="${pal.majorFill}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="${M.b}" fill="${pal.bldg}" stroke="${pal.bldgStroke}" stroke-width="1"/>
        <path d="${M.hb}" fill="${state.mapCleanMode ? pal.bldg : pal.host}" stroke="${state.mapCleanMode ? pal.bldgStroke : pal.hostStroke}" stroke-width="${state.mapCleanMode ? 1 : 1.8}"/>
    `;

    for (const [lx, ly, txt, sz] of M.l) {
      const fs = Math.max(10.5 * scaleFactor, sz * scaleFactor).toFixed(1);
      const hw = (3.1 * scaleFactor).toFixed(1);
      svgHtml += `<text x="${lx}" y="${ly}" font-size="${fs}" font-weight="600" text-anchor="middle" fill="none" stroke="${pal.halo}" stroke-width="${hw}" stroke-linejoin="round">${escHtml(txt)}</text>`;
      svgHtml += `<text x="${lx}" y="${ly}" font-size="${fs}" font-weight="600" text-anchor="middle" fill="${pal.text}">${escHtml(txt)}</text>`;
    }

    if (!state.mapCleanMode) {
      if (clusterView) {
        for (const [cid, cname, creg, regCol, cnt, idxS, idxE, cx, cy] of M.cl) {
          // Aggregate live free ports across this cluster
          let cFree = 0;
          let cLoaded = 0;
          for (let ix = idxS; ix <= idxE; ix++) {
            const dev = nanhuDevicesByIdx[ix];
            if (dev && state.liveBySuid[dev.suid] && state.liveBySuid[dev.suid].online) {
              cLoaded++;
              cFree += state.liveBySuid[dev.suid].free_ports.length;
            }
          }
          let col = regCol;
          if (state.mapColorMode === 'live') {
            if (cLoaded === 0) col = '#64748b';
            else if (cFree >= Math.max(4, cnt * 2)) col = '#10b981';
            else if (cFree >= 1) col = '#f59e0b';
            else col = '#f43f5e';
          }
          const pillText = cLoaded > 0 ? `${cname}·${cFree}空` : `${cname}(${cnt})`;
          const pw = Math.max(58, pillText.length * 10.6 + 16);
          svgHtml += `<g class="nh-cluster" data-cid="${cid}" style="cursor:pointer">
            <rect x="${(cx - pw / 2).toFixed(1)}" y="${cy - 13}" width="${pw.toFixed(1)}" height="26" rx="13" fill="${col}" stroke="#ffffff" stroke-width="2"/>
            <text x="${cx}" y="${cy + 4.2}" font-size="11" font-weight="700" fill="#ffffff" text-anchor="middle">${escHtml(pillText)}</text>
          </g>`;
        }
      } else {
        const pinR = Math.max(4.5, 11.5 * scaleFactor);
        const pinFs = Math.max(4.0, 10 * scaleFactor);
        const strokeW = Math.max(1.0, 2.0 * scaleFactor).toFixed(1);
        DATA.devices.forEach((d) => {
          if (!d.map) return;
          const { map_idx: idx, x: mx, y: my, color: regCol } = d.map;
          const col = getPileLiveColor(d.suid, regCol);
          const active = state.selectedMapSuid === d.suid;
          const r = (active ? pinR * 1.3 : pinR).toFixed(1);
          if (active) {
            svgHtml += `<circle cx="${mx}" cy="${my}" r="${(pinR * 1.85).toFixed(1)}" fill="${col}" opacity="0.32"/>`;
          }
          svgHtml += `<g class="nh-pin" data-suid="${d.suid}" style="cursor:pointer">
            <circle cx="${mx}" cy="${my}" r="${r}" fill="${col}" stroke="#ffffff" stroke-width="${strokeW}"/>
            <text x="${mx}" y="${(my + pinFs * 0.35).toFixed(1)}" font-size="${pinFs.toFixed(1)}" font-weight="700" fill="#ffffff" text-anchor="middle">${idx}</text>
          </g>`;
        });
      }
    }

    svgHtml += '</g>';
    el.mapSvg.innerHTML = svgHtml;

    el.mapSvg.querySelectorAll('.nh-cluster').forEach((node) => {
      node.addEventListener('click', (e) => {
        e.stopPropagation();
        const cid = node.getAttribute('data-cid');
        const cl = M.cl.find((c) => c[0] === cid);
        if (!cl) return;
        const [, , , , cnt, idxS, , cx, cy] = cl;
        const span = cnt >= 6 ? 210 : (cnt >= 2 ? 250 : 300);
        state.mapVb = [cx - span / 2, cy - (span * 0.9) / 2, span, span * 0.9];
        setActiveMapZone('');
        const firstDev = nanhuDevicesByIdx[idxS];
        if (firstDev) selectMapPile(firstDev.suid, false);
        else renderMap();
      });
    });

    el.mapSvg.querySelectorAll('.nh-pin').forEach((node) => {
      node.addEventListener('click', (e) => {
        e.stopPropagation();
        selectMapPile(node.getAttribute('data-suid'), false);
      });
    });
  }

  function selectMapPile(suid, flyTo = false) {
    const dev = devicesBySuid[suid];
    if (!dev || !dev.map) return;
    state.selectedMapSuid = suid;
    state.highlightedSuid = suid;

    if (flyTo) {
      if (!state.mapOpen) state.mapOpen = true;
      state.mapVb = [dev.map.x - 120, dev.map.y - 108, 240, 216];
      setActiveMapZone('');
      el.mapPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    const live = state.liveBySuid[suid];
    const freeStr = live
      ? (live.online ? `空闲 ${live.free_ports.length}/${live.port_count}（${live.total_power_w}W）` : '离线')
      : '加载中';
    const aliasNote = dev.backend_name && dev.backend_name !== dev.name ? `（后台：${dev.backend_name}）` : '';

    el.mapSelectedInfo.innerHTML = `已选：<strong>[${escHtml(dev.region)}] #${String(dev.map.map_idx).padStart(2, '0')} ${escHtml(dev.name)}</strong>${escHtml(aliasNote)} · <span style="color:var(--free-solid);font-weight:700">${escHtml(freeStr)}</span> · <span class="mono">suid=${dev.suid}</span>`;
    el.mapSelectedActions.style.display = 'flex';
    renderMap();
    renderCards();
  }

  function setActiveMapZone(zoneKey) {
    document.querySelectorAll('.map-zone-btn').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-zone') === zoneKey);
    });
  }

  // Device Detail Modal (with live 12-port table & real billing power tiers)
  function matchPowerTier(powerW, tiers) {
    if (powerW == null || !Array.isArray(tiers) || tiers.length === 0) return '—';
    const sorted = tiers.slice().sort((a, b) => Number(a.power) - Number(b.power));
    for (const t of sorted) {
      if (powerW <= Number(t.power)) {
        const yuan = (Number(t.money) / 100).toFixed(2);
        const hrs = (Number(t.time) / 60).toFixed(1);
        return `≤${t.power}W (${yuan}元/${hrs}h)`;
      }
    }
    const last = sorted[sorted.length - 1];
    return `>${last.power}W 最高档`;
  }

  function openDetailModal(suid) {
    const dev = devicesBySuid[suid];
    if (!dev) return;
    const live = state.liveBySuid[suid];
    const billing = dev.billing_id ? DATA.billing_templates[dev.billing_id] : null;
    const tiers = billing ? billing.power_tiers : [];

    el.modalTitle.textContent = `[${dev.campus} · ${dev.region}] ${dev.name}`;
    el.modalSubtitle.textContent = dev.backend_name !== dev.name
      ? `后台原始站名：${dev.backend_name}  |  全部别名：${(dev.aliases || []).join(' / ')}`
      : `二维码批次：${dev.suid.slice(5, 10)}  |  建站时间：${dev.created_at || '未知'}`;

    let tiersHtml = '<div style="font-size:12.5px; color:var(--text-muted)">该站点使用文昌家属区/校区默认电价配置（接口未公开分档明细）。</div>';
    if (billing && tiers.length > 0) {
      const minYuan = billing.min_money_fen ? (billing.min_money_fen / 100).toFixed(2) : '2.00';
      const customStr = (billing.custom_money_fen || []).map((f) => `${(f / 100).toFixed(0)}元`).join(' / ');
      let prevP = 0;
      const chips = tiers
        .slice()
        .sort((a, b) => Number(a.power) - Number(b.power))
        .map((t) => {
          const range = `${prevP}–${t.power}W`;
          prevP = Number(t.power);
          const yuan = (Number(t.money) / 100).toFixed(2);
          const hrs = (Number(t.time) / 60).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
          return `<span class="tier-chip"><strong>${range}</strong>：${yuan}元 / ${hrs}小时</span>`;
        }).join('');
      tiersHtml = `
        <div style="font-size:12px; color:var(--text-muted); margin-bottom:6px;">
          模板：<strong>${escHtml(billing.name)}</strong> · 最低预付 ${minYuan} 元${customStr ? ` · 充值档位：${customStr}` : ''} · 充满自停自动退费
        </div>
        <div class="tier-chips">${chips}</div>
      `;
    }

    const portsRows = (live && live.ports.length > 0)
      ? live.ports.map((p) => {
          const stateColor = p.kind === 'free'
            ? 'var(--free-text)'
            : (p.kind === 'soon' ? 'var(--soon-text)' : (p.kind === 'busy' ? 'var(--busy-text)' : 'var(--text-muted)'));
          return `<tr>
            <td class="mono"><strong>#${p.port}</strong></td>
            <td style="color:${stateColor}; font-weight:700;">${escHtml(p.label)}</td>
            <td class="mono">${p.power_w != null ? `${p.power_w} W` : '—'}</td>
            <td>${p.kind === 'busy' || p.kind === 'soon' ? escHtml(matchPowerTier(p.power_w, tiers)) : '—'}</td>
            <td>${p.minutes != null ? escHtml(formatDurationCn(p.minutes)) : '—'}</td>
            <td class="mono" style="font-size:11.5px; color:var(--text-muted)">${escHtml(formatTsTime(p.last_active_time))}</td>
          </tr>`;
        }).join('')
      : `<tr><td colspan="6" style="text-align:center; color:var(--text-muted); padding:16px;">暂无实时端口数据，请点击顶部“立即刷新”</td></tr>`;

    el.modalBody.innerHTML = `
      <div class="meta-grid">
        <div class="meta-item">
          <div class="meta-label">二维码编号 (suid)</div>
          <div class="meta-val mono" style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
            <span>${dev.suid}</span>
            <button class="chip-sm" id="modalCopySuid">复制</button>
          </div>
        </div>
        <div class="meta-item">
          <div class="meta-label">设备 ID / 物联网 UID</div>
          <div class="meta-val mono">id=${dev.device_id} · uid=${escHtml(dev.uid || '—')}</div>
        </div>
        <div class="meta-item">
          <div class="meta-label">站点 ID 与机位号</div>
          <div class="meta-val">station_id=${dev.station_id}（第 ${dev.node_index}/${dev.station_device_count} 号机）</div>
        </div>
        <div class="meta-item">
          <div class="meta-label">硬件型号与归属机构</div>
          <div class="meta-val">${escHtml(dev.model_code)}（${dev.port_count}口） · ${escHtml(dev.org_name || '中国矿业大学')}</div>
        </div>
      </div>

      <div>
        <div style="font-size:13.5px; font-weight:750; margin-bottom:6px;">💰 功率分档计费标准</div>
        ${tiersHtml}
      </div>

      <div>
        <div style="font-size:13.5px; font-weight:750; margin-bottom:6px;">🔌 12 端口实时状态明细</div>
        <div style="overflow-x:auto; border:1px solid var(--border); border-radius:8px;">
          <table class="data-table">
            <thead>
              <tr>
                <th>端口</th>
                <th>实时状态</th>
                <th>当前功率</th>
                <th>对应计费档</th>
                <th>已充时长</th>
                <th>最后上报时间</th>
              </tr>
            </thead>
            <tbody>${portsRows}</tbody>
          </table>
        </div>
      </div>
    `;

    el.detailModal.classList.remove('hidden');
    const copyBtn = document.getElementById('modalCopySuid');
    if (copyBtn) copyBtn.addEventListener('click', () => copyText(dev.suid, 'suid'));
  }

  function renderAll() {
    renderKPIs();
    renderRegionBar();
    renderCards();
    renderMap();
  }

  // Event bindings
  function bindEvents() {
    // Campus switcher
    document.querySelectorAll('.campus-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const c = tab.getAttribute('data-campus');
        state.campus = c;
        state.region = 'ALL';
        document.querySelectorAll('.campus-tab').forEach((t) => t.classList.toggle('active', t === tab));
        renderAll();
        // If target campus has unqueried devices, trigger refresh
        const missing = getActiveScopeDevices().some((d) => !state.liveBySuid[d.suid]);
        if (missing) refreshLiveStatus(false);
      });
    });

    // Map toggle
    el.toggleMapBtn.addEventListener('click', () => {
      if (state.campus === 'wc') {
        state.campus = 'nh';
        state.region = 'ALL';
        document.querySelectorAll('.campus-tab').forEach((t) => t.classList.toggle('active', t.getAttribute('data-campus') === 'nh'));
        state.mapOpen = true;
      } else {
        state.mapOpen = !state.mapOpen;
      }
      renderAll();
    });

    // Map zone zoom buttons
    document.querySelectorAll('.map-zone-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const z = btn.getAttribute('data-zone');
        state.mapVb = [...(MAP_VIEWS[z] || MAP_VIEWS.all)];
        setActiveMapZone(z);
        renderMap();
      });
    });

    el.mapColorModeBtn.addEventListener('click', () => {
      state.mapColorMode = state.mapColorMode === 'live' ? 'region' : 'live';
      el.mapColorModeBtn.textContent = state.mapColorMode === 'live' ? '🎨 切换分区配色' : '🟢 切换实时空位配色';
      el.mapLegendLive.style.display = state.mapColorMode === 'live' ? 'flex' : 'none';
      renderMap();
    });

    el.mapCleanModeBtn.addEventListener('click', () => {
      state.mapCleanMode = !state.mapCleanMode;
      el.mapCleanModeBtn.classList.toggle('active', state.mapCleanMode);
      el.mapCleanModeBtn.textContent = state.mapCleanMode ? '显示充电桩标注' : '纯净底图';
      renderMap();
    });

    function zoomMapBy(factor) {
      const [x, y, w, h] = state.mapVb;
      const cx = x + w / 2;
      const cy = y + h / 2;
      const nw = Math.max(125, Math.min(2000, w * factor));
      const nh = Math.max(115, Math.min(1850, h * factor));
      state.mapVb = [cx - nw / 2, cy - nh / 2, nw, nh];
      setActiveMapZone('');
      renderMap();
    }

    el.mapZoomIn.addEventListener('click', () => zoomMapBy(0.7));
    el.mapZoomOut.addEventListener('click', () => zoomMapBy(1.42));
    el.mapResetBtn.addEventListener('click', () => {
      state.mapVb = [...MAP_VIEWS.all];
      setActiveMapZone('all');
      renderMap();
    });

    el.mapSvg.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoomMapBy(e.deltaY > 0 ? 1.18 : 0.84);
    }, { passive: false });

    let dragging = false;
    let startPt = null;
    let startVb = null;
    el.mapSvg.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.nh-cluster') || e.target.closest('.nh-pin')) return;
      dragging = true;
      startPt = [e.clientX, e.clientY];
      startVb = [...state.mapVb];
      el.mapSvg.setPointerCapture(e.pointerId);
    });
    el.mapSvg.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const rect = el.mapSvg.getBoundingClientRect();
      const dx = (e.clientX - startPt[0]) * (startVb[2] / rect.width);
      const dy = (e.clientY - startPt[1]) * (startVb[3] / rect.height);
      state.mapVb[0] = startVb[0] - dx;
      state.mapVb[1] = startVb[1] - dy;
      el.mapSvg.setAttribute('viewBox', state.mapVb.map((n) => n.toFixed(1)).join(' '));
    });
    el.mapSvg.addEventListener('pointerup', () => { dragging = false; });

    // Map selected footer actions
    el.mapScrollCardBtn.addEventListener('click', () => {
      if (!state.selectedMapSuid) return;
      const card = document.getElementById(`card-${state.selectedMapSuid}`);
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        // Reset filters so card becomes visible
        state.region = 'ALL';
        state.search = '';
        state.onlyFree = false;
        state.onlySoon = false;
        el.searchInput.value = '';
        el.filterFreeBtn.classList.remove('active');
        el.filterSoonBtn.classList.remove('active');
        renderAll();
        const c2 = document.getElementById(`card-${state.selectedMapSuid}`);
        if (c2) c2.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
    el.mapOpenModalBtn.addEventListener('click', () => {
      if (state.selectedMapSuid) openDetailModal(state.selectedMapSuid);
    });
    el.mapCopySuidBtn.addEventListener('click', () => {
      if (state.selectedMapSuid) copyText(state.selectedMapSuid, 'suid');
    });

    // Search & Filters
    el.searchInput.addEventListener('input', () => {
      state.search = el.searchInput.value;
      el.searchClearBtn.style.display = state.search ? 'block' : 'none';
      renderCards();
    });
    el.searchClearBtn.addEventListener('click', () => {
      state.search = '';
      el.searchInput.value = '';
      el.searchClearBtn.style.display = 'none';
      renderCards();
    });

    el.filterFreeBtn.addEventListener('click', () => {
      state.onlyFree = !state.onlyFree;
      el.filterFreeBtn.classList.toggle('active', state.onlyFree);
      renderCards();
    });

    el.filterSoonBtn.addEventListener('click', () => {
      state.onlySoon = !state.onlySoon;
      el.filterSoonBtn.classList.toggle('active', state.onlySoon);
      renderCards();
    });

    el.kpiSoonCard.addEventListener('click', () => {
      state.sortBy = 'soon_desc';
      el.sortSelect.value = 'soon_desc';
      renderCards();
      showToast('已按“即将充满（浮充 <35W）”插口数从多到少排序');
    });

    el.sortSelect.addEventListener('change', () => {
      state.sortBy = el.sortSelect.value;
      renderCards();
    });

    // Card delegated actions
    el.cardsGrid.addEventListener('click', (e) => {
      const locateBtn = e.target.closest('.act-locate');
      if (locateBtn) {
        selectMapPile(locateBtn.getAttribute('data-suid'), true);
        return;
      }
      const favBtn = e.target.closest('.act-fav');
      if (favBtn) {
        const suid = favBtn.getAttribute('data-suid');
        if (state.favorites.has(suid)) state.favorites.delete(suid);
        else state.favorites.add(suid);
        localStorage.setItem('cumt_fav_suids', JSON.stringify(Array.from(state.favorites)));
        renderKPIs();
        renderCards();
        return;
      }
      const watchBtn = e.target.closest('.act-watch');
      if (watchBtn) {
        const suid = watchBtn.getAttribute('data-suid');
        const meta = devicesBySuid[suid];
        if (state.watching.has(suid)) {
          state.watching.delete(suid);
          showToast(`已取消订阅 ${meta ? meta.name : suid} 的空位提醒`);
        } else {
          state.watching.add(suid);
          if (state.autoRefreshSec === 0) {
            state.autoRefreshSec = 30;
            el.autoRefreshSelect.value = '30';
            setupAutoRefresh();
          }
          if ('Notification' in window && Notification.permission === 'default') {
            Notification.requestPermission().catch(() => {});
          }
          showToast(`🔔 已开启 ${meta ? meta.name : suid} 空位提醒（每 ${state.autoRefreshSec}s 自动监测）`);
        }
        localStorage.setItem('cumt_watch_suids', JSON.stringify(Array.from(state.watching)));
        renderCards();
        return;
      }
      const copyEl = e.target.closest('.act-copy');
      if (copyEl) {
        copyText(copyEl.getAttribute('data-suid'), 'suid');
        return;
      }
      const detailBtn = e.target.closest('.act-detail');
      if (detailBtn) {
        openDetailModal(detailBtn.getAttribute('data-suid'));
      }
    });

    // Refresh & Auto-refresh & Theme
    el.refreshNowBtn.addEventListener('click', () => refreshLiveStatus(true));
    el.autoRefreshSelect.addEventListener('change', () => {
      state.autoRefreshSec = Number(el.autoRefreshSelect.value) || 0;
      setupAutoRefresh();
    });
    el.themeToggleBtn.addEventListener('click', () => {
      const curr = document.documentElement.getAttribute('data-theme');
      applyTheme(curr === 'dark' ? 'light' : 'dark');
    });

    // Modal close
    el.modalCloseBtn.addEventListener('click', () => el.detailModal.classList.add('hidden'));
    el.detailModal.addEventListener('click', (e) => {
      if (e.target === el.detailModal) el.detailModal.classList.add('hidden');
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') el.detailModal.classList.add('hidden');
    });
  }

  // Boot
  initTheme();
  bindEvents();
  renderAll();
  setupAutoRefresh();
  refreshLiveStatus(false);
})();
