// Synthetic "acoustic band" loop for trying the app without a live band.
// It is deliberately a bit muddy with slightly buried vocals so the mix
// advisor has something to say.

export async function renderDemoBand(sampleRate) {
  const SEC = 8, BPM = 120, beat = 60 / BPM;
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new OAC(1, Math.round(SEC * sampleRate), sampleRate);
  const master = ctx.createGain();
  master.gain.value = 0.5;
  master.connect(ctx.destination);

  const noise = ctx.createBuffer(1, sampleRate, sampleRate);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

  const hz = (m) => 440 * 2 ** ((m - 69) / 12);
  // Am  F  C  G  (one chord per bar of 4 beats)
  const chords = [
    { bass: 33, notes: [45, 52, 57, 60, 64] },
    { bass: 29, notes: [41, 48, 53, 57, 60] },
    { bass: 36, notes: [48, 52, 55, 60, 64] },
    { bass: 31, notes: [43, 47, 50, 55, 59] },
  ];
  const melody = [69, 72, 76, 74, 72, 69, 72, 74, 76, 79, 76, 74, 74, 71, 67, 71];

  function tone(type, f, t, dur, peak, dest, attack = 0.005) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = f;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + dur + 0.05);
    return o;
  }

  // Bus for each instrument
  const bus = (gain, setup) => {
    const g = ctx.createGain();
    g.gain.value = gain;
    let out = g;
    if (setup) out = setup(g);
    out.connect(master);
    return g;
  };

  const bassBus = bus(0.9, (g) => { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 500; g.connect(f); return f; });
  // Guitars with an unflattering low-mid bump (the "mud" in the demo).
  const gtrBus = bus(0.35, (g) => {
    const p = ctx.createBiquadFilter(); p.type = 'peaking'; p.frequency.value = 250; p.Q.value = 0.7; p.gain.value = 12;
    g.connect(p); return p;
  });
  const keysBus = bus(0.12);
  const cajonBus = bus(0.8);
  const voxBus = bus(0.28);

  for (let bar = 0; bar < 4; bar++) {
    const ch = chords[bar];
    const t0 = bar * 4 * beat;
    for (let b = 0; b < 4; b++) {
      const t = t0 + b * beat;
      tone('sawtooth', hz(ch.bass), t, beat * 0.95, 0.5, bassBus, 0.01);
      // Cajón: low thump on 1 and 3, slap on 2 and 4.
      if (b % 2 === 0) {
        const o = ctx.createOscillator();
        o.frequency.setValueAtTime(120, t);
        o.frequency.exponentialRampToValueAtTime(55, t + 0.15);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.9, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
        o.connect(g).connect(cajonBus);
        o.start(t); o.stop(t + 0.35);
      } else {
        const s = ctx.createBufferSource();
        s.buffer = noise;
        const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 3000; f.Q.value = 0.8;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.9, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
        s.connect(f).connect(g).connect(cajonBus);
        s.start(t); s.stop(t + 0.2);
      }
      // Two guitars strumming eighths, the second one an octave-ish voicing.
      for (let e = 0; e < 2; e++) {
        const ts = t + e * beat / 2;
        ch.notes.forEach((n, i) => {
          tone('triangle', hz(n), ts + i * 0.008, 0.45, 0.16, gtrBus);
          tone('sawtooth', hz(n + 12) * 1.003, ts + 0.02 + i * 0.006, 0.3, 0.04, gtrBus);
        });
      }
      // Vocal melody: saw through vowel formants, with vibrato.
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = hz(melody[bar * 4 + b] - 12);
      const lfo = ctx.createOscillator(); lfo.frequency.value = 5.5;
      const lg = ctx.createGain(); lg.gain.value = 3;
      lfo.connect(lg).connect(o.frequency);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.5, t + 0.05);
      g.gain.setValueAtTime(0.5, t + beat * 0.8);
      g.gain.linearRampToValueAtTime(0, t + beat * 0.98);
      o.connect(g);
      for (const [f, q, a] of [[700, 6, 1], [1150, 8, 0.5], [2700, 10, 0.25]]) {
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = q;
        const ga = ctx.createGain(); ga.gain.value = a * 3;
        g.connect(bp).connect(ga).connect(voxBus);
      }
      o.start(t); lfo.start(t); o.stop(t + beat); lfo.stop(t + beat);
    }
    // Keys: soft sustained pad for the whole bar.
    ch.notes.slice(1).forEach((n) => tone('sine', hz(n + 12), t0, 4 * beat, 0.25, keysBus, 0.3));
  }

  return ctx.startRendering();
}
