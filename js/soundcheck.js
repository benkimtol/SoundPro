// Sound-check mode: each player plays alone for a few seconds; the app keeps
// that instrument's spectrum and level at the mix position ("profile").
// Profiles give per-instrument EQ advice, level matching between players of
// the same kind (two acoustic guitars, several singers), and tell the full-mix
// advisor who is most likely causing a problem at a given frequency.
import { THIRD_OCT, interpCurve } from './dsp.js';

// Rough long-term spectrum shape of each instrument (relative dB),
// the range used to normalise it, and what to look for.
export const INSTR = {
  vocal: {
    core: [200, 4000],
    curve: [[63, -20], [100, -10], [200, -2], [400, 0], [800, -1], [1600, -3], [3150, -4], [6300, -10], [12500, -16]],
    rules: [
      { lo: 50, hi: 125, over: { t: 5, title: 'Rumble or proximity boom', hear: 'A boomy, chesty voice, plus thumps from handling the mic or the stage.', fix: 'High-pass {n} at about 100 Hz for a male voice or 150 Hz for a female voice. If the singer eats the mic, ask them to back off a little.' } },
      { lo: 200, hi: 400, over: { t: 4, title: 'Muddy voice', hear: 'Thick, woolly words that are hard to understand.', fix: 'Cut 2–3 dB at 250–300 Hz on {n}.' } },
      { lo: 800, hi: 1250, over: { t: 4, title: 'Nasal or honky', hear: 'Like singing through the nose or a telephone.', fix: 'Cut 2–3 dB around 1 kHz with a medium Q on {n}.' } },
      { lo: 2500, hi: 4000, over: { t: 4, title: 'Harsh or piercing', hear: 'Hurts the ears on loud notes.', fix: 'Cut 2 dB at 3 kHz on {n}, or add gentle compression (3:1) so loud notes don’t poke out.' },
        under: { t: -4, title: 'Lacks presence', hear: 'The voice sounds distant and words get lost.', fix: 'Boost 2–3 dB at 3 kHz (wide Q) on {n}.' } },
      { lo: 5000, hi: 8000, over: { t: 5, title: 'Sibilant', hear: 'Sharp, hissing “s” and “t” sounds.', fix: 'Add a de-esser on {n}, or cut 2–3 dB at 6–8 kHz.' } },
      { lo: 10000, hi: 16000, under: { t: -6, title: 'Dull, no air', hear: 'The voice sounds like it is behind a curtain.', fix: 'Add a +2 dB high shelf at 10–12 kHz on {n}.' } },
    ],
  },
  acoustic: {
    core: [160, 5000],
    curve: [[63, -12], [100, -3], [200, 0], [400, -1], [800, -3], [1600, -5], [3150, -7], [6300, -10], [12500, -15]],
    rules: [
      { lo: 50, hi: 100, over: { t: 4, title: 'Low rumble', hear: 'Boom and stage thumps under the guitar.', fix: 'High-pass {n} at 80–100 Hz.' } },
      { lo: 125, hi: 250, over: { t: 4, title: 'Body boom', hear: 'A boomy, hollow guitar that clouds the bass.', fix: 'High-pass {n} at 100–120 Hz and cut 2–3 dB around 200 Hz.' } },
      { lo: 1000, hi: 1600, over: { t: 4, title: 'Piezo quack', hear: 'A plastic, nasal pickup sound.', fix: 'Cut 3 dB at 1.2–1.6 kHz with a medium Q on {n}.' } },
      { lo: 2500, hi: 4000, over: { t: 4, title: 'Harsh pick attack', hear: 'Spiky, brittle strumming.', fix: 'Cut 2 dB at 2.5–3 kHz on {n}.' } },
      { lo: 8000, hi: 12500, under: { t: -5, title: 'No sparkle', hear: 'The strings sound dull and dead.', fix: 'Add a +2–3 dB high shelf at 10 kHz on {n}.' } },
    ],
  },
  electric: {
    core: [160, 4000],
    curve: [[63, -15], [100, -6], [200, -1], [400, 0], [800, 0], [1600, -2], [3150, -5], [6300, -14], [12500, -25]],
    rules: [
      { lo: 50, hi: 100, over: { t: 4, title: 'Low rumble', hear: 'Muddy low end that fights the bass.', fix: 'High-pass {n} at 80–100 Hz.' } },
      { lo: 200, hi: 400, over: { t: 4, title: 'Muddy', hear: 'Thick and woolly.', fix: 'Cut 2 dB at 250–300 Hz on {n}.' } },
      { lo: 2500, hi: 4000, over: { t: 4, title: 'Harsh bite', hear: 'Ice-pick top end.', fix: 'Cut 2–3 dB at 3 kHz on {n}, or ask the player to turn the amp’s treble or presence down.' } },
      { lo: 5000, hi: 8000, over: { t: 5, title: 'Fizzy', hear: 'Buzzy distortion fizz.', fix: 'Low-pass {n} at about 8 kHz.' } },
    ],
  },
  bass: {
    core: [50, 400],
    curve: [[31.5, -6], [50, 0], [100, 0], [200, -3], [400, -8], [800, -14], [1600, -18], [3150, -22], [6300, -30], [12500, -40]],
    rules: [
      { lo: 25, hi: 40, over: { t: 5, title: 'Sub rumble', hear: 'Wasted energy you feel more than hear.', fix: 'High-pass {n} at 30–40 Hz.' } },
      { lo: 50, hi: 100, under: { t: -6, title: 'Weak fundamental', hear: 'Thin bass with no weight. Phone mics are weak here, so check by ear.', fix: 'Boost 2 dB at 80 Hz on {n}, or ask for a fuller tone at the amp or DI.' } },
      { lo: 200, hi: 400, over: { t: 4, title: 'Muddy', hear: 'Notes blur together.', fix: 'Cut 2–3 dB at 250 Hz on {n}.' } },
      { lo: 700, hi: 1250, under: { t: -6, title: 'Notes don’t cut through', hear: 'You feel the bass but can’t follow the notes on small speakers.', fix: 'Boost 2 dB at 800 Hz–1 kHz on {n} for definition.' } },
      { lo: 2000, hi: 5000, over: { t: 5, title: 'Clanky', hear: 'Clicky string and fret noise.', fix: 'Cut 2–3 dB at 2–3 kHz on {n}, or low-pass at 5 kHz.' } },
    ],
  },
  keys: {
    core: [100, 4000],
    curve: [[50, -10], [100, -3], [200, 0], [400, 0], [800, -2], [1600, -5], [3150, -9], [6300, -14], [12500, -20]],
    rules: [
      { lo: 50, hi: 125, over: { t: 4, title: 'Heavy left hand', hear: 'Low notes fight the bass guitar.', fix: 'High-pass {n} at 100–150 Hz, or ask the player to keep the left hand light when the bass plays.' } },
      { lo: 200, hi: 400, over: { t: 4, title: 'Muddy', hear: 'Thick pads that clog the mix.', fix: 'Cut 2–3 dB at 250–300 Hz on {n}.' } },
      { lo: 2500, hi: 5000, over: { t: 4, title: 'Harsh', hear: 'Bright, cutting patches.', fix: 'Cut 2 dB at 3 kHz on {n}, or use a softer patch.' } },
    ],
  },
  cajon: {
    core: [50, 5000],
    curve: [[40, -6], [63, 0], [100, 0], [200, -6], [400, -8], [800, -10], [1600, -10], [3150, -9], [6300, -12], [12500, -18]],
    rules: [
      { lo: 63, hi: 100, under: { t: -6, title: 'No thump', hear: 'The bass hit has no punch. Phone mics are weak here, so check by ear.', fix: 'Boost 2–3 dB at 70–90 Hz on {n}’s low mic, or move the mic nearer the port.' } },
      { lo: 315, hi: 630, over: { t: 4, title: 'Boxy', hear: 'A cardboard-box tone.', fix: 'Cut 3 dB around 400–600 Hz on {n}.' } },
      { lo: 2000, hi: 5000, over: { t: 5, title: 'Harsh slap', hear: 'Spitty, sharp slaps.', fix: 'Cut 2 dB at 3–4 kHz on {n}.' },
        under: { t: -5, title: 'Dull slap', hear: 'The slaps don’t snap.', fix: 'Boost 2 dB at 3–4 kHz on {n}’s top mic.' } },
    ],
  },
};

function bandsIn(lo, hi) {
  return THIRD_OCT.map((f, j) => (f >= lo && f <= hi ? j : -1)).filter((j) => j >= 0);
}

// Deviation of one instrument's spectrum from its usual shape.
export function instrumentDeviation(type, db) {
  const ins = INSTR[type];
  const dev = THIRD_OCT.map((f, j) => db[j] - interpCurve(ins.curve, f));
  const core = bandsIn(ins.core[0], ins.core[1]);
  const mean = core.reduce((s, j) => s + dev[j], 0) / core.length;
  return dev.map((d) => d - mean);
}

// EQ advice for one player from their sound-check profile.
export function instrumentAdvice(member, profile) {
  const ins = INSTR[member.type];
  if (!ins || !profile) return [];
  const dev = instrumentDeviation(member.type, profile.db);
  const out = [];
  for (const r of ins.rules) {
    const js = bandsIn(r.lo, r.hi);
    const d = js.reduce((s, j) => s + dev[j], 0) / js.length;
    for (const side of ['over', 'under']) {
      const rule = r[side];
      if (!rule) continue;
      const hit = side === 'over' ? d >= rule.t : d <= rule.t;
      if (!hit) continue;
      const extra = Math.abs(d) - Math.abs(rule.t);
      out.push({
        sev: extra > 4 ? 3 : extra > 2 ? 2 : 1,
        title: rule.title,
        hear: rule.hear,
        what: `${d > 0 ? '+' : ''}${d.toFixed(1)} dB at ${fmtRange(r.lo, r.hi)} compared with a typical ${member.type === 'cajon' ? 'cajón' : member.type}.`,
        fix: rule.fix.replaceAll('{n}', member.name),
      });
    }
  }
  return out.sort((a, b) => b.sev - a.sev);
}

const fmtF = (f) => (f >= 1000 ? (f / 1000).toString().replace(/\.0$/, '') + ' kHz' : f + ' Hz');
// "200–400 Hz", "800 Hz–1.25 kHz", "2.5–4 kHz"
function fmtRange(lo, hi) {
  const a = fmtF(lo), b = fmtF(hi);
  const same = (lo >= 1000) === (hi >= 1000);
  return (same ? a.replace(/ k?Hz$/, '') : a) + '–' + b;
}

// Players of the same kind that came out at very different levels.
export function levelMatching(members, profiles) {
  const out = [];
  for (const type of ['vocal', 'acoustic', 'electric', 'keys']) {
    const g = members.filter((m) => m.active && m.type === type && profiles[m.id]);
    if (g.length < 2) continue;
    const loud = g.reduce((a, b) => (profiles[a.id].leq >= profiles[b.id].leq ? a : b));
    for (const m of g) {
      if (m === loud) continue;
      const diff = profiles[loud.id].leq - profiles[m.id].leq;
      if (diff < 3) continue;
      out.push({
        sev: diff > 8 ? 3 : diff > 5 ? 2 : 1,
        title: `${m.name} is ${diff.toFixed(0)} dB quieter than ${loud.name}`,
        hear: type === 'vocal' ? 'One singer disappears in the harmonies.' : 'One player sounds far away compared with the other.',
        what: `Measured alone at the mix position: ${loud.name} ${profiles[loud.id].leq.toFixed(1)} dB(A), ${m.name} ${profiles[m.id].leq.toFixed(1)} dB(A).`,
        fix: type === 'vocal'
          ? `Raise ${m.name} about ${Math.round(diff)} dB (or lower ${loud.name}) so they match, then sit the lead voice 2–3 dB above the harmonies. Check they sang as loudly as in the show.`
          : `Raise ${m.name} about ${Math.round(diff)} dB to match ${loud.name}, unless one is meant to be quieter.`,
      });
    }
  }
  return out;
}

// Who contributes most energy at frequency f, from the sound-check profiles.
export function contributors(f, members, profiles) {
  let j = 0;
  THIRD_OCT.forEach((fc, i) => { if (Math.abs(Math.log(fc / f)) < Math.abs(Math.log(THIRD_OCT[j] / f))) j = i; });
  const rows = members.filter((m) => m.active && profiles[m.id]).map((m) => ({ m, e: 10 ** (profiles[m.id].db[j] / 10) }));
  const tot = rows.reduce((s, r) => s + r.e, 0);
  if (!tot) return [];
  return rows.map((r) => ({ name: r.m.name, member: r.m, pct: Math.round((100 * r.e) / tot) }))
    .sort((a, b) => b.pct - a.pct)
    .filter((r) => r.pct >= 10)
    .slice(0, 3);
}
