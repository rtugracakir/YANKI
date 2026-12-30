/*
 * Yankı acoustic modem, version 2
 * -------------------------------
 * Data-over-sound for phones trapped under rubble. No network, no dependencies.
 *
 * What changed from version 1, and why:
 *  - Two tones at once, one in a low band (750-1950 Hz) and one in a high band
 *    (1950-3150 Hz). Concrete and debris swallow treble first, so every message
 *    is spread over both bands and can survive losing much of one of them.
 *  - Error correction: rate 1/3 convolutional code (K = 9) with soft Viterbi
 *    decoding. Version 1 lost the whole message when one symbol was wrong.
 *  - Each band hops over three tone sets, so an echo has 300 ms to die before
 *    its frequencies are used again.
 *  - Sync is a 10-slot tone pattern scored against the noise floor of each tone,
 *    not two pilot tones that a single echo or dead spot can hide.
 *  - Every decoded message is also a measurement: its 134 known tones work like a
 *    stepped-frequency radar and give the arrival time (centimetres) and the echo
 *    pattern of the path the sound took (see _measure and js/mapper.js).
 *  - New RELAY message: a phone can pass on the card of another trapped phone.
 *
 * Slot 100 ms (80 ms analysed) · 10 sync + 57 data slots = 6.7 s on air
 * Payload 16 bytes + CRC-16. Works in browsers (window.YankiModem) and in Node.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YankiModem = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CFG = {
    base: 750, step: 25, nTones: 16, nSets: 3, // per band
    slotDur: 0.1, winLen: 0.08, guard: 0.015, ramp: 0.006, lead: 0.05,
    hopsPerSlot: 8,
    payloadBytes: 16, frameBytes: 18,
    syncSlots: 10, dataSlots: 57,
    syncThreshold: 0.5,
  };
  CFG.nSlots = CFG.syncSlots + CFG.dataSlots;
  CFG.frameDur = CFG.lead * 2 + CFG.nSlots * CFG.slotDur;
  const SETW = CFG.nTones;
  const NF = 2 * CFG.nSets * SETW; // 96 tones
  const FREQS = Array.from({ length: NF }, (_, i) => CFG.base + i * CFG.step);
  const toneIndex = (band, slot, sym) => (band * CFG.nSets + (slot % CFG.nSets)) * SETW + sym;
  const SYNC = [[3, 12, 7, 0, 14, 5, 10, 1, 8, 15], [9, 2, 13, 6, 0, 11, 4, 15, 7, 1]];

  // ------------------------------------------------------------- CRC-16/CCITT
  function crc16(bytes, len) {
    let crc = 0xffff;
    for (let i = 0; i < len; i++) {
      crc ^= bytes[i] << 8;
      for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    return crc;
  }

  // ----------------------------------------------------------- payload format
  const TYPE_SOS = 1, TYPE_ACK = 2, TYPE_RELAY = 3, TYPE_MAP = 4;
  const MAX_HOPS = 3;
  const BLOOD = ['?', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', '0+', '0-'];
  const FLAGS = ['crush', 'diabetes', 'heart', 'respiratory', 'pregnant', 'child', 'elderly', 'disability'];
  const CHARSET = " ABCDEFGHIJKLMNOPQRSTUVWXYZÇĞÖŞÜ0123456789.-'";
  const NAME_LEN = 12, RELAY_NAME_LEN = 9;
  const HOURS = [0, 1, 2, 3, 4, 6, 8, 10, 12, 18, 24, 36, 48, 72, 96, 120];
  // minutes since the person last touched the phone; index 0 = not known
  const RESPONSE = [null, 2, 5, 10, 20, 30, 45, 60, 90, 120, 180, 240, 360, 720, 1440, 2880];

  function normalizeName(s) {
    s = String(s || '').toLocaleUpperCase('tr-TR').replace(/İ/g, 'I');
    let out = '';
    for (const ch of s) {
      if (out.length >= NAME_LEN) break;
      if (CHARSET.includes(ch)) { out += ch; continue; }
      const base = ch.normalize('NFD')[0];
      if (base && CHARSET.includes(base)) out += base;
    }
    return out.replace(/\s+/g, ' ').trim();
  }
  function packName(name, bytes, offset, len) {
    const n = normalizeName(name).slice(0, len).padEnd(len, ' ');
    for (let i = 0; i < len; i++) {
      const v = CHARSET.indexOf(n[i]);
      for (let b = 0; b < 6; b++) if (v & (32 >> b)) { const p = i * 6 + b; bytes[offset + (p >> 3)] |= 128 >> (p & 7); }
    }
  }
  function unpackName(bytes, offset, len) {
    let out = '';
    for (let i = 0; i < len; i++) {
      let v = 0;
      for (let b = 0; b < 6; b++) { const p = i * 6 + b; v = (v << 1) | ((bytes[offset + (p >> 3)] >> (7 - (p & 7))) & 1); }
      if (v >= CHARSET.length) return null;
      out += CHARSET[v];
    }
    return out.trim();
  }
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));
  function hoursIndex(h) { let i = 0; while (i < 15 && HOURS[i + 1] <= (h || 0)) i++; return i; }
  function responseIndex(m) { if (m == null) return 0; let i = 1; while (i < 15 && RESPONSE[i] < m) i++; return i; }

  function encodeCard(m, type, hops) {
    const b = new Uint8Array(CFG.payloadBytes);
    b[0] = (type << 4) | clamp(hops, 0, 15);
    b[1] = (m.id >> 8) & 0xff;
    b[2] = m.id & 0xff;
    b[3] = (clamp(m.people, 0, 15) << 4) | clamp(m.injured, 0, 15);
    const blood = typeof m.blood === 'string' ? Math.max(0, BLOOD.indexOf(m.blood)) : clamp(m.blood, 0, 8);
    const batt = m.battery == null ? 0 : 1 + clamp((m.battery / 100) * 14, 0, 14);
    b[4] = (blood << 4) | batt;
    FLAGS.forEach((k, i) => { if (m.flags && m.flags[k]) b[5] |= 1 << i; });
    b[15] = (hoursIndex(m.hours) << 4) | responseIndex(m.response);
    return b;
  }
  /** Own card: { id, people, injured, blood, battery, flags, name, hours, response } */
  function encodeSOS(m) {
    const b = encodeCard(m, TYPE_SOS, 0);
    packName(m.name, b, 6, NAME_LEN);
    return b;
  }
  /** Another phone's card, passed on: the same fields + hops (1..3) + via (ID of the phone that is speaking) */
  function encodeRelay(m) {
    const b = encodeCard(m, TYPE_RELAY, m.hops);
    packName(m.name, b, 6, RELAY_NAME_LEN);
    b[13] = (m.via >> 8) & 0xff;
    b[14] = m.via & 0xff;
    return b;
  }
  /** Rescuer reply: { id (target, 0 = everyone), code, hops } */
  function encodeACK(m) {
    const b = new Uint8Array(CFG.payloadBytes);
    b[0] = (TYPE_ACK << 4) | clamp(m.hops, 0, 15);
    b[1] = (m.id >> 8) & 0xff;
    b[2] = m.id & 0xff;
    b[3] = clamp(m.code, 0, 255);
    return b;
  }
  /**
   * Measurements of one phone: { id, hops, about, gap, links: [{id, m}] (max 2), shift }
   *  about/gap: seconds between hearing `about` and speaking itself (lets `about` work out the distance)
   *  links: distances this phone already knows · shift: minutes since the echoes around it changed
   */
  const NOBODY = 0xffff;
  function encodeMap(m) {
    const b = new Uint8Array(CFG.payloadBytes);
    b[0] = (TYPE_MAP << 4) | clamp(m.hops, 0, 15);
    b[1] = (m.id >> 8) & 0xff; b[2] = m.id & 0xff;
    b[3] = responseIndex(m.shift);
    const about = m.about == null ? NOBODY : m.about;
    b[4] = about >> 8; b[5] = about & 0xff;
    const g = m.about == null ? 0 : clamp(m.gap * 16000, 0, 0xffffff);
    b[6] = g >> 16; b[7] = (g >> 8) & 0xff; b[8] = g & 0xff;
    for (let i = 0; i < 2; i++) {
      const l = (m.links || [])[i], id = l ? l.id : NOBODY;
      b[9 + i * 3] = id >> 8; b[10 + i * 3] = id & 0xff; b[11 + i * 3] = l ? clamp(Math.ceil(l.m * 4), 0, 255) : 0;
    }
    return b;
  }
  function parsePayload(b) {
    const type = b[0] >> 4, hops = b[0] & 15, id = (b[1] << 8) | b[2];
    if (type === TYPE_ACK && hops <= MAX_HOPS && b.slice(4, 16).every((v) => v === 0)) return { type: 'ack', id, code: b[3], hops };
    if (type === TYPE_MAP && hops <= MAX_HOPS && b[3] < 16 && b[15] === 0) {
      const u16 = (i) => (b[i] << 8) | b[i + 1];
      const links = [];
      for (const i of [9, 12]) if (u16(i) !== NOBODY) links.push({ id: u16(i), m: b[i + 2] / 4 });
      return {
        type: 'map', id, hops, shift: RESPONSE[b[3]], links,
        about: u16(4) === NOBODY ? null : u16(4), gap: ((b[6] << 16) | (b[7] << 8) | b[8]) / 16000,
      };
    }
    if (type === TYPE_SOS || type === TYPE_RELAY) {
      const relay = type === TYPE_RELAY;
      const name = unpackName(b, 6, relay ? RELAY_NAME_LEN : NAME_LEN);
      if (name === null || (b[4] >> 4) > 8 || (relay ? hops < 1 || hops > MAX_HOPS : hops !== 0)) return { type: 'unknown', id };
      const flags = {};
      FLAGS.forEach((k, i) => { flags[k] = !!(b[5] & (1 << i)); });
      const bn = b[4] & 15;
      return {
        type: 'sos', id, hops, via: relay ? (b[13] << 8) | b[14] : null,
        people: b[3] >> 4, injured: b[3] & 15, blood: BLOOD[b[4] >> 4],
        battery: bn === 0 ? null : Math.round(((bn - 1) / 14) * 100),
        flags, name, hours: HOURS[b[15] >> 4], response: RESPONSE[b[15] & 15],
      };
    }
    return { type: 'unknown', id };
  }

  // ------------------------------------------------- error-correcting code
  const K = 9, STATES = 1 << (K - 1), POLY = [0o557, 0o663, 0o711];
  const INFO_BITS = CFG.frameBytes * 8, STEPS = INFO_BITS + K - 1, CODE_BITS = STEPS * 3;
  const NSYM = CFG.dataSlots * 2; // symbols: slot * 2 + band
  const parity = (v) => { let p = 0; while (v) { p ^= v & 1; v >>= 1; } return p; };
  const OUT = new Uint8Array(STATES * 2); // 3 code bits for (state, input)
  for (let s = 0; s < STATES; s++) for (let u = 0; u < 2; u++) {
    const r = (u << (K - 1)) | s;
    OUT[s * 2 + u] = (parity(r & POLY[0]) << 2) | (parity(r & POLY[1]) << 1) | parity(r & POLY[2]);
  }
  // Interleaver: every code step has bits in both bands, scattered over the whole frame
  const POS = (() => {
    let seed = 20230206;
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const slots = [[], []];
    for (let s = 0; s < NSYM; s++) for (let b = 0; b < 4; b++) slots[s & 1].push(s * 4 + b);
    slots.forEach((a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } });
    const pos = new Uint16Array(CODE_BITS);
    const at = [0, 0];
    for (let i = 0; i < CODE_BITS; i++) { const band = i & 1; pos[i] = slots[band][at[band]++]; }
    return pos;
  })();

  // Scrambler: without it, messages full of zeros would use only a few tones
  const MASK = (() => { let x = 0xace1; return Uint8Array.from({ length: CFG.frameBytes }, () => { for (let i = 0; i < 8; i++) x = (x >> 1) ^ (x & 1 ? 0xb400 : 0); return x & 0xff; }); })();

  function payloadToSymbols(payload) {
    const f = new Uint8Array(CFG.frameBytes);
    f.set(payload);
    const c = crc16(payload, CFG.payloadBytes);
    f[16] = c >> 8; f[17] = c & 0xff;
    for (let i = 0; i < f.length; i++) f[i] ^= MASK[i];
    const bits = new Uint8Array(CODE_BITS);
    let state = 0;
    for (let i = 0; i < STEPS; i++) {
      const u = i < INFO_BITS ? (f[i >> 3] >> (7 - (i & 7))) & 1 : 0;
      const o = OUT[state * 2 + u];
      bits[POS[i * 3]] = o >> 2; bits[POS[i * 3 + 1]] = (o >> 1) & 1; bits[POS[i * 3 + 2]] = o & 1;
      state = ((u << (K - 1)) | state) >> 1;
    }
    const sym = new Uint8Array(NSYM);
    for (let s = 0; s < NSYM; s++) sym[s] = (bits[s * 4] << 3) | (bits[s * 4 + 1] << 2) | (bits[s * 4 + 2] << 1) | bits[s * 4 + 3];
    return sym;
  }

  /** llr[pos] > 0 means "bit is 1". Returns the 18 frame bytes if the CRC matches, else null. */
  function viterbi(llr) {
    let pm = new Float32Array(STATES).fill(-1e9), nx = new Float32Array(STATES);
    pm[0] = 0;
    const back = new Uint8Array(STEPS * STATES);
    const bm = new Float32Array(8);
    for (let i = 0; i < STEPS; i++) {
      const a = llr[POS[i * 3]], b = llr[POS[i * 3 + 1]], c = llr[POS[i * 3 + 2]];
      for (let o = 0; o < 8; o++) bm[o] = (o & 4 ? a : -a) + (o & 2 ? b : -b) + (o & 1 ? c : -c);
      for (let ns = 0; ns < STATES; ns++) {
        const u = ns >> (K - 2), s0 = (ns << 1) & (STATES - 1), s1 = s0 | 1;
        const m0 = pm[s0] + bm[OUT[s0 * 2 + u]], m1 = pm[s1] + bm[OUT[s1 * 2 + u]];
        if (m1 > m0) { nx[ns] = m1; back[i * STATES + ns] = 1; } else nx[ns] = m0;
      }
      [pm, nx] = [nx, pm];
    }
    const f = new Uint8Array(CFG.frameBytes);
    let st = 0;
    for (let i = STEPS - 1; i >= 0; i--) {
      if (i < INFO_BITS && st >> (K - 2)) f[i >> 3] |= 128 >> (i & 7);
      st = ((st << 1) & (STATES - 1)) | back[i * STATES + st];
    }
    for (let i = 0; i < f.length; i++) f[i] ^= MASK[i];
    const c = crc16(f, CFG.payloadBytes);
    return f[16] === c >> 8 && f[17] === (c & 0xff) ? f : null;
  }

  // ----------------------------------------------------------------- synth
  /** Render a payload (16 bytes) to audio samples; |amp| is the peak level. */
  function synthesize(payload, sampleRate, amp) {
    amp = amp == null ? 0.9 : amp;
    const sym = payloadToSymbols(payload);
    const lead = Math.round(CFG.lead * sampleRate), n = CFG.slotDur * sampleRate;
    const out = new Float32Array(lead * 2 + Math.round(CFG.nSlots * n));
    const rampN = Math.round(CFG.ramp * sampleRate);
    for (let s = 0; s < CFG.nSlots; s++) {
      const a = lead + Math.round(s * n), len = lead + Math.round((s + 1) * n) - a;
      const d = s - CFG.syncSlots;
      const lo = FREQS[toneIndex(0, s, d < 0 ? SYNC[0][s] : sym[d * 2])];
      const hi = FREQS[toneIndex(1, s, d < 0 ? SYNC[1][s] : sym[d * 2 + 1])];
      const w1 = (2 * Math.PI * lo) / sampleRate, w2 = (2 * Math.PI * hi) / sampleRate;
      for (let j = 0; j < len; j++) {
        const e = Math.min(j, len - 1 - j);
        const g = e < rampN ? 0.5 - 0.5 * Math.cos((Math.PI * e) / rampN) : 1;
        out[a + j] = amp * 0.5 * g * (Math.sin(w1 * j) + Math.sin(w2 * j));
      }
    }
    return out;
  }

  /** 1 = the sound took exactly the same way, near 0 = a different way. Uses the tones both messages share. */
  function samePath(a, b) {
    let best = 0, na = 0, nb = 0;
    const x = [], y = [], f = [];
    for (let q = 0; q < NF; q++) {
      const ar = a[2 * q], ai = a[2 * q + 1], br = b[2 * q], bi = b[2 * q + 1];
      const pa = ar * ar + ai * ai, pb = br * br + bi * bi;
      if (!pa || !pb) continue;
      na += pa; nb += pb;
      x.push(ar * br + ai * bi); y.push(ai * br - ar * bi); f.push(FREQS[q]);
    }
    if (f.length < 20) return null;
    // allow a timing error of up to 12 ms: the same rubble must not look different because of it
    const from = -0.012, step = 0.00005, c = f.map((v) => Math.cos(2 * Math.PI * v * step)), d = f.map((v) => Math.sin(2 * Math.PI * v * step));
    for (let k = 0; k < f.length; k++) {
      const w = 2 * Math.PI * f[k] * from, u = x[k] * Math.cos(w) - y[k] * Math.sin(w);
      y[k] = x[k] * Math.sin(w) + y[k] * Math.cos(w); x[k] = u;
    }
    for (let n = 0; n <= 480; n++) {
      let r = 0, i = 0;
      for (let k = 0; k < f.length; k++) { r += x[k]; i += y[k]; const u = x[k] * c[k] - y[k] * d[k]; y[k] = x[k] * d[k] + y[k] * c[k]; x[k] = u; }
      const m = Math.hypot(r, i); if (m > best) best = m;
    }
    return best / Math.sqrt(na * nb);
  }

  // ---------------------------------------------------------------- decoder
  class Decoder {
    constructor(sampleRate, opts) {
      opts = opts || {};
      // 1) decimate to about 8 kHz (saves battery on both phones)
      this.D = Math.max(1, Math.floor(sampleRate / 8000));
      this.sr = sampleRate / this.D;
      const taps = this.D === 1 ? 1 : 16 * this.D + 1;
      this.fir = new Float32Array(taps);
      const fc = 3600 / sampleRate, mid = (taps - 1) / 2;
      let sum = 0;
      for (let i = 0; i < taps; i++) {
        const x = i - mid;
        this.fir[i] = taps === 1 ? 1 : (x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x)) * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1)));
        sum += this.fir[i];
      }
      for (let i = 0; i < taps; i++) this.fir[i] /= sum;
      this.tail = new Float32Array(taps - 1);
      this.phase = 0;
      // 2) tone energies every 12.5 ms
      this.winN = Math.round(CFG.winLen * this.sr);
      this.win = Float32Array.from({ length: this.winN }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (this.winN - 1)));
      this.hopT = (CFG.slotDur / CFG.hopsPerSlot) * this.sr;
      this.buf = new Float32Array(Math.ceil((CFG.frameDur + 2.5) * this.sr)); // long enough to measure a whole message
      this.total = 0;
      this.hop = 0;
      this.coef = FREQS.map((f) => 2 * Math.cos((2 * Math.PI * f) / this.sr));
      this.rows = Math.ceil((CFG.frameDur + 1.5) / (CFG.slotDur / CFG.hopsPerSlot));
      this.grid = new Float32Array(this.rows * NF); // log(1 + energy / noise floor)
      this.floor = null; // log noise floor per tone (slow median tracker)
      this.heard = 0;
      this.score = new Float32Array(this.rows);
      this.pending = [];
      // 3) soft combining of weak repeats
      this.history = [];
      this.maxCombine = opts.maxCombine || 6;
      this.historyAge = (opts.historyAgeSec || 300) / (CFG.slotDur / CFG.hopsPerSlot);
      this.recent = new Map();
      this.level = { snrDb: 0, dbfs: -120, present: false };
      this._lvl = [];
      this.stats = { syncs: 0, frames: 0, combined: 0, crcFail: 0 };
    }

    /**
     * Feed microphone samples. Returns an array of decoded messages (may be empty).
     * own = true while this phone is speaking: its own message is timed, but does not disturb the noise floor.
     */
    push(x, own) {
      this.own = !!own;
      const L = this.tail.length, all = new Float32Array(L + x.length);
      all.set(this.tail); all.set(x, L);
      const events = [], fir = this.fir, B = this.buf.length;
      let i = this.phase;
      for (; i < x.length; i += this.D) {
        let v = 0;
        for (let k = 0; k < fir.length; k++) v += fir[k] * all[i + k];
        this.buf[this.total++ % B] = v;
        if (this.total >= Math.round(this.hop * this.hopT) + this.winN) this._hop(events);
      }
      this.phase = i - x.length;
      if (L) this.tail = all.slice(all.length - L);
      return events;
    }

    _hop(events) {
      const h = this.hop++, B = this.buf.length, N = this.winN, w = this.win;
      const start = Math.round(h * this.hopT);
      const t = this._t || (this._t = new Float32Array(N)), le = this._le || (this._le = new Float32Array(NF));
      let p = start % B;
      for (let i = 0; i < N; i++) { t[i] = this.buf[p] * w[i]; if (++p === B) p = 0; }
      let top = 0;
      for (let q = 0; q < NF; q++) {
        const c = this.coef[q];
        let s1 = 0, s2 = 0;
        for (let i = 0; i < N; i++) { const s0 = t[i] + c * s1 - s2; s2 = s1; s1 = s0; }
        const e = s1 * s1 + s2 * s2 - c * s1 * s2 + 1e-12;
        if (e > top) top = e;
        le[q] = Math.log(e);
      }
      if (top < 1e-9) { // digital silence: our own broadcast is muted, so keep the noise floor as it was
        this.grid.fill(0, (h % this.rows) * NF, (h % this.rows + 1) * NF);
        this._after(h, events);
        return;
      }
      if (!this.floor) { // start from the typical level of neighbouring tones
        this.floor = Float32Array.from(le, (_, q) => {
          const a = Array.from(le.slice(Math.max(0, q - 12), q + 13)).sort((m, n) => m - n);
          return a[a.length >> 1];
        });
      }
      if (!this.own) this.heard++;
      const rate = this.heard < 160 ? 0.08 : 0.02, row = (h % this.rows) * NF;
      let best = -99;
      for (let q = 0; q < NF; q++) {
        const d = le[q] - this.floor[q];
        if (!this.own) this.floor[q] += d > 0 ? rate : -rate;
        if (d > best) best = d;
        this.grid[row + q] = d > 12 ? 12 : Math.log1p(Math.exp(d));
      }
      // live meter: strongest tone against the noise floor, peak-held for 0.5 s
      if (!this.own) this._lvl.push([best * 4.343, 20 * Math.log10((4 * Math.sqrt(top)) / N + 1e-12)]);
      if (this._lvl.length > 40) this._lvl.shift();
      let bs = -99, bd = -120;
      for (const [s, d] of this._lvl) if (s > bs) { bs = s; bd = d; }
      this.level = { snrDb: bs, dbfs: bd, present: bs > 14, busy: false };
      this._after(h, events);
    }

    _after(h, events) {
      this._sync(h);
      while (this.pending.length && h >= this.pending[0].h + CFG.nSlots * CFG.hopsPerSlot) {
        const m = this._decode(this.pending.shift());
        if (m) events.push(m);
      }
      this.level.busy = this.pending.some((c) => c.score > 1.5 && !c.own); // another phone is speaking: wait for it
    }

    _setStats(row, set) { // mean over the 16 tones of one set
      let s = 0;
      for (let k = 0; k < SETW; k++) s += this.grid[row + set * SETW + k];
      return s / SETW;
    }

    _sync(h) {
      const span = (CFG.syncSlots - 1) * CFG.hopsPerSlot, h0 = h - span;
      if (h0 < 0) return;
      let s = 0;
      for (let i = 0; i < CFG.syncSlots; i++) {
        const row = ((h0 + i * CFG.hopsPerSlot) % this.rows) * NF;
        for (let b = 0; b < 2; b++) {
          const set = b * CFG.nSets + (i % CFG.nSets);
          s += Math.min(4, this.grid[row + set * SETW + SYNC[b][i]] - this._setStats(row, set));
        }
      }
      s /= CFG.syncSlots * 2;
      this.score[h0 % this.rows] = s;
      // a peak is confirmed 6 hops later
      const c = h0 - 6;
      if (c < 0) return;
      const v = this.score[c % this.rows];
      if (v < CFG.syncThreshold) return;
      for (let d = 1; d <= 6; d++) {
        if (this.score[(c + d) % this.rows] > v || (c - d >= 0 && this.score[(c - d) % this.rows] >= v)) return;
      }
      this.stats.syncs++;
      this.pending.push({ h: c, score: v, own: this.own });
    }

    _llr(h0) {
      const llr = new Float32Array(CODE_BITS);
      let sig = 0;
      for (let s = 0; s < NSYM; s++) {
        const slot = CFG.syncSlots + (s >> 1), row = ((h0 + slot * CFG.hopsPerSlot) % this.rows) * NF;
        const off = row + toneIndex(s & 1, slot, 0);
        for (let b = 0; b < 4; b++) {
          let m1 = -1, m0 = -1;
          for (let k = 0; k < SETW; k++) { const e = this.grid[off + k]; if (k & (8 >> b)) { if (e > m1) m1 = e; } else if (e > m0) m0 = e; }
          llr[s * 4 + b] = m1 - m0;
          if (b === 0) sig += Math.max(m1, m0);
        }
      }
      return { llr, sig: sig / NSYM };
    }

    _decode(cand) {
      let first = null;
      for (const d of [0, 1, -1]) { // timing: 12.5 ms steps
        const r = this._llr(Math.max(0, cand.h + d));
        if (!first) first = r;
        const f = viterbi(r.llr);
        if (f) { const m = this._emit(f, r, 1, cand); if (m) return m; }
      }
      this.stats.crcFail++;
      // Too weak alone: add up repeats that look like the same message
      this.history = this.history.filter((x) => cand.h - x.h < this.historyAge);
      const norm = (a) => { let s = 0; for (const v of a) s += v * v; return Math.sqrt(s) + 1e-9; };
      const n0 = norm(first.llr);
      const like = this.history.map((x) => { let s = 0; for (let i = 0; i < CODE_BITS; i++) s += x.llr[i] * first.llr[i]; return { x, r: s / (n0 * x.n) }; })
        .filter((o) => o.r > 0.08).sort((a, b) => b.r - a.r).slice(0, this.maxCombine - 1);
      const acc = Float32Array.from(first.llr);
      let n = 1;
      for (const o of like) {
        for (let i = 0; i < CODE_BITS; i++) acc[i] += o.x.llr[i];
        n++;
        const f = viterbi(acc);
        if (f) {
          const m = this._emit(f, first, n, cand);
          if (m) { this.stats.combined++; this.history = this.history.filter((x) => !like.some((l) => l.x === x)); return m; }
        }
      }
      this.history.push({ llr: first.llr, n: n0, h: cand.h });
      if (this.history.length > 16) this.history.shift();
      return null;
    }

    /**
     * The message is known now, so every slot tells how one frequency travelled. Put together,
     * 134 frequencies over 2.4 kHz give the echo profile of the path (stepped-frequency radar).
     * Returns t = arrival of the first sound in seconds of this phone's own microphone clock,
     * path = how loud and how delayed each of the 96 tones arrived: a fingerprint of the way between
     * the two phones (compare with samePath), clear = peak against the background.
     */
    _measure(frame, h) {
      const sym = payloadToSymbols(frame.subarray(0, CFG.payloadBytes));
      const B = this.buf.length, N = this.winN, slotN = CFG.slotDur * this.sr;
      let s0 = h * this.hopT, re = [], im = [], om = [], at = [], tone = [];
      const listen = (base) => {
      re = []; im = []; om = []; at = []; tone = [];
      for (let s = 0; s < CFG.nSlots; s++) {
        const d = s - CFG.syncSlots, T = base + s * slotN, first = Math.round(T);
        for (let b = 0; b < 2; b++) {
          const q = toneIndex(b, s, d < 0 ? SYNC[b][s] : sym[d * 2 + b]);
          const w = (2 * Math.PI * FREQS[q]) / this.sr;
          let cr = 0, ci = 0;
          // rotate step by step instead of calling sin and cos for every sample
          const kr = Math.cos(w), ki = -Math.sin(w), p0 = -w * (first - T);
          let pr = Math.cos(p0), pi = Math.sin(p0), p = ((first % B) + B) % B;
          for (let i = 0; i < N; i++) {
            const v = this.buf[p] * this.win[i];
            cr += v * pr; ci += v * pi;
            const t = pr * kr - pi * ki; pi = pr * ki + pi * kr; pr = t;
            if (++p === B) p = 0;
          }
          // flatten strong tones, so loud bass does not hide the treble that carries the timing
          const g = 1 / Math.sqrt(Math.hypot(cr, ci) + 1e-12);
          re.push(-ci * g); im.push(cr * g); om.push(w); at.push(s); tone.push(q);
        }
      }
      };
      listen(s0);
      // All tones are multiples of 25 Hz, so the profile repeats every 40 ms. Which repeat is the right
      // one? The moment the tones switch on tells, to within a few ms.
      const W = Math.round(0.02 * this.sr), rise = [];
      for (let u = -0.06; u <= 0.0241; u += 0.003) {
        let sum = 0;
        for (let k = 0; k < om.length; k += 2) {
          const first = Math.round(s0 + at[k] * slotN + u * this.sr), c = 2 * Math.cos(om[k + (k >> 1) % 2]);
          if (first < 0) continue;
          let a = 0, b = 0;
          for (let i = 0; i < W; i++) { const v = this.buf[(first + i) % B] + c * a - b; b = a; a = v; }
          sum += a * a + b * b - c * a * b;
        }
        rise.push([u, sum]);
      }
      const lowest = Math.min(...rise.map((x) => x[1])), half = lowest + 0.15 * (Math.max(...rise.map((x) => x[1])) - lowest);
      const up = Math.max(1, rise.findIndex((x) => x[1] >= half)), r0 = rise[up - 1], r1 = rise[up];
      const onset = r0[0] + (0.003 * (half - r0[1])) / (r1[1] - r0[1] || 1) + 0.01;
      const step = 0.000125 * this.sr, from = (onset - 0.011) * this.sr, n = 320;
      const profile = (drift, count, start) => {
        const out = new Float32Array(count);
        const ar = re.slice(), ai = im.slice(), rr = om.map((w) => Math.cos(w * step)), ri = om.map((w) => Math.sin(w * step));
        for (let k = 0; k < ar.length; k++) {
          const a = om[k] * (start + at[k] * slotN * drift), c = Math.cos(a), d = Math.sin(a), t = ar[k] * c - ai[k] * d;
          ai[k] = ar[k] * d + ai[k] * c; ar[k] = t;
        }
        for (let i = 0; i < count; i++) {
          let x = 0, y = 0;
          for (let k = 0; k < ar.length; k++) {
            x += ar[k]; y += ai[k];
            const t = ar[k] * rr[k] - ai[k] * ri[k]; ai[k] = ar[k] * ri[k] + ai[k] * rr[k]; ar[k] = t;
          }
          out[i] = Math.hypot(x, y);
        }
        return out;
      };
      // the two phones' clocks differ by up to about 0.01 %: take the drift that focuses best
      let best = null, top = 0, drift = 0;
      for (let d = -120e-6; d <= 121e-6; d += 30e-6) {
        const p = profile(d, n, from);
        let m = 0; for (const v of p) if (v > m) m = v;
        if (m > top) { top = m; best = p; drift = d; }
      }
      const noise = Float32Array.from(best).sort()[n >> 2] + 1e-9;
      let i = best.indexOf(top);
      for (let k = 1; k < i; k++) { // an echo can be louder than the direct sound: take the first clear peak
        if (best[k] > 0.4 * top && best[k] > 4 * noise && best[k] >= best[k - 1] && best[k] >= best[k + 1]) { i = k; break; }
      }
      const a = best[Math.max(0, i - 1)], c = best[Math.min(n - 1, i + 1)], den = a - 2 * best[i] + c;
      const start = from + (i + (den < 0 ? (0.5 * (a - c)) / den : 0)) * step;
      // listen again with the window at the same place after the arrival, so fingerprints compare fairly
      const t0 = s0 + start, late = 0.018 * this.sr;
      if (Math.round(t0 + late + (CFG.nSlots - 1) * slotN) + N <= this.total) listen(t0 + late);
      else listen(t0);
      const shifted = Math.round(t0 + late + (CFG.nSlots - 1) * slotN) + N <= this.total ? -late : 0;
      const path = new Float32Array(2 * NF), seen = new Uint8Array(NF);
      for (const q of tone) seen[q]++;
      for (let k = 0; k < om.length; k++) {
        const a = om[k] * (shifted + at[k] * slotN * drift), c = Math.cos(a), d = Math.sin(a), q = tone[k];
        path[2 * q] += (re[k] * c - im[k] * d) / seen[q];
        path[2 * q + 1] += (re[k] * d + im[k] * c) / seen[q];
      }
      return { t: t0 / this.sr, path, clear: Math.round((top / noise) * 10) / 10 };
    }

    _emit(f, r, combined, cand) {
      const h = cand.h;
      const msg = parsePayload(f);
      if (msg.type === 'unknown') return null;
      const key = Array.from(f).join(); // the same frame found twice (e.g. on its echo)
      const last = this.recent.get(key);
      if (last != null && h - last < 40) return null;
      this.recent.set(key, h);
      if (this.recent.size > 50) this.recent.delete(this.recent.keys().next().value);
      this.stats.frames++;
      msg.snrDb = Math.round(r.sig * 43.43) / 10;
      msg.dbfs = Math.round(this.level.dbfs * 10) / 10;
      msg.combined = combined;
      msg.own = cand.own;
      Object.assign(msg, this._measure(f, h));
      return msg;
    }
  }

  return { CFG, BLOOD, FLAGS, FREQS, MAX_HOPS, Decoder, samePath, synthesize, encodeSOS, encodeRelay, encodeACK, encodeMap, parsePayload, normalizeName, crc16 };
});
