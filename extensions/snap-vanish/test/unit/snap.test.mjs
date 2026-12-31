// The gesture detector, fed the landmarks MediaPipe would report for a jointed
// hand doing ordinary things. Pictures here are square, so that x and y mean the
// same distance; content.test.mjs covers the wide pictures a webcam really gives.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './support/world.mjs';
import { POSES, blend, jitter, landmarks, poseAt, snapping } from './support/hand.mjs';

const { SV } = loadScripts(['src/lib/settings.js', 'src/lib/snap.js'], { globals: { chrome: {} } });

/** content.js asks for the hands at most every 50 ms, which a 30 fps camera turns into this. */
const READING_MS = 1000 / 15;

/** Pictures can fall on any moment of a movement, so each one is tried at ten offsets. */
const OFFSETS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

/** The angles a webcam sees a raised hand from. */
const VIEWS = {
  'palm to the camera': {},
  'three-quarter': { yaw: -45 },
  'thumb side': { yaw: -90 },
  'three-quarter, tipped back': { yaw: -60, pitch: 20 },
};

/**
 * Runs a movement past a fresh detector and counts the snaps. `movement(ms)`
 * lists the hands in view at that moment, each as { pose, ...how it is held }.
 */
function countSnaps(movement, { ms = 2000, every = READING_MS, offset = 0, sensitivity = 0.5, unsteady = 0.01 } = {}) {
  SV.settings.sensitivity = sensitivity;
  const detector = new SV.SnapDetector();
  const shake = jitter(unsteady, offset + 1);
  let snaps = 0;
  for (let t = (offset / OFFSETS.length) * every; t < ms; t += every) {
    const hands = movement(t).map(({ pose, size = 0.2, ...held }) => shake(landmarks(pose, { size, ...held }), size));
    if (detector.update(hands, 60_000 + t, SV.thresholds())) snaps++;
  }
  return snaps;
}

const snap = (timing, held) => (t) => [{ pose: poseAt(snapping(timing), t), ...held }];

/**
 * A snap has to be caught at nine offsets out of ten. The tenth is a picture
 * taken halfway through the flick itself, which shows two half-movements.
 */
function assertCaught(movement, options, what = 'the snap') {
  const counts = OFFSETS.map((offset) => countSnaps(movement, { ...options, offset }));
  assert.ok(counts.filter((n) => n === 1).length >= 9, `${what}: snaps counted at ten offsets: ${counts.join(' ')}`);
}

function assertIgnored(movement, options, what = 'the movement') {
  const counts = OFFSETS.map((offset) => countSnaps(movement, { ...options, offset }));
  assert.ok(counts.every((n) => n === 0), `${what}: snaps counted at ten offsets: ${counts.join(' ')}`);
}

describe('a finger snap', () => {
  test('counts once, not once per picture', () => {
    assert.equal(countSnaps(snap()), 1);
  });

  for (const [name, view] of Object.entries(VIEWS)) {
    test(`is caught whatever moment the pictures fall on, seen ${name}`, () => {
      assertCaught(snap({}, view));
    });
  }

  test('is caught whether the flick is quick or lazy', () => {
    for (const flick of [5, 10, 20, 40]) assertCaught(snap({ flick }, VIEWS['three-quarter']), {}, `${flick} ms flick`);
  });

  test('is caught after a short press or a deliberate one', () => {
    for (const press of [150, 250, 400]) assertCaught(snap({ press, flickAt: 700 }), {}, `${press} ms press`);
  });

  test('is caught close to the lens and across the room', () => {
    for (const size of [0.05, 0.1, 0.25, 0.45]) assertCaught(snap({}, { size }), {}, `hand ${size} of the picture's height`);
  });

  test('is caught whichever way the hand points', () => {
    for (const roll of [-135, -90, -45, 45, 90, 135, 180]) assertCaught(snap({}, { roll, yaw: -45 }), {}, `turned ${roll}°`);
  });

  test('is caught from the left hand as well', () => {
    assertCaught(snap({}, { left: true, yaw: 45 }));
  });

  test('is caught with a 25 fps camera, which gives twelve readings a second', () => {
    for (const [name, view] of Object.entries(VIEWS)) assertCaught(snap({}, view), { every: 1000 / 12 }, name);
  });

  test('is caught when hand readings come in slowly, because the machine is busy', () => {
    for (const every of [100, 133, 170]) assertCaught(snap({}, VIEWS['three-quarter']), { every }, `a reading every ${every} ms`);
  });

  test('is caught however long you hold your fingers together first', () => {
    for (const press of [600, 700, 800, 1500, 3000]) {
      assertCaught(snap({ press, flickAt: press + 300 }, VIEWS['three-quarter']), { ms: press + 1500 }, `held ${press} ms`);
    }
  });

  test('is caught when the tracker loses the hand for one reading in the blur of the flick', () => {
    const view = VIEWS['three-quarter'];
    const blurred = (t) => (t > 450 && t <= 450 + READING_MS ? [] : snap({}, view)(t));
    assertCaught(blurred);
  });

  test('is caught in a wide picture with the hand held sideways and the fingers loosely together', () => {
    const loose = blend(POSES.loaded, POSES.relaxed, 0.2);
    const keys = [[0, POSES.relaxed], [200, loose], [450, loose], [460, POSES.snapped], [710, POSES.snapped]];
    for (const roll of [-90, 90]) {
      const counts = OFFSETS.map((offset) => {
        SV.settings.sensitivity = 0.5;
        const detector = new SV.SnapDetector();
        let snaps = 0;
        for (let t = (offset / OFFSETS.length) * READING_MS; t < 1200; t += READING_MS) {
          const hand = landmarks(poseAt(keys, t), { roll, aspect: 16 / 9 });
          if (detector.update([hand], 60_000 + t, SV.thresholds(), 16 / 9)) snaps++;
        }
        return snaps;
      });
      assert.ok(counts.filter((n) => n === 1).length >= 9, `turned ${roll}°: snaps counted at ten offsets: ${counts.join(' ')}`);
    }
  });

  test('can be followed by another a second later', () => {
    const twice = (t) => snap({}, VIEWS['thumb side'])(t < 1100 ? t : t - 1100);
    assert.equal(countSnaps(twice, { ms: 3000 }), 2);
  });

  test('is caught from whichever hand makes it when both are in view', () => {
    const resting = { pose: POSES.relaxed, at: [0.2, 0.8] };
    assertCaught((t) => [...snap({}, { at: [0.7, 0.5] })(t), resting], {}, 'snapping hand listed first');
    assertCaught((t) => [resting, ...snap({}, { at: [0.7, 0.5] })(t)], {}, 'snapping hand listed second');
  });
});

/** Swings between -1 and 1 every `period` ms. */
const swing = (t, period) => Math.sin((2 * Math.PI * t) / period);

/** Presses and lets go within 150 ms of `at`, as a finger does on a key. */
const stroke = (t, at) => (t < at || t > at + 150 ? 0 : Math.sin((Math.PI * (t - at)) / 150));

/** Seen from a webcam above the screen: back of the hand, fingertips toward the lens. */
const AT_THE_KEYBOARD = { yaw: 180, roll: 180, at: [0.6, 0.55] };

describe('not a snap', () => {
  test('typing', () => {
    const order = ['index', 'middle', 'ring', 'index', 'thumb', 'pinky', 'middle', 'index', 'ring', 'thumb'];
    const typing = (pitch) => (t) => {
      const pose = structuredClone(POSES.typing);
      order.forEach((finger, i) => {
        const down = stroke(t % 2000, i * 200);
        if (finger === 'thumb') pose.thumb[2] += 0.12 * down; else pose[finger][0] += 12 * down;
      });
      return [{ pose, pitch, ...AT_THE_KEYBOARD }];
    };
    for (const pitch of [20, 35, 50]) assertIgnored(typing(pitch), { ms: 10_000 }, `camera ${pitch}° above the keys`);
  });

  test('drumming your fingers', () => {
    const drumming = (t) => {
      const pose = structuredClone(POSES.typing);
      ['pinky', 'ring', 'middle', 'index'].forEach((finger, i) => { pose[finger][0] += 18 * stroke(t % 600, i * 70); });
      return [{ pose, pitch: 35, ...AT_THE_KEYBOARD }];
    };
    assertIgnored(drumming, { ms: 6000 });
  });

  test('waving', () => {
    for (const hand of ['open', 'relaxed']) {
      const wave = (t) => [{ pose: POSES[hand], roll: 25 * swing(t, 450), at: [0.5 + 0.08 * swing(t, 450), 0.6] }];
      assertIgnored(wave, { ms: 6000 }, `${hand} hand`);
    }
  });

  test('scratching', () => {
    const scratching = (t) => {
      const curl = 0.5 - 0.5 * swing(t, 220);
      const pose = { ...POSES.relaxed };
      for (const f of ['index', 'middle', 'ring']) pose[f] = [pose[f][0] + 20, pose[f][1] + 10 + 25 * curl, pose[f][2] + 10 * curl];
      return [{ pose, yaw: -45 }];
    };
    assertIgnored(scratching, { ms: 6000 });
  });

  test('slowly pinching and letting go', () => {
    const slowPinch = [[0, POSES.relaxed], [600, POSES.loaded], [900, POSES.loaded], [1500, POSES.relaxed]];
    for (const [name, view] of Object.entries(VIEWS)) assertIgnored((t) => [{ pose: poseAt(slowPinch, t), ...view }], {}, name);
  });

  test('holding a pinch still', () => {
    for (const [name, view] of Object.entries(VIEWS)) assertIgnored(() => [{ pose: POSES.pinched, ...view }], { ms: 6000 }, name);
  });

  test('making a point, or waving a pen, with thumb and fingers held together', () => {
    // The fingers never part, so there is no second beat however fast the hand goes.
    const beat = (view) => (t) => [{ ...view, pose: POSES.pinched, at: [0.5 + 0.05 * swing(t, 900), 0.6 + 0.12 * swing(t, 450)] }];
    for (const [name, view] of Object.entries(VIEWS)) assertIgnored(beat(view), { ms: 6000 }, name);
  });

  test('talking with a fist, a pointing finger, a loose hand or a thumb on a finger', () => {
    const pointing = { ...POSES.fist, index: [8, 10, 6], thumb: [0.12, 0.86, 0.5] };
    for (const [name, pose] of Object.entries({ fist: POSES.fist, pointing, relaxed: POSES.relaxed, 'thumb on a finger': POSES.loaded })) {
      const lively = (view) => (t) => [{
        ...view, pose, at: [0.5 + 0.1 * swing(t, 500), 0.55 + 0.09 * swing(t + 80, 685)], roll: 25 * swing(t, 830), size: 0.25,
      }];
      for (const [seen, view] of Object.entries(VIEWS)) assertIgnored(lively(view), { ms: 6000, unsteady: 0.02 }, `${name}, ${seen}`);
    }
  });

  test('a closed or pinched hand coming into the picture or leaving it', () => {
    for (const pose of [POSES.fist, POSES.pinched]) {
      const through = (t) => {
        const x = t < 1000 ? 1.3 - 0.8 * Math.min(1, t / 400) : 0.5 + 0.8 * Math.min(1, (t - 1000) / 400);
        return x > 1.15 ? [] : [{ pose, yaw: -45, at: [x, 0.6] }];
      };
      assertIgnored(through);
    }
  });

  test('closing your hand to pick something up', () => {
    const grab = [[200, POSES.open], [600, POSES.fist], [1200, POSES.fist], [1700, POSES.open]];
    for (const [name, view] of Object.entries(VIEWS)) assertIgnored((t) => [{ pose: poseAt(grab, t), ...view }], {}, name);
  });

  // MediaPipe lists the hands it is already following first, so losing one for a
  // moment swaps them, and the first entry jumps from one hand to the other.
  const chin = { pose: POSES.fist, yaw: -45, at: [0.4, 0.45] };
  const mug = { pose: POSES.mug, yaw: 180, at: [0.7, 0.75] };

  test('one hand under your chin and the other around a mug, whichever is listed first', () => {
    assertIgnored((t) => (Math.floor(t / 500) % 2 ? [mug, chin] : [chin, mug]), { ms: 6000 });
  });

  test('taking one hand out of the picture while the other stays', () => {
    assertIgnored((t) => (t < 1000 ? [chin, mug] : [mug]));
  });

  test('flicking a crumb away, where the finger springs outward instead of into the palm', () => {
    const flick = [[200, POSES.relaxed], [400, POSES.loaded], [650, POSES.loaded], [690, POSES.open], [1000, POSES.open]];
    for (const [name, view] of Object.entries(VIEWS)) assertIgnored((t) => [{ pose: poseAt(flick, t), ...view }], {}, name);
  });

  test('a pinched hand leaving the picture and coming back with a mug', () => {
    assertIgnored((t) => (t < 300 ? [{ pose: POSES.pinched, yaw: -45, at: [0.4, 0.5] }] : t < 500 ? [] : [mug]));
  });

  test('an empty picture, or a hand only partly made out', () => {
    const detector = new SV.SnapDetector();
    const partly = landmarks(POSES.loaded).slice(0, 12);
    [undefined, null, [], [null], [partly]].forEach((hands, i) => {
      assert.equal(detector.update(hands, 60_000 + i * READING_MS, SV.thresholds()), false);
    });
  });
});

describe('snap sensitivity', () => {
  const at = (sensitivity) => { SV.settings.sensitivity = sensitivity; return { ...SV.thresholds() }; };

  test('turned up, asks for less of everything', () => {
    for (const [lower, higher] of [[0, 0.5], [0.5, 1]].map((pair) => pair.map(at))) {
      assert.ok(higher.pinch > lower.pinch, 'fingers may stay further apart');
      assert.ok(higher.flickSpeed < lower.flickSpeed, 'the flick may be slower');
      assert.ok(higher.flickWindowMs > lower.flickWindowMs, 'the flick may come later');
      assert.ok(higher.audioWindowMs > lower.audioWindowMs, 'the click may be further off');
    }
  });

  test('decides whether a half-hearted snap counts', () => {
    const halfHearted = snap({ flick: 180 }, VIEWS['three-quarter']);
    assertCaught(halfHearted, { sensitivity: 1 });
    assertIgnored(halfHearted, { sensitivity: 0 });
  });

  test('decides whether fingers that do not quite touch count', () => {
    const nearly = blend(POSES.loaded, POSES.relaxed, 0.2);
    const loose = [[0, POSES.relaxed], [200, nearly], [450, nearly], [460, POSES.snapped]];
    const movement = (t) => [{ pose: poseAt(loose, t), yaw: -45 }];
    assertCaught(movement, { sensitivity: 1 });
    assertIgnored(movement, { sensitivity: 0 });
  });

  test('never makes a clean snap impossible', () => {
    for (const sensitivity of [0, 0.25, 0.75, 1]) assertCaught(snap({}, VIEWS['thumb side']), { sensitivity }, `sensitivity ${sensitivity}`);
  });
});
