/*
 * Simulated acoustic channel (browser + Node).
 * Used by the in-app "Try it on one device" lab and by the automated tests.
 * Models: speaker/mic sample-rate mismatch, early reflections + diffuse
 * reverberation (RT60 ≈ 0.5 s), and additive white noise at a given SNR.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YankiSim = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function makeRng(seed) {
    let s = seed >>> 0 || 1;
    const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const gauss = () => { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };
    return { rand, gauss };
  }

  function resample(x, srIn, srOut) {
    if (srIn === srOut) return Float32Array.from(x);
    const n = Math.floor((x.length * srOut) / srIn);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = (i * srIn) / srOut, i0 = Math.floor(t), f = t - i0;
      y[i] = (x[i0] || 0) * (1 - f) + (x[i0 + 1] || 0) * f;
    }
    return y;
  }

  function reverb(x, sr) {
    const y = Float32Array.from(x);
    for (const [d, g] of [[0.011, 0.5], [0.023, -0.35], [0.037, 0.25], [0.052, -0.15], [0.071, 0.1]]) {
      const k = Math.round(d * sr);
      for (let i = k; i < x.length; i++) y[i] += g * x[i - k];
    }
    const rt60 = 0.5, tail = new Float32Array(x.length);
    for (const d of [0.0297, 0.0371, 0.0411, 0.0437]) {
      const k = Math.round(d * sr), g = Math.pow(10, (-3 * d) / rt60), c = new Float32Array(x.length);
      for (let i = 0; i < x.length; i++) c[i] = x[i] + (i >= k ? g * c[i - k] : 0);
      for (let i = 0; i < x.length; i++) tail[i] += c[i];
    }
    let t = tail;
    for (const d of [0.005, 0.0017]) {
      const k = Math.round(d * sr), g = 0.7, o = new Float32Array(x.length);
      for (let i = 0; i < x.length; i++) o[i] = -g * t[i] + (i >= k ? t[i - k] + g * o[i - k] : 0);
      t = o;
    }
    let ex = 0, et = 0;
    for (let i = 0; i < x.length; i++) { ex += x[i] * x[i]; et += t[i] * t[i]; }
    const sc = Math.sqrt((0.5 * ex) / (et + 1e-20));
    for (let i = 0; i < x.length; i++) y[i] += sc * t[i];
    return y;
  }

  /** Thick concrete: a 12 dB/octave low-pass at `fc` Hz. */
  function muffle(x, sr, fc) {
    const w = (2 * Math.PI * fc) / sr, a = Math.sin(w) / Math.SQRT2, c = Math.cos(w), n = 1 + a;
    const b0 = (1 - c) / 2 / n, b1 = (1 - c) / n, a1 = (-2 * c) / n, a2 = (1 - a) / n;
    const y = new Float32Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = b0 * x[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
    }
    return y;
  }

  /**
   * Put `reps` copies of a transmitted frame through the channel.
   * opts: { snrDb, reps, gapSec, useReverb, srTx, srRx, amp, seed, muffleHz }
   */
  function channel(frame, opts) {
    const o = Object.assign({ snrDb: 0, reps: 1, gapSec: 4, useReverb: true, srTx: 44100, srRx: 48000, amp: 0.5, seed: 1 }, opts);
    const rng = makeRng(o.seed);
    const gapN = Math.round(o.gapSec * o.srTx);
    const offset = Math.round((0.3 + rng.rand()) * o.srTx);
    const tx = new Float32Array(offset + o.reps * (frame.length + gapN));
    for (let r = 0; r < o.reps; r++) tx.set(frame, offset + r * (frame.length + gapN));
    let rx = resample(tx, o.srTx, o.srRx);
    if (o.muffleHz) rx = muffle(rx, o.srRx, o.muffleHz);
    if (o.useReverb) rx = reverb(rx, o.srRx);
    const sigma = Math.sqrt((o.amp * o.amp) / 2 / Math.pow(10, o.snrDb / 10));
    for (let i = 0; i < rx.length; i++) rx[i] += sigma * rng.gauss();
    return rx;
  }

  return { makeRng, resample, reverb, muffle, channel };
});
