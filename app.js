/**
 * AURIX — Smart Hearing Guardian
 * app.js | Core Application Logic
 * Rule 60–60–60: 60% volume · 60 min usage · 60 min rest
 */

'use strict';

// ── LOGO ASSETS (base64 embedded at build time, fallback to paths) ───────────
const LOGO_WITH_TEXT_SRC = 'logo-with-text.png';
const LOGO_PNG_SRC        = 'logo-icon.png';

// ── CONSTANTS ────────────────────────────────────────────────────────────────
const MAX_VOLUME_PCT   = 60;      // 60% volume limit
const MAX_USAGE_MIN    = 60;      // 60 minutes session limit
const REST_MIN         = 60;      // 60 minutes rest period
const GRACE_MIN        = 5;       // 5 minute grace period after warning

const MAX_USAGE_SEC    = MAX_USAGE_MIN  * 60;
const REST_SEC         = REST_MIN       * 60;
const GRACE_SEC        = GRACE_MIN      * 60;

// ── STATE ─────────────────────────────────────────────────────────────────────
const state = {
  // TWS connection
  twsConnected:  false,
  twsName:       '',
  audioPlaying:  false,

  // Volume (simulated, 0–100)
  currentVolume: 0,

  // Session timer
  sessionSeconds:  0,
  timerInterval:   null,

  // Rest timer
  inRestPeriod:  false,
  restSeconds:   0,
  restInterval:  null,

  // Grace period
  inGracePeriod: false,
  graceSeconds:  0,
  graceInterval: null,

  // Today's stats
  today: {
    totalSeconds:  0,
    sessions:      [],
    warningCount:  0,
    volumeReadings: [],
  },

  // Session being recorded
  currentSession: null,

  // Historical data (last 7 days)
  history: [],

  // Active screen
  currentScreen: 'dashboard',
};

// ── STORAGE HELPERS ──────────────────────────────────────────────────────────
const Storage = {
  key: 'aurix_data',
  save() {
    try {
      const data = {
        today:   state.today,
        history: state.history,
        savedAt: Date.now(),
      };
      sessionStorage.setItem(this.key, JSON.stringify(data));
    } catch (e) { /* silent fail */ }
  },
  load() {
    try {
      const raw = sessionStorage.getItem(this.key);
      if (!raw) return;
      const data = JSON.parse(raw);
      // Only load if saved today
      const savedDate = new Date(data.savedAt);
      const today     = new Date();
      if (savedDate.toDateString() === today.toDateString()) {
        state.today   = data.today;
        state.history = data.history || [];
      } else {
        // Archive yesterday and reset today
        if (data.today) {
          state.history.unshift({ date: savedDate.toISOString(), ...data.today });
          state.history = state.history.slice(0, 7); // keep 7 days
        }
      }
    } catch (e) { /* silent fail */ }
  },
};

// Generate demo history for charts
function generateDemoHistory() {
  if (state.history.length >= 7) return;
  const now   = new Date();
  const names = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  const count = 7 - state.history.length;
  for (let i = count; i >= 1; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    state.history.push({
      date:          d.toISOString(),
      totalSeconds:  Math.floor(Math.random() * 4800 + 600),
      sessions:      Array.from({ length: Math.floor(Math.random() * 4 + 1) }, () => ({})),
      warningCount:  Math.floor(Math.random() * 3),
      volumeReadings: Array.from({ length: 10 }, () => Math.floor(Math.random() * 40 + 30)),
    });
  }
}

// ── DOM HELPERS ──────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
};

// ── SCREEN NAVIGATION ────────────────────────────────────────────────────────
function navigateTo(screenId) {
  const from = document.querySelector('.screen.active');
  const to   = document.getElementById('screen-' + screenId);
  if (!to || from === to) return;

  from?.classList.remove('active');
  from?.classList.add('slide-out');
  setTimeout(() => from?.classList.remove('slide-out'), 350);

  to.classList.add('active', 'slide-in');
  setTimeout(() => to.classList.remove('slide-in'), 350);

  state.currentScreen = screenId;

  // Sync bottom nav across all screens
  document.querySelectorAll('.nav-tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.screen === screenId);
  });

  // Refresh data when entering screens
  if (screenId === 'report') refreshReport();
  if (screenId === 'risk')   refreshRisk();
  if (screenId === 'tips')   renderTips();
}

// ── SPLASH SCREEN ────────────────────────────────────────────────────────────
function runSplash() {
  const loaderFill = $('splash-loader-fill');
  const loaderText = $('splash-loader-text');
  const messages   = [
    'Initializing...', 'Loading modules...', 'Calibrating sensors...',
    'Checking Bluetooth...', 'Ready!',
  ];

  let pct = 0;
  const steps = messages.length;
  const stepPct = 100 / steps;

  let i = 0;
  const tick = setInterval(() => {
    pct = Math.min(pct + stepPct, 100);
    loaderFill.style.width = pct + '%';
    loaderText.textContent = messages[i] || 'Ready!';
    i++;
    if (pct >= 100) {
      clearInterval(tick);
      setTimeout(() => {
        const splash = $('screen-splash');
        splash.style.transition = 'opacity 0.6s ease';
        splash.style.opacity    = '0';
        setTimeout(() => {
          splash.classList.remove('active');
          splash.style.display = 'none';
          $('screen-dashboard').classList.add('active');
          initDashboard();
        }, 600);
      }, 400);
    }
  }, 350);
}

// ── INJECT LOGOS ─────────────────────────────────────────────────────────────
function injectLogos() {
  // Splash uses the "with text" logo
  const splashImg = $('splash-logo');
  splashImg.src   = LOGO_WITH_TEXT_SRC;
  splashImg.onerror = () => { splashImg.style.display = 'none'; };

  // Nav bar uses the transparent PNG
  const navImg  = $('dash-logo');
  navImg.src    = LOGO_PNG_SRC;
  navImg.onerror = () => { navImg.style.display = 'none'; };
}

// ── DASHBOARD INIT ───────────────────────────────────────────────────────────
function initDashboard() {
  updateSnapDate();
  updateSnapshot();
  updateRiskMini();
}

function updateSnapDate() {
  const snap = $('snap-date');
  if (snap) {
    const now  = new Date();
    snap.textContent = now.toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric' });
  }
}

// ── TWS CONNECTION SIMULATION ─────────────────────────────────────────────── 
function handleConnectTWS() {
  if (state.inRestPeriod) {
    showToast('Rest period active. Please wait.', 'warning');
    return;
  }
  if (state.twsConnected) {
    disconnectTWS();
  } else {
    connectTWS();
  }
}

function connectTWS() {
  showToast('Scanning for TWS devices...', 'info');
  setTimeout(() => {
    state.twsConnected = true;
    state.twsName      = 'AirPods Pro';
    updateTWSStatus();
    showToast('Connected to ' + state.twsName, 'success');

    // Simulate audio starting after 1s
    setTimeout(() => {
      if (state.twsConnected) startAudioSession();
    }, 1000);
  }, 1500);
}

function disconnectTWS() {
  stopAudioSession();
  state.twsConnected = false;
  state.twsName      = '';
  state.audioPlaying = false;
  updateTWSStatus();
  showToast('TWS Disconnected', 'info');
}

function startAudioSession() {
  if (!state.twsConnected || state.inRestPeriod) return;
  state.audioPlaying = true;
  state.currentVolume = 42 + Math.floor(Math.random() * 15);

  if (!state.currentSession) {
    state.currentSession = {
      start:    new Date(),
      end:      null,
      seconds:  0,
      maxVol:   state.currentVolume,
      avgVol:   state.currentVolume,
      warnings: 0,
    };
  }

  updateTWSStatus();
  startSessionTimer();
  startVolumeSimulation();
  updateVolumeDisplay();
}

function stopAudioSession() {
  state.audioPlaying = false;
  stopSessionTimer();
  stopVolumeSimulation();

  if (state.currentSession) {
    state.currentSession.end     = new Date();
    state.currentSession.seconds = state.sessionSeconds;
    state.today.sessions.push({ ...state.currentSession });
    state.today.totalSeconds += state.currentSession.seconds;
    state.currentSession = null;
    Storage.save();
    updateSnapshot();
  }
  updateTWSStatus();
}

function updateTWSStatus() {
  const indicator = $('tws-indicator');
  const pulse     = $('tws-pulse');
  const label     = $('tws-status-label');
  const sub       = $('tws-status-sub');
  const btn       = $('btn-connect-tws');
  const btnText   = $('connect-btn-text');

  // Remove all state classes
  pulse.classList.remove('connected', 'playing');
  indicator.querySelector('.status-icon-svg')?.classList.remove('connected', 'playing');

  if (!state.twsConnected) {
    label.textContent = 'No Device';
    sub.textContent   = 'Connect your TWS to start';
    btnText.textContent = 'Connect TWS';
    pulse.classList.remove('connected', 'playing');
  } else if (state.audioPlaying) {
    pulse.classList.add('playing');
    label.textContent = state.twsName;
    sub.textContent   = '● Audio playing';
    btnText.textContent = 'Disconnect';
  } else {
    pulse.classList.add('connected');
    label.textContent = state.twsName;
    sub.textContent   = 'Connected · Audio paused';
    btnText.textContent = 'Disconnect';
  }
}

// ── SESSION TIMER ─────────────────────────────────────────────────────────────
function startSessionTimer() {
  if (state.timerInterval) return;
  state.timerInterval = setInterval(() => {
    state.sessionSeconds++;
    if (state.currentSession) {
      state.currentSession.seconds = state.sessionSeconds;
    }
    updateTimerDisplay();
    checkTimerWarning();
  }, 1000);
}

function stopSessionTimer() {
  if (state.timerInterval) {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
  }
}

function resetSessionTimer() {
  stopSessionTimer();
  state.sessionSeconds = 0;
  updateTimerDisplay();
}

function checkTimerWarning() {
  if (state.sessionSeconds >= MAX_USAGE_SEC && !state.inGracePeriod) {
    triggerTimerWarning();
  }
}

function triggerTimerWarning() {
  if (state.inGracePeriod) return;
  state.inGracePeriod = true;
  state.graceSeconds  = GRACE_SEC;

  state.today.warningCount++;
  if (state.currentSession) state.currentSession.warnings++;

  stopSessionTimer();
  showAlert(
    'Time Limit Reached',
    `You've been listening for ${MAX_USAGE_MIN} minutes. Please rest your ears for ${REST_MIN} minutes.`
  );
  startGracePeriod();
  updateSnapshot();
}

// ── GRACE PERIOD ──────────────────────────────────────────────────────────────
function startGracePeriod() {
  if (state.graceInterval) return;
  updateGraceCountdown();
  state.graceInterval = setInterval(() => {
    state.graceSeconds--;
    updateGraceCountdown();
    if (state.graceSeconds <= 0) {
      endGracePeriod();
    }
  }, 1000);
}

function endGracePeriod() {
  clearInterval(state.graceInterval);
  state.graceInterval  = null;
  state.inGracePeriod  = false;
  hideAlert();

  // Force stop audio / disconnect
  showToast('Session ended. Starting rest period.', 'danger');
  stopAudioSession();
  state.twsConnected = false;
  state.twsName      = '';
  updateTWSStatus();

  // Reset session timer and start rest
  resetSessionTimer();
  startRestPeriod();
}

function updateGraceCountdown() {
  const el = $('grace-countdown');
  if (el) el.textContent = formatTime(state.graceSeconds);
}

// ── REST TIMER ────────────────────────────────────────────────────────────────
function startRestPeriod() {
  state.inRestPeriod = true;
  state.restSeconds  = REST_SEC;
  const restCard = $('card-rest');
  restCard?.classList.remove('hidden');
  updateRestDisplay();

  state.restInterval = setInterval(() => {
    state.restSeconds--;
    updateRestDisplay();
    if (state.restSeconds <= 0) {
      endRestPeriod();
    }
  }, 1000);
}

function endRestPeriod() {
  clearInterval(state.restInterval);
  state.restInterval = null;
  state.inRestPeriod = false;
  $('card-rest')?.classList.add('hidden');
  showToast('Rest period complete. You can resume listening!', 'success');
}

function updateRestDisplay() {
  const countdown = $('rest-countdown');
  if (countdown) countdown.textContent = formatTime(state.restSeconds);

  // Ring progress
  const ring      = $('rest-ring-fill');
  const total     = REST_SEC;
  const remaining = state.restSeconds;
  const pct       = remaining / total;
  const circ      = 2 * Math.PI * 25; // r=25
  if (ring) {
    ring.style.strokeDashoffset = circ * (1 - pct);
  }
}

// ── VOLUME SIMULATION ─────────────────────────────────────────────────────────
let volSimInterval = null;

function startVolumeSimulation() {
  if (volSimInterval) return;
  volSimInterval = setInterval(() => {
    if (!state.audioPlaying) return;

    // Occasionally simulate user trying to increase volume
    const change = Math.floor(Math.random() * 7) - 3;
    state.currentVolume = Math.max(20, Math.min(100, state.currentVolume + change));

    // Enforce 60% limit
    if (state.currentVolume > MAX_VOLUME_PCT) {
      const prev = state.currentVolume;
      state.currentVolume = MAX_VOLUME_PCT;
      if (prev > MAX_VOLUME_PCT + 5) {
        showToast(`Volume limited to ${MAX_VOLUME_PCT}% for safe listening`, 'warning');
      }
    }

    // Record volume reading
    state.today.volumeReadings.push(state.currentVolume);
    if (state.currentSession) {
      state.currentSession.avgVol = avgArr(state.today.volumeReadings.slice(-20));
      state.currentSession.maxVol = Math.max(state.currentSession.maxVol, state.currentVolume);
    }

    updateVolumeDisplay();
  }, 3000);
}

function stopVolumeSimulation() {
  if (volSimInterval) {
    clearInterval(volSimInterval);
    volSimInterval = null;
  }
  state.currentVolume = 0;
  updateVolumeDisplay();
}

function updateVolumeDisplay() {
  const pct     = state.currentVolume;
  const arcEl   = $('volume-arc-fill');
  const textEl  = $('volume-text');
  const badge   = $('volume-badge');

  if (textEl)  textEl.textContent = pct + '%';

  // Arc: total arc length ≈ 141.4
  const totalArc = 141.4;
  const filled   = (pct / 100) * totalArc;
  if (arcEl) {
    arcEl.style.strokeDasharray = `${filled} ${totalArc}`;
    arcEl.classList.remove('warning', 'danger');
    if (pct >= MAX_VOLUME_PCT) arcEl.classList.add('warning');
  }

  if (badge) {
    badge.classList.remove('caution', 'warning', 'danger');
    if (pct === 0)              { badge.textContent = 'OFF';    badge.className = 'mini-badge'; }
    else if (pct < 40)          { badge.textContent = 'SAFE';   badge.className = 'mini-badge'; }
    else if (pct < MAX_VOLUME_PCT) { badge.textContent = 'OK';  badge.className = 'mini-badge caution'; }
    else                        { badge.textContent = 'LIMIT';  badge.className = 'mini-badge warning'; }
  }
}

// ── TIMER DISPLAY ─────────────────────────────────────────────────────────────
function updateTimerDisplay() {
  const disp    = $('timer-display');
  const barFill = $('timer-bar-fill');
  const badge   = $('timer-badge');

  const secs = state.sessionSeconds;
  if (disp) disp.textContent = formatTime(secs);

  const pct = Math.min((secs / MAX_USAGE_SEC) * 100, 100);
  if (barFill) barFill.style.width = pct + '%';

  if (badge) {
    if (!state.audioPlaying) {
      badge.textContent  = 'PAUSED';
      badge.className    = 'mini-badge';
    } else if (pct < 70) {
      badge.textContent  = 'ACTIVE';
      badge.className    = 'mini-badge caution';
    } else if (pct < 90) {
      badge.textContent  = 'ALMOST';
      badge.className    = 'mini-badge warning';
    } else {
      badge.textContent  = 'LIMIT!';
      badge.className    = 'mini-badge danger';
    }
  }
}

// ── SNAPSHOT ──────────────────────────────────────────────────────────────────
function updateSnapshot() {
  const totalMin = Math.round(state.today.totalSeconds / 60);
  const avgVol   = avgArr(state.today.volumeReadings) || 0;

  setText('snap-total-time', totalMin + 'm');
  setText('snap-avg-vol', Math.round(avgVol) + '%');
  setText('snap-warnings', state.today.warningCount);
  setText('snap-sessions', state.today.sessions.length);
}

function updateRiskMini() {
  const score    = calcRiskScore();
  const { label, cls } = riskLabel(score);

  setText('risk-mini-score', score || '—');
  const statusEl = $('risk-mini-status');
  if (statusEl) {
    statusEl.textContent = score ? label : 'No data yet';
    statusEl.style.color = score ? riskColor(score) : '';
  }

  // Update gauge arc (119.4 total arc length)
  const gaugeEl = $('risk-gauge-fill');
  if (gaugeEl && score) {
    const filled = (score / 100) * 119.4;
    gaugeEl.style.strokeDasharray = `${filled} 119.4`;
    gaugeEl.style.stroke          = riskColor(score);
  }
}

// ── RISK SCORE CALCULATION ─────────────────────────────────────────────────────
function calcRiskScore() {
  const totalMin   = state.today.totalSeconds / 60;
  const avgVol     = avgArr(state.today.volumeReadings) || 0;
  const warnings   = state.today.warningCount;

  if (totalMin === 0 && avgVol === 0) return 0;

  // Duration factor (max 40 pts): 0–30min=0, 30–60=20, 60–90=30, 90+=40
  let dur = 0;
  if (totalMin > 90)      dur = 40;
  else if (totalMin > 60) dur = 30;
  else if (totalMin > 30) dur = 20;
  else if (totalMin > 15) dur = 10;

  // Volume factor (max 40 pts): each % above 50 adds ~0.8pts
  const volFactor = avgVol > 50 ? Math.min(40, (avgVol - 50) * 0.8) : 0;

  // Overage factor (max 20 pts): each warning = 7pts
  const overFactor = Math.min(20, warnings * 7);

  return Math.min(100, Math.round(dur + volFactor + overFactor));
}

function riskLabel(score) {
  if (score <= 30) return { label: 'SAFE',    cls: '' };
  if (score <= 60) return { label: 'CAUTION', cls: 'caution' };
  if (score <= 80) return { label: 'WARNING', cls: 'warning' };
  return              { label: 'DANGER',  cls: 'danger' };
}

function riskColor(score) {
  if (score <= 30) return '#4ade80';
  if (score <= 60) return '#facc15';
  if (score <= 80) return '#f97316';
  return '#ef4444';
}

// ── LISTENING REPORT ──────────────────────────────────────────────────────────
function refreshReport(dayOffset = 0) {
  const data = getDayData(dayOffset);

  const totalMin = Math.round((data.totalSeconds || 0) / 60);
  const avgVol   = Math.round(avgArr(data.volumeReadings || [])) || 0;

  setText('report-total-time', totalMin + ' min');
  setText('report-avg-vol',    avgVol + '%');
  setText('report-warnings',   data.warningCount || 0);
  setText('report-sessions',   (data.sessions || []).length);

  renderSessionLog(data.sessions || []);
  renderUsageChart();
  renderVolumeChart();
}

function getDayData(offset) {
  if (offset === 0) return state.today;
  if (state.history[offset - 1]) return state.history[offset - 1];
  return { totalSeconds: 0, sessions: [], warningCount: 0, volumeReadings: [] };
}

function renderSessionLog(sessions) {
  const list  = $('sessions-list');
  const count = $('sess-count-label');
  if (!list) return;

  if (count) count.textContent = sessions.length + ' session' + (sessions.length !== 1 ? 's' : '');

  if (sessions.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2">
          <circle cx="12" cy="12" r="10"/>
          <path d="M8 12h8M12 8v8"/>
        </svg>
        <span>No sessions recorded</span>
      </div>`;
    return;
  }

  list.innerHTML = '';
  sessions.forEach((sess, i) => {
    const start  = sess.start ? new Date(sess.start) : new Date();
    const end    = sess.end   ? new Date(sess.end)   : new Date();
    const mins   = Math.round((sess.seconds || 0) / 60);
    const avgVol = Math.round(sess.avgVol || 0);
    const hasWarn = (sess.warnings || 0) > 0;

    const item = el('div', 'session-item');
    item.innerHTML = `
      <span class="sess-index">${i + 1}</span>
      <div class="sess-info">
        <div class="sess-time-range">${fmtTime12(start)} – ${fmtTime12(end)}</div>
        <div class="sess-details">
          <span>${mins} min</span>
          <span>Avg ${avgVol}% vol</span>
          ${hasWarn ? `<span style="color:var(--warning)">⚠ ${sess.warnings} warning</span>` : ''}
        </div>
      </div>
      <span class="sess-badge ${hasWarn ? 'warn' : ''}">${hasWarn ? 'WARN' : 'OK'}</span>`;
    list.appendChild(item);
  });
}

function renderUsageChart() {
  const canvas = $('usage-chart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  const labels = getLast7Labels();
  const data   = getLast7Usage();

  drawBarChart(ctx, canvas, labels, data, 'rgba(98,159,173,0.7)', 'rgba(156,207,255,0.9)', 'min');
}

function renderVolumeChart() {
  const canvas = $('volume-chart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  const labels = getLast7Labels();
  const data   = getLast7Volume();

  drawBarChart(ctx, canvas, labels, data, 'rgba(26,44,163,0.7)', 'rgba(156,207,255,0.9)', '%');
}

function getLast7Labels() {
  const labels = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    labels.push(i === 0 ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'short' }));
  }
  return labels;
}

function getLast7Usage() {
  const vals = [];
  for (let i = 6; i >= 1; i--) {
    const d = state.history[i - 1];
    vals.push(d ? Math.round((d.totalSeconds || 0) / 60) : 0);
  }
  vals.push(Math.round(state.today.totalSeconds / 60));
  return vals;
}

function getLast7Volume() {
  const vals = [];
  for (let i = 6; i >= 1; i--) {
    const d = state.history[i - 1];
    vals.push(d ? Math.round(avgArr(d.volumeReadings || [])) : 0);
  }
  vals.push(Math.round(avgArr(state.today.volumeReadings)));
  return vals;
}

// ── SIMPLE CANVAS BAR CHART ───────────────────────────────────────────────────
function drawBarChart(ctx, canvas, labels, data, barColor, barColorHigh, unit) {
  const W   = canvas.offsetWidth  || 300;
  const H   = canvas.height       || 160;
  canvas.width = W;

  ctx.clearRect(0, 0, W, H);

  const pad    = { top: 16, right: 12, bottom: 32, left: 36 };
  const chartW = W - pad.left - pad.right;
  const chartH = H - pad.top  - pad.bottom;
  const maxVal = Math.max(...data, 10);
  const barW   = (chartW / data.length) * 0.6;
  const gap    = (chartW / data.length) * 0.4;

  // Gridlines
  ctx.strokeStyle = 'rgba(156,207,255,0.06)';
  ctx.lineWidth   = 1;
  for (let i = 0; i <= 4; i++) {
    const y = pad.top + (chartH / 4) * i;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(pad.left + chartW, y);
    ctx.stroke();
  }

  // Y axis labels
  ctx.fillStyle  = 'rgba(138,173,204,0.5)';
  ctx.font       = '9px Space Mono, monospace';
  ctx.textAlign  = 'right';
  for (let i = 0; i <= 4; i++) {
    const val = Math.round((maxVal / 4) * (4 - i));
    const y   = pad.top + (chartH / 4) * i;
    ctx.fillText(val, pad.left - 4, y + 3);
  }

  // Bars
  data.forEach((val, i) => {
    const x     = pad.left + i * (barW + gap) + gap / 2;
    const barH  = (val / maxVal) * chartH;
    const y     = pad.top + chartH - barH;
    const isHi  = i === data.length - 1;

    // Gradient fill
    const grad  = ctx.createLinearGradient(0, y, 0, y + barH);
    grad.addColorStop(0, isHi ? barColorHigh : barColor);
    grad.addColorStop(1, 'rgba(12,44,85,0.3)');
    ctx.fillStyle = grad;

    const r = Math.min(4, barW / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + barW - r, y);
    ctx.quadraticCurveTo(x + barW, y, x + barW, y + r);
    ctx.lineTo(x + barW, y + barH);
    ctx.lineTo(x, y + barH);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.fill();

    // Value label on top
    if (val > 0) {
      ctx.fillStyle  = isHi ? '#9CCFFF' : 'rgba(138,173,204,0.7)';
      ctx.font       = '9px Space Mono, monospace';
      ctx.textAlign  = 'center';
      ctx.fillText(val, x + barW / 2, y - 4);
    }

    // X label
    ctx.fillStyle  = i === data.length - 1 ? '#9CCFFF' : 'rgba(138,173,204,0.5)';
    ctx.font       = '9px Rajdhani, sans-serif';
    ctx.textAlign  = 'center';
    ctx.fillText(labels[i], x + barW / 2, H - 6);
  });
}

// ── HEARING RISK SCREEN ────────────────────────────────────────────────────────
function refreshRisk() {
  const score           = calcRiskScore();
  const { label, cls }  = riskLabel(score);
  const color           = riskColor(score);

  setText('big-score-val', score);

  // Big ring arc (282.7 total)
  const fill   = $('bsr-fill');
  if (fill) {
    const filled = (score / 100) * 282.7;
    fill.style.strokeDasharray = `${filled} 282.7`;
    fill.style.stroke          = color;
  }

  // Status badge
  const badge = $('risk-status-badge');
  if (badge) {
    badge.textContent = label;
    badge.className   = 'status-badge ' + cls;
  }

  const desc = $('risk-status-desc');
  if (desc) {
    const descs = {
      SAFE:    'Your hearing is well protected. Keep up the great habits!',
      CAUTION: 'Your usage is within acceptable range, but monitor your habits.',
      WARNING: 'Your hearing may be at risk. Consider reducing volume or duration.',
      DANGER:  'High risk! Take an extended rest and reduce your daily usage significantly.',
    };
    desc.textContent = descs[label] || '';
  }

  // Factor bars
  const totalMin  = state.today.totalSeconds / 60;
  const avgVol    = avgArr(state.today.volumeReadings) || 0;
  const overages  = state.today.warningCount;

  setFactorBar('factor-duration', Math.min(100, (totalMin / 90) * 100));
  setFactorBar('factor-volume',   Math.min(100, ((avgVol - 30) / 70) * 100));
  setFactorBar('factor-overage',  Math.min(100, (overages / 3) * 100));

  setFactorLabel('factor-duration-val', totalMin < 30 ? 'Low' : totalMin < 60 ? 'Med' : 'High');
  setFactorLabel('factor-volume-val',   avgVol  < 40  ? 'Low' : avgVol  < 55  ? 'Med' : 'High');
  setFactorLabel('factor-overage-val',  overages === 0 ? 'None' : overages < 2 ? 'Low' : 'High');

  renderRiskChart();
}

function setFactorBar(id, pct) {
  const el = $(id);
  if (el) el.style.width = pct + '%';
}

function setFactorLabel(id, text) {
  const el = $(id);
  if (el) {
    el.textContent = text;
    el.style.color = text === 'High' ? '#f97316' : text === 'Med' ? '#facc15' : '#4ade80';
  }
}

function renderRiskChart() {
  const canvas = $('risk-chart');
  if (!canvas) return;
  const ctx    = canvas.getContext('2d');
  const W      = canvas.offsetWidth || 300;
  const H      = canvas.height      || 160;
  canvas.width = W;
  ctx.clearRect(0, 0, W, H);

  const pad    = { top: 16, right: 12, bottom: 32, left: 36 };
  const chartW = W - pad.left - pad.right;
  const chartH = H - pad.top  - pad.bottom;

  const labels = getLast7Labels();
  const scores = [
    ...state.history.slice(0, 6).reverse().map(d => {
      const tmpState = { today: d };
      return Math.min(100, Math.round(
        (d.totalSeconds / 60 > 60 ? 30 : d.totalSeconds / 60 > 30 ? 20 : 0) +
        (avgArr(d.volumeReadings || []) > 50 ? (avgArr(d.volumeReadings) - 50) * 0.8 : 0) +
        Math.min(20, (d.warningCount || 0) * 7)
      ));
    }),
    calcRiskScore(),
  ];

  // Ensure we have 7 values
  while (scores.length < 7) scores.unshift(0);
  const trimmed = scores.slice(-7);

  // Draw line chart
  const step  = chartW / (trimmed.length - 1);
  const maxV  = 100;

  // Area gradient
  const areaGrad = ctx.createLinearGradient(0, pad.top, 0, pad.top + chartH);
  areaGrad.addColorStop(0, 'rgba(156,207,255,0.15)');
  areaGrad.addColorStop(1, 'rgba(156,207,255,0)');

  ctx.beginPath();
  trimmed.forEach((val, i) => {
    const x = pad.left + i * step;
    const y = pad.top + chartH - (val / maxV) * chartH;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.lineTo(pad.left + (trimmed.length - 1) * step, pad.top + chartH);
  ctx.lineTo(pad.left, pad.top + chartH);
  ctx.closePath();
  ctx.fillStyle = areaGrad;
  ctx.fill();

  // Line
  ctx.beginPath();
  trimmed.forEach((val, i) => {
    const x = pad.left + i * step;
    const y = pad.top + chartH - (val / maxV) * chartH;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.strokeStyle = '#9CCFFF';
  ctx.lineWidth   = 2;
  ctx.stroke();

  // Dots
  trimmed.forEach((val, i) => {
    const x = pad.left + i * step;
    const y = pad.top + chartH - (val / maxV) * chartH;
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = i === trimmed.length - 1 ? '#9CCFFF' : 'rgba(98,159,173,0.7)';
    ctx.fill();
  });

  // X labels
  trimmed.forEach((val, i) => {
    const x = pad.left + i * step;
    ctx.fillStyle = i === trimmed.length - 1 ? '#9CCFFF' : 'rgba(138,173,204,0.5)';
    ctx.font      = '9px Rajdhani, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(labels[i], x, H - 6);
  });
}

// ── EDUCATIONAL TIPS ──────────────────────────────────────────────────────────
const TIPS_DATA = [
  {
    category:  'Safety',
    icon:      '🛡️',
    iconBg:    'rgba(26,44,163,0.2)',
    title:     'The 60–60–60 Rule',
    content:   'Audiologists recommend keeping your volume at or below 60% of maximum, limiting continuous listening to 60 minutes, and resting your ears for at least 60 minutes before the next session. This simple rule significantly reduces your risk of noise-induced hearing loss (NIHL).',
  },
  {
    category:  'Danger Signs',
    icon:      '⚠️',
    iconBg:    'rgba(249,115,22,0.15)',
    title:     'Signs of Hearing Damage',
    content:   'Watch out for ringing or buzzing in your ears (tinnitus), muffled sounds after listening, difficulty understanding speech in noisy environments, or needing higher volumes over time. These are early warning signs that your hearing may already be affected.',
  },
  {
    category:  'Best Practices',
    icon:      '🎧',
    iconBg:    'rgba(98,159,173,0.15)',
    title:     'Choosing the Right Earphones',
    content:   'Noise-cancelling earphones allow you to hear clearly at lower volumes by blocking external noise. Over-ear headphones generally apply less pressure on the ear canal compared to in-ear TWS. When possible, choose earphones that fit well and create a good seal without discomfort.',
  },
  {
    category:  'Science',
    icon:      '🔬',
    iconBg:    'rgba(74,222,128,0.12)',
    title:     'How Loud Sounds Damage Hearing',
    content:   'The inner ear contains tiny hair cells that convert sound vibrations into nerve signals. These cells cannot regenerate once damaged. Sounds above 85 dB (decibels) can cause permanent damage with prolonged exposure. A typical earphone at 80% volume can exceed 100 dB — well above the safe threshold.',
  },
  {
    category:  'Healthy Habits',
    icon:      '💪',
    iconBg:    'rgba(250,204,21,0.12)',
    title:     'Building Healthy Listening Habits',
    content:   'Take regular breaks during long listening sessions. Use the "60-minute rule" as a minimum standard. When in noisy environments, resist the urge to raise the volume — instead, use noise-cancelling earphones. Give your ears time to recover each evening by avoiding audio for at least 2 hours before sleep.',
  },
  {
    category:  'Did You Know?',
    icon:      '💡',
    iconBg:    'rgba(156,207,255,0.1)',
    title:     'NIHL is Preventable',
    content:   'Noise-Induced Hearing Loss (NIHL) affects over 1 billion young people globally according to the WHO. Unlike age-related hearing loss, NIHL is entirely preventable through mindful listening habits. Using monitoring apps like Aurix is a great step toward protecting your hearing for life.',
  },
];

function renderTips() {
  const list = $('tips-list');
  if (!list || list.children.length > 0) return; // already rendered

  TIPS_DATA.forEach((tip, i) => {
    const card = el('div', 'tip-card');
    card.innerHTML = `
      <div class="tip-card-header">
        <div class="tip-icon" style="background:${tip.iconBg}">${tip.icon}</div>
        <div class="tip-meta">
          <span class="tip-category">${tip.category}</span>
          <div class="tip-title">${tip.title}</div>
        </div>
        <svg class="tip-toggle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="6 9 12 15 18 9"/>
        </svg>
      </div>
      <div class="tip-body">
        <div class="tip-content">${tip.content}</div>
      </div>`;

    card.querySelector('.tip-card-header').addEventListener('click', () => {
      card.classList.toggle('expanded');
    });

    list.appendChild(card);
  });
}

// ── ALERT MODAL ───────────────────────────────────────────────────────────────
function showAlert(title, msg) {
  setText('alert-title', title);
  setText('alert-msg',   msg);
  $('alert-overlay')?.classList.remove('hidden');
}

function hideAlert() {
  $('alert-overlay')?.classList.add('hidden');
}

// ── TOAST NOTIFICATIONS ───────────────────────────────────────────────────────
function showToast(message, type = 'info') {
  const container = $('toast-container');
  if (!container) return;

  const toast = el('div', `toast ${type}`);
  toast.innerHTML = `<div class="toast-dot"></div><span class="toast-text">${message}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

// ── UTILITY FUNCTIONS ─────────────────────────────────────────────────────────
function formatTime(seconds) {
  const m = Math.floor(seconds / 60).toString().padStart(2, '0');
  const s = (seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function fmtTime12(date) {
  return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
}

function avgArr(arr) {
  if (!arr || arr.length === 0) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function setText(id, text) {
  const el = $(id);
  if (el) el.textContent = text;
}

// ── EVENT LISTENERS ───────────────────────────────────────────────────────────
function bindEvents() {
  // Bottom nav tabs (all screens)
  document.querySelectorAll('.nav-tab').forEach(tab => {
    tab.addEventListener('click', () => navigateTo(tab.dataset.screen));
  });

  // Back buttons
  document.querySelectorAll('.back-btn').forEach(btn => {
    btn.addEventListener('click', () => navigateTo(btn.dataset.back));
  });

  // Connect button
  $('btn-connect-tws')?.addEventListener('click', handleConnectTWS);

  // Risk card click
  $('btn-goto-risk')?.addEventListener('click', () => navigateTo('risk'));

  // Date tabs on report
  document.querySelectorAll('.date-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.date-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      refreshReport(parseInt(tab.dataset.day, 10));
    });
  });

  // Alert dismiss
  $('alert-dismiss')?.addEventListener('click', () => {
    hideAlert();
    clearInterval(state.graceInterval);
    state.graceInterval = null;
    state.inGracePeriod = false;
    disconnectTWS();
    resetSessionTimer();
    startRestPeriod();
    showToast('Rest period started. See you in 60 minutes!', 'success');
  });

  // Alert snooze
  $('alert-snooze')?.addEventListener('click', () => {
    hideAlert();
    state.inGracePeriod = false;
    clearInterval(state.graceInterval);
    state.graceInterval = null;
    showToast('Snoozed for 5 minutes. Listen responsibly!', 'warning');

    // Allow 5 more minutes then warn again
    setTimeout(() => {
      if (state.twsConnected && state.audioPlaying) {
        triggerTimerWarning();
      }
    }, GRACE_SEC * 1000);

    // Resume timer but track overage
    startSessionTimer();
  });
}

// ── MAIN INIT ─────────────────────────────────────────────────────────────────
function init() {
  // Load stored data
  Storage.load();
  generateDemoHistory();

  // Inject logo images
  injectLogos();

  // Bind all events
  bindEvents();

  // Start splash sequence
  setTimeout(runSplash, 300);
}

// Boot!
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
