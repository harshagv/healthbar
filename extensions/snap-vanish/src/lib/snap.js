/*
 * Snap Vanish — finger-snap gesture detection.
 *
 * A snap is not "hand moved fast". It has a specific two-beat shape, and
 * insisting on both beats is what keeps typing, waving and scratching your
 * nose from firing it:
 *
 *   beat 1  thumb tip and middle fingertip are pressed together (loaded)
 *   beat 2  within about a quarter of a second (the sensitivity shifts it) the
 *           middle finger whips off the thumb toward the base of the palm, fast
 *
 * Everything is measured from the hand itself: lengths against the size of the
 * palm, so it behaves the same whether your hand is near the lens or across
 * the room, and the fingertip's movement against the wrist, so moving or
 * turning the whole hand while you talk is no movement at all.
 *
 * Both beats are read off the change between a pressed reading and a later
 * one. A closed hand has its fingertips together too, but closing or opening it
 * never does all of it at once: come apart from the thumb AND end up nearer the
 * wrist.
 *
 * MediaPipe hand landmark indices used here:
 *   0 wrist · 4 thumb tip · 5, 9, 17 index, middle and pinky knuckles · 12 middle tip
 */
(() => {
  'use strict';
  const SV = (globalThis.SV = globalThis.SV || {});

  /** What the flick has to change, in hand-lengths: tip nearer the wrist, and away from the thumb. */
  const TOWARD_PALM = 0.3;
  const APART = 0.18;
  /** Thumb and fingertip closer than this are still closed, as in a fist. */
  const CLOSED = 0.39;
  /** How far the hand may turn meanwhile, radians. Beyond that it is a turn, not a flick. */
  const MAX_TURN = 1;

  /**
   * A flick is over in a few tens of ms, well inside the time between two
   * readings, so time beyond this says nothing about how fast it was.
   */
  const FLICK_MS = 55;
  /** Readings further apart than this cannot show how long the fingers were pressed. */
  const SPARSE_MS = 100;
  /** The blur of the flick itself can make the tracker lose the hand for a reading or two. */
  const LOST_MS = 400;
  /** Readings kept per hand; the flick window never holds more. */
  const MAX_READINGS = 12;

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  /** The few lengths that matter, or null when the hand cannot be read. */
  function measure(lm, t, aspect) {
    if (!lm || lm.length < 21) return null;
    // Landmarks are fractions of the width and of the height, which are not
    // the same length: unscaled, a hand held sideways would measure differently.
    const at = (i) => ({ x: lm[i].x * aspect, y: lm[i].y });
    const wrist = at(0), thumb = at(4), mcp = at(9), tip = at(12);

    // The tracker guesses at fingers that are outside the picture.
    for (const p of [thumb, tip]) if (p.x < 0 || p.x > aspect || p.y < 0 || p.y > 1) return null;

    // Palm length, or its width when the hand is tipped toward the lens.
    const size = Math.max(dist(wrist, mcp), 1.45 * dist(at(5), at(17)));
    if (!(size > 1e-4)) return null;

    // The fingertip as the hand itself sees it: from the wrist, along the palm.
    const angle = Math.atan2(mcp.y - wrist.y, mcp.x - wrist.x);
    const c = Math.cos(angle) / size, s = Math.sin(angle) / size;
    const dx = tip.x - wrist.x, dy = tip.y - wrist.y;

    return {
      t, size, angle,
      palm: { x: (wrist.x + mcp.x) / 2, y: (wrist.y + mcp.y) / 2 },
      tip: { x: dx * c + dy * s, y: dy * c - dx * s },
      pinch: dist(thumb, tip) / size,
      palmGap: dist(tip, wrist) / size,
      speed: 0,                // of the fingertip since the reading before, hand-lengths/s
    };
  }

  /** Did `now` complete a snap that one of the hand's earlier `readings` had loaded? */
  function snapped(readings, now, th) {
    if (now.pinch < CLOSED) return false;

    let speed = now.speed;
    for (let i = readings.length - 1; i >= 0; i--) {
      const was = readings[i], before = readings[i - 1];
      // Counted from the first reading after the press, so that slow readings
      // are not mistaken for a slow finger.
      if (now.t - (readings[i + 1] || now).t > th.flickWindowMs) return false;

      // A closing hand brushes the thumb in passing; a snap presses first.
      const pressed = was.pinch < th.pinch &&
        (!before || before.pinch < th.pinch * 1.3 || was.t - before.t > SPARSE_MS);

      if (pressed && speed > th.flickSpeed &&
          was.palmGap - now.palmGap > TOWARD_PALM &&
          now.pinch - was.pinch > APART &&
          Math.cos(now.angle - was.angle) > Math.cos(MAX_TURN)) return true;

      speed = Math.max(speed, was.speed);
    }
    return false;
  }

  class SnapDetector {
    constructor() {
      this.hands = [];         // the readings of each hand in view, oldest first
      this.lastFireAt = 0;
    }

    reset() {
      this.hands = [];
    }

    /**
     * @param {Array<Array<{x:number,y:number}>>} hands landmark sets
     * @param {number} tMs
     * @param {object} th thresholds from SV.thresholds()
     * @param {number} aspect width / height of the picture
     * @returns {boolean} true on the frame a snap completes
     */
    update(hands, tMs, th, aspect = 1) {
      let fired = false;
      this.hands = this.hands.filter((readings) => tMs - readings.at(-1).t <= LOST_MS);

      for (const [now, readings] of this.match(hands, tMs, aspect)) {
        const last = readings.at(-1);
        if (last) {
          const ms = now.t - last.t;
          if (ms <= 0) continue;
          now.speed = (dist(now.tip, last.tip) / Math.min(ms, FLICK_MS)) * 1000;
          if (snapped(readings, now, th)) fired = true;
        }
        readings.push(now);
        if (readings.length > MAX_READINGS) readings.shift();
      }

      // Refractory period: one snap per gesture, not one per frame.
      if (!fired || tMs - this.lastFireAt < 700) return false;
      this.lastFireAt = tMs;
      this.reset();
      return true;
    }

    /**
     * Pairs every hand in this picture with its own earlier readings, nearest
     * palms first. The tracker lists hands in no lasting order, and comparing
     * one hand with the other looks like a very fast flick.
     */
    match(hands, tMs, aspect) {
      const seen = (hands || []).map((lm) => measure(lm, tMs, aspect)).filter(Boolean);
      const near = [];
      for (const now of seen) {
        for (const readings of this.hands) {
          const last = readings.at(-1);
          const away = dist(now.palm, last.palm) / Math.max(now.size, last.size);
          const growth = now.size / last.size;
          if (away < 1 && growth > 0.6 && growth < 1.7) near.push({ away, now, readings });
        }
      }

      const pairs = new Map();
      const taken = new Set();
      for (const { now, readings } of near.sort((a, b) => a.away - b.away)) {
        if (pairs.has(now) || taken.has(readings)) continue;
        pairs.set(now, readings);
        taken.add(readings);
      }
      for (const now of seen) {
        if (pairs.has(now)) continue;
        const readings = [];
        this.hands.push(readings);
        pairs.set(now, readings);
      }
      return pairs;
    }
  }

  SV.SnapDetector = SnapDetector;
})();
