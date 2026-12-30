/* Yankı — app logic: profile, SOS beacon + relay, rescuer mode, signal lab. */
(() => {
  'use strict';
  const M = window.YankiModem;
  const S = window.YankiSim;
  const { Relay } = window.YankiRelay;
  const { Mapper } = window.YankiMapper;
  const I18N = window.YANKI_I18N;
  const App = window.YankiApp || null; // set only inside the Android app (android/)
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hex = (id) => '#' + id.toString(16).toUpperCase().padStart(4, '0');
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  const store = {
    get(k, d) { try { const v = localStorage.getItem('yanki.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('yanki.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
  };

  // ------------------------------------------------------------------ i18n
  // ?lang=en or ?lang=tr in the address wins, then the saved choice. The site opens in Turkish, the app in the phone's language.
  const asked = new URLSearchParams(location.search).get('lang');
  let lang = I18N[asked] ? asked : store.get('lang', App && !(navigator.language || 'tr').toLowerCase().startsWith('tr') ? 'en' : 'tr');
  function t(key, vars) {
    let s = (I18N[lang] && I18N[lang][key]) || I18N.en[key] || key;
    if (vars) for (const k in vars) s = s.replace('{' + k + '}', vars[k]);
    return s;
  }
  function applyI18n() {
    document.documentElement.lang = lang;
    $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    renderProfileForm();
    renderSos();
    renderRescueButton();
    renderSurvivors();
    renderOffline();
  }

  // ---------------------------------------------------------------- profile
  function loadProfile() {
    let p = store.get('profile', null);
    if (!p || !p.id) {
      p = { id: 1 + Math.floor(Math.random() * 65534), name: '', blood: 0, people: 1, flags: {} };
      store.set('profile', p);
    }
    return p;
  }
  let profile = loadProfile();

  function describe(m) {
    const parts = [];
    parts.push(m.name ? m.name : t('r_unknown'));
    parts.push(hex(m.id));
    parts.push(`${m.people} ${t('r_people')}`);
    if (m.injured) parts.push(`${m.injured} ${t('r_injured')}`);
    if (m.flags && m.flags.crush) parts.push('⚠ ' + t('f_crush'));
    if (m.blood && m.blood !== '?') parts.push(m.blood);
    M.FLAGS.filter((f) => f !== 'crush' && m.flags && m.flags[f]).forEach((f) => parts.push(t('f_' + f)));
    if (m.battery != null) parts.push(`${t('r_batt')} ${m.battery}%`);
    if (m.hours) parts.push(`${m.hours}${t('l_hours')}`);
    if (m.via != null) parts.push('🔗 ' + hex(m.via));
    return parts.join(' · ');
  }

  function profileAsMessage(extra) {
    return Object.assign({
      id: profile.id,
      name: M.normalizeName(profile.name),
      people: profile.people || 1,
      injured: 0,
      blood: M.BLOOD[profile.blood] || '?',
      battery: battLevel(),
      flags: Object.assign({}, profile.flags),
      hours: 0, via: null,
    }, extra || {});
  }

  function renderProfileForm() {
    const sel = $('#pBlood');
    sel.innerHTML = M.BLOOD.map((b, i) => `<option value="${i}">${i === 0 ? '—' : b}</option>`).join('');
    sel.value = String(profile.blood || 0);
    $('#pName').value = profile.name || '';
    $('#pPeople').value = profile.people || 1;
    $('#pId').textContent = hex(profile.id);
    $('#pFlags').innerHTML = M.FLAGS.filter((f) => f !== 'crush').map((f) =>
      `<label class="chip"><input type="checkbox" value="${f}" ${profile.flags[f] ? 'checked' : ''}>${esc(t('f_' + f))}</label>`).join('');
    renderProfilePreview();
  }
  function readProfileForm() {
    const flags = {};
    $$('#pFlags input').forEach((i) => { flags[i.value] = i.checked; });
    return {
      id: profile.id,
      name: M.normalizeName($('#pName').value),
      blood: Number($('#pBlood').value) || 0,
      people: Math.max(1, Math.min(15, Number($('#pPeople').value) || 1)),
      flags,
    };
  }
  function renderProfilePreview() {
    const p = readProfileForm();
    const saved = profile; profile = p;
    $('#pPreview').textContent = describe(profileAsMessage());
    profile = saved;
  }
  $('#profileForm').addEventListener('input', renderProfilePreview);
  $('#profileForm').addEventListener('submit', (e) => {
    e.preventDefault();
    profile = readProfileForm();
    store.set('profile', profile);
    $('#pName').value = profile.name;
    if (!sos.active) { sos.people = profile.people; renderSos(); }
    const ok = $('#pSaved'); ok.hidden = false; setTimeout(() => { ok.hidden = true; }, 1800);
  });

  // ---------------------------------------------------------------- battery
  let battery = null;
  if (!App && navigator.getBattery) {
    navigator.getBattery().then((b) => { battery = b; b.addEventListener('levelchange', renderSosStats); renderSosStats(); }).catch(() => {});
  }
  const battLevel = () => {
    if (App) { const b = App.battery(); return b < 0 ? null : b; }
    return battery ? Math.round(battery.level * 100) : null;
  };

  // -------------------------------------------------------------- wake lock
  const Wake = {
    lock: null, want: false,
    /** Android app: keep it running for whatever is still on; an SOS comes first. */
    sync() {
      const mode = sos.active ? 'sos' : rescue.active ? 'rescue' : '';
      App.setActive(mode, mode ? t('n_' + mode) : '', t('n_text'));
    },
    async on() {
      this.want = true;
      if (App) { this.sync(); return; }
      try { if ('wakeLock' in navigator) this.lock = await navigator.wakeLock.request('screen'); } catch (e) { /* not allowed */ }
    },
    off() { this.want = false; if (App) { this.sync(); return; } try { if (this.lock) this.lock.release(); } catch (e) { /* ignore */ } this.lock = null; },
  };
  document.addEventListener('visibilitychange', () => { if (!App && document.visibilityState === 'visible' && Wake.want) Wake.on(); });

  // ------------------------------------------------------------ audio engine
  const Audio = {
    ctx: null, stream: null, src: null, proc: null, sink: null, analyser: null,
    worker: null, inlineDec: null, playing: 0, muteUntil: 0, busy: false,
    users: new Set(), listeners: new Set(),

    async ensureCtx() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        this.ctx = new AC();
      }
      if (this.ctx.state !== 'running') { try { await this.ctx.resume(); } catch (e) { /* ignore */ } }
      return this.ctx;
    },

    async startMic(user) {
      this.users.add(user);
      if (this.stream) return true;
      const ctx = await this.ensureCtx();
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
        });
      } catch (e) {
        this.users.delete(user);
        return false;
      }
      this.src = ctx.createMediaStreamSource(this.stream);
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.2;
      this.src.connect(this.analyser);
      this.sink = ctx.createGain();
      this.sink.gain.value = 0;
      this.sink.connect(ctx.destination);
      this._initDecoder(ctx.sampleRate);
      const handle = (block) => {
        // our own broadcast is heard too: its timing is needed to measure distances
        this._feed(Float32Array.from(block), this.playing > 0 || ctx.currentTime <= this.muteUntil);
      };
      try {
        // preferred: AudioWorklet (audio thread)
        await ctx.audioWorklet.addModule('js/capture-worklet.js');
        this.proc = new AudioWorkletNode(ctx, 'yanki-capture');
        this.proc.port.onmessage = (e) => handle(e.data);
      } catch (e) {
        // fallback for older browsers
        this.proc = ctx.createScriptProcessor(4096, 1, 1);
        this.proc.onaudioprocess = (ev) => handle(ev.inputBuffer.getChannelData(0));
      }
      this.src.connect(this.proc);
      this.proc.connect(this.sink);
      return true;
    },

    stopMic(user) {
      this.users.delete(user);
      if (this.users.size || !this.stream) return;
      try { this.proc.disconnect(); this.src.disconnect(); this.sink.disconnect(); this.analyser.disconnect(); } catch (e) { /* ignore */ }
      this.stream.getTracks().forEach((tr) => tr.stop());
      if (this.worker) this.worker.terminate();
      this.stream = this.src = this.proc = this.sink = this.analyser = this.worker = this.inlineDec = null;
    },

    _initDecoder(sr) {
      sosMap.resetClock(); rescue.map.resetClock();
      const inline = () => { this.worker = null; this.inlineDec = new M.Decoder(sr); };
      try {
        this.worker = new Worker('js/decoder-worker.js');
        this.worker.onmessage = (e) => this._emit(e.data);
        this.worker.onerror = inline;
        this.worker.postMessage({ cmd: 'init', sampleRate: sr });
      } catch (e) { inline(); }
    },

    _feed(buf, own) {
      if (this.worker) this.worker.postMessage({ cmd: 'samples', data: buf, own }, [buf.buffer]);
      else if (this.inlineDec) {
        this.inlineDec.push(buf, own).forEach((msg) => this._emit({ type: 'msg', msg }));
        this._emit({ type: 'level', level: this.inlineDec.level });
      }
    },

    _emit(d) { this.listeners.forEach((fn) => fn(d)); },

    async play(payload) {
      const ctx = await this.ensureCtx();
      const data = M.synthesize(payload, ctx.sampleRate, 0.95);
      const buf = ctx.createBuffer(1, data.length, ctx.sampleRate);
      buf.getChannelData(0).set(data);
      const node = ctx.createBufferSource();
      node.buffer = buf;
      node.connect(ctx.destination);
      this.playing++;
      return new Promise((resolve) => {
        node.onended = () => {
          this.playing = Math.max(0, this.playing - 1);
          this.muteUntil = ctx.currentTime + 0.6;
          resolve();
        };
        node.start();
      });
    },
  };

  Audio.listeners.add((d) => {
    if (d.type === 'level') { Audio.busy = !!d.level.busy; onLevel(d.level); }
    if (d.type === 'msg') onMessage(d.msg);
  });

  function onMessage(msg) {
    if (sos.active) sosMap.hear(msg, Date.now());
    if (rescue.active) {
      const news = rescue.map.hear(msg, Date.now());
      if (news === 'shift') shiftAlarm(msg.id);
      if (msg.type === 'map') renderMap();
    }
    if (msg.own) return; // only timed, never treated as someone else's message
    if (sos.active && sos.relayOn) {
      const queued = relay.queue.length;
      relay.hear(msg, Date.now());
      if (relay.queue.length > queued && sos.phase === 'wait') { // a rescuer's reply for someone deeper goes first
        clearTimeout(sos.timer);
        const iv = 1000 + Math.random() * 3000;
        sos.nextAt = Date.now() + iv;
        sos.timer = setTimeout(sosLoop, iv);
      }
      renderRelay();
    }
    if (msg.type === 'ack' && sos.active && (msg.id === profile.id || msg.id === 0)) {
      sos.lastAck = { code: msg.code, at: Date.now() };
      if (navigator.vibrate) navigator.vibrate([300, 120, 300, 120, 300]);
      if (App) App.heard(t('s_heard'), t('ack_' + msg.code));
      renderAck();
    }
    if (msg.type === 'sos' && rescue.active) {
      const prev = rescue.survivors[msg.id];
      const now = Date.now();
      const direct = msg.hops === 0;
      // a relayed card carries a shortened name: keep the full one if we already have it
      const name = prev && prev.name && prev.name.startsWith(msg.name) ? prev.name : msg.name;
      rescue.survivors[msg.id] = Object.assign({}, prev || { firstSeen: now, count: 0, bestDb: -120, rescued: false }, {
        id: msg.id, name, hops: msg.hops, via: msg.via, response: msg.response, people: msg.people, injured: msg.injured, blood: msg.blood,
        battery: msg.battery, flags: msg.flags, hours: msg.hours, lastSeen: now,
        heardDirect: direct || !!(prev && prev.heardDirect),
        lastDb: msg.dbfs, lastSnr: msg.snrDb, combined: msg.combined,
      });
      const s = rescue.survivors[msg.id];
      s.count++;
      if (direct) s.bestDb = Math.max(s.bestDb, msg.dbfs);
      store.set('survivors', rescue.survivors);
      if (navigator.vibrate) navigator.vibrate(prev ? 80 : [200, 80, 200]);
      renderSurvivors(msg.id);
    }
  }

  // -------------------------------------------------------------------- SOS
  const sos = {
    active: false, timer: null, tick: null, sent: 0, phase: 'idle', nextAt: 0, lastAck: null,
    startedAt: null, people: profile.people || 1, injured: 0, crush: false,
    listen: store.get('sosListen', !isIOS), flash: store.get('sosFlash', false),
    relayOn: store.get('sosRelay', true), lastTouch: 0, askedAt: 0,
  };
  const sosMap = new Mapper(profile.id);
  const relay = new Relay(profile.id, sosMap);
  const ASK_AFTER = 10 * 60e3; // ask "are you awake?" after 10 min without a touch
  $('#oListen').checked = sos.listen;
  $('#oFlash').checked = sos.flash;
  $('#oRelay').checked = sos.relayOn;

  function sosPayload() {
    const flags = Object.assign({}, profile.flags, { crush: sos.crush });
    const hours = sos.startedAt ? Math.floor((Date.now() - sos.startedAt) / 3.6e6) : 0;
    return M.encodeSOS({
      id: profile.id, people: sos.people, injured: sos.injured, blood: profile.blood,
      battery: battLevel(), flags, name: profile.name, hours,
      response: sos.lastTouch ? (Date.now() - sos.lastTouch) / 60e3 : null,
    });
  }

  function nextInterval() {
    const b = battLevel();
    const base = b == null ? 10 : b < 15 ? 40 : b < 30 ? 20 : 10;
    return (base + Math.random() * 10) * 1000; // jitter avoids repeated collisions between beacons
  }

  async function sosLoop() {
    if (!sos.active) return;
    if (sos.listen && Audio.stream && Audio.busy && Date.now() - sos.nextAt < 15000) { // another phone is speaking: let it finish, but never wait more than 15 s
      sos.timer = setTimeout(sosLoop, 500 + Math.random() * 2000);
      return;
    }
    const b = battLevel();
    const turn = relay.next(Date.now(), sosPayload(), sos.relayOn && (b == null || b >= 15));
    sos.phase = 'tx';
    sos.kind = turn.kind;
    renderSos();
    renderRelay();
    if (sos.flash) $('#flash').hidden = false;
    try { await Audio.play(turn.payload); } catch (e) { /* audio failed; retry next cycle */ }
    $('#flash').hidden = true;
    if (!sos.active) return;
    sos.sent++;
    sos.phase = 'wait';
    const iv = nextInterval();
    sos.nextAt = Date.now() + iv;
    renderSos();
    sos.timer = setTimeout(sosLoop, iv);
  }

  async function startSOS() {
    await Audio.ensureCtx(); // must happen inside the tap
    sos.active = true;
    sos.sent = 0;
    sos.lastAck = null;
    sos.lastTouch = Date.now();
    sos.nextAt = Date.now();
    sos.askedAt = 0;
    sos.startedAt = store.get('sosStartedAt', null) || Date.now();
    store.set('sosStartedAt', sos.startedAt);
    renderAck();
    Wake.on();
    $('#sosWarn').hidden = true;
    if (sos.listen) {
      const ok = await Audio.startMic('sos');
      if (!ok) { $('#sosWarn').textContent = t('s_mic_denied'); $('#sosWarn').hidden = false; }
    }
    sos.tick = setInterval(() => { renderSosStats(); renderSosSub(); checkAwake(); }, 1000);
    sosLoop();
  }

  // The Android app calls this every 2 s, so a slowed-down page timer cannot delay the SOS
  window.yankiTick = () => {
    if (!sos.active) return;
    if (sos.phase === 'wait' && Date.now() > sos.nextAt + 1500) { clearTimeout(sos.timer); sosLoop(); }
    checkAwake();
  };

  function stopSOS() {
    sos.active = false;
    clearTimeout(sos.timer);
    clearInterval(sos.tick);
    Wake.off();
    Audio.stopMic('sos');
    sos.startedAt = null;
    store.set('sosStartedAt', null);
    sos.phase = 'idle';
    $('#flash').hidden = true;
    $('#awake').hidden = true;
    renderSos();
  }

  // Awake check: any touch counts. The time since the last touch goes out with the card,
  // so a rescuer can see who has stopped responding.
  function touched() { sos.lastTouch = sosMap.touched = Date.now(); sos.askedAt = 0; $('#awake').hidden = true; }
  document.addEventListener('pointerdown', () => { if (sos.active) touched(); });
  function checkAwake() {
    const now = Date.now();
    if (!sos.active || now - sos.lastTouch < ASK_AFTER) return;
    $('#awake').hidden = false;
    if (now - sos.askedAt > 2 * 60e3) {
      sos.askedAt = now;
      if (navigator.vibrate) navigator.vibrate([400, 200, 400]);
    }
  }
  function renderRelay() {
    const n = sos.relayOn ? relay.neighbours(Date.now()).length : 0;
    $('#relayInfo').hidden = !sos.active || !n;
    $('#relayInfo').textContent = '🔗 ' + t('s_relay_info', { n, m: relay.passed });
  }

  $('#sosBtn').addEventListener('click', () => {
    if (!sos.active) startSOS();
    else if (confirm(t('s_confirm_stop'))) stopSOS();
  });
  $$('[data-step]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.step;
    sos[k] = Math.max(k === 'people' ? 1 : 0, Math.min(15, sos[k] + Number(b.dataset.d)));
    if (sos.injured > sos.people) sos.injured = sos.people;
    renderSos();
  }));
  $('#cCrush').addEventListener('change', (e) => { sos.crush = e.target.checked; renderSos(); });
  $('#oListen').addEventListener('change', async (e) => {
    sos.listen = e.target.checked; store.set('sosListen', sos.listen);
    if (sos.active) { if (sos.listen) await Audio.startMic('sos'); else Audio.stopMic('sos'); }
  });
  $('#oRelay').addEventListener('change', (e) => { sos.relayOn = e.target.checked; store.set('sosRelay', sos.relayOn); renderRelay(); });
  $('#oFlash').addEventListener('change', (e) => { sos.flash = e.target.checked; store.set('sosFlash', sos.flash); });

  function renderSosSub() {
    let sub = '';
    if (sos.phase === 'wait') {
      const s = Math.max(0, Math.ceil((sos.nextAt - Date.now()) / 1000));
      sub = t('s_wait', { s });
    }
    $('#sosSub').textContent = sub;
  }
  function renderSosStats() {
    $('#stSent').textContent = sos.sent;
    const b = battLevel();
    $('#stBatt').textContent = b == null ? '—' : b + '%';
    if (sos.startedAt && sos.active) {
      const m = Math.floor((Date.now() - sos.startedAt) / 60000);
      $('#stActive').textContent = `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
    } else $('#stActive').textContent = '0:00';
  }
  function renderSos() {
    const view = $('#view-sos');
    view.classList.toggle('active', sos.active);
    view.classList.toggle('tx', sos.phase === 'tx');
    $('#sosState').textContent = !sos.active ? t('s_ready') : sos.phase === 'tx' ? t(sos.kind === 'own' ? 's_tx' : sos.kind === 'map' ? 's_tx_map' : 's_tx_relay') : (sos.listen && Audio.stream ? t('s_listen') : t('s_ready'));
    $('#sosBtn').textContent = sos.active ? t('s_stop') : t('s_start');
    $('#cPeople').textContent = sos.people;
    $('#cInjured').textContent = sos.injured;
    $('#cCrush').checked = sos.crush;
    const msg = M.parsePayload(sosPayload());
    $('#sosPreview').textContent = '📡 ' + describe(msg);
    renderSosSub();
    renderSosStats();
    renderAck();
    renderRelay();
  }
  function renderAck() {
    const a = sos.lastAck;
    $('#ackBanner').hidden = !a;
    if (!a) return;
    $('#ackText').textContent = t('ack_' + a.code) === 'ack_' + a.code ? '#' + a.code : t('ack_' + a.code);
    $('#ackTime').textContent = new Date(a.at).toLocaleTimeString();
  }

  // ---------------------------------------------------------------- rescuer
  const rescue = { map: new Mapper(0), active: false, survivors: store.get('survivors', {}), hist: [], raf: 0 };

  function renderRescueButton() {
    $('#rescueBtn').textContent = rescue.active ? t('r_stop') : t('r_start');
    if (!rescue.active) {
      $('#meterVal').textContent = t('r_none');
      $('#meterDb').textContent = '';
      $('#meterTrend').textContent = '';
      $('#meterBar').style.width = '0';
    }
  }

  $('#rescueBtn').addEventListener('click', async () => {
    if (rescue.active) {
      rescue.active = false;
      cancelAnimationFrame(rescue.raf);
      Audio.stopMic('rescue');
      Wake.off();
      renderRescueButton();
      return;
    }
    const ok = await Audio.startMic('rescue');
    if (!ok) { $('#rescueWarn').textContent = t('r_mic_needed'); $('#rescueWarn').hidden = false; return; }
    $('#rescueWarn').hidden = true;
    rescue.active = true;
    Wake.on();
    renderRescueButton();
    drawWaterfall();
  });

  function onLevel(level) {
    if (!rescue.active) return;
    const now = Date.now();
    const pct = Math.max(0, Math.min(100, ((level.snrDb - 8) / 32) * 100));
    $('#meterBar').style.width = (level.present ? pct : Math.min(pct, 12)) + '%';
    if (level.present) {
      rescue.hist.push([now, level.dbfs]);
      $('#meterVal').textContent = `SNR ${level.snrDb.toFixed(0)} dB`;
      $('#meterDb').textContent = `${level.dbfs.toFixed(0)} dBFS`;
    } else {
      $('#meterVal').textContent = t('r_none');
      $('#meterDb').textContent = '';
    }
    rescue.hist = rescue.hist.filter(([ts]) => now - ts < 3000);
    const recent = rescue.hist.filter(([ts]) => now - ts < 1500).map(([, d]) => d);
    const older = rescue.hist.filter(([ts]) => now - ts >= 1500).map(([, d]) => d);
    const tr = $('#meterTrend');
    if (recent.length > 3 && older.length > 3) {
      const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
      const diff = avg(recent) - avg(older);
      tr.className = 'trend ' + (diff > 2 ? 'up' : diff < -2 ? 'down' : '');
      tr.textContent = diff > 2 ? t('r_closer') : diff < -2 ? t('r_farther') : t('r_steady');
    } else if (!level.present) { tr.textContent = ''; tr.className = 'trend'; }
  }

  function heat(v) { // 0..1 → dark blue → cyan → yellow → white
    const stops = [[0, 0, 0], [10, 30, 90], [0, 150, 200], [250, 220, 60], [255, 255, 255]];
    const x = Math.max(0, Math.min(0.999, v)) * (stops.length - 1);
    const i = Math.floor(x), f = x - i, a = stops[i], b = stops[i + 1];
    return `rgb(${a[0] + (b[0] - a[0]) * f | 0},${a[1] + (b[1] - a[1]) * f | 0},${a[2] + (b[2] - a[2]) * f | 0})`;
  }

  function drawWaterfall() {
    const cv = $('#waterfall'), g = cv.getContext('2d');
    const data = new Uint8Array(1024);
    const step = () => {
      if (!rescue.active || !Audio.analyser) return;
      const binHz = Audio.ctx.sampleRate / Audio.analyser.fftSize;
      Audio.analyser.getByteFrequencyData(data);
      g.drawImage(cv, -2, 0);
      const lo = 600, hi = 3400, H = cv.height;
      for (let y = 0; y < H; y++) {
        const f = hi - ((hi - lo) * y) / H;
        const v = data[Math.round(f / binHz)] / 255;
        g.fillStyle = heat(Math.pow(v, 1.6));
        g.fillRect(cv.width - 2, y, 2, 1);
      }
      rescue.raf = requestAnimationFrame(step);
    };
    step();
  }

  function ago(ms) {
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    return `${Math.floor(s / 3600)}h`;
  }

  const span = (min) => (min < 60 ? min + ' ' + t('u_min') : min / 60 + ' ' + t('u_hour'));
  function viaName(id) { const v = rescue.survivors[id]; return v && v.name ? `${v.name} ${hex(id)}` : hex(id); }

  const metres = (m) => (Math.round(m * 2) / 2).toLocaleString(lang === 'tr' ? 'tr-TR' : 'en-GB');
  function nearest(id) {
    const near = [...rescue.map.links.values()].filter((l) => l.a === id || l.b === id)
      .map((l) => ({ id: l.a === id ? l.b : l.a, m: l.m })).sort((a, b) => a.m - b.m);
    return near.length ? `<div class="sv-near">📏 ${esc(near.map((n) => t('m_near', { id: viaName(n.id), m: metres(n.m) })).join(' · '))}</div>` : '';
  }

  // Map of the rubble: you on top, below you the phones by the number of relays they needed
  function renderMap() {
    const people = Object.values(rescue.survivors).filter((s) => !s.rescued), box = $('#rubbleMap');
    $('#mapCard').hidden = !people.length;
    if (!people.length) return;
    const pos = { 0: [180, 26] }, levels = {};
    people.forEach((s) => { (levels[s.hops || 0] = levels[s.hops || 0] || []).push(s); });
    const rows = Object.keys(levels).map(Number).sort((a, b) => a - b);
    rows.forEach((h, r) => levels[h].forEach((s, i) => { pos[s.id] = [(360 * (i + 1)) / (levels[h].length + 1), 112 + r * 92]; }));
    const lines = {}, line = (a, b, m) => { if (pos[a] && pos[b]) { const k = [a, b].sort().join('-'); if (m != null || !lines[k]) lines[k] = { a, b, m }; } };
    people.forEach((s) => line(s.id, s.via == null ? 0 : s.via, null));
    rescue.map.links.forEach((l) => line(l.a, l.b, l.m));
    const moved = (id) => { const at = rescue.map.shifts.get(id); return at != null && Date.now() - at < 30 * 60e3; };
    box.setAttribute('viewBox', `0 0 360 ${132 + rows.length * 92 - 60}`);
    box.innerHTML = Object.values(lines).map(({ a, b, m }) => {
      const [x1, y1] = pos[a], [x2, y2] = pos[b];
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${m == null ? 'guess' : ''}"/>` + (m == null ? '' :
        `<rect x="${(x1 + x2) / 2 - 30}" y="${(y1 + y2) / 2 - 11}" width="60" height="22" rx="11"/><text class="m" x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 + 5}">~${metres(m)} m</text>`);
    }).join('') + `<circle cx="180" cy="26" r="16" class="you"/><text x="204" y="31" class="l">${esc(t('m_me'))}</text>` + people.map((s) => {
      const [x, y] = pos[s.id];
      return `<circle cx="${x}" cy="${y}" r="16" class="${moved(s.id) ? 'moved' : s.flags && s.flags.crush ? 'crush' : ''}"/><text x="${x + 22}" y="${y + 5}" class="l">${esc((s.name || hex(s.id)).slice(0, 10))}</text>`;
    }).join('');
  }

  function shiftAlarm(id) {
    $('#shiftText').textContent = t('m_shift_text', { id: viaName(id) });
    $('#shiftTime').textContent = new Date().toLocaleTimeString();
    $('#shiftAlarm').hidden = false;
    if (navigator.vibrate) navigator.vibrate([800, 200, 800, 200, 800]);
    if (App) App.heard(t('m_shift'), t('m_shift_text', { id: viaName(id) }));
    renderMap();
  }
  $('#shiftOk').addEventListener('click', () => { $('#shiftAlarm').hidden = true; });

  function renderSurvivors(highlightId) {
    const list = Object.values(rescue.survivors).sort((a, b) =>
      (a.rescued - b.rescued) || ((b.flags && b.flags.crush ? 1 : 0) - (a.flags && a.flags.crush ? 1 : 0)) || ((b.response >= 45 ? 1 : 0) - (a.response >= 45 ? 1 : 0)) || (b.lastSeen - a.lastSeen));
    $('#survCount').textContent = list.filter((s) => !s.rescued).length;
    $('#survEmpty').hidden = list.length > 0;
    const acks = [1, 2, 3, 4, 5].map((c) => `<option value="${c}">${esc(t('ack_' + c))}</option>`).join('');
    $('#survivors').innerHTML = list.map((s) => {
      const conds = M.FLAGS.filter((f) => f !== 'crush' && s.flags && s.flags[f]).map((f) => `<span class="fact hot">${esc(t('f_' + f))}</span>`).join('');
      return `<article class="survivor ${s.rescued ? 'rescued' : ''} ${s.flags && s.flags.crush ? 'crush' : ''}" data-id="${s.id}">
        <div class="sv-head"><span class="sv-name">${esc(s.name || t('r_unknown'))}</span><span class="sv-id">${hex(s.id)}</span></div>
        ${s.flags && s.flags.crush && !s.rescued ? `<div class="sv-warn">⚠ ${esc(t('r_crush_warn'))}</div>` : ''}
        <div class="sv-facts">
          <span class="fact">👥 ${s.people} ${esc(t('r_people'))}</span>
          ${s.injured ? `<span class="fact hot">🩹 ${s.injured} ${esc(t('r_injured'))}</span>` : ''}
          ${s.blood && s.blood !== '?' ? `<span class="fact">🩸 ${esc(s.blood)}</span>` : ''}
          ${conds}
          ${s.battery != null ? `<span class="fact ${s.battery < 20 ? 'hot' : ''}">🔋 ${s.battery}%</span>` : ''}
          <span class="fact">⏱ ${s.hours}${esc(t('l_hours'))} ${esc(t('r_trapped'))}</span>
          ${s.response != null ? `<span class="fact ${s.response >= 45 ? 'hot' : ''}">${s.response >= 45 ? '⚠' : '👆'} ${esc(t(s.response >= 45 ? 'r_no_touch' : 'r_touch', { t: span(s.response) }))}</span>` : ''}
        </div>
        ${nearest(s.id)}${s.via != null && !s.rescued ? `<div class="sv-via">🔗 ${esc(t('r_via', { id: viaName(s.via), n: s.hops }))}</div>` : ''}
        <div class="sv-meta">${esc(t('r_heard'))} ${s.count}${esc(t('r_times'))} · ${ago(Date.now() - s.lastSeen)} ${esc(t('r_ago'))} · ${esc(t('r_signal'))} ${s.lastDb} dBFS${s.heardDirect ? ` (best ${s.bestDb})` : ''}${s.combined > 1 ? ' · ' + esc(t('r_combined', { n: s.combined })) : ''}</div>
        ${s.rescued ? `<div class="sv-meta">✅ ${esc(t('r_rescued_done'))}</div>` : `<div class="sv-reply">
          <select aria-label="${esc(t('r_reply'))}">${acks}</select>
          <button type="button" class="primary" data-act="reply">${esc(t('r_reply'))}</button>
          <button type="button" class="ghost" data-act="rescued">${esc(t('r_rescued'))}</button>
        </div>`}
      </article>`;
    }).join('');
    renderMap();
    if (highlightId != null) {
      const el = $(`.survivor[data-id="${highlightId}"]`);
      if (el) el.style.animation = 'pop .4s ease-out';
    }
  }

  // A reply can meet another phone's message on the way, so it waits for silence and goes out three times
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const replies = {};
  async function sendReply(id, code) {
    const payload = M.encodeACK({ id, code }), job = (replies[id] = {});
    const once = async () => {
      for (let w = 0; w < 20 && rescue.active && Audio.busy; w++) await pause(500);
      if (replies[id] === job) await Audio.play(payload);
    };
    await once();
    (async () => { for (let n = 0; n < 2; n++) { await pause(18000 + Math.random() * 5000); if (!rescue.active || replies[id] !== job) return; await once(); } })();
  }

  $('#survivors').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const card = btn.closest('.survivor');
    const id = Number(card.dataset.id);
    if (btn.dataset.act === 'rescued') {
      rescue.survivors[id].rescued = true;
      store.set('survivors', rescue.survivors);
      renderSurvivors();
      return;
    }
    const code = Number(card.querySelector('select').value);
    btn.disabled = true; btn.textContent = t('r_sending');
    await sendReply(id, code);
    btn.textContent = t('r_sent');
    setTimeout(() => { btn.disabled = false; btn.textContent = t('r_reply'); }, 1500);
  });

  $('#replyAll').addEventListener('click', async (e) => {
    const b = e.target; b.disabled = true;
    await sendReply(0, 1);
    b.disabled = false;
  });

  $('#clearList').addEventListener('click', () => {
    if (!confirm(t('r_confirm_clear'))) return;
    rescue.map = new Mapper(0); $('#shiftAlarm').hidden = true;
    rescue.survivors = {}; store.set('survivors', {}); renderSurvivors();
  });

  $('#exportCsv').addEventListener('click', () => {
    const head = ['id', 'name', 'people', 'injured', 'crush', 'blood', 'conditions', 'battery', 'hours_trapped', 'first_heard', 'last_heard', 'times_heard', 'best_dbfs', 'rescued', 'minutes_since_touch', 'heard_directly', 'relayed_by', 'hops'];
    const rows = Object.values(rescue.survivors).map((s) => [
      hex(s.id), s.name, s.people, s.injured, s.flags && s.flags.crush ? 'yes' : 'no', s.blood,
      M.FLAGS.filter((f) => f !== 'crush' && s.flags && s.flags[f]).join(';'),
      s.battery == null ? '' : s.battery, s.hours, new Date(s.firstSeen).toISOString(), new Date(s.lastSeen).toISOString(),
      s.count, s.heardDirect ? s.bestDb : '', s.rescued ? 'yes' : 'no',
      s.response == null ? '' : s.response, s.heardDirect ? 'yes' : 'no', s.via == null ? '' : hex(s.via), s.hops || 0,
    ]);
    const csv = [head].concat(rows).map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const file = `yanki-survivors-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
    if (App) { App.saveCsv(file, '\uFEFF' + csv); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
    a.download = file;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });

  setInterval(() => { if (location.hash === '#rescue' && Object.keys(rescue.survivors).length) renderSurvivorsMeta(); }, 5000);
  function renderSurvivorsMeta() { if (!document.querySelector('.sv-reply select:focus')) renderSurvivors(); }

  // -------------------------------------------------------------------- lab
  const snrEl = $('#snr'), repsEl = $('#reps');
  snrEl.addEventListener('input', () => { $('#snrVal').textContent = snrEl.value; });
  repsEl.addEventListener('input', () => { $('#repsVal').textContent = repsEl.value; });

  function labPayload(id) {
    return M.encodeSOS({
      id: id == null ? profile.id : id, people: 3, injured: 1, blood: profile.blood || 7, battery: 38,
      flags: Object.assign({ diabetes: true }, profile.flags, { crush: true }), name: profile.name || 'AYŞE', hours: 14,
    });
  }

  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const ur = re[i + k], ui = im[i + k];
          const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
          const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
          re[i + k] = ur + vr; im[i + k] = ui + vi;
          re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
          const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
        }
      }
    }
  }

  function drawSpectrogram(x, sr) {
    const cv = $('#labSpec'), g = cv.getContext('2d');
    const N = 1024, W = cv.width, H = cv.height, lo = 600, hi = 3400;
    const hop = Math.max(256, Math.floor((x.length - N) / W));
    const cols = [];
    let max = -1e9;
    for (let c = 0; c < W; c++) {
      const off = c * hop;
      if (off + N > x.length) break;
      const re = new Float64Array(N), im = new Float64Array(N);
      for (let i = 0; i < N; i++) re[i] = x[off + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
      fft(re, im);
      const col = new Float32Array(H);
      for (let y = 0; y < H; y++) {
        const f = hi - ((hi - lo) * y) / H, b = Math.round((f * N) / sr);
        col[y] = 10 * Math.log10(re[b] * re[b] + im[b] * im[b] + 1e-12);
        if (col[y] > max) max = col[y];
      }
      cols.push(col);
    }
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    const cw = W / cols.length;
    cols.forEach((col, c) => {
      for (let y = 0; y < H; y++) {
        g.fillStyle = heat((col[y] - (max - 45)) / 45);
        g.fillRect(c * cw, y, Math.ceil(cw), 1);
      }
    });
  }

  function runTrial(seed) {
    const srTx = 44100, srRx = 48000;
    const frame = M.synthesize(labPayload(), srTx, 0.5);
    const rx = S.channel(frame, {
      snrDb: Number(snrEl.value), reps: Number(repsEl.value), gapSec: 3,
      useReverb: $('#labReverb').checked, muffleHz: $('#labMuffle').checked ? 1000 : 0, srTx, srRx, amp: 0.5, seed,
    });
    const dec = new M.Decoder(srRx);
    let got = null;
    for (let i = 0; i < rx.length && !got; i += 4096) {
      const ev = dec.push(rx.subarray(i, i + 4096));
      if (ev.length) got = ev[0];
    }
    if (!got) { const ev = dec.push(new Float32Array(srRx)); if (ev.length) got = ev[0]; }
    return { rx, srRx, got };
  }

  $('#labRun').addEventListener('click', () => {
    const out = $('#labResult');
    out.textContent = '…';
    setTimeout(() => {
      const { rx, srRx, got } = runTrial((Math.random() * 4294967296) >>> 0);
      drawSpectrogram(rx, srRx);
      out.innerHTML = got
        ? `<div class="good">${esc(t('l_ok'))}</div><p class="preview">${esc(describe(got))}</p><small class="muted">in-band SNR after filtering: ${got.snrDb} dB${got.combined > 1 ? ' · ' + esc(t('r_combined', { n: got.combined })) : ''}</small>`
        : `<div class="bad">${esc(t('l_fail'))}</div>`;
    }, 30);
  });

  $('#labBench').addEventListener('click', (e) => {
    const btn = e.target, out = $('#labResult'), n = 20;
    let ok = 0, i = 0;
    btn.disabled = true;
    const next = () => {
      if (i >= n) { btn.disabled = false; return; }
      const r = runTrial((Math.random() * 4294967296) >>> 0);
      if (r.got) ok++;
      i++;
      out.innerHTML = `<div class="${ok === i ? 'good' : 'bad'}">${esc(t('l_rate', { ok, n: i }))}${i < n ? ' …' : ''}</div>`;
      setTimeout(next, 0);
    };
    next();
  });

  // Shift demo: the real decoder listens to the same phone seven times; the debris moves after the fourth
  $('#shiftRun').addEventListener('click', (e) => {
    const btn = e.target, out = $('#shiftResult'), sr = 16000, rnd = () => Math.random();
    btn.disabled = true; out.innerHTML = '';
    const lab = new Mapper(1);
    let taps = Array.from({ length: 12 }, () => [0.0008 + rnd() * 0.03, (rnd() < 0.5 ? -1 : 1) * (0.2 + 0.4 * rnd())]);
    let i = 0;
    const step = () => {
      if (i === 4) {
        taps = taps.map(([d, a], k) => (k % 3 ? [d, a] : [Math.max(0.0006, d + ((rnd() < 0.5 ? -1 : 1) * (0.2 + 0.4 * rnd())) / 343), a]));
        out.insertAdjacentHTML('beforeend', `<div class="moved-line">${esc(t('d_moved'))}</div>`);
      }
      const x = M.synthesize(M.encodeSOS({ id: 2, people: 1, blood: 1, battery: 90 - i * 7, flags: {}, name: 'MEHMET', hours: i, response: 60 }), sr, 0.5);
      const y = new Float32Array(8.5 * sr), t0 = Math.round((0.5 + rnd() * 0.3) * sr);
      const add = (d, a) => { const o = t0 + Math.round(d * sr); for (let k = 0; k < x.length; k++) y[o + k] += a * x[k]; };
      add(0, 1); taps.forEach(([d, a]) => add(d, a));
      const rng = S.makeRng((rnd() * 4294967296) >>> 0), sigma = Math.sqrt(0.125 / Math.pow(10, Number(snrEl.value) / 10) / 3);
      for (let k = 0; k < y.length; k++) y[k] += sigma * rng.gauss();
      const got = new M.Decoder(sr).push(y)[0];
      const news = got ? lab.hear(got, Date.now() + i * 60e3) : null;
      const link = lab.paths.get(2) || {}, like = link.alike, pc = !got ? 0 : like == null ? 100 : Math.round(like * 100);
      out.insertAdjacentHTML('beforeend', `<div class="like"><span>${esc(t('d_msg', { n: i + 1 }))}</span><i><b class="${like != null && like < link.limit ? 'low' : ''}" style="width:${pc}%"></b></i><span>${got ? '%' + pc : '✗'}</span></div>`);
      if (news === 'shift') out.insertAdjacentHTML('beforeend', `<div class="bad">⚠ ${esc(t('m_shift'))}</div>`);
      if (++i < 7) setTimeout(step, 250); else btn.disabled = false;
    };
    setTimeout(step, 50);
  });

  // Chain demo: every hop is a real encode → channel → decode → relay with the real code
  $('#chainRun').addEventListener('click', (e) => {
    const btn = e.target, out = $('#chainResult'), dots = $$('#chain .node');
    btn.disabled = true;
    out.textContent = '';
    dots.forEach((d) => { d.className = 'node'; });
    dots[0].classList.add('ok');
    const srTx = 44100, srRx = 48000, reps = 4;
    let payload = M.encodeSOS({ id: 0xa11, people: 2, injured: 1, blood: 7, battery: 38, flags: { crush: true }, name: 'AYŞE', hours: 14, response: 60 });
    let i = 1;
    const hop = () => {
      const rx = S.channel(M.synthesize(payload, srTx, 0.5), {
        snrDb: Number(snrEl.value), reps, gapSec: 1.5, useReverb: $('#labReverb').checked,
        muffleHz: $('#labMuffle').checked ? 1000 : 0, srTx, srRx, amp: 0.5, seed: (Math.random() * 4294967296) >>> 0,
      });
      const dec = new M.Decoder(srRx);
      let got = null;
      for (let k = 0; k < rx.length && !got; k += 4096) got = dec.push(rx.subarray(k, k + 4096))[0] || null;
      if (!got) {
        dots[i].classList.add('bad');
        out.innerHTML = `<div class="bad">${esc(t('c_fail', { n: i }))}</div>`;
        btn.disabled = false;
        return;
      }
      dots[i].classList.add('ok');
      if (i === dots.length - 1) {
        out.innerHTML = `<div class="good">${esc(t('c_ok', { n: got.hops }))}</div><p class="preview">${esc(describe(got))}</p>`;
        btn.disabled = false;
        return;
      }
      const r = new Relay(0xa11 + i);
      r.hear(got, Date.now());
      r.turn = 1;
      payload = r.next(Date.now(), null).payload;
      i++;
      setTimeout(hop, 350);
    };
    setTimeout(hop, 350);
  });

  $('#labPlay').addEventListener('click', async (e) => {
    e.target.disabled = true;
    await Audio.play(labPayload());
    e.target.disabled = false;
  });
  $('#labPlayAck').addEventListener('click', async (e) => {
    e.target.disabled = true;
    await Audio.play(M.encodeACK({ id: profile.id, code: 1 }));
    e.target.disabled = false;
  });

  // ------------------------------------------------------------ navigation
  const VIEWS = ['home', 'sos', 'rescue', 'profile', 'lab'];
  function route() {
    const v = (location.hash || '#home').slice(1);
    const cur = VIEWS.includes(v) ? v : 'home';
    VIEWS.forEach((n) => { $('#view-' + n).hidden = n !== cur; });
    $$('.tabbar a').forEach((a) => a.classList.toggle('on', a.dataset.tab === cur));
    if (cur === 'sos') renderSos();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);

  $('#langBtn').addEventListener('click', () => {
    lang = lang === 'tr' ? 'en' : 'tr';
    store.set('lang', lang);
    applyI18n();
  });

  // ---------------------------------------------------------------- offline
  function renderOffline() {
    const el = $('#offlineState');
    $('#getApp').hidden = !!App || isIOS;
    if (App) { el.textContent = '✓ ' + t('app_ready'); return; }
    const ready = 'serviceWorker' in navigator && navigator.serviceWorker.controller;
    el.textContent = (ready ? '✓ ' + t('offline_ready') : t('offline_not')) + ' ' + t('install_hint');
  }
  if (!App && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', renderOffline);
  }

  // ------------------------------------------------------------------ boot
  applyI18n();
  route();
})();
