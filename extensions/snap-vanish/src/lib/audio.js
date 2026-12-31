/*
 * Snap Vanish — the click, used only to confirm.
 *
 * A snap's sound is a very short broadband crack with most of its energy well
 * above speech. We never trigger on sound alone — a door closing would do it.
 * The gesture decides; this just has to agree that something clicked at about
 * the same moment.
 *
 * Detection is spectral flux restricted to 2–8kHz, compared against a slow
 * running baseline, so it adapts to room noise instead of needing a fixed
 * threshold. A jump alone is not enough: every "s" and "t" is one. A click is
 * loudest at once and then fades, while speech often grows or goes on. The mic
 * stream used here is our own capture and never leaves the machine or reaches
 * the meeting.
 */
(() => {
  'use strict';
  const SV = (globalThis.SV = globalThis.SV || {});

  /**
   * How soon a crack has to be fading, ms, and by how much, dB. That is not
   * much, because the room has its say: with a second of echo, sound fades by
   * less than 5 dB in 80 ms, however short it was.
   */
  const CRACK_MS = 80;
  const CRACK_DROP = 2.5;
  /** From here on, ms, it may not get any louder: an echo never does. */
  const LOUDEST_MS = 30;

  class ClickDetector {
    constructor() {
      this.ctx = null;
      this.analyser = null;
      this.stream = null;
      this.running = false;
      this.loop = 0;
      this._onVisibility = () => { if (this.running) this._listen(); };
      this._forget();
    }

    _forget() {
      this.prev = null;
      this.rise = null;            // { at, peak } of a jump that may turn out to be a click
      this.baseline = 0;
      this.lastClickAt = -Infinity;
    }

    async start(stream) {
      if (this.running) return;
      this.stream = stream;
      this.ctx = new AudioContext();
      // Not awaited: without a click on the page it can stay pending for good,
      // and until it settles there is simply nothing to hear.
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      const src = this.ctx.createMediaStreamSource(stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0;   // transients, not averages
      src.connect(this.analyser);

      const nyquist = this.ctx.sampleRate / 2;
      const perBin = nyquist / this.analyser.frequencyBinCount;
      this.lo = Math.floor(2000 / perBin);
      this.hi = Math.min(this.analyser.frequencyBinCount, Math.ceil(8000 / perBin));
      this.buf = new Float32Array(this.analyser.frequencyBinCount);

      this.running = true;
      globalThis.addEventListener?.('visibilitychange', this._onVisibility);
      this._listen();
    }

    /** Also lets go of the microphone, or the browser keeps showing it in use. */
    stop() {
      this.running = false;
      this.loop++;
      globalThis.removeEventListener?.('visibilitychange', this._onVisibility);
      if (this.ctx) { this.ctx.close().catch(() => {}); this.ctx = null; }
      if (this.stream) { this.stream.getTracks?.().forEach((t) => t.stop()); this.stream = null; }
      this._forget();
    }

    /** (Re)starts the one loop that looks at the sound. */
    _listen() {
      const loop = ++this.loop;
      const next = () => {
        if (loop !== this.loop) return;
        this._tick();
        if (globalThis.document?.hidden) {
          // A hidden tab is not repainted, and its timers slow to one a second.
          // The audio clock keeps time: a silent sound that ends when we are due.
          const beat = this.ctx.createConstantSource();
          beat.offset.value = 0;
          beat.onended = next;
          beat.connect(this.ctx.destination);
          beat.start();
          beat.stop(this.ctx.currentTime + 0.016);
        } else {
          requestAnimationFrame(next);
        }
      };
      next();
    }

    _tick() {
      this.analyser.getFloatFrequencyData(this.buf);

      let energy = 0;
      for (let i = this.lo; i < this.hi; i++) {
        // dB → rough linear; the floor keeps silence from dominating. It is this
        // low because a snap on a quiet microphone barely reaches -100 dB here.
        energy += Math.max(0, this.buf[i] + 130);
      }
      energy /= (this.hi - this.lo);

      const now = performance.now();
      if (this.rise) {
        const { at, peak } = this.rise;
        if (peak - energy >= CRACK_DROP) {
          this.lastClickAt = at;
          this.rise = null;
        } else if (now - at > CRACK_MS || (now - at > LOUDEST_MS && energy > peak)) {
          this.rise = null;        // no crack: a voice, a fan, a tap running
        } else {
          this.rise.peak = Math.max(peak, energy);
        }
      }
      // A click is a jump well above the room's recent variation. A new one
      // counts instead of the last: you may snap right into someone's word.
      if (this.prev !== null &&
          energy - this.prev > 6 && energy > this.baseline + 9) {
        this.rise = { at: now, peak: energy };
      }
      this.prev = energy;
      this.baseline += (energy - this.baseline) * 0.02;
    }

    /** Did something click within `windowMs` of now? */
    recentClick(windowMs) {
      return performance.now() - this.lastClickAt <= windowMs;
    }
  }

  SV.ClickDetector = ClickDetector;
})();
