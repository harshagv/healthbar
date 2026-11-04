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
 * threshold. The mic stream used here is our own capture and never leaves the
 * machine or reaches the meeting.
 */
(() => {
  'use strict';
  const SV = (globalThis.SV = globalThis.SV || {});

  class ClickDetector {
    constructor() {
      this.ctx = null;
      this.analyser = null;
      this.prev = null;
      this.baseline = 0;
      this.lastClickAt = 0;
      this.running = false;
      this._tick = this._tick.bind(this);
    }

    async start(stream) {
      if (this.running) return;
      this.ctx = new AudioContext();
      if (this.ctx.state === 'suspended') {
        try { await this.ctx.resume(); } catch (_) {}
      }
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
      this._tick();
    }

    stop() {
      this.running = false;
      if (this.ctx) { this.ctx.close().catch(() => {}); this.ctx = null; }
    }

    _tick() {
      if (!this.running) return;
      this.analyser.getFloatFrequencyData(this.buf);

      let energy = 0;
      for (let i = this.lo; i < this.hi; i++) {
        // dB → rough linear; -100dB floor keeps silence from dominating.
        energy += Math.max(0, this.buf[i] + 100);
      }
      energy /= (this.hi - this.lo);

      if (this.prev !== null) {
        const flux = energy - this.prev;
        // A click is a jump well above the room's recent variation.
        if (flux > 6 && energy > this.baseline + 9) {
          this.lastClickAt = performance.now();
        }
      }
      this.prev = energy;
      this.baseline += (energy - this.baseline) * 0.02;

      requestAnimationFrame(this._tick);
    }

    /** Did something click within `windowMs` of now? */
    recentClick(windowMs) {
      return performance.now() - this.lastClickAt <= windowMs;
    }
  }

  SV.ClickDetector = ClickDetector;
})();
