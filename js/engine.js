// Audio engine: input sources (mic, recording, demo band), level metering,
// third-octave spectrum and per-second history used by the meter and the advisor.
import { aWeightPow, cWeightPow, THIRD_OCT, bandEdges, db10 } from './dsp.js';
import { FeedbackFinder } from './feedback.js';
import { renderDemoBand } from './demo.js';

const FFT = 8192;      // spectrum resolution (~5.9 Hz bins at 48 kHz)
const TD = 2048;       // level window (~43 ms) – shorter than the "Fast" constant
const TICK_MS = 33;    // analysis rate ~30 Hz
const KEEP_SEC = 3600; // one hour of per-second history

export class Engine {
  constructor(settings) {
    this.settings = settings;   // object with .offset (dB) – read live
    this.ctx = null;
    this.kind = null;           // 'mic' | 'file' | 'demo' | null
    this.listeners = new Set();
    this.feedback = new FeedbackFinder();
    this.info = '';
    this.resetStats();
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(type, data) { this.listeners.forEach((fn) => fn(type, data)); }
  get running() { return !!this.kind; }

  resetStats() {
    this.fast = { Z: 0, A: 0, C: 0 };
    this.slow = { Z: 0, A: 0, C: 0 };
    this.peak = 0;            // latest frame sample peak (linear)
    this.peakHold = 0;        // max sample peak since reset
    this.maxFast = { Z: 0, A: 0, C: 0 };
    this.seconds = [];        // [{z,a,c,peak}] mean-square per second
    this.bandSeconds = [];    // [Float64Array] band energy per second (last 120 s)
    this.cur = null;
    this.startedAt = performance.now();
    this.newBucket();
  }

  newBucket() {
    this.cur = { z: 0, a: 0, c: 0, t: 0, peak: 0, bands: new Float64Array(THIRD_OCT.length) };
  }

  async ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      const ctx = this.ctx;
      this.input = ctx.createGain();
      this.anBig = ctx.createAnalyser();
      this.anBig.fftSize = FFT;
      this.anBig.smoothingTimeConstant = 0;
      this.anBig.minDecibels = -140;
      this.anBig.maxDecibels = 0;
      this.anTd = ctx.createAnalyser();
      this.anTd.fftSize = TD;
      this.anTd.smoothingTimeConstant = 0;
      this.input.connect(this.anBig);
      this.input.connect(this.anTd);
      // Safari only processes analysers that reach the destination: route through silence.
      const silent = ctx.createGain();
      silent.gain.value = 0;
      this.anTd.connect(silent);
      this.anBig.connect(silent);
      silent.connect(ctx.destination);
      // Monitor path so a recording or the demo can be heard.
      this.monitor = ctx.createGain();
      this.monitor.gain.value = 0;
      this.input.connect(this.monitor);
      this.monitor.connect(ctx.destination);
      this.prepareBins();
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  prepareBins() {
    const sr = this.ctx.sampleRate;
    const n = FFT / 2;
    this.binHz = sr / FFT;
    this.spec = new Float32Array(n);
    this.td = new Float32Array(TD);
    this.wA = new Float32Array(n);
    this.wC = new Float32Array(n);
    this.kMin = Math.ceil(10 / this.binHz);
    for (let k = this.kMin; k < n; k++) {
      const f = k * this.binHz;
      this.wA[k] = aWeightPow(f);
      this.wC[k] = cWeightPow(f);
    }
    this.bandIdx = THIRD_OCT.map((fc) => {
      const [lo, hi] = bandEdges(fc);
      return [Math.max(this.kMin, Math.round(lo / this.binHz)), Math.min(n - 1, Math.max(Math.round(lo / this.binHz), Math.round(hi / this.binHz) - 1))];
    });
    this.bandP = new Float64Array(THIRD_OCT.length);
    this.bandSm = new Float64Array(THIRD_OCT.length);
    this.bandPk = new Float64Array(THIRD_OCT.length);
  }

  async startMic() {
    await this.stop();
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use the microphone here. Open the app over https in Chrome or Safari.');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    await this.ensureContext();
    this.stream = stream;
    this.src = this.ctx.createMediaStreamSource(stream);
    this.src.connect(this.input);
    this.monitor.gain.value = 0; // never monitor the mic: it would feed back
    const s = stream.getAudioTracks()[0]?.getSettings?.() || {};
    this.info = s.autoGainControl || s.noiseSuppression
      ? 'Warning: this phone kept auto-gain or noise suppression on, so readings may be off.'
      : '';
    this.begin('mic');
  }

  async startFile(file) {
    await this.stop();
    await this.ensureContext();
    const buf = await file.arrayBuffer();
    const audio = await new Promise((res, rej) => {
      const p = this.ctx.decodeAudioData(buf, res, rej);
      if (p?.then) p.then(res, rej);
    });
    this.playBuffer(audio, false, 1);
    this.info = 'Playing ' + file.name;
    this.begin('file');
  }

  async startDemo() {
    await this.stop();
    await this.ensureContext();
    if (!this.demoBuf) this.demoBuf = await renderDemoBand(this.ctx.sampleRate);
    this.playBuffer(this.demoBuf, true, this.settings.demoListen ? 1 : 0);
    // Optional feedback tone for trying out the feedback finder.
    this.fbOsc = this.ctx.createOscillator();
    this.fbOsc.frequency.value = 2512;
    this.fbGain = this.ctx.createGain();
    this.fbGain.gain.value = 0;
    this.fbOsc.connect(this.fbGain).connect(this.input);
    this.fbOsc.start();
    this.info = 'Demo band: synthetic sample audio, not a real measurement.';
    this.begin('demo');
  }

  setDemoFeedback(on) {
    if (!this.fbGain) return;
    const g = this.fbGain.gain, t = this.ctx.currentTime;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    if (on) { g.linearRampToValueAtTime(0.004, t + 0.5); g.linearRampToValueAtTime(0.06, t + 4); }
    else g.linearRampToValueAtTime(0, t + 0.1);
  }

  setListen(on) {
    if (this.monitor && this.kind !== 'mic') this.monitor.gain.value = on ? 1 : 0;
  }

  playBuffer(buffer, loop, monitorGain) {
    this.src = this.ctx.createBufferSource();
    this.src.buffer = buffer;
    this.src.loop = loop;
    this.src.connect(this.input);
    this.monitor.gain.value = monitorGain;
    this.src.onended = () => { if (this.kind === 'file') { this.stop(); this.emit('ended'); } };
    this.src.start();
  }

  begin(kind) {
    this.kind = kind;
    this.resetStats();
    this.feedback.reset();
    this.last = performance.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.emit('state', kind);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const was = this.kind;
    this.kind = null;
    try { this.src?.stop?.(); } catch { /* already stopped */ }
    try { this.src?.disconnect(); } catch { /* not connected */ }
    try { this.fbOsc?.stop(); } catch { /* not started */ }
    this.fbOsc = this.fbGain = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.src = null;
    if (was) this.emit('state', null);
  }

  tick() {
    const now = performance.now();
    const dt = Math.min(1, (now - this.last) / 1000);
    this.last = now;
    if (dt <= 0) return;

    const td = this.td;
    this.anTd.getFloatTimeDomainData(td);
    let ms = 0, pk = 0;
    for (let i = 0; i < td.length; i++) {
      const v = td[i];
      ms += v * v;
      const a = v < 0 ? -v : v;
      if (a > pk) pk = a;
    }
    ms /= td.length;

    const spec = this.spec;
    this.anBig.getFloatFrequencyData(spec);
    let sP = 0, sA = 0, sC = 0;
    const bandP = this.bandP;
    bandP.fill(0);
    for (let k = this.kMin; k < spec.length; k++) {
      const p = 10 ** (spec[k] / 10);
      sP += p; sA += p * this.wA[k]; sC += p * this.wC[k];
    }
    for (let j = 0; j < bandP.length; j++) {
      const [a, b] = this.bandIdx[j];
      let s = 0;
      for (let k = a; k <= b; k++) s += 10 ** (spec[k] / 10);
      bandP[j] = s;
    }
    const rA = sP > 0 ? sA / sP : 1;
    const rC = sP > 0 ? sC / sP : 1;
    const msW = { Z: ms, A: ms * rA, C: ms * rC };

    const kf = 1 - Math.exp(-dt / 0.125);
    const ks = 1 - Math.exp(-dt / 1.0);
    for (const w of ['Z', 'A', 'C']) {
      this.fast[w] += (msW[w] - this.fast[w]) * kf;
      this.slow[w] += (msW[w] - this.slow[w]) * ks;
      if (this.fast[w] > this.maxFast[w]) this.maxFast[w] = this.fast[w];
    }
    this.peak = pk;
    if (pk > this.peakHold) this.peakHold = pk;

    // Third-octave display levels, scaled so they add up to the Z level.
    const kb = 1 - Math.exp(-dt / 0.2);
    for (let j = 0; j < bandP.length; j++) {
      const e = sP > 0 ? ms * bandP[j] / sP : 0;
      this.bandSm[j] += (e - this.bandSm[j]) * kb;
      this.bandPk[j] = Math.max(this.bandSm[j], this.bandPk[j] * (1 - dt * 0.6));
      this.cur.bands[j] += e * dt;
    }

    const c = this.cur;
    c.z += msW.Z * dt; c.a += msW.A * dt; c.c += msW.C * dt; c.t += dt;
    if (pk > c.peak) c.peak = pk;
    if (c.t >= 1) {
      this.seconds.push({ z: c.z / c.t, a: c.a / c.t, c: c.c / c.t, peak: c.peak });
      if (this.seconds.length > KEEP_SEC) this.seconds.shift();
      this.bandSeconds.push(c.bands.map((x) => x / c.t));
      if (this.bandSeconds.length > 120) this.bandSeconds.shift();
      this.newBucket();
      this.emit('second');
    }

    this.feedback.process(spec, this.binHz, dt, now);
  }

  // ---- read-outs (dB SPL using the calibration offset) ----
  spl(ms) { return db10(ms) + this.settings.offset; }
  level(w, tw) { return this.spl((tw === 'S' ? this.slow : this.fast)[w]); }
  maxLevel(w) { return this.spl(this.maxFast[w]); }
  peakLevel() { return 20 * Math.log10(Math.max(this.peak, 1e-10)) + this.settings.offset; }
  peakHoldLevel() { return 20 * Math.log10(Math.max(this.peakHold, 1e-10)) + this.settings.offset; }

  leq(sec, w = 'a') {
    const n = Math.min(sec, this.seconds.length);
    if (!n) return null;
    let s = 0;
    for (let i = this.seconds.length - n; i < this.seconds.length; i++) s += this.seconds[i][w];
    return this.spl(s / n);
  }

  history(n, w = 'a') {
    return this.seconds.slice(-n).map((x) => this.spl(x[w]));
  }

  bandLevels() { return Array.from(this.bandSm, (e) => this.spl(e)); }
  bandPeaks() { return Array.from(this.bandPk, (e) => this.spl(e)); }

  // Average band energy over the last `sec` seconds. Only "music" seconds count:
  // near-silence, and quiet gaps (talking, tuning, applause tails) more than
  // 12 dB below the loud part of the window are skipped.
  bandAverage(sec) {
    const rows = this.bandSeconds.slice(-sec);
    const tots = rows.map((r) => r.reduce((s, v) => s + v, 0));
    const sorted = tots.filter((t) => t > 1e-8).sort((a, b) => a - b);
    if (!sorted.length) return null;
    const p80 = sorted[Math.floor((sorted.length - 1) * 0.8)];
    const gate = Math.max(1e-8, p80 / 10 ** 1.2);
    const sum = new Float64Array(THIRD_OCT.length);
    let used = 0;
    rows.forEach((r, i) => {
      if (tots[i] < gate) return;
      for (let j = 0; j < r.length; j++) sum[j] += r[j];
      used++;
    });
    if (!used) return null;
    return { db: Array.from(sum, (e) => this.spl(e / used)), seconds: used, skipped: rows.length - used };
  }

  // Peak-to-average ratio over the last `sec` seconds (dB).
  crest(sec) {
    const rows = this.seconds.slice(-sec).filter((r) => r.z > 1e-8);
    if (rows.length < 5) return null;
    const leq = db10(rows.reduce((s, r) => s + r.z, 0) / rows.length);
    const pk = rows.reduce((s, r) => s + 20 * Math.log10(Math.max(r.peak, 1e-10)), 0) / rows.length;
    return pk - leq;
  }

  // Raw dBFS level for calibration.
  rawLevel(w) { return db10(this.slow[w]); }
}
