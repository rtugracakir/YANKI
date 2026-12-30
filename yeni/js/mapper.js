/*
 * Yankı map: the phones measure the inside of the rubble with the SOS sounds they send anyway.
 *
 * Distance. Two phones hear each other and themselves. A hears its own message and later B's;
 * B hears A's and later its own. The difference between the two gaps is twice the travel time,
 * so no shared clock is needed (two-way ranging, as in BeepBeep, Peng et al., SenSys 2007).
 * Sound goes around debris, so the straight line is usually shorter than the result.
 *
 * Shift alarm. Every message also carries a fingerprint of the way the sound took. While the
 * rubble rests, it stays the same. If it changes and the new one then stays, something between
 * the two phones has moved: rescuers should stop and check. Pure logic, no audio.
 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./modem.js') : root.YankiModem);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YankiMapper = api;
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';
  const SOUND = 343; // m/s at 20 °C
  const OWN = 0.12; // m, a phone's own loudspeaker to its own microphone
  const MIN_CLEAR = 6;
  // How alike must two messages be? Each pair of phones sets its own limit from what it sees while
  // nothing moves: close to 1 in quiet, lower in noise.
  const LIMIT_FIRST = 0.87, LIMIT_TOP = 0.96, MARGIN = 0.025;
  const RESCUER = 0;
  const median = (a) => { const b = a.slice().sort((x, y) => x - y); return b[b.length >> 1]; };
  const key = (a, b) => (a < b ? a + '-' + b : b + '-' + a);

  /** Which phone's loudspeaker made this sound? null when the message does not say (replies: a rescuer walks around, so no distance). */
  function speaker(m) {
    if (m.type === 'map') return m.hops === 0 ? m.id : null;
    return m.type === 'sos' ? (m.via == null ? m.id : m.via) : null;
  }

  class Mapper {
    /** id = this phone's beacon ID, 0 for a rescuer, who only collects what the phones measured. */
    constructor(id) { this.id = id; this.links = new Map(); this.shifts = new Map(); this.touched = 0; this.turn = 0; this.resetClock(); }

    /** Call when the microphone was restarted: its sample clock starts again at zero. */
    resetClock() { this.mine = []; this.heard = new Map(); this.trips = new Map(); this.paths = new Map(); }

    /** Give every decoded message, also this phone's own. Returns 'shift' when the rubble seems to have moved. */
    hear(msg, now) {
      const who = speaker(msg);
      if (msg.own) {
        if (who === this.id && msg.clear >= MIN_CLEAR) { this.mine.push(msg.t); if (this.mine.length > 12) this.mine.shift(); }
        return null;
      }
      let news = null;
      if (msg.type === 'map') {
        if (msg.hops === 0 && msg.about === this.id) this._distance(msg, now);
        for (const l of msg.links) if (l.id !== msg.id) this.links.set(key(msg.id, l.id), { a: msg.id, b: l.id, m: l.m, at: now });
        if (msg.shift != null && msg.id !== this.id) {
          const at = now - msg.shift * 60e3, old = this.shifts.get(msg.id);
          if (old == null || at - old > 6 * 60e3) { this.shifts.set(msg.id, at); news = 'shift'; }
        }
      }
      if (who == null || who === this.id || msg.clear < MIN_CLEAR) return news;
      if (!this.heard.has(who)) this.heard.set(who, []);
      const list = this.heard.get(who);
      list.push({ t: msg.t, at: now });
      if (list.length > 12) list.shift();
      if (this.id !== RESCUER && this._moved(who, msg, now)) { this.shifts.set(this.id, now); this.alarm = 3; news = 'shift'; }
      return news;
    }

    _distance(msg, now) {
      const theirs = this.heard.get(msg.id) || [], found = [];
      for (const b of theirs) for (const a of this.mine) {
        const d = (SOUND / 2) * (b.t - a - msg.gap) + OWN;
        if (d > -0.5 && d < 40) found.push(Math.max(0, d)); // wrong pairs are seconds off and drop out here
      }
      if (!found.length) return;
      if (!this.trips.has(msg.id)) this.trips.set(msg.id, []);
      const all = this.trips.get(msg.id);
      all.push(Math.min(...found));
      if (all.length > 9) all.shift();
      // believe a distance only when at least two measurements agree
      let best = [];
      for (const x of all) { const near = all.filter((y) => Math.abs(x - y) < 0.4); if (near.length > best.length) best = near; }
      if (best.length >= 2) this.links.set(key(this.id, msg.id), { a: this.id, b: msg.id, m: median(best), at: now, mine: true });
    }

    _moved(who, msg, now) {
      let p = this.paths.get(who);
      if (!p) this.paths.set(who, (p = { base: [], odd: [], calm: [], since: now, touched: 0 }));
      if (msg.type === 'sos' && msg.id === who && msg.response != null) p.touched = now - msg.response * 60e3;
      if (Math.max(p.touched, this.touched) > p.since) { p.base = []; p.odd = []; p.calm = []; p.since = now; } // someone moved the phone, not the rubble
      if (!p.base.length) { p.base.push(msg.path); return false; }
      const alike = median(p.base.map((b) => M.samePath(msg.path, b) || 0));
      p.alike = alike;
      const limit = p.limit = p.calm.length < 3 ? LIMIT_FIRST : Math.min(LIMIT_TOP, Math.min(...p.calm) - MARGIN);
      if (alike >= limit) {
        p.base.push(msg.path); if (p.base.length > 4) p.base.shift();
        p.calm.push(alike); if (p.calm.length > 8) p.calm.shift();
        p.odd = [];
        return false;
      }
      if (p.base.length < 3) { p.base = [msg.path]; return false; }
      if (p.odd.length && (M.samePath(msg.path, p.odd[p.odd.length - 1]) || 0) >= limit) {
        p.base = p.odd.concat([msg.path]); p.odd = [];
        return true; // changed, and the new state is steady
      }
      p.odd = [msg.path];
      return false;
    }

    /** This phone's own measurements as a message, or null when there is nothing to tell. */
    report(now) {
      const gaps = [];
      for (const [who, list] of this.heard) {
        // the shortest gap between hearing and speaking: the two clocks drift least over it
        let gap = Infinity;
        for (const x of list.slice(-4)) for (const t of this.mine.slice(-4)) if (t > x.t && t - x.t < gap && now - x.at < 10 * 60e3) gap = t - x.t;
        if (gap < 1000) gaps.push({ who, gap });
      }
      const links = [...this.links.values()].filter((l) => l.mine).map((l) => ({ id: l.b === this.id ? l.a : l.b, m: l.m }));
      const shifted = this.shifts.get(this.id), shift = shifted == null || now - shifted > 60 * 60e3 ? null : (now - shifted) / 60e3;
      if (!gaps.length && !links.length && shift == null) return null;
      const k = this.turn++, g = gaps.length ? gaps[k % gaps.length] : null;
      const pick = links.length <= 2 ? links : [links[k % links.length], links[(k + 1) % links.length]];
      return { id: this.id, hops: 0, about: g ? g.who : null, gap: g ? g.gap : 0, links: pick, shift };
    }

    distance(a, b) { const l = this.links.get(key(a, b)); return l ? l.m : null; }
  }
  return { Mapper, speaker };
});
