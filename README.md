# SoundPro – live sound assistant (Version 1)

A web app (PWA) for Android and iPhone that you install to the home screen:

- **Meter** – SPL in dB(A)/dB(C)/dB(Z), Fast/Slow, Leq 1 min and Leq over the venue limit window, max, peak, history graph, limit alarm (with vibration on Android).
- **Spectrum** – third-octave analyser with peak hold and instrument zones (bass, cajón, guitars, keys, vocals).
- **Feedback** – finds ringing tones (pure tones held at one pitch), suggests a narrow EQ cut and keeps a ring-out log.
- **Advice** – compares the last 10/20/45 s of sound with a target (built-in or a reference saved for the venue) and gives fixes per channel of your line-up.
- **Band** – line-up (names, instrument, X32 channel), sound-check checklist, venue notes.
- **Setup** – calibration against a reference meter, venue limit, keep screen on, bright mode.

Everything runs on the phone; no audio leaves it. Settings are stored in the phone's browser.

## Files
- `index.html`, `styles.css` – the app screens
- `js/engine.js` – audio input and metering · `js/feedback.js` – feedback finder · `js/advisor.js` – mix advice rules · `js/demo.js` – synthetic demo band · `js/dsp.js` – helpers · `js/app.js` – UI
- `sw.js`, `manifest.webmanifest`, `icons/` – install and offline support
- `tools/serve.py` – local test server (`python tools/serve.py 8765`, then open http://localhost:8765)
- `tools/make_icons.py` – regenerates the PNG icons

## Putting it on your phones
Microphone access needs **https**. Host the folder on any static https host (GitHub Pages, Netlify, Cloudflare Pages), open the address on the phone, then:
- Samsung / Android (Chrome): menu ⋮ → *Install app* / *Add to home screen*
- iPhone (Safari): Share → *Add to Home Screen*

When you change files, bump `CACHE` in `sw.js` so phones pick up the new version.
