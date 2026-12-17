// Mix advisor: compares the averaged third-octave spectrum at the mix
// position with a target (built-in or a saved reference) and turns the
// differences into suggestions aimed at the instruments in the band.
import { THIRD_OCT, interpCurve } from './dsp.js';
import { contributors } from './soundcheck.js';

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

// Which frequency ranges each instrument occupies (spectrum overlay and blame).
export const ZONES = {
  bass: [[40, 250, 'Body'], [700, 1500, 'Growl']],
  cajon: [[50, 120, 'Thump'], [400, 600, 'Box'], [2000, 5000, 'Slap']],
  acoustic: [[80, 250, 'Body'], [2000, 5000, 'Pick'], [6000, 12000, 'Sparkle']],
  keys: [[60, 400, 'Low'], [400, 5000, 'Range']],
  electric: [[100, 400, 'Body'], [2000, 4000, 'Bite']],
  vocal: [[100, 1000, 'Body'], [2000, 5000, 'Presence'], [5000, 9000, 'Sibilance']],
};

// Each mix problem: how it sounds, and fixes per instrument type. {n} = names.
const PROBLEMS = {
  boomy: {
    title: 'Boomy low end', hear: 'Bass notes ring on and blur; the room feels “woofy”.',
    fix: {
      bass: 'Lower {n} 2 dB, or cut 2–3 dB around 80–100 Hz.',
      cajon: 'Cut 2 dB at 60–80 Hz on {n}, or high-pass it at 50 Hz.',
      acoustic: 'High-pass {n} at 100–120 Hz: guitar body resonance booms.',
      keys: 'High-pass {n} at 100 Hz so the left hand stays out of the bass.',
      electric: 'High-pass {n} at 80–100 Hz.',
      _: 'If every channel is already high-passed, bring the subs or a master low shelf down 2–3 dB. Rooms and hollow stages add bass.',
    },
  },
  thin: {
    title: 'Thin low end', hear: 'No weight or warmth; the band sounds small.',
    fix: {
      bass: 'Raise {n} 2 dB, or boost 2 dB at 80–100 Hz.',
      cajon: 'Boost 2 dB at 70–90 Hz on {n} for more thump.',
      acoustic: 'Lower the high-pass on {n} to about 80 Hz.',
      _: 'Phone mics are weak below about 100 Hz, so check by ear before boosting.',
    },
  },
  muddy: {
    title: 'Muddy', hear: 'Thick and cloudy; instruments blur together and words get lost.',
    fix: {
      acoustic: 'High-pass {n} at 100–120 Hz and cut 2–3 dB at 200–250 Hz.',
      keys: 'Cut {n} 2–3 dB at 250–300 Hz, or high-pass at 120–150 Hz.',
      vocal: 'Make sure {n} are high-passed (about 100 Hz for male, 120–150 Hz for female voices).',
      electric: 'Cut 2 dB at 250–300 Hz on {n}.',
      cajon: 'Cut 2 dB around 250 Hz on {n} but keep the 60–100 Hz thump.',
      bass: 'Cut 2 dB at 200–250 Hz on {n}, keeping the fundamental below 120 Hz.',
    },
  },
  coldlow: {
    title: 'Thin, lacks warmth', hear: 'Cold and papery; guitars and voices lose their body.',
    fix: {
      acoustic: 'Ease back the low-mid cut or high-pass on {n}.',
      vocal: 'Ease back heavy high-pass on {n}: try 80–100 Hz.',
      _: 'Undo any wide cuts around 200–400 Hz on the master.',
    },
  },
  boxy: {
    title: 'Boxy or honky', hear: 'Like the band is playing inside a cardboard box.',
    fix: {
      cajon: 'Cut 3 dB around 400–600 Hz on {n}: that is the boxy wood sound.',
      acoustic: 'Cut 2–3 dB at 600–800 Hz (wide) on {n}.',
      vocal: 'A small 2 dB cut around 800 Hz – 1 kHz on {n} helps if they sound nasal.',
      keys: 'Cut 2 dB at 500–800 Hz on {n}.',
      electric: 'Cut 2 dB around 800 Hz on {n}.',
    },
  },
  hollow: {
    title: 'Hollow or scooped', hear: 'Big lows and highs but nothing in the middle; vocals feel far away.',
    fix: {
      acoustic: 'Undo big mid cuts on {n}.',
      keys: 'Undo big mid cuts on {n}.',
      _: 'Remove master EQ cuts between 500 Hz and 1 kHz.',
    },
  },
  harsh: {
    title: 'Harsh or piercing', hear: 'Tiring and painful on loud parts; you want to turn it down.',
    fix: {
      electric: 'Cut 2–3 dB at 2.5–3.5 kHz on {n}, or lower its level.',
      cajon: 'Cut 2 dB at 3–4 kHz on {n} to soften the slap.',
      acoustic: 'Piezo pickups get harsh: cut 2 dB at 2–3 kHz on {n}.',
      vocal: 'If {n} are piercing, cut 2 dB at 3 kHz or add a little compression.',
      keys: 'Cut 2 dB at 3 kHz on {n}.',
      _: 'If no single channel stands out, cut the master 2 dB around 3 kHz with a wide Q.',
    },
  },
  buried: {
    title: 'Vocals may be buried', hear: 'You can hear singing but can’t make out the words.',
    fix: {
      vocal: 'Raise {n} 2–3 dB, or boost 2 dB at 3 kHz (wide).',
      acoustic: 'Cut 1–2 dB at 2–4 kHz on {n} to make room for the vocals.',
      keys: 'Cut 1–2 dB at 2–4 kHz on {n}.',
      electric: 'Cut 1–2 dB at 2–4 kHz on {n}.',
    },
  },
  sibilant: {
    title: 'Sibilant or fizzy', hear: 'Sharp “s” sounds and fizzing cymbals or strings.',
    fix: {
      vocal: 'De-ess {n}, or cut 2–3 dB at 6–8 kHz.',
      cajon: 'The snare wires on {n} can fizz: cut 2 dB at 7 kHz.',
      acoustic: 'Bring down the high shelf on {n}.',
      electric: 'Low-pass {n} at about 8 kHz.',
    },
  },
  dull: {
    title: 'Dull, lacks sparkle', hear: 'Like listening through a blanket.',
    fix: {
      acoustic: 'Add a +2 dB high shelf at 10 kHz on {n}.',
      vocal: 'Add air to {n}: +2 dB shelf at 10–12 kHz.',
      _: 'High frequencies are directional: check you are not standing off-axis from the main speakers.',
    },
  },
  hissy: {
    title: 'Hissy or brittle', hear: 'Thin, glassy top end and audible hiss.',
    fix: { _: 'Pull the master high shelf down 2 dB, and check for hiss from DI boxes or pickups.' },
  },
};

const joinNames = (names) => (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0]);

// Order instrument types by how much they live around frequency f.
function typesAround(f, fallback) {
  const score = (t) => (ZONES[t] || []).some(([a, b]) => f >= a && f <= b) ? 1 : 0;
  return [...fallback].sort((a, b) => score(b) - score(a));
}

function buildFixes(problem, members, order, blame) {
  const t = PROBLEMS[problem].fix;
  const out = [];
  if (blame?.length) {
    // Sound-check profiles say exactly who is loudest here: name them first.
    for (const c of blame) {
      const txt = t[c.member.type];
      if (txt) out.push({ who: `${c.name} · ${c.pct}% of the sound here`, text: txt.replaceAll('{n}', c.name) });
    }
  }
  for (const type of order) {
    if (!t[type]) continue;
    const names = members.filter((m) => m.type === type && !blame?.some((c) => c.member === m)).map((m) => m.name);
    if (!names.length) continue;
    out.push({ who: names.join(', '), text: t[type].replaceAll('{n}', joinNames(names)) });
  }
  if (t._) out.push({ who: 'General', text: t._ });
  return out;
}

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

// Strongest band inside a region in the direction of the problem.
function peakBand(dev, r, sign) {
  let best = null;
  THIRD_OCT.forEach((f, j) => {
    if (f < r.lo || f > r.hi) return;
    if (!best || dev[j] * sign > best.d * sign) best = { f, d: dev[j] };
  });
  return best;
}

const fmtF = (f) => (f >= 1000 ? f / 1000 + ' kHz' : f + ' Hz');

/**
 * prev: Set of ids shown last time. A problem already on screen needs 1 dB
 * less to stay, so cards don't flicker on and off around a threshold.
 */
export function advise({ bands, settings, members, profiles = {}, leq, crest, feedback, prev = new Set() }) {
  const active = members.filter((m) => m.active);
  const out = [];
  const sev = (id, d, a, b, c) => {
    const x = Math.abs(d) + (prev.has(id) ? 1 : 0);
    return x >= c ? 3 : x >= b ? 2 : x >= a ? 1 : 0;
  };

  for (const fb of (feedback || []).slice(0, 2)) {
    out.push({
      id: 'fb' + Math.round(fb.f), sev: 3, title: `Feedback ringing at ${Math.round(fb.f)} Hz (${fb.note.name})`,
      hear: 'A steady whistle, ring or howl that doesn’t follow the music.',
      what: `A pure tone is holding at one exact pitch${fb.rising ? ' and growing' : ''}. That is how feedback behaves.`,
      fixes: [
        { who: 'Now', text: `Cut ${fb.cut.depth} dB at ${Math.round(fb.f)} Hz with a narrow Q (${fb.cut.q}) on the channel or monitor send that rings: usually a vocal mic.` },
        { who: 'Also', text: 'Point monitors at the back of the mics (the null), and move singers away from the mains.' },
      ],
    });
  }

  if (leq != null && settings.limit) {
    const over = leq - settings.limit;
    if (over > 0) {
      out.push({
        id: 'loud', sev: over > 3 ? 3 : 2, title: 'Too loud for the venue limit',
        hear: 'Neighbours, staff or the audience may complain; ears tire quickly.',
        what: `Average over ${settings.limitWin} min is ${leq.toFixed(1)} dB(A), limit is ${settings.limit} dB(A).`,
        fixes: [{ who: 'Master', text: `Bring the main fader down about ${Math.ceil(over + 1)} dB. Keep stage volume down too: loud amps and monitors add to the room.` }],
      });
    } else if (over > -2) {
      out.push({
        id: 'nearloud', sev: 1, title: 'Close to the venue limit', hear: '',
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
    const add = (problem, region, d, s, what, fallback) => {
      if (!s) return;
      const pk = peakBand(dev, region, Math.sign(d));
      const f = pk?.f || Math.sqrt(region.lo * region.hi);
      const blame = d > 0 ? contributors(f, active, profiles) : [];
      const p = PROBLEMS[problem];
      out.push({
        id: problem, sev: s, title: p.title, hear: p.hear, region: region.id, dev: d,
        what: `${what} ${d > 0 ? '+' : ''}${d.toFixed(0)} dB vs target in the ${region.name.toLowerCase()} (${region.range})${pk ? `, strongest around ${fmtF(pk.f)}` : ''}.`,
        blame,
        fixes: buildFixes(problem, active, typesAround(f, fallback), blame),
      });
    };
    const d = (id) => R[id].dev;

    if (d('low') > 0) add('boomy', R.low, d('low'), sev('boomy', d('low'), 4, 6, 9), 'Too much bass:', ['bass', 'cajon', 'acoustic', 'keys', 'electric']);
    else add('thin', R.low, d('low'), sev('thin', d('low'), 7, 9, 12), 'Not enough bass:', ['bass', 'cajon', 'acoustic']);

    if (d('lowmid') > 0) add('muddy', R.lowmid, d('lowmid'), sev('muddy', d('lowmid'), 3, 5, 8), 'Low-mid build-up:', ['acoustic', 'keys', 'vocal', 'electric', 'cajon', 'bass']);
    else add('coldlow', R.lowmid, d('lowmid'), sev('coldlow', d('lowmid'), 4, 6, 9), 'Low mids are low:', ['acoustic', 'vocal']);

    if (d('mid') > 0) add('boxy', R.mid, d('mid'), sev('boxy', d('mid'), 3, 5, 8), 'Mid build-up:', ['cajon', 'acoustic', 'vocal', 'keys', 'electric']);
    else add('hollow', R.mid, d('mid'), sev('hollow', d('mid'), 4, 6, 9), 'Mids are low:', ['acoustic', 'keys']);

    if (d('pres') > 0) add('harsh', R.pres, d('pres'), sev('harsh', d('pres'), 3, 5, 8), 'Too much presence:', ['electric', 'cajon', 'acoustic', 'vocal', 'keys']);
    else add('buried', R.pres, d('pres'), sev('buried', d('pres'), 3, 5, 8), 'Presence is low:', ['vocal', 'acoustic', 'keys', 'electric']);

    if (d('upper') > 0) add('sibilant', R.upper, d('upper'), sev('sibilant', d('upper'), 4, 6, 9), 'Upper range is strong:', ['vocal', 'cajon', 'acoustic', 'electric']);

    if (d('air') < 0) add('dull', R.air, d('air'), sev('dull', d('air'), 5, 7, 10), 'Top end is low:', ['acoustic', 'vocal']);
    else add('hissy', R.air, d('air'), sev('hissy', d('air'), 6, 8, 11), 'Top end is strong:', []);

    // A single band sticking out of its neighbours: room mode, ringing body or an EQ boost.
    THIRD_OCT.forEach((f, j) => {
      if (f < 63 || f > 8000 || j < 1 || j >= THIRD_OCT.length - 1) return;
      const bump = dev[j] - (dev[j - 1] + dev[j + 1]) / 2;
      const id = 'res' + f;
      if (bump <= 0 || dev[j] < 3) return;
      const s = sev(id, bump, 6, 8, 11);
      if (!s) return;
      const blame = contributors(f, active, profiles);
      out.push({
        id, sev: Math.min(s, 2), title: `Resonance around ${fmtF(f)}`,
        hear: f < 300 ? 'One bass note booms louder than the others.' : 'One narrow tone keeps poking out, a bit like a ring.',
        what: `The ${fmtF(f)} band is ${bump.toFixed(1)} dB above its neighbours.`,
        blame,
        fixes: [
          ...blame.map((c) => ({ who: `${c.name} · ${c.pct}% of the sound here`, text: `Cut 3 dB at ${fmtF(f)} with a medium Q (4) on ${c.name}.` })),
          { who: blame.length ? 'If that doesn’t fix it' : 'Master', text: `Cut 3–4 dB at ${fmtF(f)} on the master graphic EQ. ${f < 300 ? 'Low resonances are often the room itself.' : 'Check for a channel with a big boost here.'}` },
        ],
      });
    });
  }

  if (crest != null) {
    if (crest > 24) {
      const perc = active.filter((m) => m.type === 'cajon').map((m) => m.name);
      out.push({
        id: 'peaky', sev: 1, title: 'Very peaky', hear: 'Individual hits jump out much louder than everything else.',
        what: `Peaks sit ${crest.toFixed(0)} dB above the average level.`,
        fixes: [{ who: perc.join(', ') || 'Percussion', text: 'Lower the fader a little or add light compression (ratio 3:1, fast attack).' }],
      });
    } else if (crest < 9) {
      out.push({
        id: 'squashed', sev: 1, title: 'Squashed, little dynamics', hear: 'Flat and tiring; quiet and loud parts sound the same.',
        what: `Peaks sit only ${crest.toFixed(0)} dB above the average level.`,
        fixes: [{ who: 'Compressors', text: 'Back off bus or master compression and let the band play the dynamics.' }],
      });
    }
  }

  out.sort((a, b) => b.sev - a.sev);
  return { items: out, regions, dev };
}
