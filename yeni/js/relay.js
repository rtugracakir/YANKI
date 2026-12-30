/*
 * Yankı relay: phones under the rubble pass each other's cards towards the surface.
 * A trapped phone that hears another trapped phone repeats that card between its own
 * beacons, so someone too deep to be heard can still reach a rescuer, phone by phone.
 * Rescuer replies travel back down the same way, and measurements (js/mapper.js) travel up. Pure logic, no audio (browser + Node).
 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./modem.js') : root.YankiModem);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YankiRelay = api;
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';
  const KEEP_MS = 30 * 60e3; // forget a neighbour after 30 min of silence
  const ACK_MEMORY_MS = 90e3; // a reply that comes back by a longer way is our own echo: ignore it
  const ACK_REPEAT_MS = 15e3; // the rescuer sends a reply three times, about 20 s apart: pass each one on

  class Relay {
    constructor(id, mapper) { this.id = id; this.mapper = mapper || null; this.maps = new Map(); this.mapSentAt = 0; this.cards = new Map(); this.acks = new Map(); this.queue = []; this.turn = 0; this.passed = 0; }

    /** Give every decoded message to this. */
    hear(msg, now) {
      if (msg.type === 'ack') {
        if (msg.id === this.id || msg.hops >= M.MAX_HOPS) return;
        const key = msg.id + ':' + msg.code;
        const old = this.acks.get(key);
        if (old && now - old.at < (msg.hops > old.hops ? ACK_MEMORY_MS : ACK_REPEAT_MS)) return;
        this.acks.set(key, { at: now, hops: msg.hops });
        this.queue.push(M.encodeACK({ id: msg.id, code: msg.code, hops: msg.hops + 1 }));
        return;
      }
      if (msg.type === 'map') {
        if (msg.id === this.id || msg.hops >= M.MAX_HOPS) return;
        const old = this.maps.get(msg.id);
        if (old && msg.hops > old.msg.hops && now - old.at < 3 * 60e3) return;
        this.maps.set(msg.id, { msg, at: now, sentAt: old ? old.sentAt : 0, news: msg.shift != null && (!old || old.msg.shift == null) });
        return;
      }
      if (msg.type !== 'sos' || msg.id === this.id || msg.via === this.id) return; // never echo ourselves
      const old = this.cards.get(msg.id);
      // keep the shortest route; accept a longer one only when the short one went quiet
      if (old && msg.hops > old.msg.hops && now - old.at < 3 * 60e3) return;
      this.cards.set(msg.id, { msg, at: now, sentAt: old ? old.sentAt : 0 });
    }

    neighbours(now) { return [...this.cards.values()].filter((c) => now - c.at < KEEP_MS); }

    /** What to send now: a reply on its way down, our own card, or a neighbour's card. */
    next(now, ownPayload, canRelay) {
      this.lastOwn = ownPayload;
      if (this.queue.length) return { kind: 'ack', payload: this.queue.shift() };
      const map = canRelay === false ? null : this._map(now);
      if (map && map.urgent) return this._sendMap(map, now);
      const list = canRelay === false ? [] : this.neighbours(now).filter((c) => c.msg.hops < M.MAX_HOPS);
      const turn = this.turn++ % 3, fresh = list.some((c) => !c.sentAt);
      if (turn === 0 || (!list.length && !map)) return { kind: 'own', payload: ownPayload };
      if (map && ((turn === 2 && !fresh) || !list.length)) return this._sendMap(map, now);
      const crush = (c) => (c.sentAt && c.msg.flags.crush ? 30e3 : 0); // pinned people get their turn sooner
      // never passed on yet: first; then whoever has waited longest
      list.sort((a, b) => (a.sentAt - crush(a)) - (b.sentAt - crush(b)) || b.msg.flags.crush - a.msg.flags.crush);
      const c = list[0];
      c.sentAt = now;
      this.passed++;
      return { kind: 'relay', id: c.msg.id, payload: M.encodeRelay(Object.assign({}, c.msg, { hops: c.msg.hops + 1, via: this.id })) };
    }

    /** The measurement message that has waited longest: our own or a neighbour's. A shift alarm goes first. */
    _map(now) {
      if (this.mapper && this.mapper.alarm > 0) return { urgent: true, own: true };
      // a neighbour's report is worth passing on only when it holds a finished distance or an alarm
      const others = [...this.maps.values()].filter((c) => (c.msg.links.length || c.msg.shift != null) && c.at > c.sentAt && now - c.at < 10 * 60e3).sort((a, b) => b.news - a.news || a.sentAt - b.sentAt);
      if (others[0] && others[0].news) return { urgent: true, card: others[0] };
      if (this.mapper && (!others.length || this.mapSentAt <= others[0].sentAt)) return { own: true };
      return others.length ? { card: others[0] } : null;
    }

    _sendMap(map, now) {
      if (map.own) {
        const report = this.mapper.report(now);
        if (this.mapper.alarm > 0) this.mapper.alarm--;
        this.mapSentAt = now;
        if (report) return { kind: 'map', payload: M.encodeMap(report) };
        return this.next(now, this.lastOwn, true);
      }
      map.card.sentAt = now; map.card.news = false;
      const age = map.card.msg.shift == null ? null : map.card.msg.shift + (now - map.card.at) / 60e3;
      return { kind: 'map', payload: M.encodeMap(Object.assign({}, map.card.msg, { hops: map.card.msg.hops + 1, shift: age })) };
    }
  }
  return { Relay };
});
