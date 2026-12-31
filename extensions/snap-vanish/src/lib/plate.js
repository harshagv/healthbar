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
 * are filled at vanish time from the known background around them. That is a
 * crude inpaint: soft, and only as good as the hole is small, which is why
 * behind() can say how much of the spot you are covering is really known.
 */
(() => {
  'use strict';
  const SV = (globalThis.SV = globalThis.SV || {});

  /** Person confidence above which a pixel may be you. */
  const MAYBE_PERSON = 0.12;
  /** Confidence in a pixel of the room above which it is used as it is. */
  const KNOWN = 0.4;

  class BackgroundPlate {
    constructor(width, height) {
      this.resize(width, height);
    }

    /**
     * Cameras change resolution mid-call. The same picture at another size is
     * still the same room, so it is scaled along; any other shape is a
     * different crop that no longer lines up.
     * @returns {boolean} whether a room was kept
     */
    resize(width, height) {
      if (this.width === width && this.height === height) return this.seen.some((v) => v > 0);
      const old = { width: this.width, height: this.height, data: this.data, seen: this.seen };
      this.width = width;
      this.height = height;
      this.canvas = new OffscreenCanvas(width, height);
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
      this.data = new Float32Array(width * height * 3);
      /** 0 = never seen as background, grows toward 1 with confidence. */
      this.seen = new Float32Array(width * height);
      // Nothing is learned within a few pixels of you: masks are coarse, and a
      // little late. That is worked out for cells of that size.
      this.margin = Math.round(Math.min(width, height) / 120);
      this.cell = Math.max(1, this.margin);
      this.cols = Math.ceil(width / this.cell);
      this.rows = Math.ceil(height / this.cell);
      this.dirty = true;

      const stretch = (width / height) / (old.width / old.height);
      return stretch > 0.99 && stretch < 1.01 && this.scaleFrom(old);
    }

    /** Takes over the room of a plate of another size, wherever that knows it. */
    scaleFrom(old) {
      const { width, height, data, seen } = this;
      let kept = false;
      for (let y = 0; y < height; y++) {
        const fy = Math.max(0, ((y + 0.5) * old.height) / height - 0.5);
        for (let x = 0; x < width; x++) {
          const fx = Math.max(0, ((x + 0.5) * old.width) / width - 0.5);
          let r = 0, g = 0, b = 0, sum = 0;
          for (let oy = fy | 0; oy < Math.min(old.height, (fy | 0) + 2); oy++) {
            for (let ox = fx | 0; ox < Math.min(old.width, (fx | 0) + 2); ox++) {
              const j = oy * old.width + ox;
              const w = (1 - Math.abs(oy - fy)) * (1 - Math.abs(ox - fx)) * old.seen[j];
              r += old.data[j * 3] * w;
              g += old.data[j * 3 + 1] * w;
              b += old.data[j * 3 + 2] * w;
              sum += w;
            }
          }
          if (sum <= 0) continue;
          const i = y * width + x;
          data[i * 3] = r / sum;
          data[i * 3 + 1] = g / sum;
          data[i * 3 + 2] = b / sum;
          seen[i] = Math.min(1, sum);
          kept = true;
        }
      }
      return kept;
    }

    /** Fraction of the frame we have a believable background for. */
    get coverage() {
      let n = 0;
      for (let i = 0; i < this.seen.length; i++) if (this.seen[i] > KNOWN) n++;
      return n / this.seen.length;
    }

    /** Which cells may show you, or touch one that does. */
    nearYou(mask) {
      const { width, height, margin, cell, cols, rows } = this;
      const you = new Uint8Array(cols * rows);
      const skim = cell > 3 ? 2 : 1;   // the model's mask is far coarser than this
      for (let y = 0; y < height; y += skim) {
        const row = ((y / cell) | 0) * cols;
        for (let x = 0, i = y * width; x < width; x += skim, i += skim) {
          if (mask[i] > MAYBE_PERSON) you[row + ((x / cell) | 0)] = 1;
        }
      }
      if (!margin) return you;

      const near = new Uint8Array(cols * rows);
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          if (!you[y * cols + x]) continue;
          for (let ny = Math.max(0, y - 1); ny <= Math.min(rows - 1, y + 1); ny++) {
            for (let nx = Math.max(0, x - 1); nx <= Math.min(cols - 1, x + 1); nx++) near[ny * cols + nx] = 1;
          }
        }
      }
      return near;
    }

    /**
     * How much of the spot you are covering is known room, 0..1. This, not
     * coverage, says whether vanishing shows the room or a guess in your shape.
     * Null when the mask cannot tell where you are.
     */
    behind(mask) {
      const { width, height, seen, cell, cols, rows } = this;
      if (!mask || mask.length !== width * height) return null;
      const near = this.nearYou(mask);
      let covered = 0, known = 0;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          if (!near[y * cols + x]) continue;
          covered++;
          const mx = Math.min(width - 1, x * cell + (cell >> 1));
          const my = Math.min(height - 1, y * cell + (cell >> 1));
          if (seen[my * width + mx] > KNOWN) known++;
        }
      }
      return covered ? known / covered : 1;
    }

    /**
     * @param {ImageData} frame      the camera frame the mask was made from
     * @param {Float32Array|null} mask person confidence per pixel, 0..1
     * @param {number} rate          blend speed; higher adapts faster to light changes
     * @returns {boolean} whether anything could be learned
     */
    update(frame, mask, rate = 0.08) {
      const { data, seen, width, height, cell, cols } = this;
      // Without a mask we cannot tell room from person, and learning the whole
      // frame would bake the person into the "empty" room — which then poisons
      // any mask derived by differencing against it. Refuse instead. A mask of
      // another size is no better: it says nothing about the pixels it lacks.
      if (!mask || mask.length !== width * height) return false;
      const px = frame.data;
      const near = this.nearYou(mask);
      for (let y = 0; y < height; y++) {
        const row = ((y / cell) | 0) * cols;
        for (let c = 0; c < cols; c++) {
          // Skip anything even slightly person-ish: smearing a shoulder into
          // the plate is far more visible than a slightly stale plate.
          if (near[row + c]) continue;
          const end = y * width + Math.min(width, (c + 1) * cell);
          for (let i = y * width + c * cell; i < end; i++) {
            const s = i * 3;
            const p = i * 4;
            const w = seen[i] === 0 ? 1 : rate;   // first sighting writes outright
            data[s] += (px[p] - data[s]) * w;
            data[s + 1] += (px[p + 1] - data[s + 1]) * w;
            data[s + 2] += (px[p + 2] - data[s + 2]) * w;
            if (seen[i] < 1) seen[i] = Math.min(1, seen[i] + 0.12);
          }
        }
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
     * Render the plate to its canvas, filling never-seen pixels from the
     * confident ones around them. Only runs when the plate changed.
     */
    render() {
      if (!this.dirty) return this.canvas;
      const { width, height, data, seen } = this;
      const img = this.ctx.createImageData(width, height);
      const out = img.data;

      let known = 0;
      for (let i = 0, s = 0, p = 0; i < width * height; i++, s += 3, p += 4) {
        out[p] = data[s];
        out[p + 1] = data[s + 1];
        out[p + 2] = data[s + 2];
        out[p + 3] = 255;
        if (seen[i] > KNOWN) known++;
      }
      if (known > 0 && known < width * height) this.fillHoles(out);

      this.ctx.putImageData(img, 0, 0);
      this.dirty = false;
      return this.canvas;
    }

    /**
     * Fills what was never seen from what is beside it. Along its row and its
     * column every missing spot looks for the nearest known one each way, and
     * the closer it is the more it counts: a desk edge or a shelf carries on
     * behind you. That is done on a picture shrunk to an eighth, so that single
     * pixels at the rim do not grow into streaks; the rim itself is then filled
     * from the sizes in between.
     */
    fillHoles(out) {
      const { width, height, seen } = this;
      const full = { w: width, h: height, rgb: out, step: 4, has: seen, known: KNOWN };
      const levels = [full];
      while (levels.length <= 3) levels.push(shrink(levels.at(-1)));

      bridge(levels.at(-1));
      for (let l = levels.length - 2; l >= 0; l--) fillFrom(levels[l + 1], levels[l]);
    }
  }

  /** Half the size, averaging only what is known. */
  function shrink({ w: pw, h: ph, rgb: from, step, has: had, known }) {
    const w = (pw + 1) >> 1, h = (ph + 1) >> 1;
    const rgb = new Float32Array(w * h * 3), has = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0, n = 0;
        for (let sy = 2 * y; sy < Math.min(ph, 2 * y + 2); sy++) {
          for (let sx = 2 * x; sx < Math.min(pw, 2 * x + 2); sx++) {
            const j = sy * pw + sx;
            if (!(had[j] > known)) continue;
            r += from[j * step]; g += from[j * step + 1]; b += from[j * step + 2];
            n++;
          }
        }
        if (!n) continue;
        const i = y * w + x;
        rgb[i * 3] = r / n; rgb[i * 3 + 1] = g / n; rgb[i * 3 + 2] = b / n;
        has[i] = 1;
      }
    }
    return { w, h, rgb, step: 3, has, known: 0 };
  }

  /** Fills every hole from the nearest known spot left, right, above and below. */
  function bridge({ w, h, rgb, has }) {
    const sum = new Float32Array(w * h * 4);
    /** Walks one line of the picture, handing each hole the last known colour. */
    const walk = (start, stride, count) => {
      let last = -1;
      for (let k = 0, i = start; k < count; k++, i += stride) {
        if (has[i]) { last = k; continue; }
        if (last < 0) continue;
        const j = (start + last * stride) * 3, near = 1 / ((k - last) * (k - last));
        sum[i * 4] += rgb[j] * near;
        sum[i * 4 + 1] += rgb[j + 1] * near;
        sum[i * 4 + 2] += rgb[j + 2] * near;
        sum[i * 4 + 3] += near;
      }
    };
    // Once is enough unless a hole spans both its whole row and whole column.
    for (let holes = true; holes;) {
      holes = false;
      for (let y = 0; y < h; y++) { walk(y * w, 1, w); walk(y * w + w - 1, -1, w); }
      for (let x = 0; x < w; x++) { walk(x, w, h); walk((h - 1) * w + x, -w, h); }
      for (let i = 0; i < w * h; i++) {
        if (has[i]) continue;
        const all = sum[i * 4 + 3];
        if (!all) { holes = true; continue; }
        for (let c = 0; c < 3; c++) rgb[i * 3 + c] = sum[i * 4 + c] / all;
        has[i] = 1;
      }
    }
  }

  /** Fills the holes of a picture from the same one at half the size, bilinearly. */
  function fillFrom({ w: sw, h: sh, rgb: small }, { w, h, rgb, step, has, known }) {
    for (let y = 0; y < h; y++) {
      // Cell centres line up at a quarter; without that the cells show.
      const fy = Math.max(0, y / 2 - 0.25), y0 = fy | 0, ty = fy - y0;
      const down = y0 + 1 < sh ? sw * 3 : 0;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (has[i] > known) continue;
        const fx = Math.max(0, x / 2 - 0.25), x0 = fx | 0, tx = fx - x0;
        const a = (y0 * sw + x0) * 3, right = x0 + 1 < sw ? 3 : 0;
        for (let c = 0; c < 3; c++) {
          const top = small[a + c] + (small[a + right + c] - small[a + c]) * tx;
          const low = small[a + down + c] + (small[a + down + right + c] - small[a + down + c]) * tx;
          rgb[i * step + c] = top + (low - top) * ty;
        }
      }
    }
  }

  SV.BackgroundPlate = BackgroundPlate;
})();
