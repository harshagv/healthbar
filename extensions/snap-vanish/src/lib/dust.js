/*
 * Snap Vanish — the dissolve.
 *
 * Getting this to read as the Endgame disintegration rather than "the shape
 * faded out" comes down to five things:
 *
 *  1. The front follows the BODY, not the screen. A chamfer distance transform
 *     of the person mask gives every pixel its distance from the silhouette;
 *     the threshold is driven mostly by that, so fingers, hair and shoulder
 *     edges crumble first and the torso core is last. Driving it from x/width
 *     instead — which is what this did before — sweeps a band across you and
 *     the whole shape appears to go at once.
 *  2. The surface delaminates. Pixels just ahead of the front are still drawn,
 *     but displaced along the drift and thinning, so sheets appear to lift off
 *     and curl away instead of blinking out.
 *  3. The break-up is clumpy. fBm value noise, not white noise, so the body
 *     flakes rather than speckling like a bad TV signal.
 *  4. The ash loses its colour. Particles start at skin/cloth colour with an
 *     ember flash and desaturate toward warm grey as they travel.
 *  5. It accelerates. Extremities go slowly, then the rest lets go.
 *
 * Reappearing runs the same machinery with time reversed.
 */
(() => {
  'use strict';
  const SV = (globalThis.SV = globalThis.SV || {});

  const MAX_PARTICLES = 16000;
  const EMIT_STRIDE = 2;
  const EMIT_PER_FRAME = 1400;

  /** Warm flash at the moment a flake lets go. */
  const EMBER = [255, 170, 92];
  /** What dust fades to: warm grey, not the original colour. */
  const ASH = [138, 126, 116];

  /** How far ahead of the front the surface is still peeling, in progress units. */
  const PEEL = 0.13;
  /** Maximum delamination offset, px. */
  const PEEL_PX = 7;

  /** Smooth value noise, bilinearly sampled from a coarse random lattice. */
  function valueNoise(width, height, cell, out, amp) {
    const gw = Math.ceil(width / cell) + 2;
    const gh = Math.ceil(height / cell) + 2;
    const grid = new Float32Array(gw * gh);
    for (let i = 0; i < grid.length; i++) grid[i] = Math.random();

    for (let y = 0; y < height; y++) {
      const gy = y / cell, y0 = gy | 0, fy = gy - y0;
      const sy = fy * fy * (3 - 2 * fy);     // smoothstep, or the lattice shows
      for (let x = 0; x < width; x++) {
        const gx = x / cell, x0 = gx | 0, fx = gx - x0;
        const sx = fx * fx * (3 - 2 * fx);
        const a = grid[y0 * gw + x0], b = grid[y0 * gw + x0 + 1];
        const c = grid[(y0 + 1) * gw + x0], d = grid[(y0 + 1) * gw + x0 + 1];
        const top = a + (b - a) * sx, bot = c + (d - c) * sx;
        out[y * width + x] += (top + (bot - top) * sy) * amp;
      }
    }
  }

  class DustRenderer {
    constructor(width, height) {
      this.resize(width, height);
      this.particles = [];
      this.active = false;
      this.reverse = false;
      this.startedAt = 0;
      this.durationMs = 1400;
      this.direction = 'right';
      this.progress = 0;
      this.needDistance = true;
    }

    resize(width, height) {
      if (this.width === width && this.height === height) return;
      this.width = width;
      this.height = height;
      this.layer = new OffscreenCanvas(width, height);
      this.layerCtx = this.layer.getContext('2d', { willReadFrequently: true });
      this.image = this.layerCtx.createImageData(width, height);

      const n = new Float32Array(width * height);
      const base = Math.max(10, Math.round(Math.min(width, height) / 18));
      valueNoise(width, height, base, n, 0.55);
      valueNoise(width, height, Math.max(4, base >> 2), n, 0.30);
      valueNoise(width, height, 2, n, 0.15);
      this.noise = n;

      this.dist = new Float32Array(width * height);
      this.prevGone = new Uint8Array(width * height);
      this.needDistance = true;
    }

    start({ direction, durationMs, reverse }) {
      this.direction = direction || 'right';
      this.durationMs = Math.max(200, durationMs || 1400);
      this.reverse = !!reverse;
      this.startedAt = performance.now();
      this.active = true;
      this.progress = reverse ? 1 : 0;
      this.prevGone.fill(reverse ? 1 : 0);
      // Recomputed on the next render, when a mask is actually in hand.
      this.needDistance = true;
      if (!reverse) this.particles.length = 0;
    }

    /**
     * Two-pass chamfer distance transform: for every body pixel, how far it is
     * from the nearest non-body pixel, normalised to 0..1. O(n), run once per
     * dissolve. This is what makes extremities go first.
     */
    computeDistance(mask) {
      const { width: w, height: h, dist: d } = this;
      const INF = 1e9;
      for (let i = 0; i < w * h; i++) d[i] = mask[i] >= 0.5 ? INF : 0;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (d[i] === 0) continue;
          let v = d[i];
          if (x > 0) v = Math.min(v, d[i - 1] + 1);
          if (y > 0) v = Math.min(v, d[i - w] + 1);
          if (x > 0 && y > 0) v = Math.min(v, d[i - w - 1] + 1.414);
          if (x < w - 1 && y > 0) v = Math.min(v, d[i - w + 1] + 1.414);
          d[i] = v;
        }
      }
      let max = 0;
      for (let y = h - 1; y >= 0; y--) {
        for (let x = w - 1; x >= 0; x--) {
          const i = y * w + x;
          if (d[i] === 0) continue;
          let v = d[i];
          if (x < w - 1) v = Math.min(v, d[i + 1] + 1);
          if (y < h - 1) v = Math.min(v, d[i + w] + 1);
          if (x < w - 1 && y < h - 1) v = Math.min(v, d[i + w + 1] + 1.414);
          if (x > 0 && y < h - 1) v = Math.min(v, d[i + w - 1] + 1.414);
          d[i] = v;
          if (v < INF && v > max) max = v;
        }
      }
      const inv = max > 0 ? 1 / max : 0;
      for (let i = 0; i < w * h; i++) d[i] = d[i] >= INF ? 1 : d[i] * inv;
      this.needDistance = false;
    }

    /** Unit-ish drift direction the dust travels and the surface peels along. */
    dirVec(x, y) {
      const { width, height } = this;
      switch (this.direction) {
        case 'left': return [-1, -0.12];
        case 'up':   return [0.05, -1];
        case 'scatter': {
          const a = Math.atan2(y - height * 0.55, x - width / 2);
          return [Math.cos(a), Math.sin(a)];
        }
        case 'right':
        default:     return [1, -0.12];
      }
    }

    /**
     * Per-pixel dissolve threshold.
     *
     * Dominated by distance-from-silhouette, so the shape comes apart from its
     * extremities inward. Capped below 1 so nothing can survive progress = 1.
     */
    thresholdAt(x, y, i) {
      const { width, height, noise, dist } = this;
      let positional;
      switch (this.direction) {
        case 'left':    positional = 1 - x / width; break;
        case 'up':      positional = y / height; break;
        case 'scatter': positional = 0.5; break;
        case 'right':
        default:        positional = x / width; break;
      }
      // Distance leads; noise breaks it up; direction only leans it.
      return (0.55 * dist[i] + 0.30 * noise[i] + 0.15 * positional) * 0.93;
    }

    /** Alpha-blend a small square into the RGBA buffer. */
    splat(out, x, y, r, g, b, a, size) {
      const { width, height } = this;
      const x0 = x | 0, y0 = y | 0;
      for (let dy = 0; dy < size; dy++) {
        const py = y0 + dy;
        if (py < 0 || py >= height) continue;
        for (let dx = 0; dx < size; dx++) {
          const pxx = x0 + dx;
          if (pxx < 0 || pxx >= width) continue;
          const p = (py * width + pxx) * 4;
          const inv = 1 - a;
          out[p]     = r * a + out[p] * inv;
          out[p + 1] = g * a + out[p + 1] * inv;
          out[p + 2] = b * a + out[p + 2] * inv;
          out[p + 3] = Math.min(255, a * 255 + out[p + 3] * inv);
        }
      }
    }

    /**
     * @param {CanvasRenderingContext2D} ctx destination (plate already drawn)
     * @param {ImageData} frame              current camera frame
     * @param {Float32Array} mask            person confidence 0..1
     * @returns {boolean} whether anything is still animating
     */
    render(ctx, frame, mask) {
      const now = performance.now();
      const { width, height } = this;

      if (mask && this.needDistance) this.computeDistance(mask);

      if (this.active) {
        const elapsed = Math.min(1, Math.max(0, (now - this.startedAt) / this.durationMs));
        // Slow at the extremities, then the rest lets go.
        const eased = Math.pow(elapsed, 1.55);
        this.progress = this.reverse ? 1 - eased : eased;
        if ((!this.reverse && elapsed >= 1) || (this.reverse && elapsed >= 1)) {
          this.active = false;
          this.progress = this.reverse ? 0 : 1;
        }
      }

      const t = this.progress;
      const out = this.image.data;
      out.fill(0);
      const px = frame.data;
      let emitted = 0;

      // --- the body: solid core, peeling surface
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = y * width + x;
          if (!mask || mask[i] < 0.5) continue;

          const p = i * 4;
          const thr = this.thresholdAt(x, y, i);
          const gone = thr < t;

          if (!gone) {
            const lead = thr - t;
            let r, g, b, a = 255;

            if (lead < PEEL) {
              // Delamination: sample from where this bit of surface came from
              // so the layer appears to lift and slide away, warming as it goes.
              const k = 1 - lead / PEEL;                 // 0 at rest, 1 at the front
              const [dxv, dyv] = this.dirVec(x, y);
              const off = k * PEEL_PX;
              const sx = Math.max(0, Math.min(width - 1, (x - dxv * off) | 0));
              const sy = Math.max(0, Math.min(height - 1, (y - dyv * off) | 0));
              const sp = (sy * width + sx) * 4;
              const w = k * 0.6;
              r = px[sp] + (EMBER[0] - px[sp]) * w;
              g = px[sp + 1] + (EMBER[1] - px[sp + 1]) * w;
              b = px[sp + 2] + (EMBER[2] - px[sp + 2]) * w;
              a = 255 * (1 - k * 0.55);
            } else {
              r = px[p]; g = px[p + 1]; b = px[p + 2];
            }
            out[p] = r; out[p + 1] = g; out[p + 2] = b; out[p + 3] = a;
          }

          const was = this.prevGone[i] === 1;
          if (gone !== was) {
            this.prevGone[i] = gone ? 1 : 0;
            if (i % EMIT_STRIDE === 0 &&
                this.particles.length < MAX_PARTICLES &&
                emitted < EMIT_PER_FRAME) {
              const [dxv, dyv] = this.dirVec(x, y);
              const speed = 0.7 + Math.random() * 1.5;
              const vx = dxv * speed * 1.9 + (Math.random() - 0.5) * 0.7;
              const vy = dyv * speed * 1.9 + (Math.random() - 0.5) * 0.7;
              this.particles.push({
                x, y, px: x, py: y,
                vx: this.reverse ? -vx : vx,
                vy: this.reverse ? -vy : vy,
                ox: this.reverse ? x - vx * 22 : x,
                oy: this.reverse ? y - vy * 22 : y,
                r: px[p], g: px[p + 1], b: px[p + 2],
                life: 0,
                maxLife: 30 + Math.random() * 46,
                size: Math.random() < 0.8 ? 1 : 2,
                phase: Math.random() * 6.283,
              });
              emitted++;
            }
          }
        }
      }

      // --- the dust
      const alive = [];
      for (const q of this.particles) {
        q.life++;
        const k = q.life / q.maxLife;
        if (k >= 1) continue;

        const lastX = q.px, lastY = q.py;

        if (this.reverse) {
          const e = 1 - Math.pow(1 - k, 2);
          q.px = q.ox + (q.x - q.ox) * e;
          q.py = q.oy + (q.y - q.oy) * e;
        } else {
          // Cheap curl-ish turbulence: enough to break up straight lines.
          q.vx += Math.sin(q.y * 0.05 + q.phase) * 0.075;
          q.vy += Math.cos(q.x * 0.05 + q.phase) * 0.075;
          q.vy += k < 0.4 ? -0.03 : 0.025;    // ash lifts before it falls
          q.vx *= 0.985;
          q.vy *= 0.985;
          q.x += q.vx;
          q.y += q.vy;
          q.px = q.x;
          q.py = q.y;
        }

        // Ember flash on release, then desaturate to ash.
        let r = q.r, g = q.g, b = q.b;
        if (!this.reverse) {
          if (k < 0.12) {
            const e = 1 - k / 0.12;
            r += (EMBER[0] - r) * e * 0.7;
            g += (EMBER[1] - g) * e * 0.7;
            b += (EMBER[2] - b) * e * 0.7;
          }
          const ashK = Math.min(1, k * 1.3);
          r += (ASH[0] - r) * ashK * 0.8;
          g += (ASH[1] - g) * ashK * 0.8;
          b += (ASH[2] - b) * ashK * 0.8;
        }

        const a = this.reverse ? Math.pow(k, 0.7) : Math.pow(1 - k, 1.8);

        // Short trail along this frame's motion: cheap motion blur.
        const dx = q.px - lastX, dy = q.py - lastY;
        const steps = Math.min(3, 1 + ((Math.abs(dx) + Math.abs(dy)) * 0.5 | 0));
        for (let s = 0; s < steps; s++) {
          const f = s / steps;
          this.splat(out, q.px - dx * f, q.py - dy * f, r, g, b, a * (1 - f * 0.65), q.size);
        }
        alive.push(q);
      }
      this.particles = alive;

      this.layerCtx.putImageData(this.image, 0, 0);
      ctx.drawImage(this.layer, 0, 0);

      return this.active || this.particles.length > 0;
    }
  }

  SV.DustRenderer = DustRenderer;
})();
