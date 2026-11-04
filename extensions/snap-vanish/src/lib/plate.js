/*
 * Snap Vanish — background plate.
 *
 * The brief asked for AI to paint in the room behind you. Real generative
 * inpainting (LaMa, SD) is hundreds of megabytes and seconds per frame; this
 * has to hold 30fps on a laptop that is also running a video call. So instead
 * of *imagining* a room we *remember* the real one: every frame, pixels the
 * segmenter marks as background are blended into a persistent plate. Within a
 * few seconds of normal movement the plate holds a genuine, sharp photograph
 * of the room — including whatever you were occluding a moment ago.
 *
 * Pixels you have never moved away from (directly behind your head, usually)
 * are filled at vanish time by pushing nearby known background inward, which
 * is a crude inpaint but only ever has to cover a small hole.
 */
(() => {
  'use strict';
  const SV = (globalThis.SV = globalThis.SV || {});

  class BackgroundPlate {
    constructor(width, height) {
      this.resize(width, height);
    }

    resize(width, height) {
      if (this.width === width && this.height === height) return;
      this.width = width;
      this.height = height;
      this.canvas = new OffscreenCanvas(width, height);
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
      this.data = new Float32Array(width * height * 3);
      /** 0 = never seen as background, grows toward 1 with confidence. */
      this.seen = new Float32Array(width * height);
      this.dirty = true;
    }

    /** Fraction of the frame we have a believable background for. */
    get coverage() {
      let n = 0;
      for (let i = 0; i < this.seen.length; i++) if (this.seen[i] > 0.4) n++;
      return n / this.seen.length;
    }

    /**
     * @param {ImageData} frame      current camera frame
     * @param {Float32Array|null} mask person confidence per pixel, 0..1
     * @param {number} rate          blend speed; higher adapts faster to light changes
     */
    update(frame, mask, rate = 0.08) {
      // Without a mask we cannot tell room from person, and learning the whole
      // frame would bake the person into the "empty" room — which then poisons
      // any mask derived by differencing against it. Refuse instead.
      if (!mask) return false;
      const { data, seen, width, height } = this;
      const px = frame.data;
      const n = width * height;
      for (let i = 0; i < n; i++) {
        // Skip anything even slightly person-ish: smearing a shoulder into the
        // plate is far more visible than a slightly stale plate.
        if (mask && mask[i] > 0.12) continue;
        const s = i * 3;
        const p = i * 4;
        const w = seen[i] === 0 ? 1 : rate;   // first sighting writes outright
        data[s] += (px[p] - data[s]) * w;
        data[s + 1] += (px[p + 1] - data[s + 1]) * w;
        data[s + 2] += (px[p + 2] - data[s + 2]) * w;
        if (seen[i] < 1) seen[i] = Math.min(1, seen[i] + 0.12);
      }
      this.dirty = true;
      return true;
    }

    /** Treat the whole frame as empty room — the "capture empty room" button. */
    captureFull(frame) {
      const px = frame.data;
      for (let i = 0; i < this.width * this.height; i++) {
        const s = i * 3, p = i * 4;
        this.data[s] = px[p];
        this.data[s + 1] = px[p + 1];
        this.data[s + 2] = px[p + 2];
        this.seen[i] = 1;
      }
      this.dirty = true;
    }

    reset() {
      this.data.fill(0);
      this.seen.fill(0);
      this.dirty = true;
    }

    /**
     * Render the plate to its canvas, filling never-seen pixels from their
     * nearest confident neighbours. Only runs when the plate changed.
     */
    render() {
      if (!this.dirty) return this.canvas;
      const { width, height, data, seen } = this;
      const img = this.ctx.createImageData(width, height);
      const out = img.data;

      for (let i = 0; i < width * height; i++) {
        const s = i * 3, p = i * 4;
        out[p] = data[s];
        out[p + 1] = data[s + 1];
        out[p + 2] = data[s + 2];
        out[p + 3] = 255;
      }

      // Hole fill: repeatedly average known neighbours into unknown pixels.
      // A handful of passes closes the head-sized gap that never moved.
      const known = Float32Array.from(seen, (v) => (v > 0.4 ? 1 : 0));
      for (let pass = 0; pass < 24; pass++) {
        let filled = 0;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (known[i]) continue;
            let r = 0, g = 0, b = 0, c = 0;
            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
                const j = ny * width + nx;
                if (!known[j]) continue;
                const q = j * 4;
                r += out[q]; g += out[q + 1]; b += out[q + 2]; c++;
              }
            }
            if (c) {
              const p = i * 4;
              out[p] = r / c; out[p + 1] = g / c; out[p + 2] = b / c; out[p + 3] = 255;
              known[i] = 1;
              filled++;
            }
          }
        }
        if (!filled) break;
      }

      this.ctx.putImageData(img, 0, 0);
      this.dirty = false;
      return this.canvas;
    }
  }

  SV.BackgroundPlate = BackgroundPlate;
})();
