/*
 * Snap Vanish — finger-snap gesture detection.
 *
 * A snap is not "hand moved fast". It has a specific two-beat shape, and
 * insisting on both beats is what keeps typing, waving and scratching your
 * nose from firing it:
 *
 *   beat 1  thumb tip and middle fingertip are pressed together (loaded)
 *   beat 2  within ~200ms the middle finger whips off the thumb toward the
 *           base of the palm, fast
 *
 * Everything is measured relative to hand size (wrist → middle knuckle) so it
 * behaves the same whether your hand is near the lens or across the room, and
 * so it doesn't drift when you lean in.
 *
 * MediaPipe hand landmark indices used here:
 *   0 wrist · 4 thumb tip · 9 middle MCP (knuckle) · 12 middle tip
 */
(() => {
  'use strict';
  const SV = (globalThis.SV = globalThis.SV || {});

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  class SnapDetector {
    constructor() {
      this.state = 'idle';     // idle | loaded
      this.loadedAt = 0;
      this.lastFireAt = 0;
      this.prev = null;        // { tip, t }
      this.lastPinch = 1;
    }

    reset() {
      this.state = 'idle';
      this.prev = null;
    }

    /**
     * @param {Array<Array<{x:number,y:number}>>} hands landmark sets
     * @param {number} tMs
     * @param {object} th thresholds from SV.thresholds()
     * @returns {boolean} true on the frame a snap completes
     */
    update(hands, tMs, th) {
      if (!hands || hands.length === 0) {
        this.reset();
        return false;
      }

      // Refractory period: one snap per gesture, not one per frame.
      if (tMs - this.lastFireAt < 700) return false;

      for (const lm of hands) {
        if (!lm || lm.length < 21) continue;
        const wrist = lm[0], thumb = lm[4], mcp = lm[9], tip = lm[12];

        const scale = dist(wrist, mcp);
        if (scale < 1e-4) continue;

        const pinch = dist(thumb, tip) / scale;
        const palmGap = dist(tip, wrist) / scale;

        let speed = 0;
        if (this.prev) {
          const dt = (tMs - this.prev.t) / 1000;
          if (dt > 0) speed = (dist(tip, this.prev.tip) / scale) / dt;
        }

        if (this.state === 'idle') {
          if (pinch < th.pinch) {
            this.state = 'loaded';
            this.loadedAt = tMs;
          }
        } else if (this.state === 'loaded') {
          const age = tMs - this.loadedAt;

          // Held a pinch too long without releasing: that's a gesture, not a
          // snap. Drop back so a slow unpinch can't fire later.
          if (age > th.flickWindowMs + 400) {
            this.state = 'idle';
          } else if (age > 30) {
            const released = pinch > this.lastPinch * 1.35 || pinch > th.pinch * 1.6;
            const towardPalm = palmGap < 1.35;
            if (speed > th.flickSpeed && released && towardPalm) {
              this.state = 'idle';
              this.lastFireAt = tMs;
              this.prev = { tip: { x: tip.x, y: tip.y }, t: tMs };
              return true;
            }
          }
        }

        this.lastPinch = pinch;
        this.prev = { tip: { x: tip.x, y: tip.y }, t: tMs };
        return false;   // only consider the first confident hand
      }
      return false;
    }
  }

  SV.SnapDetector = SnapDetector;
})();
