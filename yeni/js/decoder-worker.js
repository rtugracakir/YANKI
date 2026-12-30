/* Runs the Yankı decoder off the main thread so the UI and audio stay smooth. */
importScripts('modem.js');

let dec = null;
let lastLevel = 0;

self.onmessage = (e) => {
  const m = e.data;
  if (m.cmd === 'init') {
    dec = new self.YankiModem.Decoder(m.sampleRate);
    return;
  }
  if (m.cmd === 'samples' && dec) {
    const events = dec.push(m.data, m.own);
    for (const msg of events) self.postMessage({ type: 'msg', msg });
    const now = Date.now();
    if (now - lastLevel > 80) {
      lastLevel = now;
      self.postMessage({ type: 'level', level: dec.level, stats: dec.stats });
    }
  }
};
