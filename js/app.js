// SoundPro UI: wires the audio engine to the screens.
import { Engine } from './engine.js';
import { THIRD_OCT, fmtHz, fmtHzLong } from './dsp.js';
import { advise, TARGETS, TYPES, ZONES, targetCurve, deviation, regionValues } from './advisor.js';
import { instrumentAdvice, levelMatching } from './soundcheck.js';

const VERSION = '1.1.0'; // keep in step with version.json and CACHE in sw.js
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 9);

// ---------- stored state ----------
const KEY = 'soundpro.v1';
const DEFAULT_MEMBERS = [
  ['Ac Gtr 1', 'acoustic'], ['Ac Gtr 2', 'acoustic'], ['Bass', 'bass'], ['Keys', 'keys'], ['Cajón', 'cajon'],
  ['Electric Gtr', 'electric', false], ['Vox 1', 'vocal'], ['Vox 2', 'vocal'], ['Vox 3', 'vocal'],
].map(([name, type, active = true]) => ({ id: uid(), name, type, active, ch: '' }));

function load() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* storage unavailable */ }
  const venueId = uid();
  return {
    settings: {
      offset: 115, limit: 96, limitWin: 15, vibrate: true, wake: true, bright: false, demoListen: false,
      weighting: 'A', tw: 'F', histN: 120, target: 'acoustic', advWin: 20, advMode: 'mix', ...(s.settings || {}),
    },
    members: s.members?.length ? s.members : DEFAULT_MEMBERS,
    venues: s.venues?.length ? s.venues : [{ id: venueId, name: 'My venue', notes: '', reference: null }],
    venueId: s.venueId || venueId,
    checks: s.checks || {},
  };
}
const state = load();
const S = state.settings;
let saveT;
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* full or blocked */ } }, 200);
}
const venue = () => state.venues.find((v) => v.id === state.venueId) || state.venues[0];

const engine = new Engine(S);

// ---------- small dialog (alert/confirm/prompt replacement) ----------
function ask(text, { input = null, cancel = true } = {}) {
  return new Promise((resolve) => {
    $('dlgText').textContent = text;
    const inp = $('dlgInput');
    inp.hidden = input === null;
    inp.value = input || '';
    $('dlgNo').hidden = !cancel;
    $('dialog').hidden = false;
    if (input !== null) inp.focus();
    const done = (ok) => {
      $('dialog').hidden = true;
      $('dlgYes').onclick = $('dlgNo').onclick = null;
      resolve(ok ? (input !== null ? inp.value.trim() : true) : null);
    };
    $('dlgYes').onclick = () => done(true);
    $('dlgNo').onclick = () => done(false);
  });
}

// ---------- theme & colours for canvases ----------
let C = {};
function applyTheme() {
  document.documentElement.classList.toggle('bright', !!S.bright);
  document.querySelector('meta[name=theme-color]').content = S.bright ? '#ffffff' : '#0b0d10';
  const cs = getComputedStyle(document.documentElement);
  for (const k of ['bg', 'panel', 'line', 'ink', 'mute', 'acc', 'ok', 'warn', 'bad']) C[k] = cs.getPropertyValue('--' + k).trim();
}

function canvasCtx(cv) {
  const h = +(cv.dataset.h || (cv.dataset.h = cv.getAttribute('height')));
  const w = cv.clientWidth;
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    cv.style.height = h + 'px';
  }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  g.font = '12px system-ui, sans-serif';
  return { g, w, h };
}

// ---------- routing ----------
const VIEWS = ['meter', 'spectrum', 'feedback', 'advice', 'band', 'setup'];
let view = 'meter';
function route() {
  const h = location.hash.slice(1);
  view = VIEWS.includes(h) ? h : 'meter';
  VIEWS.forEach((v) => $('v-' + v).classList.toggle('on', v === view));
  document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.v === view));
  updateStartPanel();
  if (view === 'meter') drawHistory();
  if (view === 'advice') renderAdviceMode();
  if (view === 'band') renderBand();
  if (view === 'setup') renderSetup();
}
addEventListener('hashchange', route);

function updateStartPanel() {
  $('startPanel').classList.toggle('on', !engine.running && ['meter', 'spectrum', 'feedback', 'advice'].includes(view));
}

// ---------- source control ----------
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && S.wake && 'wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen');
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* not allowed: ignore */ }
}
document.addEventListener('visibilitychange', () => { if (engine.running && document.visibilityState === 'visible') keepAwake(true); });

function showInfo(text) { $('info').textContent = text; $('info').hidden = !text; }

async function start(kind, file) {
  try {
    showInfo(kind === 'mic' ? 'Asking for microphone access…' : 'Loading…');
    if (kind === 'mic') await engine.startMic();
    else if (kind === 'demo') await engine.startDemo();
    else await engine.startFile(file);
    showInfo(engine.info);
  } catch (e) {
    const msg = e?.name === 'NotAllowedError'
      ? 'Microphone access was blocked. Allow it in the browser’s site settings, then try again.'
      : (e?.message || 'Could not start audio.');
    showInfo(msg);
  }
}

engine.on((type) => {
  if (type === 'state') {
    const k = engine.kind;
    $('srcPill').textContent = k === 'mic' ? 'Mic live' : k === 'demo' ? 'Demo' : k === 'file' ? 'Recording' : 'Stopped';
    $('srcPill').classList.toggle('live', !!k);
    $('btnMic').hidden = !!k;
    $('btnStop').hidden = !k;
    $('demoFbWrap').hidden = k !== 'demo';
    $('demoFb').checked = false;
    fbSig = null; updateFeedbackList([]);
    updateStartPanel();
    keepAwake(!!k);
    if (!k) { $('alarm').hidden = true; }
  }
  if (type === 'second') { if (view === 'meter') drawHistory(); soundCheckSecond(); }
  if (type === 'ended') showInfo('Recording finished. The last results are kept on screen.');
});

$('btnMic').onclick = $('btnMic2').onclick = () => start('mic');
$('btnDemo').onclick = () => start('demo');
$('fileIn').onchange = (e) => { const f = e.target.files[0]; if (f) start('file', f); e.target.value = ''; };
$('btnStop').onclick = () => { engine.stop(); showInfo(''); };
$('btnSetup').onclick = () => { location.hash = view === 'setup' ? 'meter' : 'setup'; };
$('demoFb').onchange = (e) => engine.setDemoFeedback(e.target.checked);

// ---------- METER ----------
function seg(id, key, after) {
  const el = $(id);
  const paint = () => el.querySelectorAll('button').forEach((b) => b.classList.toggle('on', String(S[key]) === b.dataset.v));
  el.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    S[key] = isNaN(+b.dataset.v) ? b.dataset.v : +b.dataset.v;
    paint(); save(); after?.();
  };
  paint();
}
seg('segW', 'weighting');
seg('segT', 'tw');
seg('segH', 'histN', drawHistory);
$('btnReset').onclick = () => { engine.resetStats(); drawHistory(); };

const fmt = (v, d = 1) => (v == null || !isFinite(v) ? '--' : v.toFixed(d));
const pct = (v) => Math.max(0, Math.min(100, ((v - 40) / 80) * 100));
const mmss = (s) => { s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
let lastVib = 0;

function updateMeter() {
  const v = engine.level(S.weighting, S.tw);
  $('mValue').textContent = fmt(v);
  $('mUnit').textContent = `dB(${S.weighting}) ${S.tw === 'S' ? 'Slow' : 'Fast'}`;
  const p = pct(v);
  $('mBar').style.width = p + '%';
  $('mBar').style.backgroundSize = (p > 0 ? 10000 / p : 100) + '% 100%';
  $('mPk').style.left = `calc(${pct(engine.maxLevel(S.weighting))}% - 2px)`;
  $('mLim').style.left = pct(S.limit) + '%';
  $('tLeq1').textContent = fmt(engine.leq(60));
  const L = engine.leq(S.limitWin * 60);
  $('tLimLabel').textContent = `Leq ${S.limitWin} min`;
  $('tLeqL').textContent = fmt(L);
  const have = Math.min(engine.seconds.length, S.limitWin * 60);
  $('tLimSub').textContent = `limit ${S.limit} · ${mmss(have)} of ${S.limitWin}:00`;
  $('tMax').textContent = fmt(engine.maxLevel(S.weighting));
  $('tPeak').textContent = fmt(engine.peakHoldLevel());
  $('tC').textContent = fmt(engine.level('C', 'S'));
  $('tTime').textContent = mmss((performance.now() - engine.startedAt) / 1000);
}

function updateAlarm() {
  const L = engine.leq(S.limitWin * 60);
  const over = engine.running && L != null && engine.seconds.length >= 10 && L > S.limit;
  $('tileLim').classList.toggle('over', over);
  $('alarm').hidden = !over;
  if (over) {
    $('alarm').textContent = `Over the limit: Leq ${S.limitWin} min is ${L.toFixed(1)} dB(A), limit ${S.limit}`;
    if (S.vibrate && navigator.vibrate && Date.now() - lastVib > 15000) { lastVib = Date.now(); navigator.vibrate([300, 150, 300]); }
  }
}

function drawHistory() {
  const cv = $('cHist');
  if (!cv.clientWidth) return;
  const { g, w, h } = canvasCtx(cv);
  const lo = 40, hi = 120, padL = 28;
  const y = (v) => h - 4 - ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * (h - 10);
  g.fillStyle = C.mute; g.strokeStyle = C.line; g.lineWidth = 1;
  for (const v of [60, 80, 100]) { g.beginPath(); g.moveTo(padL, y(v)); g.lineTo(w, y(v)); g.stroke(); g.fillText(v, 2, y(v) + 4); }
  g.setLineDash([6, 4]); g.strokeStyle = C.bad;
  g.beginPath(); g.moveTo(padL, y(S.limit)); g.lineTo(w, y(S.limit)); g.stroke(); g.setLineDash([]);
  const data = engine.history(S.histN);
  if (data.length < 2) return;
  const n = S.histN, x = (i) => padL + ((n - data.length + i) / (n - 1)) * (w - padL);
  g.strokeStyle = C.acc; g.lineWidth = 2; g.beginPath();
  data.forEach((v, i) => (i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v))));
  g.stroke();
}

// ---------- SPECTRUM ----------
let zoneType = null;
function renderZoneChips() {
  const types = [...new Set(state.members.filter((m) => m.active).map((m) => m.type))];
  $('zoneChips').innerHTML = types.map((t) => `<button data-t="${t}" class="${t === zoneType ? 'on' : ''}">${esc(TYPES[t])}</button>`).join('');
  $('zoneText').innerHTML = zoneType
    ? esc(TYPES[zoneType]) + ': ' + ZONES[zoneType].map(([a, b, l]) => `${esc(l)} ${fmtHz(a)}–${fmtHz(b)} Hz`).join(' · ')
    : '';
}
$('zoneChips').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  zoneType = zoneType === b.dataset.t ? null : b.dataset.t;
  renderZoneChips();
};

const bandX = (f, bw) => (3 * Math.log2(f / 25) + 0.5) * bw;
function drawRta() {
  const cv = $('cRta');
  const { g, w, h } = canvasCtx(cv);
  const lv = engine.bandLevels(), pk = engine.bandPeaks();
  const top = Math.ceil((Math.max(...pk.filter(isFinite), 60) + 5) / 10) * 10, bot = top - 60;
  const padB = 18, padL = 26, W = w - padL, bw = W / THIRD_OCT.length;
  const y = (v) => (h - padB) * (1 - (Math.max(bot, Math.min(top, v)) - bot) / (top - bot));
  g.fillStyle = C.mute; g.strokeStyle = C.line;
  for (let v = bot; v <= top; v += 10) { g.beginPath(); g.moveTo(padL, y(v)); g.lineTo(w, y(v)); g.stroke(); if (v < top) g.fillText(v, 0, y(v) - 2); }
  if (zoneType) {
    g.save(); g.translate(padL, 0);
    ZONES[zoneType].forEach(([a, b, l], i) => {
      const x0 = Math.max(0, bandX(a, bw)), x1 = Math.min(W, bandX(b, bw));
      g.fillStyle = i % 2 ? 'rgba(255,159,61,.16)' : 'rgba(76,201,240,.16)';
      g.fillRect(x0, 0, x1 - x0, h - padB);
      g.fillStyle = C.ink; g.fillText(l, x0 + 3, 14 + (i % 2) * 14);
    });
    g.restore();
  }
  THIRD_OCT.forEach((f, j) => {
    const x = padL + j * bw;
    g.fillStyle = C.acc;
    g.fillRect(x + 1, y(lv[j]), bw - 2, h - padB - y(lv[j]));
    g.fillStyle = C.warn;
    g.fillRect(x + 1, y(pk[j]) - 1, bw - 2, 2);
    if ([31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000].includes(f)) {
      g.fillStyle = C.mute; g.textAlign = 'center'; g.fillText(fmtHz(f), x + bw / 2, h - 4); g.textAlign = 'start';
    }
  });
  $('sMax').textContent = 'dB SPL per band';
}

// ---------- FEEDBACK ----------
function drawFft(cands) {
  const cv = $('cFft');
  const { g, w, h } = canvasCtx(cv);
  const spec = engine.spec;
  if (!spec) return;
  const f0 = 60, f1 = 16000, bin = engine.binHz;
  const x = (f) => (Math.log(f / f0) / Math.log(f1 / f0)) * w;
  let mx = -200;
  for (let k = Math.floor(f0 / bin); k < Math.min(spec.length, f1 / bin); k++) if (spec[k] > mx) mx = spec[k];
  const top = mx + 5, bot = top - 80;
  const y = (v) => (h - 16) * (1 - (Math.max(bot, Math.min(top, v)) - bot) / (top - bot));
  g.fillStyle = C.mute; g.strokeStyle = C.line;
  for (const f of [100, 250, 500, 1000, 2000, 4000, 8000]) { g.beginPath(); g.moveTo(x(f), 0); g.lineTo(x(f), h - 16); g.stroke(); g.fillText(fmtHz(f), x(f) + 2, h - 3); }
  g.strokeStyle = C.acc; g.lineWidth = 1.5; g.beginPath();
  let started = false, lastX = -1, acc = -Infinity;
  for (let k = Math.floor(f0 / bin); k < Math.min(spec.length, f1 / bin); k++) {
    const px = Math.round(x(k * bin));
    acc = Math.max(acc, spec[k]);
    if (px === lastX) continue;
    if (!started) { g.moveTo(px, y(acc)); started = true; } else g.lineTo(px, y(acc));
    lastX = px; acc = -Infinity;
  }
  g.stroke();
  for (const c of cands) {
    const k = Math.round(c.f / bin);
    g.fillStyle = c.status === 'likely' ? C.bad : C.warn;
    g.beginPath(); g.arc(x(c.f), y(spec[k]), 6, 0, 7); g.fill();
    g.fillText(Math.round(c.f) + ' Hz', Math.min(w - 50, x(c.f) + 8), Math.max(12, y(spec[k]) - 6));
  }
}

let fbSig = null, logSig = null;
function updateFeedbackList(cands) {
  const sig = cands.map((c) => Math.round(c.f / 5) + c.status + c.rising).join();
  if (sig !== fbSig) {
    fbSig = sig;
    $('fbList').innerHTML = cands.length
      ? cands.slice(0, 4).map((c) => `<div class="fb ${c.status}"><b>${Math.round(c.f)} Hz</b>
          <span class="st">${c.status === 'likely' ? 'Feedback likely' : 'Possible ring'}${c.rising ? ', growing' : ''} · ${esc(c.note.name)}</span>
          <span class="small">Cut ${c.cut.depth} dB at ${Math.round(c.f)} Hz, Q ${c.cut.q}, on the ringing mic or monitor send</span></div>`).join('')
      : `<p class="small">${engine.running ? 'No feedback detected.' : 'Start the mic to listen for feedback.'}</p>`;
  }
  const log = engine.feedback.log;
  const ls = log.map((l) => Math.round(l.f) + 'x' + l.count).join();
  if (ls !== logSig) {
    logSig = ls;
    $('fbLog').innerHTML = log.length
      ? [...log].sort((a, b) => a.f - b.f).map((l) => `<div class="logRow"><span>${fmtHzLong(l.f)}</span><span class="small">${l.count}× · ${new Date(l.last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></div>`).join('')
      : '<p class="small">Nothing logged yet.</p>';
  }
}
$('btnFbClear').onclick = () => { engine.feedback.log = []; logSig = 'x'; };

// ---------- ADVICE ----------
let frozen = false, lastAdvice = 0, shownIds = new Set(), fixTrack = null, scCapture = null;
const profiles = () => (venue().profiles ||= {});

seg('segMode', 'advMode', () => { renderAdviceMode(); });
function renderAdviceMode() {
  $('mixMode').hidden = S.advMode === 'sc';
  $('scMode').hidden = S.advMode !== 'sc';
  if (S.advMode === 'sc') renderSoundCheck(); else updateAdvice(true);
}

function renderTargets() {
  const v = venue();
  const opts = Object.entries(TARGETS).map(([k, t]) => [k, t.name]);
  if (v.reference) opts.push(['ref', `My reference: ${v.name}`]);
  if (S.target === 'ref' && !v.reference) S.target = 'acoustic';
  $('selTarget').innerHTML = opts.map(([k, n]) => `<option value="${k}" ${k === S.target ? 'selected' : ''}>${esc(n)}</option>`).join('');
  $('refInfo').textContent = v.reference ? `Saved ${new Date(v.reference.date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : 'No reference saved yet.';
}
$('selTarget').onchange = (e) => { S.target = e.target.value; save(); updateAdvice(true); };
$('selWin').value = String(S.advWin);
$('selWin').onchange = (e) => { S.advWin = +e.target.value; save(); updateAdvice(true); };
$('btnFreeze').onclick = () => { frozen = !frozen; $('btnFreeze').classList.toggle('on', frozen); $('btnFreeze').textContent = frozen ? 'Frozen: tap to resume' : 'Freeze'; if (!frozen) updateAdvice(true); };
$('btnSaveRef').onclick = async () => {
  const avg = engine.bandAverage(20);
  if (!avg || avg.seconds < 5) { await ask('Let the app listen for at least 5 seconds first.', { cancel: false }); return; }
  venue().reference = { db: avg.db, date: Date.now(), seconds: avg.seconds };
  S.target = 'ref';
  save(); renderTargets(); updateAdvice(true);
};

const target = () => targetCurve({ ...S, reference: venue().reference });
let lastRes = null;

function adviceCard(a, i) {
  const canCheck = a.region && engine.running;
  return `<div class="card adv s${a.sev}">${i === 0 ? '<span class="tag">Start here</span>' : ''}<h3>${esc(a.title)}</h3>
    ${a.hear ? `<p class="hear">Sounds like: ${esc(a.hear)}</p>` : ''}<p>${esc(a.what)}</p>
    <ul>${a.fixes.map((f) => `<li><b>${esc(f.who)}</b>${esc(f.text)}</li>`).join('')}</ul>
    ${canCheck ? `<div class="acts"><button class="btn small" data-fix="${esc(a.id)}">I made this change: check it</button></div>` : ''}</div>`;
}

function updateAdvice(force) {
  if (S.advMode === 'sc') return;
  renderFixCheck();
  if (frozen && !force) return;
  const now = performance.now();
  if (!force && now - lastAdvice < 2000) return;
  lastAdvice = now;
  renderTargets();
  const avg = engine.bandAverage(S.advWin);
  if (!avg) {
    $('aBasis').textContent = '';
    $('balance').innerHTML = '<p class="small">Waiting for music…</p>';
    adviceHtml = '';
    $('adviceList').innerHTML = `<div class="card good"><p class="small">${engine.running ? 'Listening… advice appears after a few seconds of music.' : 'Start the mic, the demo band or a recording to get mix advice.'}</p></div>`;
    return;
  }
  const res = advise({
    bands: avg.db,
    settings: { ...S, reference: venue().reference },
    members: state.members,
    profiles: profiles(),
    leq: engine.seconds.length >= 30 ? engine.leq(S.limitWin * 60) : null,
    crest: engine.crest(S.advWin),
    feedback: engine.feedback.active(),
    prev: shownIds,
  });
  lastRes = res;
  shownIds = new Set(res.items.map((a) => a.id));
  $('aBasis').textContent = `Based on ${avg.seconds} s of music` + (avg.skipped ? `, ${avg.skipped} quiet s skipped` : '');
  $('balance').innerHTML = res.regions.map((r) => {
    const d = Math.max(-10, Math.min(10, r.dev));
    const l = d < 0 ? 50 + d * 5 : 50, wd = Math.abs(d) * 5;
    return `<div class="bal"><span>${esc(r.name)}<small>${esc(r.range)}</small></span>
      <div class="trk"><div class="v ${d > 3 ? 'hi' : ''}" style="left:${l}%;width:${Math.max(wd, 0.6)}%"></div></div>
      <span class="num">${r.dev > 0 ? '+' : ''}${r.dev.toFixed(1)}</span></div>`;
  }).join('') + '<p class="small">Shaded middle = within ±3 dB of the target. Right of centre = too much, left = too little.</p>';
  drawDev(res.dev);
  const items = res.items;
  const hasProfiles = Object.keys(profiles()).length > 0;
  const html = (items.length
    ? items.slice(0, 3).map(adviceCard).join('') +
      (items.length > 3 ? `<details class="more card"><summary>${items.length - 3} more suggestion${items.length > 4 ? 's' : ''}</summary>${items.slice(3).map((a) => adviceCard(a, 1)).join('')}</details>` : '')
    : '<div class="card good"><b>Sounds balanced</b><span class="small">Nothing stands out against the target. Trust your ears for the fine balance.</span></div>') +
    (hasProfiles ? '' : '<p class="small">Tip: run a Sound check (switch at the top) so the advice can name exactly which player is causing each problem.</p>');
  // Only redraw when the advice changed, so a tap never lands on a vanishing button.
  if (html !== adviceHtml) { $('adviceList').innerHTML = html; adviceHtml = html; }
}
let adviceHtml = '';

$('adviceList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fix]');
  if (!b || !lastRes) return;
  const a = lastRes.items.find((x) => x.id === b.dataset.fix);
  if (!a) return;
  fixTrack = { id: a.id, title: a.title, region: a.region, before: a.dev, start: engine.seconds.length, need: Math.max(10, S.advWin), result: null };
  renderFixCheck(true);
  scrollTo({ top: 0, behavior: 'smooth' });
});

let fixSig = '';
function renderFixCheck(force) {
  const el = $('fixCheck');
  if (!fixTrack) { if (fixSig) { el.innerHTML = ''; fixSig = ''; } return; }
  const t = fixTrack;
  const n = engine.seconds.length - t.start;
  if (!t.result && n >= t.need) {
    const avg = engine.bandAverage(Math.min(n, 120));
    if (avg) {
      const after = regionValues(deviation(avg.db, target())).find((r) => r.id === t.region).dev;
      const gain = Math.abs(t.before) - Math.abs(after);
      t.result = { after, kind: gain >= 1.5 ? 'better' : gain <= -1.5 ? 'worse' : 'same' };
    }
  }
  const sig = t.id + n + JSON.stringify(t.result) + engine.running;
  if (sig === fixSig && !force) return;
  fixSig = sig;
  const r = t.result;
  const fmtD = (d) => (d > 0 ? '+' : '') + d.toFixed(1) + ' dB';
  el.innerHTML = `<div class="card fix ${r ? r.kind : ''}">
    <div class="cardHead"><h3>Checking your fix: ${esc(t.title)}</h3><button class="btn small" id="fixClose">Close</button></div>
    ${r ? `<div class="res">${r.kind === 'better' ? 'Better' : r.kind === 'worse' ? 'Worse' : 'No real change'}</div>
      <p class="small">Before ${fmtD(t.before)}, now ${fmtD(r.after)} vs target. ${r.kind === 'better' ? 'Keep it.' : r.kind === 'worse' ? 'Undo the change and try the next suggestion.' : 'Try a bigger change, or the next suggestion on the list.'}</p>
      <button class="btn small" id="fixNote">Add to venue notes</button>`
    : engine.running ? `<p class="small">Keep the band playing. Listening to the new sound: ${Math.min(n, t.need)} of ${t.need} s.</p><div class="prog"><i style="width:${(100 * Math.min(n, t.need)) / t.need}%"></i></div>`
      : '<p class="small">Start listening again to finish the check.</p>'}
  </div>`;
}
$('fixCheck').addEventListener('click', (e) => {
  if (e.target.id === 'fixClose') { fixTrack = null; renderFixCheck(); }
  if (e.target.id === 'fixNote' && fixTrack?.result) {
    const t = fixTrack, r = t.result;
    const line = `${new Date().toLocaleDateString()}: ${t.title}: ${r.kind === 'better' ? 'fix helped' : r.kind === 'worse' ? 'fix made it worse' : 'fix made no difference'} (${t.before.toFixed(1)} → ${r.after.toFixed(1)} dB)`;
    venue().notes = (venue().notes ? venue().notes + '\n' : '') + line;
    save();
    e.target.textContent = 'Added';
    e.target.disabled = true;
  }
});

function drawDev(dev) {
  const cv = $('cDev');
  if (!dev || !cv.clientWidth) return;
  const { g, w, h } = canvasCtx(cv);
  const padB = 16, bw = w / THIRD_OCT.length, mid = (h - padB) / 2, sc = (h - padB) / 2 / 12;
  g.strokeStyle = C.line;
  for (const v of [-6, 6]) { g.beginPath(); g.moveTo(0, mid - v * sc); g.lineTo(w, mid - v * sc); g.stroke(); }
  g.fillStyle = C.mute; g.fillText('+6', 2, mid - 6 * sc - 2); g.fillText('−6', 2, mid + 6 * sc - 2);
  THIRD_OCT.forEach((f, j) => {
    const d = Math.max(-12, Math.min(12, dev[j]));
    g.fillStyle = Math.abs(d) > 3 ? C.warn : C.acc;
    const y0 = mid, y1 = mid - d * sc;
    g.fillRect(j * bw + 1, Math.min(y0, y1), bw - 2, Math.max(1, Math.abs(y1 - y0)));
    if ([63, 250, 1000, 4000, 16000].includes(f)) { g.fillStyle = C.mute; g.textAlign = 'center'; g.fillText(fmtHz(f), j * bw + bw / 2, h - 3); g.textAlign = 'start'; }
  });
  g.strokeStyle = C.ink; g.beginPath(); g.moveTo(0, mid); g.lineTo(w, mid); g.stroke();
}

// ---- sound check ----
function renderSoundCheck() {
  const P = profiles();
  const act = state.members.filter((m) => m.active);
  $('scList').innerHTML = act.map((m) => {
    const p = P[m.id];
    const cap = scCapture?.id === m.id;
    const n = cap ? engine.seconds.length - scCapture.start : 0;
    const adv = p ? instrumentAdvice(m, p) : [];
    return `<div class="card sc"><div class="cardHead"><span><b>${esc(m.name)}</b> <span class="small">${esc(TYPES[m.type])}</span></span>
      <button class="btn small ${cap ? 'on' : 'primary'}" data-sc="${m.id}">${cap ? 'Cancel' : p ? 'Check again' : 'Check'}</button></div>
      ${cap ? `<p class="small">Listening to ${esc(m.name)} alone: ${Math.min(n, scCapture.need)} of ${scCapture.need} s</p><div class="prog"><i style="width:${(100 * Math.min(n, scCapture.need)) / scCapture.need}%"></i></div>` : ''}
      ${p ? `<p class="small">Checked ${new Date(p.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${p.leq.toFixed(1)} dB(A) at the mix position</p>
        ${adv.length ? `<ul>${adv.map((a) => `<li class="s${a.sev}"><b>${esc(a.title)}</b><i>Sounds like: ${esc(a.hear)}</i>${esc(a.fix)}<i>${esc(a.what)}</i></li>`).join('')}</ul>` : '<p class="ok">Sounds typical for this instrument: no EQ problems found.</p>'}`
        : cap ? '' : '<p class="small">Not checked yet.</p>'}
    </div>`;
  }).join('');
  const match = levelMatching(state.members, P);
  $('scMatch').innerHTML = match.length
    ? `<div class="card sc"><h3>Level matching</h3><ul>${match.map((a) => `<li class="s${a.sev}"><b>${esc(a.title)}</b><i>${esc(a.what)}</i>${esc(a.fix)}</li>`).join('')}</ul></div>`
    : '';
}
$('scList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-sc]');
  if (!b) return;
  const id = b.dataset.sc;
  if (scCapture?.id === id) { scCapture = null; renderSoundCheck(); return; }
  if (!engine.running) { await ask('Start the microphone first (top right), then tap Check while the player plays alone.', { cancel: false }); return; }
  scCapture = { id, start: engine.seconds.length, need: 10 };
  renderSoundCheck();
});
function soundCheckSecond() {
  if (!scCapture) return;
  if (!engine.running) { scCapture = null; renderSoundCheck(); return; }
  const n = engine.seconds.length - scCapture.start;
  if (n >= scCapture.need) {
    const avg = engine.bandAverage(scCapture.need);
    if (avg) {
      profiles()[scCapture.id] = { db: avg.db, leq: engine.leq(scCapture.need), date: Date.now() };
      save();
    }
    scCapture = null;
    if (navigator.vibrate) navigator.vibrate(120);
  }
  if (view === 'advice' && S.advMode === 'sc') renderSoundCheck();
}
$('btnScClear').onclick = async () => {
  if (!(await ask(`Clear all sound-check results for “${venue().name}”?`))) return;
  venue().profiles = {};
  save(); renderSoundCheck();
};

// ---------- BAND ----------
function renderBand() {
  const vs = state.venues;
  $('selVenue').innerHTML = vs.map((v) => `<option value="${v.id}" ${v.id === state.venueId ? 'selected' : ''}>${esc(v.name)}</option>`).join('');
  $('venueNotes').value = venue().notes || '';
  const typeOpts = (t) => Object.entries(TYPES).map(([k, n]) => `<option value="${k}" ${k === t ? 'selected' : ''}>${n}</option>`).join('');
  $('members').innerHTML = state.members.map((m) => `<div class="mrow ${m.active ? '' : 'off'}" data-id="${m.id}">
      <input type="checkbox" data-k="active" ${m.active ? 'checked' : ''} aria-label="Playing tonight">
      <input data-k="name" value="${esc(m.name)}" aria-label="Name">
      <select data-k="type" aria-label="Instrument">${typeOpts(m.type)}</select>
      <input class="ch" data-k="ch" value="${esc(m.ch || '')}" inputmode="numeric" placeholder="Ch" aria-label="X32 channel">
      <button class="icon" data-del aria-label="Remove ${esc(m.name)}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>`).join('');
  renderChecks();
  renderZoneChips();
}
const CHECKS = [['line', 'Line'], ['gain', 'Gain'], ['hpf', 'Low cut'], ['eq', 'EQ'], ['mon', 'Monitor']];
function renderChecks() {
  const act = state.members.filter((m) => m.active);
  $('checks').innerHTML = `<thead><tr><th>Channel</th>${CHECKS.map(([, l]) => `<th>${l}</th>`).join('')}</tr></thead><tbody>` +
    act.map((m) => `<tr><td>${esc(m.name)}</td>${CHECKS.map(([k, l]) => `<td><input type="checkbox" data-m="${m.id}" data-c="${k}" ${state.checks[m.id]?.[k] ? 'checked' : ''} aria-label="${esc(m.name)} ${l}"></td>`).join('')}</tr>`).join('') + '</tbody>';
}
$('members').addEventListener('input', (e) => {
  const row = e.target.closest('.mrow'), k = e.target.dataset.k;
  if (!row || !k) return;
  const m = state.members.find((x) => x.id === row.dataset.id);
  m[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
  if (k === 'active') row.classList.toggle('off', !m.active);
  save();
  if (k !== 'ch') { renderChecks(); renderZoneChips(); }
});
$('members').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-del]');
  if (!b) return;
  const id = b.closest('.mrow').dataset.id;
  const m = state.members.find((x) => x.id === id);
  if (!(await ask(`Remove ${m.name} from the line-up?`))) return;
  state.members = state.members.filter((x) => x.id !== id);
  save(); renderBand();
});
$('btnAddMember').onclick = () => { state.members.push({ id: uid(), name: 'New channel', type: 'vocal', active: true, ch: '' }); save(); renderBand(); };
$('btnResetBand').onclick = async () => {
  if (!(await ask('Replace the line-up with the default band?'))) return;
  state.members = DEFAULT_MEMBERS.map((m) => ({ ...m, id: uid() }));
  save(); renderBand();
};
$('checks').addEventListener('change', (e) => {
  const { m, c } = e.target.dataset;
  if (!m) return;
  (state.checks[m] ||= {})[c] = e.target.checked;
  save();
});
$('btnClearChecks').onclick = () => { state.checks = {}; save(); renderChecks(); };
$('selVenue').onchange = (e) => { state.venueId = e.target.value; save(); renderBand(); renderTargets(); };
$('venueNotes').oninput = (e) => { venue().notes = e.target.value; save(); };
$('btnVenueNew').onclick = async () => {
  const name = await ask('Venue name', { input: '' });
  if (!name) return;
  const v = { id: uid(), name, notes: '', reference: null };
  state.venues.push(v); state.venueId = v.id; save(); renderBand();
};
$('btnVenueDel').onclick = async () => {
  if (state.venues.length < 2) { await ask('Keep at least one venue. Rename it by creating a new one first.', { cancel: false }); return; }
  if (!(await ask(`Delete venue “${venue().name}”, its notes and its saved reference?`))) return;
  state.venues = state.venues.filter((v) => v.id !== state.venueId);
  state.venueId = state.venues[0].id; save(); renderBand();
};

// ---------- SETUP ----------
function renderSetup() {
  $('offset').value = S.offset;
  $('limit').value = S.limit;
  $('limitWin').value = String(S.limitWin);
  $('vibrate').checked = S.vibrate;
  $('wake').checked = S.wake;
  $('bright').checked = S.bright;
  $('demoListen').checked = S.demoListen;
  $('ver').textContent = 'SoundPro ' + VERSION;
}
const num = (id, key) => { $(id).onchange = (e) => { const v = parseFloat(e.target.value); if (isFinite(v)) { S[key] = v; save(); } else renderSetup(); }; };
num('offset', 'offset');
num('limit', 'limit');
$('limitWin').onchange = (e) => { S.limitWin = +e.target.value; save(); };
$('vibrate').onchange = (e) => { S.vibrate = e.target.checked; save(); };
$('wake').onchange = (e) => { S.wake = e.target.checked; save(); keepAwake(engine.running && S.wake); };
$('bright').onchange = (e) => { S.bright = e.target.checked; save(); applyTheme(); drawHistory(); };
$('demoListen').onchange = (e) => { S.demoListen = e.target.checked; save(); if (engine.kind === 'demo') engine.setListen(S.demoListen); };
$('btnCal').onclick = async () => {
  const ref = parseFloat($('calRef').value);
  if (!engine.running) { await ask('Start the microphone first, with steady sound playing.', { cancel: false }); return; }
  if (!isFinite(ref)) { await ask('Enter the reading from your reference meter.', { cancel: false }); return; }
  const now = engine.level(S.weighting, 'S');
  S.offset = Math.round((S.offset + ref - now) * 10) / 10;
  save(); renderSetup();
  $('calInfo').textContent = `Offset set to ${S.offset} dB, using dB(${S.weighting}) Slow. The app read ${now.toFixed(1)} before calibrating.`;
};

// ---------- main loop ----------
let frame = 0;
function loop() {
  requestAnimationFrame(loop);
  if (!engine.running) return;
  frame++;
  updateAlarm();
  const cands = engine.feedback.active();
  $('fbDot').hidden = !cands.some((c) => c.status === 'likely');
  if (view === 'meter') updateMeter();
  else if (view === 'spectrum') drawRta();
  else if (view === 'feedback') { if (frame % 2 === 0) drawFft(cands); if (frame % 10 === 0) updateFeedbackList(cands); }
  else if (view === 'advice') updateAdvice(false);
}

addEventListener('resize', () => { if (view === 'meter') drawHistory(); });

// ---------- boot ----------
applyTheme();
renderZoneChips();
renderTargets();
updateFeedbackList([]);
route();
requestAnimationFrame(loop);

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => { /* offline support unavailable */ });
}

// Tell the user when a newer version has been published.
async function checkForUpdate() {
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    const { version } = await r.json();
    $('updBar').hidden = !version || version === VERSION;
  } catch { /* offline: try again later */ }
}
$('updBar').onclick = async () => {
  $('updBar').textContent = 'Updating…';
  try {
    for (const k of await caches.keys()) await caches.delete(k);
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update();
  } catch { /* reload anyway */ }
  location.reload();
};
checkForUpdate();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });

// Handle for troubleshooting from the browser console.
window.soundpro = { engine, state };
