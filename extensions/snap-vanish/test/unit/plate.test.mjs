// The remembered room: what is learned, what is never learned, and how the part
// you were always sitting in front of gets filled in.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './support/world.mjs';
import { FakeCanvas, FakeImageData } from './support/canvas.mjs';

const { SV } = loadScripts(['src/lib/plate.js'], { globals: { OffscreenCanvas: FakeCanvas } });

const PERSON = [25, 45, 230];
const WALL = [200, 190, 170];
const DESK = [70, 50, 40];

/** A camera frame from a colour per pixel. */
function frame(width, height, colourAt) {
  const image = new FakeImageData(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) image.data.set([...colourAt(x, y), 255], (y * width + x) * 4);
  }
  return image;
}

/** How sure the segmenter is, per pixel, that it is looking at a person. */
const maskOf = (width, height, confidenceAt) =>
  Float32Array.from({ length: width * height }, (_, i) => confidenceAt(i % width, Math.floor(i / width)));

/** A plate that has watched `room` for a while with somebody in front of part of it. */
function learned(width, height, room, isCovered = () => false, frames = 10) {
  const plate = new SV.BackgroundPlate(width, height);
  const seen = frame(width, height, (x, y) => (isCovered(x, y) ? PERSON : room(x, y)));
  const mask = maskOf(width, height, (x, y) => (isCovered(x, y) ? 1 : 0));
  for (let i = 0; i < frames; i++) plate.update(seen, mask);
  return plate;
}

const shown = (plate, x, y) => {
  const { pixels } = plate.render();
  return [...pixels.subarray((y * plate.width + x) * 4, (y * plate.width + x) * 4 + 3)];
};
const distance = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

function assertColour(actual, expected, tolerance, what) {
  assert.ok(distance(actual, expected) <= tolerance, `${what}: ${actual.map(Math.round)} should be within ${tolerance} of ${expected}`);
}

describe('learning the room', () => {
  test('never happens without a person mask, because you might be in the picture', () => {
    const plate = new SV.BackgroundPlate(8, 8);
    assert.equal(plate.update(frame(8, 8, () => PERSON), null), false);
    assert.equal(plate.coverage, 0);
  });

  test('never happens with a mask made for a picture of another size', () => {
    const plate = new SV.BackgroundPlate(16, 8);
    for (const mask of [maskOf(8, 4, () => 0), maskOf(32, 16, () => 0)]) {
      assert.equal(plate.update(frame(16, 8, () => PERSON), mask), false);
    }
    assert.equal(plate.coverage, 0);
  });

  test('keeps a few pixels away from you, because the mask is never exact', () => {
    // You are in columns 200 to 299; the mask misses the outermost two of them.
    const [w, h] = [480, 270];
    const mask = maskOf(w, h, (x) => (x >= 202 && x < 298 ? 1 : 0));
    const plate = new SV.BackgroundPlate(w, h);
    for (let i = 0; i < 10; i++) plate.update(frame(w, h, (x) => (x >= 200 && x < 300 ? PERSON : WALL)), mask);
    for (const x of [150, 199, 200, 201, 250, 298, 299, 300, 350]) assertColour(shown(plate, x, 135), WALL, 1, `column ${x}`);
    assert.ok(plate.coverage > 0.75, `only ${plate.coverage} of the picture learned`);
  });

  test('never takes in anything that might be you, however long you sit there', () => {
    // The left half goes from barely person-ish to certain; the right is clear.
    const mask = maskOf(16, 8, (x) => (x < 8 ? 0.15 + x * 0.12 : 0));
    const plate = new SV.BackgroundPlate(16, 8);
    for (let i = 0; i < 300; i++) plate.update(frame(16, 8, (x) => (x < 8 ? PERSON : WALL)), mask);
    assert.equal(plate.coverage, 0.5);
    for (let x = 0; x < 16; x++) assertColour(shown(plate, x, 4), WALL, 1, `column ${x}`);
  });

  test('keeps the first look at a spot at full strength', () => {
    const plate = new SV.BackgroundPlate(8, 8);
    plate.update(frame(8, 8, () => WALL), maskOf(8, 8, () => 0));
    assertColour([...plate.data.subarray(0, 3)], WALL, 0, 'after one frame');
  });

  test('is not thrown by one odd frame', () => {
    const plate = learned(8, 8, () => WALL);
    plate.update(frame(8, 8, () => [255, 255, 255]), maskOf(8, 8, () => 0));
    assertColour(shown(plate, 4, 4), WALL, 10, 'after a flash');
  });

  test('follows the light as it changes over a few seconds', () => {
    const plate = learned(8, 8, () => WALL);
    const evening = [120, 110, 100];
    for (let i = 0; i < 90; i++) plate.update(frame(8, 8, () => evening), maskOf(8, 8, () => 0));
    assertColour(shown(plate, 4, 4), evening, 2, 'after three seconds of new light');
  });

  test('picks up what was behind you once you move', () => {
    const plate = learned(20, 10, () => WALL, (x) => x < 10);
    const behind = [40, 160, 60];
    for (let i = 0; i < 10; i++) {
      plate.update(frame(20, 10, (x) => (x < 10 ? behind : PERSON)), maskOf(20, 10, (x) => (x < 10 ? 0 : 1)));
    }
    assertColour(shown(plate, 3, 5), behind, 1, 'where you were');
    assertColour(shown(plate, 15, 5), WALL, 1, 'where you are now');
  });

  test('reports how much of the picture it knows', () => {
    assert.equal(new SV.BackgroundPlate(10, 10).coverage, 0);
    assert.equal(learned(10, 10, () => WALL, (x) => x < 3).coverage, 0.7);
    assert.equal(learned(10, 10, () => WALL).coverage, 1);
  });

  test('does not call a spot known after a single glimpse', () => {
    assert.equal(learned(10, 10, () => WALL, () => false, 1).coverage, 0);
  });
});

describe('knowing the spot you are sitting in front of', () => {
  const sitting = (x0) => maskOf(40, 20, (x) => (x >= x0 && x < x0 + 10 ? 1 : 0));

  test('is nothing while you have not moved, however much of the picture is known', () => {
    const plate = learned(40, 20, () => WALL, (x) => x >= 10 && x < 20);
    assert.equal(plate.coverage, 0.75);
    assert.equal(plate.behind(sitting(10)), 0);
  });

  test('is as much of it as you have moved away from', () => {
    const plate = learned(40, 20, () => WALL, (x) => x >= 10 && x < 20);
    assert.equal(plate.behind(sitting(15)), 0.5);
    assert.equal(plate.behind(sitting(25)), 1);
  });

  test('is all of it once the empty room was captured', () => {
    const plate = new SV.BackgroundPlate(40, 20);
    plate.captureFull(frame(40, 20, () => WALL));
    assert.equal(plate.behind(sitting(10)), 1);
  });

  test('is no question when nobody is in the picture', () => {
    assert.equal(new SV.BackgroundPlate(40, 20).behind(maskOf(40, 20, () => 0)), 1);
  });

  test('is unknown when nobody can tell where you are', () => {
    const plate = learned(40, 20, () => WALL);
    assert.equal(plate.behind(null), null);
    assert.equal(plate.behind(maskOf(20, 10, () => 1)), null);
  });
});

describe('capturing the empty room', () => {
  test('takes the whole picture as it is, at once', () => {
    const plate = learned(12, 8, () => WALL, (x) => x < 6);
    const room = (x, y) => [x * 20, y * 30, 90];
    plate.captureFull(frame(12, 8, room));
    assert.equal(plate.coverage, 1);
    for (const [x, y] of [[0, 0], [5, 3], [11, 7]]) assertColour(shown(plate, x, y), room(x, y), 0, `${x},${y}`);
  });

  test('can be forgotten again', () => {
    const plate = learned(8, 8, () => WALL);
    plate.reset();
    assert.equal(plate.coverage, 0);
  });
});

describe('a change of picture size', () => {
  test('starts the room over, because the old one no longer lines up', () => {
    const plate = learned(8, 8, () => WALL);
    plate.resize(16, 9);
    assert.equal(plate.coverage, 0);
    assert.deepEqual([plate.canvas.width, plate.canvas.height, plate.seen.length], [16, 9, 144]);
  });

  test('of the same shape keeps the room, scaled', () => {
    const room = (x, y, w, h) => (y < h / 2 ? WALL : x < w / 2 ? DESK : [40, 160, 60]);
    for (const [w, h] of [[32, 18], [128, 72], [96, 54]]) {
      const plate = learned(64, 36, (x, y) => room(x, y, 64, 36), (x) => x >= 48);
      assert.equal(plate.resize(w, h), true, `to ${w}x${h}`);
      assert.deepEqual([plate.canvas.width, plate.canvas.height], [w, h]);
      assert.ok(Math.abs(plate.coverage - 0.75) < 0.04, `to ${w}x${h}: ${plate.coverage} known instead of three quarters`);
      for (const [x, y] of [[0.1, 0.1], [0.6, 0.2], [0.2, 0.9], [0.65, 0.8]]) {
        const [px, py] = [Math.floor(x * w), Math.floor(y * h)];
        assertColour(shown(plate, px, py), room(px, py, w, h), 1, `to ${w}x${h}, at ${px},${py}`);
      }
    }
  });

  test('says when there was no room to keep', () => {
    assert.equal(new SV.BackgroundPlate(64, 36).resize(128, 72), false);
    assert.equal(learned(64, 36, () => WALL).resize(64, 48), false);
  });

  test('to the size it already has changes nothing', () => {
    const plate = learned(8, 8, () => WALL);
    plate.resize(8, 8);
    assert.equal(plate.coverage, 1);
  });
});

describe('the picture of the empty room', () => {
  test('is the room itself, solid, wherever it has been seen', () => {
    const room = (x, y) => (y < 6 ? WALL : [x * 15, 80, 60]);
    const plate = learned(16, 12, room);
    const { pixels } = plate.render();
    for (let y = 0; y < 12; y++) for (let x = 0; x < 16; x++) assertColour(shown(plate, x, y), room(x, y), 1, `${x},${y}`);
    for (let i = 3; i < pixels.length; i += 4) assert.equal(pixels[i], 255);
  });

  test('is only worked out again when something was learned', () => {
    const plate = learned(8, 8, () => WALL);
    let painted = 0;
    const put = plate.ctx.putImageData.bind(plate.ctx);
    plate.ctx.putImageData = (...args) => { painted++; put(...args); };
    plate.render(); plate.render(); plate.render();
    assert.equal(painted, 1);
    plate.update(frame(8, 8, () => WALL), maskOf(8, 8, () => 0));
    plate.render();
    assert.equal(painted, 2);
  });

  // From here on: somebody who never once moved from their seat.
  const W = 160, H = 90;
  const seat = (x, y) => (y > 50 ? x >= 50 && x < 110 : Math.hypot(x - 80, y - 34) < 17);

  test('closes the hole behind you when the wall is plain', () => {
    const plate = learned(W, H, () => WALL, seat);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) assertColour(shown(plate, x, y), WALL, 1, `${x},${y}`);
  });

  test('carries on whatever is right beside the hole, not something from further away', () => {
    // A light wall above a dark desk. Six pixels inside the edge of the hole the
    // desk is six pixels away and the wall is twenty or more.
    const plate = learned(W, H, (_x, y) => (y < 60 ? WALL : DESK), seat);
    for (const y of [80, 88]) {
      for (const x of [55, 104]) {
        const colour = shown(plate, x, y);
        assert.ok(distance(colour, DESK) < distance(colour, WALL),
          `the desk is next to ${x},${y} but it was filled with ${colour.map(Math.round)}, wall being ${WALL} and desk ${DESK}`);
      }
    }
  });

  test('fills a body-sized hole at 1280x720 from both sides, and the desk carries on behind it', () => {
    const [w, h] = [1280, 720];
    const LEFT = [200, 190, 170], RIGHT = [120, 140, 190];
    const you = (x, y) => (y > 370 ? x >= 330 && x < 950 : Math.hypot(x - 640, y - 260) < 120);
    const plate = learned(w, h, (x, y) => (y >= 640 ? DESK : x < 640 ? LEFT : RIGHT), you, 5);
    for (const x of [360, 640, 920]) assertColour(shown(plate, x, 690), DESK, 20, `the desk at ${x}`);
    assertColour(shown(plate, 360, 560), LEFT, 12, 'left of the hole');
    assertColour(shown(plate, 920, 560), RIGHT, 12, 'right of the hole');
    const middle = shown(plate, 640, 560);
    assert.ok(distance(middle, LEFT) > 20 && distance(middle, RIGHT) > 20, `the middle belongs to neither side: ${middle}`);
  });

  test('fills a hole that takes up whole rows and whole columns', () => {
    const plate = learned(64, 36, () => WALL, (x, y) => (x >= 8 && x < 56) || (y >= 8 && y < 28));
    for (const [x, y] of [[32, 18], [0, 18], [32, 0], [63, 27]]) assertColour(shown(plate, x, y), WALL, 1, `${x},${y}`);
  });

  test('leaves no black hole, whichever side of the picture you sat at', () => {
    const sides = {
      left: (x) => x < 60,
      right: (x) => x >= 100,
      'left, head below the top': (x, y) => x < 60 && y > 20,
      'the middle, head cut off by the top': (x) => x >= 40 && x < 120,
    };
    const black = Object.entries(sides).flatMap(([side, isCovered]) => {
      const { pixels } = learned(W, H, () => WALL, isCovered).render();
      let n = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] < 30) n++;
      return n ? [`${side}: ${n} black pixels`] : [];
    });
    assert.deepEqual(black, []);
  });
});
