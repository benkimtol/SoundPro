// Feedback finder: looks for narrow peaks that stand well above the
// surrounding spectrum and stay at the same pitch. Real feedback holds one
// exact frequency and usually grows; sung or played notes move around.
import { noteName } from './dsp.js';

const F_MIN = 80, F_MAX = 12000;
const PROMINENCE = 15;     // dB above the neighbourhood
const MATCH = 0.015;       // 1.5 % frequency tolerance for "same tone"
const LOSE_AFTER = 400;    // ms unseen before a candidate is dropped

export class FeedbackFinder {
  constructor() { this.reset(); }

  reset() {
    this.cands = [];   // live candidates
    this.log = [];     // ring-out log: frequencies confirmed as feedback
  }

  process(spec, binHz, dt, now) {
    const kLo = Math.max(3, Math.floor(F_MIN / binHz));
    const kHi = Math.min(spec.length - 4, Math.ceil(F_MAX / binHz));

    // Loudest point in the band of interest: ignore peaks far below it.
    let top = -Infinity;
    for (let k = kLo; k <= kHi; k++) if (spec[k] > top) top = spec[k];
    if (!isFinite(top) || top < -110) { this.expire(now); return; }

    const peaks = [];
    for (let k = kLo; k <= kHi; k++) {
      const v = spec[k];
      if (v < top - 30) continue;
      if (v <= spec[k - 1] || v < spec[k + 1] || v <= spec[k - 2] || v < spec[k + 2]) continue;
      peaks.push(k);
    }
    peaks.sort((a, b) => spec[b] - spec[a]);

    const found = [];
    for (const k of peaks.slice(0, 12)) {
      const prom = prominence(spec, k);
      if (prom < PROMINENCE) continue;
      // Parabolic interpolation for an exact frequency.
      const y0 = spec[k - 1], y1 = spec[k], y2 = spec[k + 1];
      const d = (y0 - 2 * y1 + y2) !== 0 ? 0.5 * (y0 - y2) / (y0 - 2 * y1 + y2) : 0;
      // Played or sung notes carry overtones; feedback is close to a pure tone.
      const harm = [2, 3, 0.5].some((r) => {
        const kk = Math.round((k + d) * r);
        if (kk < 3 || kk > spec.length - 4) return false;
        let best = kk;
        for (let i = kk - 2; i <= kk + 2; i++) if (spec[i] > spec[best]) best = i;
        return prominence(spec, best) > 10;
      });
      found.push({ f: (k + d) * binHz, level: y1, prom, harm });
    }

    for (const p of found) {
      const c = this.cands.find((c) => Math.abs(c.f - p.f) / c.f < MATCH);
      if (c) {
        c.f += (p.f - c.f) * 0.3;
        c.age += dt;
        c.seen = now;
        c.prom = p.prom;
        c.trend += ((p.level - c.level) / Math.max(dt, 0.01) - c.trend) * 0.1;
        c.level = p.level;
        c.harm += ((p.harm ? 1 : 0) - c.harm) * 0.1;
      } else {
        this.cands.push({ f: p.f, level: p.level, prom: p.prom, age: 0, seen: now, trend: 0, logged: false, harm: p.harm ? 1 : 0 });
      }
    }
    this.expire(now);

    for (const c of this.cands) {
      if (isFeedback(c) && c.age >= 2.5 && !c.logged) {
        c.logged = true;
        const near = this.log.find((l) => Math.abs(l.f - c.f) / l.f < 0.03);
        if (near) { near.count++; near.last = Date.now(); }
        else this.log.push({ f: c.f, count: 1, last: Date.now() });
      }
    }
  }

  expire(now) {
    this.cands = this.cands.filter((c) => now - c.seen < LOSE_AFTER);
  }

  // Candidates worth showing: a near-pure tone held for at least 1.5 s.
  active() {
    return this.cands
      .filter((c) => c.age >= 1.5 && isFeedback(c))
      .sort((a, b) => b.prom - a.prom)
      .map((c) => ({
        f: c.f,
        note: noteName(c.f),
        prom: c.prom,
        age: c.age,
        rising: c.trend > 1.5,
        status: c.age >= 2.5 ? 'likely' : 'possible',
        cut: suggestCut(c.prom),
      }));
  }
}

// A tone with overtones is music, unless it has held very long and very strong.
function isFeedback(c) {
  return c.harm < 0.5 || (c.age > 5 && c.prom > 25);
}

// Height of bin k above the average of its +-1/3 octave neighbourhood (dB).
function prominence(spec, k) {
  const a = Math.max(1, Math.floor(k / 1.26)), b = Math.min(spec.length - 1, Math.ceil(k * 1.26));
  let s = 0, n = 0;
  for (let i = a; i <= b; i++) {
    if (Math.abs(i - k) <= 3) continue;
    s += spec[i]; n++;
  }
  return n ? spec[k] - s / n : 0;
}

export function suggestCut(prom) {
  const depth = prom > 28 ? 9 : prom > 22 ? 6 : 4;
  return { depth, q: 8 };
}
