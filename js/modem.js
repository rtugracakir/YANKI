/*
 * Yankı acoustic modem
 * --------------------
 * A tiny, dependency-free data-over-sound modem designed for one job:
 * letting a phone trapped under rubble broadcast who is there and what they need,
 * with no cellular network, no Wi-Fi and no internet.
 *
 * Modulation : 16-tone MFSK (4 bits / symbol), 1800–3350 Hz; even/odd symbols
 *              alternate between two tone sets offset by 50 Hz (echo-resistant)
 * Sync       : two 160 ms pilot tones (1500 Hz then 3600 Hz) outside the data band
 * Symbol     : 100 ms tone; only the middle 60 ms is analysed, so the first
 *              20 ms of every symbol absorbs echoes from the previous one
 * Frame      : 16 payload bytes + CRC-16/CCITT = 36 symbols ≈ 3.9 s on air
 * Robustness : coarse sync from pilot tones + fine timing search (±25 ms);
 *              weak frames that fail CRC are kept and soft-combined with later
 *              repeats, so a faint beacon decodes after a few repetitions.
 *
 * Works in browsers (window.YankiModem) and in Node (require) for testing.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YankiModem = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ------------------------------------------------------------------ config
  const CFG = {
    syncA: 1500,
    syncB: 3600,
    base: 1800,
    step: 100,
    nTones: 16,
    syncDur: 0.16,
    symDur: 0.1,
    ramp: 0.006,
    winStart: 0.02,
    winLen: 0.06,
    payloadBytes: 16,
    frameBytes: 18,
    hop: 0.01,
    hopWin: 0.03,
    lead: 0.05,
  };
  CFG.nSymbols = CFG.frameBytes * 2;
  CFG.frameDur = CFG.lead * 2 + 2 * CFG.syncDur + CFG.nSymbols * CFG.symDur;
  // Two interleaved tone sets: even symbols use set 0, odd symbols use set 1
  // (offset by 50 Hz). The echo of the previous symbol therefore never lands on
  // a tone that the current symbol is allowed to use — crucial in reverberant
  // spaces such as collapsed rooms and stairwells.
  const DATA_SETS = [[], []];
  for (let k = 0; k < CFG.nTones; k++) {
    DATA_SETS[0].push(CFG.base + k * CFG.step);
    DATA_SETS[1].push(CFG.base + CFG.step / 2 + k * CFG.step);
  }
  const DATA_FREQS = DATA_SETS[0];
  const ALL_FREQS = [CFG.syncA, CFG.syncB].concat(DATA_SETS[0], DATA_SETS[1]); // 0=A, 1=B, 2..17 set0, 18..33 set1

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
  const TYPE_SOS = 1;
  const TYPE_ACK = 2;
  const VERSION = 1;
  const BLOOD = ['?', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', '0+', '0-'];
  const FLAGS = ['crush', 'diabetes', 'heart', 'respiratory', 'pregnant', 'child', 'elderly', 'disability'];
  const CHARSET = " ABCDEFGHIJKLMNOPQRSTUVWXYZÇĞÖŞÜ0123456789.-'";
  const NAME_LEN = 12;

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

  function packName(name, bytes, offset) {
    const n = normalizeName(name).padEnd(NAME_LEN, ' ');
    let acc = 0, bits = 0, o = offset;
    for (let i = 0; i < NAME_LEN; i++) {
      acc = (acc << 6) | CHARSET.indexOf(n[i]);
      bits += 6;
      while (bits >= 8) { bits -= 8; bytes[o++] = (acc >> bits) & 0xff; }
    }
  }

  function unpackName(bytes, offset) {
    let acc = 0, bits = 0, o = offset, out = '';
    for (let i = 0; i < NAME_LEN; i++) {
      while (bits < 6) { acc = ((acc << 8) | bytes[o++]) & 0xffff; bits += 8; }
      bits -= 6;
      const idx = (acc >> bits) & 0x3f;
      out += idx < CHARSET.length ? CHARSET[idx] : '?';
    }
    return out.trim();
  }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));

  /** SOS: { id, people, injured, blood (0-8), battery (0-100 | null), flags: {crush:true,...}, name, hours } */
  function encodeSOS(m) {
    const b = new Uint8Array(CFG.payloadBytes);
    b[0] = (TYPE_SOS << 4) | VERSION;
    b[1] = (m.id >> 8) & 0xff;
    b[2] = m.id & 0xff;
    b[3] = (clamp(m.people, 0, 15) << 4) | clamp(m.injured, 0, 15);
    const batt = m.battery == null ? 0 : 1 + clamp((m.battery / 100) * 14, 0, 14);
    b[4] = (clamp(m.blood, 0, 8) << 4) | batt;
    let f = 0;
    FLAGS.forEach((k, i) => { if (m.flags && m.flags[k]) f |= 1 << i; });
    b[5] = f;
    packName(m.name, b, 6);
    b[15] = clamp(m.hours, 0, 255);
    return b;
  }

  /** ACK: { id (target, 0 = everyone), code } */
  function encodeACK(m) {
    const b = new Uint8Array(CFG.payloadBytes);
    b[0] = (TYPE_ACK << 4) | VERSION;
    b[1] = (m.id >> 8) & 0xff;
    b[2] = m.id & 0xff;
    b[3] = clamp(m.code, 0, 255);
    return b;
  }

  function parsePayload(b) {
    const type = b[0] >> 4;
    const id = (b[1] << 8) | b[2];
    if (type === TYPE_SOS) {
      const flags = {};
      FLAGS.forEach((k, i) => { flags[k] = !!(b[5] & (1 << i)); });
      const bn = b[4] & 15;
      return {
        type: 'sos', id,
        people: b[3] >> 4,
        injured: b[3] & 15,
        blood: BLOOD[b[4] >> 4] || '?',
        battery: bn === 0 ? null : Math.round(((bn - 1) / 14) * 100),
        flags,
        name: unpackName(b, 6),
        hours: b[15],
      };
    }
    if (type === TYPE_ACK) return { type: 'ack', id, code: b[3] };
    return { type: 'unknown', id };
  }

  function toFrameBytes(payload) {
    const f = new Uint8Array(CFG.frameBytes);
    f.set(payload);
    const c = crc16(payload, CFG.payloadBytes);
    f[CFG.payloadBytes] = c >> 8;
    f[CFG.payloadBytes + 1] = c & 0xff;
    return f;
  }

  function bytesToSymbols(bytes) {
    const s = [];
    for (const v of bytes) s.push(v >> 4, v & 15);
    return s;
  }

  function symbolsToBytes(sym) {
    const b = new Uint8Array(sym.length / 2);
    for (let i = 0; i < b.length; i++) b[i] = (sym[2 * i] << 4) | sym[2 * i + 1];
    return b;
  }

  function checkFrame(bytes) {
    const c = crc16(bytes, CFG.payloadBytes);
    return bytes[CFG.payloadBytes] === c >> 8 && bytes[CFG.payloadBytes + 1] === (c & 0xff);
  }

  // ----------------------------------------------------------------- synth
  /** Render a payload (16 bytes) to audio samples. */
  function synthesize(payload, sampleRate, amp) {
    amp = amp == null ? 0.9 : amp;
    const frame = toFrameBytes(payload);
    const segs = [[CFG.syncA, CFG.syncDur], [CFG.syncB, CFG.syncDur]];
    bytesToSymbols(frame).forEach((s, i) => segs.push([DATA_SETS[i & 1][s], CFG.symDur]));
    const lead = Math.round(CFG.lead * sampleRate);
    let total = lead * 2;
    const lens = segs.map(([, d]) => Math.round(d * sampleRate));
    lens.forEach((l) => (total += l));
    const out = new Float32Array(total);
    const rampN = Math.round(CFG.ramp * sampleRate);
    let o = lead;
    segs.forEach(([f, ], i) => {
      const n = lens[i];
      const w = (2 * Math.PI * f) / sampleRate;
      for (let j = 0; j < n; j++) {
        let g = 1;
        if (j < rampN) g = 0.5 - 0.5 * Math.cos((Math.PI * j) / rampN);
        else if (j > n - rampN) g = 0.5 - 0.5 * Math.cos((Math.PI * (n - j)) / rampN);
        out[o + j] = amp * g * Math.sin(w * j);
      }
      o += n;
    });
    return out;
  }

  // ---------------------------------------------------------------- decoder
  const hannCache = {};
  function hann(n) {
    if (!hannCache[n]) {
      const w = new Float32Array(n);
      for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
      hannCache[n] = w;
    }
    return hannCache[n];
  }

  class Decoder {
    constructor(sampleRate, opts) {
      opts = opts || {};
      this.sr = sampleRate;
      this.size = Math.round(sampleRate * 14);
      this.ring = new Float32Array(this.size);
      this.total = 0;
      this.hopN = Math.round(CFG.hop * sampleRate);
      this.hopWinN = Math.round(CFG.hopWin * sampleRate);
      this.symN = CFG.symDur * sampleRate;
      this.winOff = Math.round(CFG.winStart * sampleRate);
      this.winN = Math.round(CFG.winLen * sampleRate);
      this.nextHopEnd = this.hopWinN;
      this.hopIdx = 0;
      this.runs = []; // {label, len, endHop, endSample}
      this.cur = null;
      this.pending = [];
      this.history = []; // failed frames for soft combining
      this.maxCombine = opts.maxCombine || 6;
      this.historyAge = (opts.historyAgeSec || 180) * sampleRate;
      this.lastDecodeT0 = -Infinity;
      this.tmp = new Float32Array(Math.max(this.winN, this.hopWinN));
      this.coefs = ALL_FREQS.map((f) => 2 * Math.cos((2 * Math.PI * f) / sampleRate));
      // live meter values
      this.level = { snrDb: 0, dbfs: -120, present: false };
      this._lvlHist = [];
      this.stats = { syncs: 0, frames: 0, combined: 0, crcFail: 0 };
    }

    _energies(absStart, len, idxs, out) {
      const w = hann(len);
      const t = this.tmp;
      const size = this.size;
      let p = ((absStart % size) + size) % size;
      for (let i = 0; i < len; i++) {
        t[i] = this.ring[p] * w[i];
        if (++p === size) p = 0;
      }
      for (let q = 0; q < idxs.length; q++) {
        const c = this.coefs[idxs[q]];
        let s1 = 0, s2 = 0;
        for (let i = 0; i < len; i++) {
          const s0 = t[i] + c * s1 - s2;
          s2 = s1; s1 = s0;
        }
        out[q] = s1 * s1 + s2 * s2 - c * s1 * s2;
      }
      return out;
    }

    /** Feed microphone samples. Returns an array of decoded messages (may be empty). */
    push(samples) {
      const events = [];
      let p = this.total % this.size;
      for (let i = 0; i < samples.length; i++) {
        this.ring[p] = samples[i];
        if (++p === this.size) p = 0;
      }
      this.total += samples.length;
      while (this.total >= this.nextHopEnd) {
        this._hop(this.nextHopEnd);
        this.nextHopEnd += this.hopN;
      }
      const ready = CFG.nSymbols * this.symN + this.sr * 0.06;
      while (this.pending.length && this.total >= this.pending[0] + ready) {
        const ev = this._decodeAt(this.pending.shift());
        if (ev) events.push(ev);
      }
      return events;
    }

    _hop(end) {
      const ALL = this._allIdx || (this._allIdx = ALL_FREQS.map((_, i) => i));
      const e = this._hopE || (this._hopE = new Float64Array(ALL.length));
      this._energies(end - this.hopWinN, this.hopWinN, ALL, e);
      // dominance
      let top = 0, ti = -1, second = 0;
      for (let i = 0; i < e.length; i++) {
        if (e[i] > top) { second = top; top = e[i]; ti = i; } else if (e[i] > second) second = e[i];
      }
      const sorted = Array.from(e).sort((a, b) => a - b);
      const median = sorted[sorted.length >> 1] + 1e-20;
      // meter (peak-hold over ~0.5 s)
      const snr = 10 * Math.log10(top / median);
      const amp = (4 * Math.sqrt(top)) / this.hopWinN;
      this._lvlHist.push([snr, 20 * Math.log10(amp + 1e-12)]);
      if (this._lvlHist.length > 50) this._lvlHist.shift();
      let bs = -99, bd = -120;
      for (const [s, d] of this._lvlHist) { if (s > bs) { bs = s; bd = d; } }
      this.level = { snrDb: bs, dbfs: bd, present: bs > 14 };

      let label = null;
      if (top > 1e-14 && top >= 3 * second) label = ti === 0 ? 'A' : ti === 1 ? 'B' : 'D';
      else if (ti >= 2 && top > 1e-14 && top >= 3 * median) label = 'D';
      const h = this.hopIdx++;
      if (this.cur && this.cur.label === label) {
        this.cur.len++; this.cur.endHop = h; this.cur.endSample = end;
      } else {
        if (this.cur) this._closeRun(this.cur);
        this.cur = { label, len: 1, endHop: h, endSample: end };
      }
    }

    _closeRun(run) {
      this.runs.push(run);
      if (this.runs.length > 12) this.runs.shift();
      if (run.label !== 'B' || run.len < 7) return;
      // look back for an A run right before (allow ≤6 hops of junk in between (echoes smear the A→B edge))
      let gap = 0;
      for (let i = this.runs.length - 2; i >= 0; i--) {
        const r = this.runs[i];
        if (r.label === 'A' && r.len >= 7) {
          if (gap > 6) return;
          const t0 = run.endSample - this.hopWinN / 2 + this.hopN / 2;
          if (t0 - this.lastDecodeT0 < this.symN * CFG.nSymbols * 0.8) return;
          this.lastDecodeT0 = t0;
          this.stats.syncs++;
          this.pending.push(Math.round(t0));
          return;
        }
        gap += r.len;
        if (gap > 6) return;
      }
    }

    _matrixAt(t0) {
      const E = [];
      const tmp = new Float64Array(CFG.nTones);
      const idxSets = this._dataIdx || (this._dataIdx = [DATA_SETS[0].map((_, i) => i + 2), DATA_SETS[1].map((_, i) => i + 2 + CFG.nTones)]);
      let metric = 0, sigSum = 0, noiseSum = 0;
      for (let s = 0; s < CFG.nSymbols; s++) {
        const start = Math.round(t0 + s * this.symN + this.winOff);
        this._energies(start, this.winN, idxSets[s & 1], tmp);
        let sum = 0, mx = 0;
        for (let k = 0; k < CFG.nTones; k++) { sum += tmp[k]; if (tmp[k] > mx) mx = tmp[k]; }
        sum += 1e-30;
        const row = new Float64Array(CFG.nTones);
        for (let k = 0; k < CFG.nTones; k++) row[k] = tmp[k] / sum;
        E.push(row);
        metric += mx / sum;
        sigSum += mx;
        noiseSum += (sum - mx) / (CFG.nTones - 1);
      }
      return { E, metric: metric / CFG.nSymbols, snrDb: 10 * Math.log10(sigSum / (noiseSum + 1e-30)), amp: (4 * Math.sqrt(sigSum / CFG.nSymbols)) / this.winN };
    }

    static _hard(E) {
      return E.map((row) => {
        let bi = 0;
        for (let k = 1; k < row.length; k++) if (row[k] > row[bi]) bi = k;
        return bi;
      });
    }

    _decodeAt(t0c) {
      // two-stage timing search: ±25 ms in 5 ms steps, then ±2.5 ms in 1.25 ms steps
      let best = null, bestD = 0;
      const coarse = Math.round(this.sr * 0.005), fine = Math.round(this.sr * 0.00125);
      for (let d = -5 * coarse; d <= 5 * coarse; d += coarse) {
        const m = this._matrixAt(t0c + d);
        if (!best || m.metric > best.metric) { best = m; bestD = d; }
      }
      for (const d of [bestD - 2 * fine, bestD - fine, bestD + fine, bestD + 2 * fine]) {
        const m = this._matrixAt(t0c + d);
        if (m.metric > best.metric) best = m;
      }
      const now = this.total;
      const bytes = symbolsToBytes(Decoder._hard(best.E));
      if (checkFrame(bytes)) return this._emit(bytes, best, 1);

      this.stats.crcFail++;
      // soft combining with earlier failed frames
      this.history = this.history.filter((h) => now - h.t < this.historyAge);
      const acc = best.E.map((r) => Float64Array.from(r));
      let n = 1;
      for (let i = this.history.length - 1; i >= 0 && n < this.maxCombine; i--) {
        const H = this.history[i].E;
        for (let s = 0; s < acc.length; s++) for (let k = 0; k < CFG.nTones; k++) acc[s][k] += H[s][k];
        n++;
        const b2 = symbolsToBytes(Decoder._hard(acc));
        if (checkFrame(b2)) {
          this.stats.combined++;
          this.history.splice(i); // consumed
          return this._emit(b2, best, n);
        }
      }
      if (best.metric > 0.3) {
        this.history.push({ E: best.E, t: now });
        if (this.history.length > 10) this.history.shift();
      }
      return null;
    }

    _emit(bytes, m, combined) {
      this.stats.frames++;
      const msg = parsePayload(bytes);
      msg.snrDb = Math.round(m.snrDb * 10) / 10;
      msg.dbfs = Math.round(20 * Math.log10(m.amp + 1e-12) * 10) / 10;
      msg.combined = combined;
      return msg;
    }
  }

  return {
    CFG, DATA_SETS, DATA_FREQS, ALL_FREQS, BLOOD, FLAGS, CHARSET, NAME_LEN,
    crc16, normalizeName, encodeSOS, encodeACK, parsePayload, toFrameBytes,
    synthesize, Decoder,
  };
});
