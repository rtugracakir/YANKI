// Test helpers: wraps the shared channel simulator (js/sim.js) for Node.
'use strict';
const M = require('../js/modem.js');
const S = require('../js/sim.js');

let seed = 12345;
const rng = S.makeRng(seed);
const rand = rng.rand;
const gauss = rng.gauss;

/** Send `reps` frames through the simulated channel and decode the result. */
function trial({ payload, snrDb, reps = 1, useReverb = true, srTx = 44100, srRx = 48000, gap = 6 }) {
  const frame = M.synthesize(payload, srTx, 0.5);
  const rx = S.channel(frame, { snrDb, reps, gapSec: gap, useReverb, srTx, srRx, amp: 0.5, seed: (rand() * 4294967296) >>> 0 });
  const dec = new M.Decoder(srRx);
  const out = [];
  for (let i = 0; i < rx.length; i += 2048) out.push(...dec.push(rx.subarray(i, i + 2048)));
  out.push(...dec.push(new Float32Array(srRx)));
  return { out, dec };
}

module.exports = { M, S, rand, gauss, reverb: S.reverb, trial };
