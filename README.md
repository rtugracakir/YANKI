# Yankı — offline SOS over sound

> **When the network falls with the buildings, sound still gets through.**

<p align="center"><a href="https://rtugracakir.github.io/YANKI/submission/demo.mp4"><img src="submission/demo.gif" alt="Yankı demo: the rescuer phone decodes a trapped person's card with a crush-risk warning" width="800"></a></p>

**▶ Live demo:** [rtugracakir.github.io/YANKI](https://rtugracakir.github.io/YANKI/)  
**▶ Demo video (1:48):** [watch](https://rtugracakir.github.io/YANKI/submission/demo.mp4) · [download](submission/demo.mp4)

Yankı (Turkish for *echo*) turns any phone into a **smart whistle**. A person trapped under rubble taps one button and their phone broadcasts a short burst of tones. The tones carry **who they are, how many people are with them, injuries, crush risk, blood type, medical conditions, phone battery and hours trapped**. A rescuer's phone **decodes it with no cellular network, Wi-Fi or internet**, shows how strong the signal is so the rescuer can walk toward it, and can **answer back** ("We hear you — knock 3 times").

It is a web app (a PWA). Nobody has to install anything from an app store, and after one visit it works completely offline.

---

## Why

- On 6 February 2023 two earthquakes (Mw 7.8 and 7.5) struck southern Türkiye and Syria. The confirmed death toll in Türkiye was **53,537**, and thousands of people stayed trapped under rubble for days.
- All three Turkish mobile operators were knocked out in the affected region. In April 2025 a much smaller M6.2 quake near İstanbul still **took mobile networks down for several minutes**.
- Rescue teams already find trapped people by sound. They call for silence and listen for knocking, voices and whistles. But a knock carries no information: rescuers don't know *who* is there, how many, or whether someone has a **crush injury**, which needs medical care *before* extraction (crush syndrome).

Most phones survive a collapse, and they all have a loud speaker and a good microphone. Yankı uses only those two parts.

## What it does

| Mode | What happens |
|---|---|
| **My card** | Fill in name, blood type and conditions *today*. They stay on the phone and are broadcast only while SOS is active. |
| **SOS (trapped person)** | One big button. Every 10–40 s (slower when the battery is low, with random jitter so several beacons rarely collide) the phone plays a ≈4 s beacon. Between broadcasts it listens for rescuer replies and shows them full-screen, with vibration. Live controls: people here, injured, *someone is pinned*. Screen wake lock, optional screen flash, battery-aware timing. |
| **Rescuer** | Live spectrogram and a signal-strength meter with a *stronger ↑ / weaker ↓* trend for walking toward the beacon. Decoded survivors are listed with crush-risk cases first. You can reply to one survivor or broadcast to everyone, mark people rescued, and export a CSV for the coordination centre. |
| **Lab** | Runs the real decoder against a simulated collapsed room (echoes, speaker/mic sample-rate mismatch, noise) on one device. It shows a spectrogram, runs a 20-trial benchmark, and can play a beacon out loud to test with a second phone. |

English and Turkish interface. Works offline (service worker).

## How it works

```
 ┌─ sync A ─┐┌─ sync B ─┐┌──────────────── 36 data symbols ─────────────────┐
 │ 1500 Hz  ││ 3600 Hz  ││ 16-tone MFSK, 4 bits/symbol, 100 ms each          │
 │ 160 ms   ││ 160 ms   ││ 16 bytes payload + CRC-16/CCITT  ≈ 3.6 s           │
 └──────────┘└──────────┘└───────────────────────────────────────────────────┘
```

**Payload (16 bytes):** type/version · 16-bit beacon ID · people (4 bit) · injured (4 bit) · blood type (4 bit) · battery (4 bit) · 8 condition flags (crush, diabetes, heart, respiratory, pregnant, child, elderly, disability) · name (12 chars × 6 bit, Turkish letters supported) · hours trapped.
Rescuer replies use the same frame with type `ACK`, a target ID (0 = everyone) and a message code.

Design choices that make it robust:

1. **1.5–3.6 kHz band.** Phone speakers are efficient here, and it sits above most low-frequency rumble from generators and excavators.
2. **Alternating tone sets.** Even symbols use tones at 1800 + 100k Hz and odd symbols use 1850 + 100k Hz. In a reverberant concrete space, the echo of the previous symbol therefore never lands on a frequency the current symbol can use.
3. **Guard window.** Only the middle 60 ms of each 100 ms symbol is analysed (Hann-windowed Goertzel filters), so the first 20 ms absorbs echoes.
4. **Two-stage synchronisation.** Pilot-tone run detection gives a coarse timing estimate, then a ±25 ms search picks the timing that best fits the data.
5. **CRC-16** rejects corrupted frames. In tests, 120 s of noise produced 0 false messages.
6. **Soft combining across repeats.** When a weak frame fails its CRC, the decoder keeps its per-tone energy matrix and adds it to later repeats. A beacon that is too faint to read once becomes readable after a few repetitions.
7. **Decoding off the main thread.** The decoder runs in a Web Worker and microphone capture in an AudioWorklet, so the UI stays smooth on cheap phones. The decoder uses about 1–2 % of one CPU core in real time.
8. **Self-mute.** A phone never decodes its own transmission or its echo.

### Measured performance (automated tests)

`npm test` encodes frames, passes them through a simulated channel and decodes them. The channel includes a 44.1 kHz → 48 kHz speaker/microphone mismatch, early reflections, a diffuse reverb tail (RT60 ≈ 0.5 s) and white noise:

| SNR (wideband) | single frame | within 4 repeats (soft combining) |
|---:|---:|---:|
| +10 dB | 100 % | 100 % |
| 0 dB | 100 % | 100 % |
| −5 dB | 100 % | 100 % |
| −8 dB | 75 % | **100 %** |
| −10 dB | 15 % | **45–50 %** |
| −12 dB | 0 % | 0 % |

A beacon is decoded reliably when it is up to about 8 dB *below* the background noise.

An end-to-end browser test was also run. Headless Chrome was given a fake microphone playing a recorded noisy, reverberant beacon. Rescuer mode decoded the survivor card, and SOS mode received and displayed a rescuer reply.

## Run it

No build step and no dependencies. It is plain HTML, CSS and JavaScript.

```bash
# any static server works (microphone access needs http://localhost or https://)
python3 -m http.server 8000
# open http://localhost:8000

npm test   # modem unit + channel tests (Node 18+)
```

**Deploy:** push to GitHub, then go to *Settings → Pages → Deploy from branch → main / root*.

**Try it with two devices:** open **Rescuer → Start listening** on one device. On the other, open **SOS → Start SOS**, or **Lab → Play beacon out loud**.

## Project structure

```
index.html              UI (single page)
css/style.css           dark, high-contrast, large touch targets
js/modem.js             the modem: payload, CRC, synthesis, streaming decoder (browser + Node)
js/decoder-worker.js    runs the decoder in a Web Worker
js/capture-worklet.js   microphone capture on the audio thread
js/sim.js               acoustic channel simulator (used by the Lab and the tests)
js/app.js               app logic: card, SOS loop, rescuer mode, lab
js/i18n.js              English / Turkish strings
sw.js, manifest.webmanifest   offline + installable
tests/                  Node tests and the channel model
```

## Feature status

**Working now**
- Emergency card (name, blood type, conditions), stored only on the device
- SOS beacon: one-button broadcast, live people/injured/pinned controls, battery-aware timing, screen wake lock, optional screen flash
- Rescuer mode: live spectrogram, signal meter with stronger/weaker trend, decoded survivor cards (crush risk first), coded replies to one survivor or everyone, "rescued" marking, CSV export
- Two-way messaging: the SOS phone listens between broadcasts and shows rescuer replies
- Signal lab: one-device simulation with adjustable noise/echo, 20-trial benchmark, play beacon out loud
- Offline use (service worker), installable PWA, English/Turkish interface
- Automated tests (`npm test`) and an end-to-end browser test with recorded audio

**Incomplete / limitations**
- Not yet tested under real rubble or with rescue teams; so far tested in simulation and with recorded audio in a real browser
- Browsers can pause web apps when the phone is locked, so SOS mode keeps the screen on; true background/lock-screen operation needs a native app
- On iPhone, silent mode mutes the beacon, and using the microphone at the same time can lower the volume, so "listen for replies" is off by default on iOS
- Two beacons transmitting at exactly the same moment collide; random timing jitter makes later repeats get through

**Planned**
- Forward error correction (Reed–Solomon), a lower-frequency mode for thick concrete, native Android/iOS apps, sharing survivor lists between rescuer phones, field trials with rescue teams

## Limitations and honest notes

- **This is a prototype, not a certified rescue device.** It has been tested in simulation and with recorded audio, not under real rubble. Field tests with search-and-rescue teams (AFAD, AKUT) are the next step.
- How far the sound carries through debris depends heavily on the material. Like a whistle, Yankı is a *complement* to rescue dogs, listening devices and cameras, not a replacement.
- iPhone: Web Audio is silenced by the ring/silent switch. Using the microphone and speaker together can also lower the volume, so "listen for replies" is off by default on iOS.
- Browsers may slow down timers when the screen is off. SOS mode keeps the screen on with the Wake Lock API, and a black screen uses little power on OLED phones.
- Two beacons transmitting at the same moment collide. Random interval jitter makes this rare, and both get through on later repeats.

## Roadmap

Forward-error correction (Reed–Solomon over GF(16)); native Android/iOS wrappers for background operation and lock-screen access; a sub-1 kHz mode for thick concrete; direction finding with two phones; sharing decoded survivor lists between rescuer phones; field trials with rescue teams.

## Credits

Built for the TechArenaX Vibe Coding Challenge (Season 01), Theme 02: Connect Communities by `<your name / team>`. It uses no third-party libraries, only browser standards (Web Audio API, AudioWorklet, Web Workers, Service Worker, Wake Lock, Battery Status). AI tools used: Claude (Anthropic) for code generation and documentation. MIT licensed.
