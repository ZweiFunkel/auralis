// Two <audio> elements so we can crossfade. Optional Web Audio graph: per-element gain -> 10-band EQ -> master.
// With effects off we play the elements directly (best compatibility, esp. iOS background playback).
export const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export class Engine {
  constructor({ effects = true } = {}) {
    this.on = {};
    this.cur = 0;
    this.volume = 1;
    this.rate = 1;
    this.rgLin = [1, 1];
    this.want = false; // the player wants sound right now (set by play/resume, cleared by pause/stop)
    this.startedAt = 0;
    this.kicks = 0;
    this.els = [new Audio(), new Audio()];
    this.els.forEach((el, i) => {
      el.preload = 'auto';
      el.playsInline = true;
      el.addEventListener('timeupdate', () => i === this.cur && this.on.time?.(el.currentTime, el.duration));
      el.addEventListener('durationchange', () => i === this.cur && this.on.time?.(el.currentTime, el.duration));
      el.addEventListener('ended', () => i === this.cur && this.on.ended?.());
      el.addEventListener('play', () => i === this.cur && this.on.state?.(true));
      el.addEventListener('pause', () => {
        if (i !== this.cur || el.ended) return;
        // the system (audio focus, a notification sound, the element swap itself) can pause a song that was only just started: nobody asked for that, so go on
        if (this.want && Date.now() - this.startedAt < 4000 && this.kicks < 3 && el.getAttribute('src')) {
          this.kicks++;
          setTimeout(() => { if (this.want && el.paused && i === this.cur) el.play().catch(() => {}); }, 120);
          return;
        }
        this.on.state?.(false);
      });
      el.addEventListener('error', () => i === this.cur && el.getAttribute('src') && this.on.error?.(el.error));
    });
    this.ctx = null;
    if (effects) this.initGraph();
  }

  initGraph() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = (this.ctx = new Ctx({ latencyHint: 'playback' }));
    this.gains = this.els.map((el) => {
      const src = ctx.createMediaElementSource(el);
      const g = ctx.createGain();
      src.connect(g);
      return g;
    });
    this.eq = EQ_FREQS.map((f) => {
      const b = ctx.createBiquadFilter();
      b.type = 'peaking';
      b.frequency.value = f;
      b.Q.value = 1.1;
      return b;
    });
    this.master = ctx.createGain();
    this.gains.forEach((g) => g.connect(this.eq[0]));
    this.eq.reduce((a, b) => (a.connect(b), b));
    this.eq[this.eq.length - 1].connect(this.master);
    // channel matrix (mono + balance) -> limiter (only bites on "loud") -> speakers
    // out L = a*L + b*R, out R = c*L + d*R. Balance only turns the far side down (a real balance control, nothing is folded into the other side);
    // mono feeds both sides with half of each channel, so the level stays the same
    this.split = ctx.createChannelSplitter(2);
    this.merge = ctx.createChannelMerger(2);
    this.mx = { a: ctx.createGain(), b: ctx.createGain(), c: ctx.createGain(), d: ctx.createGain() };
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = 0; this.limiter.knee.value = 0; this.limiter.ratio.value = 1;
    this.master.connect(this.split);
    this.split.connect(this.mx.a, 0); this.split.connect(this.mx.b, 1);
    this.split.connect(this.mx.c, 0); this.split.connect(this.mx.d, 1);
    this.mx.a.connect(this.merge, 0, 0); this.mx.b.connect(this.merge, 0, 0);
    this.mx.c.connect(this.merge, 0, 1); this.mx.d.connect(this.merge, 0, 1);
    this.merge.connect(this.limiter);
    this.limiter.connect(ctx.destination);
    // the graph can be built while a song is already playing: volume moves from the elements to the gain nodes
    this.els.forEach((el, i) => { el.volume = 1; this.gains[i].gain.value = this.rgLin[i]; });
    this.master.gain.value = this.volume;
    this.setStereo(this._stereo || {});
  }

  get el() { return this.els[this.cur]; }
  get position() { return this.el.currentTime || 0; }
  get paused() { return this.el.paused; }

  applyGain(i, mult = 1) {
    const lin = this.rgLin[i] * mult;
    if (this.ctx) this.gains[i].gain.value = lin;
    else this.els[i].volume = Math.min(1, this.volume * lin);
  }

  async play(url, { rg = 0, fade = 0 } = {}) {
    if (this.ctx?.state === 'suspended') await this.ctx.resume().catch(() => {});
    const prev = this.els[this.cur];
    const oldCur = this.cur;
    const wasPlaying = !prev.paused && !!prev.getAttribute('src');
    const crossfade = fade > 0 && wasPlaying && !!this.ctx;
    // without a crossfade the SAME element plays the next song: a phone only lets an element play in the background / with the screen off
    // when it has played before (or the user started it), a second, idle element is refused and the music just stops at the song change
    const ni = crossfade ? 1 - this.cur : this.cur;
    const next = this.els[ni];
    next.src = url;
    next.playbackRate = this.rate;
    this.rgLin[ni] = rg ? Math.min(10 ** (rg / 20), this.ctx ? 2 : 1) : 1;
    this.cur = ni;
    if (crossfade) {
      const t = this.ctx.currentTime;
      const gn = this.gains[ni].gain;
      const gp = this.gains[1 - ni].gain;
      gn.cancelScheduledValues(t); gn.setValueAtTime(0, t); gn.linearRampToValueAtTime(this.rgLin[ni], t + fade);
      gp.cancelScheduledValues(t); gp.setValueAtTime(gp.value, t); gp.linearRampToValueAtTime(0, t + fade);
      clearTimeout(this._stop);
      this._stop = setTimeout(() => this.release(1 - ni), fade * 1000 + 150);
    } else {
      if (this.ctx) this.gains[ni].gain.cancelScheduledValues(0);
      this.release(1 - ni);
      this.applyGain(ni);
    }
    if (!this.ctx) next.volume = Math.min(1, this.volume * this.rgLin[ni]);
    this.want = true; this.startedAt = Date.now(); this.kicks = 0;
    try { await next.play(); } catch (e) {
      if (e.name === 'AbortError' || this.els[this.cur] !== next) return; // a newer song took over
      if (!crossfade) throw e;
      // the phone refused the idle second element (screen off / background): play on the element that was already playing
      clearTimeout(this._stop);
      this.cur = oldCur;
      this.release(ni);
      if (this.ctx) { this.gains[oldCur].gain.cancelScheduledValues(0); this.gains[ni].gain.cancelScheduledValues(0); }
      prev.src = url;
      prev.playbackRate = this.rate;
      this.rgLin[oldCur] = rg ? Math.min(10 ** (rg / 20), this.ctx ? 2 : 1) : 1;
      this.applyGain(oldCur);
      this.startedAt = Date.now(); this.kicks = 0;
      await prev.play();
    }
  }

  release(i) {
    const el = this.els[i];
    el.pause();
    el.removeAttribute('src');
    el.load();
  }

  stop() { this.want = false; this.release(this.cur); }
  pause() { this.want = false; this.el.pause(); }
  async resume() {
    if (this.ctx?.state === 'suspended') await this.ctx.resume().catch(() => {});
    this.want = true; this.startedAt = Date.now(); this.kicks = 0;
    await this.el.play();
  }
  seek(t) { if (isFinite(t)) this.el.currentTime = t; }

  setVolume(v) {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
    else this.els.forEach((el, i) => { el.volume = Math.min(1, v * this.rgLin[i]); });
  }

  setRate(r) {
    this.rate = r;
    this.els.forEach((el) => { el.playbackRate = r; el.preservesPitch = true; });
  }

  // mono: both channels summed; balance: -1 (left) .. 1 (right); loud level adds a limiter so peaks do not clip
  setStereo(o = {}) {
    const { mono = false, balance = 0, level = 'normal' } = o;
    this._stereo = o; // kept: the audio graph is built on the first play, the settings are applied then
    if (!this.ctx || !this.mx) return;
    const bal = Math.max(-1, Math.min(1, +balance || 0));
    const gl = bal > 0 ? 1 - bal : 1, gr = bal < 0 ? 1 + bal : 1;
    const t = this.ctx.currentTime;
    const set = (n, v) => n.gain.setTargetAtTime(v, t, 0.01);
    if (mono) { set(this.mx.a, 0.5 * gl); set(this.mx.b, 0.5 * gl); set(this.mx.c, 0.5 * gr); set(this.mx.d, 0.5 * gr); }
    else { set(this.mx.a, gl); set(this.mx.b, 0); set(this.mx.c, 0); set(this.mx.d, gr); }
    const loud = level === 'loud';
    this.limiter.threshold.value = loud ? -4 : 0;
    this.limiter.knee.value = loud ? 3 : 0;
    this.limiter.ratio.value = loud ? 20 : 1;
  }

  setEq(enabled, gains) {
    if (!this.eq) return;
    this.eq.forEach((b, i) => { b.gain.value = enabled ? gains[i] || 0 : 0; });
  }

  async setSink(id) {
    try {
      if (this.ctx?.setSinkId) await this.ctx.setSinkId(id || '');
      else await Promise.all(this.els.map((el) => el.setSinkId?.(id || '')));
    } catch (e) { console.warn('setSink failed', e); }
  }
}
