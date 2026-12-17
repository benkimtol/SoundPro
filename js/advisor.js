// Mix advisor: compares the averaged third-octave spectrum at the mix
// position with a target (built-in or a saved reference) and turns the
// differences into suggestions aimed at the instruments in the band.
import { THIRD_OCT, interpCurve } from './dsp.js';

export const TARGETS = {
  acoustic: {
    name: 'Acoustic band (built-in)',
    pts: [[25, -4], [50, 0], [63, 2], [125, 3], [250, 2], [500, 1], [1000, 0], [2000, -2.5], [4000, -5.5], [8000, -9.5], [16000, -17]],
  },
  full: {
    name: 'Full band with kit (built-in)',
    pts: [[25, 1], [50, 5], [63, 6], [125, 5], [250, 2.5], [500, 1], [1000, 0], [2000, -2.5], [4000, -5], [8000, -9], [16000, -16]],
  },
};

export const REGIONS = [
  { id: 'low', lo: 63, hi: 125, name: 'Lows', range: '63–125 Hz' },
  { id: 'lowmid', lo: 160, hi: 400, name: 'Low mids', range: '160–400 Hz' },
  { id: 'mid', lo: 500, hi: 1000, name: 'Mids', range: '500 Hz–1 kHz' },
  { id: 'pres', lo: 1600, hi: 4000, name: 'Presence', range: '1.6–4 kHz' },
  { id: 'upper', lo: 5000, hi: 8000, name: 'Upper', range: '5–8 kHz' },
  { id: 'air', lo: 10000, hi: 16000, name: 'Air', range: '10–16 kHz' },
];

export const TYPES = {
  acoustic: 'Acoustic guitar',
  electric: 'Electric guitar',
  bass: 'Bass',
  keys: 'Keyboard',
  cajon: 'Cajón',
  vocal: 'Vocal',
};

// Fix texts per problem and instrument type. {n} = channel name(s).
const FIX = {
  boomy: {
    bass: 'Lower {n} 2 dB, or cut 2–3 dB around 80–100 Hz.',
    cajon: 'Cut 2 dB at 60–80 Hz on {n}, or high-pass it at 50 Hz.',
    acoustic: 'High-pass {n} at 100–120 Hz: guitar body resonance booms.',
    keys: 'High-pass {n} at 100 Hz so the left hand stays out of the bass.',
    electric: 'High-pass {n} at 80–100 Hz.',
    _: 'If every channel is already high-passed, bring the subs or the master low shelf down 2–3 dB. Rooms and hollow stages add bass.',
  },
  thin: {
    bass: 'Raise {n} 2 dB, or boost 2 dB at 80–100 Hz.',
    cajon: 'Boost 2 dB at 70–90 Hz on {n} for more thump.',
    acoustic: 'Lower the high-pass on {n} to about 80 Hz.',
    _: 'Phone mics are weak below about 100 Hz, so check by ear before boosting.',
  },
  muddy: {
    acoustic: 'High-pass {n} at 100–120 Hz and cut 2–3 dB at 200–250 Hz.',
    keys: 'Cut {n} 2–3 dB at 250–300 Hz, or high-pass at 120–150 Hz.',
    vocal: 'Make sure {n} are high-passed (about 100 Hz for male, 120–150 Hz for female voices).',
    electric: 'Cut 2 dB at 250–300 Hz on {n}.',
    cajon: 'Cut 2 dB around 250 Hz on {n} but keep the 60–100 Hz thump.',
    bass: 'Cut 2 dB at 200–250 Hz on {n}, keeping the fundamental below 120 Hz.',
  },
  coldlow: {
    acoustic: 'Ease back the low-mid cut or high-pass on {n}.',
    vocal: 'Ease back heavy high-pass on {n}: try 80–100 Hz.',
    _: 'Undo any wide cuts around 200–400 Hz on the master.',
  },
  boxy: {
    acoustic: 'Cut 2–3 dB at 600–800 Hz (wide) on {n}.',
    cajon: 'Cut 3 dB around 400–600 Hz on {n}: that is the boxy wood sound.',
    vocal: 'A small 2 dB cut around 800 Hz – 1 kHz on {n} helps if they sound nasal.',
    keys: 'Cut 2 dB at 500–800 Hz on {n}.',
    electric: 'Cut 2 dB around 800 Hz on {n}.',
  },
  hollow: {
    acoustic: 'Undo big mid cuts on {n}.',
    keys: 'Undo big mid cuts on {n}.',
    _: 'The mix sounds scooped: remove master EQ cuts between 500 Hz and 1 kHz.',
  },
  harsh: {
    electric: 'Cut 2–3 dB at 2.5–3.5 kHz on {n}, or lower its level.',
    cajon: 'Cut 2 dB at 3–4 kHz on {n} to soften the slap.',
    acoustic: 'Piezo pickups get harsh: cut 2 dB at 2–3 kHz on {n}.',
    vocal: 'If {n} are piercing, cut 2 dB at 3 kHz or add a little compression.',
    _: 'If no single channel stands out, cut the master 2 dB around 3 kHz with a wide Q.',
  },
  buried: {
    vocal: 'Raise {n} 2–3 dB, or boost 2 dB at 3 kHz (wide).',
    acoustic: 'Cut 1–2 dB at 2–4 kHz on {n} to make room for the vocals.',
    keys: 'Cut 1–2 dB at 2–4 kHz on {n}.',
    electric: 'Cut 1–2 dB at 2–4 kHz on {n}.',
  },
  sibilant: {
    vocal: 'De-ess {n}, or cut 2–3 dB at 6–8 kHz.',
    cajon: 'The snare wires on {n} can fizz: cut 2 dB at 7 kHz.',
    acoustic: 'Bring down the high shelf on {n}.',
  },
  dull: {
    acoustic: 'Add a +2 dB high shelf at 10 kHz on {n}.',
    vocal: 'Add air to {n}: +2 dB shelf at 10–12 kHz.',
    _: 'High frequencies are directional: check you are not standing off-axis from the main speakers.',
  },
  hissy: {
    _: 'Too much top end: pull the master high shelf down 2 dB, and check for hiss from DI boxes or pickups.',
  },
};

function fixesFor(problem, members, order) {
  const t = FIX[problem];
  const out = [];
  for (const type of order) {
    if (!t[type]) continue;
    const names = members.filter((m) => m.type === type).map((m) => m.name);
    if (!names.length) continue;
    const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0];
    out.push({ who: names.join(', '), text: t[type].replace('{n}', list) });
  }
  if (t._) out.push({ who: 'General', text: t._ });
  return out;
}

const sev = (d, a, b, c) => (Math.abs(d) >= c ? 3 : Math.abs(d) >= b ? 2 : Math.abs(d) >= a ? 1 : 0);

export function targetCurve(settings) {
  if (settings.target === 'ref' && settings.reference?.db?.length === THIRD_OCT.length) return settings.reference.db;
  const pts = (TARGETS[settings.target] || TARGETS.acoustic).pts;
  return THIRD_OCT.map((f) => interpCurve(pts, f));
}

// Per-band deviation from the target, with overall level removed.
export function deviation(measured, target) {
  const dev = measured.map((m, j) => m - target[j]);
  const idx = THIRD_OCT.map((f, j) => (f >= 160 && f <= 8000 ? j : -1)).filter((j) => j >= 0);
  const mean = idx.reduce((s, j) => s + dev[j], 0) / idx.length;
  return dev.map((d) => d - mean);
}

export function regionValues(dev) {
  return REGIONS.map((r) => {
    const js = THIRD_OCT.map((f, j) => (f >= r.lo && f <= r.hi ? j : -1)).filter((j) => j >= 0);
    return { ...r, dev: js.reduce((s, j) => s + dev[j], 0) / js.length };
  });
}

// Strongest band inside a region (for "around 250 Hz").
function peakBand(dev, r, sign) {
  let best = null;
  THIRD_OCT.forEach((f, j) => {
    if (f < r.lo || f > r.hi) return;
    if (!best || dev[j] * sign > best.d * sign) best = { f, d: dev[j] };
  });
  return best;
}

export function advise({ bands, settings, members, leq, crest, feedback }) {
  const active = members.filter((m) => m.active);
  const out = [];

  if (feedback?.length) {
    for (const fb of feedback.slice(0, 2)) {
      out.push({
        id: 'fb' + Math.round(fb.f), sev: 3, title: `Feedback ringing at ${Math.round(fb.f)} Hz (${fb.note.name})`,
        what: `A pure tone is holding at one exact pitch${fb.rising ? ' and growing' : ''}. That is how feedback behaves.`,
        fixes: [
          { who: 'Now', text: `Cut ${fb.cut.depth} dB at ${Math.round(fb.f)} Hz with a narrow Q (${fb.cut.q}) on the channel or monitor send that rings: usually a vocal mic.` },
          { who: 'Also', text: 'Point monitors at the back of the mics (the null), and move singers away from the mains.' },
        ],
      });
    }
  }

  if (leq != null && settings.limit) {
    const over = leq - settings.limit;
    if (over > 0) {
      out.push({
        id: 'loud', sev: over > 3 ? 3 : 2, title: 'Too loud for the venue limit',
        what: `Average over ${settings.limitWin} min is ${leq.toFixed(1)} dB(A), limit is ${settings.limit} dB(A).`,
        fixes: [{ who: 'Master', text: `Bring the main fader down about ${Math.ceil(over + 1)} dB. Keep stage volume down too: loud amps and monitors add to the room.` }],
      });
    } else if (over > -2) {
      out.push({
        id: 'nearloud', sev: 1, title: 'Close to the venue limit',
        what: `Average over ${settings.limitWin} min is ${leq.toFixed(1)} dB(A), limit is ${settings.limit} dB(A).`,
        fixes: [{ who: 'Master', text: 'Leave headroom for the loudest songs: avoid pushing the master further.' }],
      });
    }
  }

  let regions = null, dev = null;
  if (bands) {
    dev = deviation(bands, targetCurve(settings));
    regions = regionValues(dev);
    const R = Object.fromEntries(regions.map((r) => [r.id, r]));
    const add = (id, region, d, s, title, what, problem, order) => {
      if (!s) return;
      const pk = peakBand(dev, region, Math.sign(d));
      out.push({
        id, sev: s, title,
        what: `${what} ${d > 0 ? '+' : ''}${d.toFixed(1)} dB vs target in the ${region.name.toLowerCase()} (${region.range})${pk ? `, strongest around ${pk.f >= 1000 ? pk.f / 1000 + ' kHz' : pk.f + ' Hz'}` : ''}.`,
        fixes: fixesFor(problem, active, order),
      });
    };
    const d = (id) => R[id].dev;

    if (d('low') > 0) add('boomy', R.low, d('low'), sev(d('low'), 4, 6, 9), 'Boomy low end', 'Too much bass:', 'boomy', ['bass', 'cajon', 'acoustic', 'keys', 'electric']);
    else add('thin', R.low, d('low'), sev(d('low'), 7, 9, 12), 'Thin low end', 'Not enough bass:', 'thin', ['bass', 'cajon', 'acoustic']);

    if (d('lowmid') > 0) add('muddy', R.lowmid, d('lowmid'), sev(d('lowmid'), 3, 5, 8), 'Muddy', 'Low-mid build-up:', 'muddy', ['acoustic', 'keys', 'vocal', 'electric', 'cajon', 'bass']);
    else add('coldlow', R.lowmid, d('lowmid'), sev(d('lowmid'), 4, 6, 9), 'Thin, lacks warmth', 'Low mids are low:', 'coldlow', ['acoustic', 'vocal']);

    if (d('mid') > 0) add('boxy', R.mid, d('mid'), sev(d('mid'), 3, 5, 8), 'Boxy or honky', 'Mid build-up:', 'boxy', ['cajon', 'acoustic', 'vocal', 'keys', 'electric']);
    else add('hollow', R.mid, d('mid'), sev(d('mid'), 4, 6, 9), 'Hollow or scooped', 'Mids are low:', 'hollow', ['acoustic', 'keys']);

    if (d('pres') > 0) add('harsh', R.pres, d('pres'), sev(d('pres'), 3, 5, 8), 'Harsh or piercing', 'Too much presence:', 'harsh', ['electric', 'cajon', 'acoustic', 'vocal']);
    else add('buried', R.pres, d('pres'), sev(d('pres'), 3, 5, 8), 'Vocals may be buried', 'Presence is low:', 'buried', ['vocal', 'acoustic', 'keys', 'electric']);

    if (d('upper') > 0) add('sibilant', R.upper, d('upper'), sev(d('upper'), 4, 6, 9), 'Sibilant or fizzy', 'Upper range is strong:', 'sibilant', ['vocal', 'cajon', 'acoustic']);

    if (d('air') < 0) add('dull', R.air, d('air'), sev(d('air'), 5, 7, 10), 'Dull, lacks sparkle', 'Top end is low:', 'dull', ['acoustic', 'vocal']);
    else add('hissy', R.air, d('air'), sev(d('air'), 6, 8, 11), 'Hissy or brittle', 'Top end is strong:', 'hissy', []);
  }

  if (crest != null) {
    if (crest > 24) {
      const perc = active.filter((m) => m.type === 'cajon').map((m) => m.name);
      out.push({
        id: 'peaky', sev: 1, title: 'Very peaky',
        what: `Peaks sit ${crest.toFixed(0)} dB above the average level.`,
        fixes: [{ who: perc.join(', ') || 'Percussion', text: 'Hits jump out of the mix: lower the fader a little or add light compression (ratio 3:1, fast attack).' }],
      });
    } else if (crest < 9) {
      out.push({
        id: 'squashed', sev: 1, title: 'Squashed, little dynamics',
        what: `Peaks sit only ${crest.toFixed(0)} dB above the average level.`,
        fixes: [{ who: 'Compressors', text: 'Back off bus or master compression and let the band play the dynamics.' }],
      });
    }
  }

  out.sort((a, b) => b.sev - a.sev);
  return { items: out, regions, dev };
}

// Which frequency ranges each instrument occupies (for the spectrum overlay).
export const ZONES = {
  bass: [[40, 250, 'Body'], [700, 1500, 'Growl']],
  cajon: [[50, 120, 'Thump'], [400, 600, 'Box'], [2000, 5000, 'Slap']],
  acoustic: [[80, 250, 'Body'], [2000, 5000, 'Pick'], [6000, 12000, 'Sparkle']],
  keys: [[60, 400, 'Low'], [400, 5000, 'Range']],
  electric: [[100, 400, 'Body'], [2000, 4000, 'Bite']],
  vocal: [[100, 1000, 'Body'], [2000, 5000, 'Presence'], [5000, 9000, 'Sibilance']],
};
