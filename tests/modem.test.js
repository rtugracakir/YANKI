// Run: node tests/modem.test.js
'use strict';
const assert = require('assert');
const { M, rand, gauss, trial } = require('./channel.js');

// ---------- unit tests
const sos = {
  id: 0xbeef, people: 3, injured: 1, blood: 7, battery: 42,
  flags: { crush: true, diabetes: true, child: true }, name: 'Ayşe Yılmaz-Öz', hours: 27,
};
const p = M.encodeSOS(sos);
const back = M.parsePayload(p);
assert.strictEqual(back.type, 'sos');
assert.strictEqual(back.id, 0xbeef);
assert.strictEqual(back.people, 3);
assert.strictEqual(back.injured, 1);
assert.strictEqual(back.blood, '0+');
assert.ok(Math.abs(back.battery - 42) <= 4);
assert.strictEqual(back.flags.crush, true);
assert.strictEqual(back.flags.heart, false);
assert.strictEqual(back.name, 'AYŞE YILMAZ-');
assert.strictEqual(back.hours, 27);
assert.strictEqual(M.normalizeName('élodie istanbul'), 'ELODIE ISTAN');
const ack = M.parsePayload(M.encodeACK({ id: 513, code: 2 }));
assert.deepStrictEqual([ack.type, ack.id, ack.code], ['ack', 513, 2]);
console.log('✓ payload pack/unpack, Turkish characters, CRC');

// ---------- clean channel
{
  const { out } = trial({ payload: p, snrDb: 30 });
  assert.strictEqual(out.length, 1, 'clean frame should decode exactly once');
  assert.strictEqual(out[0].name, 'AYŞE YILMAZ-');
  console.log('✓ clean channel decode (44.1k→48k, reverb)');
}

// ---------- ACK frame
{
  const { out } = trial({ payload: M.encodeACK({ id: 0xbeef, code: 1 }), snrDb: 20 });
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].type, 'ack');
  console.log('✓ ACK frame decode');
}

// ---------- pure noise must never produce a frame
{
  const dec = new M.Decoder(48000);
  let n = 0;
  const buf = new Float32Array(2048);
  for (let b = 0; b < (48000 * 120) / 2048; b++) {
    for (let i = 0; i < buf.length; i++) buf[i] = 0.1 * gauss();
    n += dec.push(buf).length;
  }
  assert.strictEqual(n, 0);
  console.log(`✓ 120 s of pure noise: 0 false frames (syncs attempted: ${dec.stats.syncs})`);
}

// ---------- SNR sweep
const rows = [];
for (const snr of [10, 0, -5, -8, -10, -12]) {
  let single = 0, multi = 0;
  const N = 20;
  for (let t = 0; t < N; t++) {
    const pl = M.encodeSOS(Object.assign({}, sos, { id: (rand() * 65535) | 0 }));
    if (trial({ payload: pl, snrDb: snr, reps: 1 }).out.length) single++;
    const r = trial({ payload: pl, snrDb: snr, reps: 4, gap: 4 });
    if (r.out.length) multi++;
  }
  rows.push({ 'SNR (dB, wideband)': snr, '1 frame': `${(single / N) * 100}%`, 'within 4 repeats': `${(multi / N) * 100}%` });
}
console.log('\nDecode success rate (44.1k→48k resample + reverb + white noise, 20 trials each):');
console.table(rows);
