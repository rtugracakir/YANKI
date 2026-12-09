# Devpost submission — copy and paste each section

---

## Project name
**Yankı — Offline SOS over Sound**

## Tagline / elevator pitch (Devpost limit: 200 characters)
When the network falls with the buildings, sound still gets through. Yankı turns any phone into a smart whistle that tells rescuers who is trapped and what they need, with no network.

## Built with (tags)
`javascript` `html5` `css3` `web-audio-api` `audioworklet` `web-workers` `service-workers` `pwa` `dsp` `node.js` `github-pages`

## Try it out (links)
- Live app: `https://rtugracakir.github.io/YANKI/`
- Source code: `https://github.com/rtugracakir/YANKI`
- Demo video: https://rtugracakir.github.io/YANKI/submission/demo.mp4

---

## Inspiration

On 6 February 2023 two earthquakes struck southern Türkiye. More than 53,000 people died in Türkiye alone, and for days the news was full of families standing on rubble, calling names and waiting for an answer.

Rescuers find people under debris largely **by sound**. They ask for silence and listen for knocks, voices and whistles. But a knock carries no information. A rescuer cannot tell whether one person or a whole family is down there, who is injured, or whether someone's legs are pinned. A pinned person needs a medical team *before* being pulled out, because of the risk of crush syndrome.

During that disaster all three Turkish mobile operators were hit in the affected region. In April 2025 a much smaller earthquake near İstanbul still took mobile networks down for several minutes. Apps that need a network fail exactly when they matter most.

So we asked: **what does a phone still have when everything else is gone?** It has a loud speaker and a good microphone. That was enough.

## What it does

Yankı is a web app that works **completely offline** after one visit. Nobody needs to install anything from an app store.

**1. My card.** You fill it in today, before you ever need it: name, blood type and conditions such as diabetes, heart disease, asthma, pregnancy, or a child or elderly person in the home. It is stored only on your phone and broadcast only while SOS is active.

**2. SOS mode (for the trapped person).** One big button. Every 10–40 seconds the phone plays a ≈4-second burst of tones. People nearby hear it like a whistle, and a rescuer's phone decodes it into a full card: name, beacon ID, how many people are there, how many are injured, **whether someone is pinned**, blood type, conditions, the phone's battery level and how many hours they have been trapped. The person can update the counts and the "someone is pinned" switch at any time. The app keeps the screen awake and broadcasts less often when the battery runs low. Between broadcasts it **listens for rescuers**. When a reply arrives, the phone vibrates and shows, for example, *"We hear you. Help is coming."* or *"Knock 3 times if you can hear this."* For someone who has been alone in the dark for hours, that message matters.

**3. Rescuer mode.** A live spectrogram and a signal-strength meter with a *stronger ↑ / weaker ↓* indicator help the rescuer walk toward the beacon. Each decoded survivor appears as a card, with crush-risk cases shown first and a red warning: *medical team before extraction*. The rescuer can send one of five coded replies to a specific survivor or to everyone, mark people as rescued, and export the list as a CSV for the coordination centre.

**4. Signal lab.** Judges and curious users can test everything on **one device**. The real decoder runs against a simulated collapsed room with echoes, speaker/microphone sample-rate mismatch and adjustable noise. The lab shows the spectrogram, runs 20-trial benchmarks, and can play a beacon out loud for a two-phone test.

The interface is available in English and Turkish.

## How we built it

We wrote our own **data-over-sound modem** from scratch in plain JavaScript, with no libraries.

- **Modulation:** 16-tone MFSK (4 bits per tone, 100 ms per tone) between 1.8 and 3.35 kHz. Phone speakers are loud and efficient in this band, and it sits above most low-frequency generator and excavator noise.
- **Echo resistance:** even and odd symbols alternate between two tone sets offset by 50 Hz. The echo of the previous tone therefore never falls on a frequency the current symbol can use. In addition, only the middle 60 ms of each symbol is analysed, using Hann-windowed Goertzel filters, so the first 20 ms works as a guard interval.
- **Synchronisation:** two pilot tones (1.5 kHz, then 3.6 kHz) give a coarse timing estimate. A ±25 ms search then picks the timing that best fits the data.
- **Integrity:** a CRC-16 checks every 16-byte message. In 120 seconds of pure noise the decoder produced 0 false messages.
- **Soft combining:** when a frame is too weak to pass its checksum, the decoder keeps its per-tone energies and adds them to later repeats. A beacon that is too quiet to read once becomes readable after a few repeats.
- **Compact payload:** 16 bytes carry the full medical card, including a 12-character name packed at 6 bits per character with Turkish letters (Ç, Ğ, Ö, Ş, Ü).
- **Real-time engineering:** microphone capture runs in an AudioWorklet and decoding in a Web Worker, so the UI stays smooth on cheap phones. A phone never decodes its own transmission or its echo.
- **PWA:** a service worker caches the whole app, so after one visit it opens and works with no connection at all. It also uses the Wake Lock and Battery Status APIs.

Testing was a large part of the project. `npm test` runs unit tests and end-to-end channel tests. Frames are synthesised at 44.1 kHz, resampled to 48 kHz, passed through early reflections and a diffuse reverb tail (RT60 ≈ 0.5 s), buried in noise and then decoded. We also ran a browser end-to-end test: headless Chrome was given a fake microphone playing a noisy, reverberant recording, and it decoded the survivor card. SOS mode received and displayed a rescuer's reply in the same way.

| Noise level (wideband SNR) | Decoded from 1 frame | Decoded within 4 repeats |
|---:|---:|---:|
| 0 dB | 100 % | 100 % |
| −5 dB | 100 % | 100 % |
| −8 dB | 75 % | **100 %** |
| −10 dB | 15 % | ~50 % |

A beacon is decoded reliably even when it is about 8 dB quieter than the background noise.

## Challenges we ran into

- **Echoes.** Our first version decoded perfectly in clean audio and failed completely once we added realistic reverberation. The echo of each tone was still ringing when the next tone was measured. Alternating tone sets and a guard window fixed this.
- **Synchronisation under echo.** Reverb smeared the edge between the two pilot tones and broke our detector. We made it tolerant of short gaps and added a fine timing search.
- **Different hardware.** A speaker running at 44.1 kHz and a microphone at 48 kHz shift every timing calculation. We simulate this mismatch in every test.
- **Mobile browsers.** Echo cancellation and noise suppression are designed to remove exactly our signal, so we disable them. iOS mutes Web Audio when the silent switch is on, and lowers playback volume while the microphone is open. We handle this with defaults and on-screen tips.

## Accomplishments that we're proud of

- A complete working modem written from scratch, with tests, that decodes signals below the noise floor.
- A two-way experience: the trapped person learns that someone has heard them.
- The **crush-risk** flag. It is a small field, but it can change how a rescue is carried out.
- A good demo with one device (Lab) and an even better one with two phones.
- No network, no installation, no accounts and no data leaving the phone.

## What we learned

Signal processing in the browser is very capable. The difficult part was not the theory but the details of physical sound: echoes, cheap speakers, clock mismatch, and audio settings that try to "help". We also learned that rescuers need information that is *actionable* for the rescue, such as who is pinned, how many people there are and how long they have been trapped, not only "someone is there".

## What's next for Yankı

1. **Field tests** with search-and-rescue volunteers (AFAD, AKUT) in real collapsed structures and training sites.
2. Forward-error correction (Reed–Solomon over GF(16)) and a lower-frequency mode for thick concrete.
3. Native Android/iOS wrappers for background operation and lock-screen SOS.
4. Sharing decoded survivor lists between rescuer phones, and direction finding with two phones.
5. Distribution through disaster-preparedness campaigns: *"fill in your card today."*

---

### Originality & ownership statement (paste into the description, near the end)
Yankı was created during this hackathon. The modem, decoder, channel simulator, UI and tests were written for this project, and it uses no third-party libraries. Development was assisted by an AI coding assistant (Claude by Anthropic). `<Describe here what YOU did yourself: e.g. idea, testing on real phones, design decisions, video, field test.>` Earthquake statistics come from public sources: the 2023 Türkiye–Syria earthquake records, ETC/ITU situation reports and news coverage of the April 2025 İstanbul earthquake.

> ⚠ This is a prototype and not a certified emergency device. In an emergency, call 112 if you can.
