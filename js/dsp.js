// Small DSP helpers: frequency weightings, third-octave bands, note names.

// IEC 61672 A-weighting, returned as a linear POWER gain.
export function aWeightPow(f) {
  if (f <= 0) return 0;
  const f2 = f * f;
  const ra = (12194 ** 2 * f2 * f2) /
    ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2));
  const db = 20 * Math.log10(ra) + 2.0;
  return 10 ** (db / 10);
}

// IEC 61672 C-weighting, returned as a linear POWER gain.
export function cWeightPow(f) {
  if (f <= 0) return 0;
  const f2 = f * f;
  const rc = (12194 ** 2 * f2) / ((f2 + 20.6 ** 2) * (f2 + 12194 ** 2));
  const db = 20 * Math.log10(rc) + 0.06;
  return 10 ** (db / 10);
}

// Nominal third-octave centre frequencies we display (25 Hz .. 16 kHz).
export const THIRD_OCT = [25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
  1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000];

export function bandEdges(fc) {
  const k = 2 ** (1 / 6);
  return [fc / k, fc * k];
}

export function fmtHz(f) {
  if (f >= 1000) {
    const k = f / 1000;
    return (k >= 10 ? k.toFixed(0) : k.toFixed(k % 1 ? 1 : 0).replace(/\.0$/, '')) + 'k';
  }
  return Math.round(f) + '';
}

export function fmtHzLong(f) {
  return f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 1 : 2).replace(/0$/, '') + ' kHz' : Math.round(f) + ' Hz';
}

const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function noteName(f) {
  const midi = 69 + 12 * Math.log2(f / 440);
  const n = Math.round(midi);
  const cents = Math.round((midi - n) * 100);
  return { name: NOTES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1), cents };
}

// Interpolate a target curve given as [[freq, dB], ...] on a log-frequency axis.
export function interpCurve(points, f) {
  if (f <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [f1, d1] = points[i];
    if (f <= f1) {
      const [f0, d0] = points[i - 1];
      const t = Math.log(f / f0) / Math.log(f1 / f0);
      return d0 + t * (d1 - d0);
    }
  }
  return points[points.length - 1][1];
}

export const db10 = (p) => 10 * Math.log10(Math.max(p, 1e-20));
