// The dissolve, judged by what ends up on screen: how much of you is left, in
// what order you go, where the dust is, and whether all of you comes back.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Clock, loadScripts } from './support/world.mjs';
import { FakeCanvas, FakeImageData } from './support/canvas.mjs';

const DIRECTIONS = ['right', 'left', 'up', 'scatter'];
const FRAME_MS = 1000 / 30;
const W = 128, H = 72;
const ROOM = [40, 60, 50];
const SHIRT = [25, 45, 230];

/** Head and shoulders in the middle, with room to every side for dust to go. */
const body = (x, y) => (y > 38 ? x >= 45 && x < 83 && y < 67 : Math.hypot(x - 64, y - 26) < 10.5);

function paint(width, height, colourAt) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) pixels.set([...colourAt(i), 255], i * 4);
  return pixels;
}

/** Somebody in front of a plain room, and the renderer that dissolves them. */
class Scene {
  constructor({ seed } = {}) {
    this.clock = new Clock();
    const { SV } = loadScripts(['src/lib/dust.js'], { clock: this.clock, seed, globals: { OffscreenCanvas: FakeCanvas } });
    this.dust = new SV.DustRenderer(W, H);
    this.show(body);
  }

  /** Puts `covers` in front of a camera of this size; null means nobody can tell where you are. */
  show(covers, width = W, height = H) {
    Object.assign(this, { width, height, canvas: new FakeCanvas(width, height) });
    this.mask = covers && Float32Array.from({ length: width * height }, (_, i) => (covers(i % width, Math.floor(i / width)) ? 1 : 0));
    this.room = paint(width, height, () => ROOM);
    this.frame = new FakeImageData(width, height, paint(width, height, (i) => (this.mask?.[i] ? SHIRT : ROOM)));
    this.dust.resize(width, height);
    return this;
  }

  start({ direction = 'right', durationMs = 1400, reverse = false } = {}) {
    this.dust.start({ direction, durationMs, reverse });
    return this;
  }

  /** Paints the empty room and what the renderer adds to it, `ms` later. */
  step(ms = FRAME_MS) {
    this.clock.now += ms;
    this.canvas.pixels.set(this.room);
    return this.dust.render(this.canvas.getContext('2d'), this.frame, this.mask);
  }

  /** Plays on until nothing moves any more. */
  finish() {
    let pictures = 0;
    while (this.step()) assert.ok(++pictures < 400, 'the animation never ends');
    return this;
  }

  finishAt(fps) {
    while (this.step(1000 / fps)) assert.ok(this.clock.now < 120_000, 'the animation never ends');
  }

  #share(reference, where) {
    let hits = 0, all = 0;
    for (let i = 0; i < this.mask.length; i++) {
      if (!this.mask[i] || !where(i % this.width, Math.floor(i / this.width))) continue;
      all++;
      if ([0, 1, 2].every((c) => this.canvas.pixels[i * 4 + c] === reference[i * 4 + c])) hits++;
    }
    return hits / all;
  }

  /** Share of you, or of the part of you picked by `where`, that is as the camera sees it. */
  untouched(where = () => true) { return this.#share(this.frame.data, where); }
  /** Share of you that has given way to the room. */
  gone(where = () => true) { return this.#share(this.room, where); }

  /** Pixels that are not the empty room, away from where you were if `outside`. */
  specks({ outside = false } = {}) {
    const found = [];
    for (let i = 0; i < this.width * this.height; i++) {
      if (outside && this.mask[i]) continue;
      if ([0, 1, 2].some((c) => this.canvas.pixels[i * 4 + c] !== ROOM[c])) found.push([i % this.width, Math.floor(i / this.width)]);
    }
    return found;
  }
}

const percent = (share) => `${Math.round(share * 100)}%`;

describe('vanishing', () => {
  test('starts with all of you there', () => {
    const scene = new Scene().start();
    scene.step(1);
    assert.ok(scene.untouched() > 0.98, `${percent(scene.untouched())} left in the first picture`);
  });

  for (const direction of DIRECTIONS) {
    test(`leaves nothing of you, ${direction}, however short or long it takes`, () => {
      for (const durationMs of [400, 1400, 4000]) {
        assert.deepEqual(new Scene().start({ direction, durationMs }).finish().specks(), [], `${durationMs} ms`);
      }
    });
  }

  test('takes you apart from the edges inward', () => {
    const chest = (x, y) => x >= 58 && x < 70 && y >= 48 && y < 57;
    const edge = (x, y) => [[-2, 0], [2, 0], [0, -2], [0, 2]].some(([dx, dy]) => !body(x + dx, y + dy));
    for (const direction of DIRECTIONS) {
      const scene = new Scene().start({ direction });
      do scene.step(); while (scene.gone(edge) < 0.7 && scene.dust.active);
      assert.equal(scene.gone(chest), 0, `${direction}: the chest is going while there are edges left`);
    }
  });

  test('starts slowly, then lets go', () => {
    const scene = new Scene().start();
    scene.step(700);
    assert.ok(scene.gone() < 0.4, `${percent(scene.gone())} gone at half time`);
  });

  test('takes as long as the setting says', () => {
    for (const durationMs of [400, 1400, 4000]) {
      const scene = new Scene().start({ durationMs });
      scene.step(durationMs * 0.5);
      assert.ok(scene.gone() < 0.5, `${durationMs} ms: ${percent(scene.gone())} gone at half time`);
      scene.step(durationMs * 0.49);
      assert.equal(scene.dust.active, true, `${durationMs} ms: over before its time`);
      scene.step(durationMs * 0.02);
      assert.equal(scene.dust.active, false, `${durationMs} ms: still going when the time is up`);
    }
  });

  test('works when you fill the whole picture', () => {
    for (const direction of DIRECTIONS) {
      const scene = new Scene().show(() => true).start({ direction, durationMs: 400 });
      scene.step(1);
      assert.ok(scene.untouched() > 0.9, `${direction}: not all there to begin with`);
      assert.deepEqual(scene.finish().specks(), [], direction);
    }
  });

  test('works after the camera changed to another picture size', () => {
    const scene = new Scene().show((x, y) => x > 60 && x < 130 && y > 30, 192, 108).start();
    scene.step(1);
    assert.ok(scene.untouched() > 0.98);
    assert.deepEqual(scene.finish().specks(), []);
  });

  test('shows the bare room and comes to an end when nobody can tell where you are', () => {
    const scene = new Scene().show(null).start();
    scene.step(700);
    assert.deepEqual(scene.specks(), []);
    assert.deepEqual(scene.finish().specks(), []);
  });
});

/** Plays `ms` of a big picture without painting it, which would be the slow part. */
function renderOnly(scene, ms, look) {
  scene.dust.layerCtx.putImageData = () => {};
  for (let at = 0; at < ms; at += FRAME_MS) {
    scene.clock.now += FRAME_MS;
    scene.dust.render({ drawImage() {} }, scene.frame, scene.mask);
    look();
  }
}

describe('the dust', () => {
  /** Where the dust is, on average, while there is most of it: right and down are positive. */
  function whereabouts(options) {
    const scene = new Scene().start(options);
    let most = [];
    for (let i = 0; i < 54; i++) {
      scene.step();
      if (i % 6 === 0) { const now = scene.specks({ outside: true }); if (now.length > most.length) most = now; }
    }
    assert.ok(most.length > 50, `only ${most.length} specks of dust ever left the body`);
    const mean = (k, middle) => most.reduce((sum, at) => sum + at[k] - middle, 0) / most.length;
    return { right: mean(0, 64), down: mean(1, 42) };
  }

  test('blows the way the setting says', () => {
    assert.ok(whereabouts({ direction: 'right' }).right > 15);
    assert.ok(whereabouts({ direction: 'left' }).right < -15);
    assert.ok(whereabouts({ direction: 'up' }).down < -10);
    const { right } = whereabouts({ direction: 'scatter' });
    assert.ok(Math.abs(right) < 8, `scattered dust leans ${right.toFixed(0)} px to one side`);
  });

  test('flies back from the side it blew off to', () => {
    // "Reappearing runs the same machinery with time reversed."
    const back = (direction) => whereabouts({ direction, reverse: true }).right;
    assert.ok(back('right') > 0, `blown off to the right, it comes back from ${back('right').toFixed(0)} px`);
    assert.ok(back('left') < 0, `blown off to the left, it comes back from ${back('left').toFixed(0)} px`);
  });

  test('comes off all of you at 720p, not only the parts near the top of the picture', () => {
    const covers = (x, y) => (y > 396 ? x >= 384 && x < 896 : Math.hypot(x - 640, y - 260) < 112);
    const scene = new Scene().show(covers, 1280, 720).start();
    const low = { flakes: 0, body: 0 }, all = { flakes: 0, body: 0 };
    const count = (what, y) => { all[what]++; if (y > 540) low[what]++; };
    scene.mask.forEach((you, i) => { if (you) count('body', Math.floor(i / 1280)); });
    renderOnly(scene, 1400, () => {
      for (const flake of scene.dust.particles) if (flake.life === 1) count('flakes', flake.y);
    });
    const fair = low.body / all.body, share = low.flakes / all.flakes;
    assert.ok(share > fair / 3, `the lowest quarter of the picture holds ${percent(fair)} of you but gives off ${percent(share)} of the dust`);
  });

  test('comes back to all of you at 720p as well', () => {
    const covers = (x, y) => (y > 396 ? x >= 384 && x < 896 : Math.hypot(x - 640, y - 260) < 112);
    const scene = new Scene().show(covers, 1280, 720).start({ reverse: true });
    const top = { flakes: 0, body: 0 }, all = { flakes: 0, body: 0 };
    const count = (what, y) => { all[what]++; if (y < 396) top[what]++; };
    scene.mask.forEach((you, i) => { if (you) count('body', Math.floor(i / 1280)); });
    const known = new Set();
    renderOnly(scene, 1400, () => {
      for (const flake of scene.dust.particles) if (!known.has(flake)) { known.add(flake); count('flakes', flake.y); }
    });
    const fair = top.body / all.body, share = top.flakes / all.flakes;
    assert.ok(share > fair / 2, `your head is ${percent(fair)} of you but gets ${percent(share)} of the dust`);
  });

  test('comes back just as thick when you are hardly gone, and the air is still full of it', () => {
    const covers = (x, y) => (y > 396 ? x >= 384 && x < 896 : Math.hypot(x - 640, y - 260) < 112);
    const returning = (scene) => {
      const old = new Set(scene.dust.particles), flakes = new Set();
      let most = 0;
      scene.start({ reverse: true });
      renderOnly(scene, 1400, () => {
        most = Math.max(most, scene.dust.particles.length);
        for (const flake of scene.dust.particles) if (!old.has(flake)) flakes.add(flake);
      });
      assert.ok(most <= 16_000, `${most} flakes at once`);
      return flakes.size;
    };
    const later = returning(new Scene().show(covers, 1280, 720));
    const scene = new Scene().show(covers, 1280, 720).start();
    renderOnly(scene, 1450, () => {});
    assert.ok(scene.dust.particles.length > 12_000, 'the air was to be full');
    const atOnce = returning(scene);
    assert.ok(atOnce > later * 0.8, `${atOnce} flakes come back instead of ${later}`);
  });

  test('stays within its limits, however much of the picture is you', () => {
    const scene = new Scene().show(() => true, 320, 180).start({ durationMs: 2800 });
    let most = 0, busiest = 0;
    renderOnly(scene, 2800, () => {
      most = Math.max(most, scene.dust.particles.length);
      busiest = Math.max(busiest, scene.dust.particles.filter((flake) => flake.life === 1).length);
    });
    assert.ok(most <= 16_000, `${most} flakes at once`);
    assert.ok(busiest <= 1400, `${busiest} new flakes in one picture`);
  });
});

describe('dust and time', () => {
  /** Plays a dissolve at `fps` until you are gone, then on until the air is clear. */
  function flight(fps) {
    const scene = new Scene().start();
    const from = new Map();
    const look = () => { for (const q of scene.dust.particles) if (!from.has(q)) from.set(q, q.px); };
    while (scene.dust.active) { scene.step(1000 / fps); look(); }
    const { particles } = scene.dust;
    const drift = particles.reduce((sum, q) => sum + q.px - from.get(q), 0) / particles.length;
    const gone = scene.clock.now;
    scene.finishAt(fps);
    return { drift, tail: scene.clock.now - gone };
  }

  test('flies as far and stays as long at any frame rate', () => {
    const usual = flight(30);
    for (const fps of [60, 15, 10]) {
      const { drift, tail } = flight(fps);
      assert.ok(Math.abs(tail - usual.tail) < 350, `${fps} fps: dust in the air for ${tail.toFixed(0)} ms, at 30 fps ${usual.tail.toFixed(0)}`);
      assert.ok(Math.abs(drift / usual.drift - 1) < 0.35, `${fps} fps: drifts ${drift.toFixed(1)} px, at 30 fps ${usual.drift.toFixed(1)}`);
    }
  });

  /** How strongly the dust shows, all of it together. */
  const strength = (scene) => {
    const { data } = scene.dust.image;
    let sum = 0;
    for (let i = 3; i < data.length; i += 4) sum += data[i];
    return sum / 255;
  };

  test('left over from the last snap does not flare up at the next one', () => {
    const scene = new Scene().start();
    scene.step(0);
    while (scene.dust.active) scene.step();
    for (let i = 0; i < 12; i++) scene.step();
    const before = strength(scene);
    assert.ok(before > 5, 'nothing left in the air to look at');
    scene.start({ reverse: true }).step();
    assert.ok(strength(scene) <= before * 1.05, `${before.toFixed(0)} before the second snap, ${strength(scene).toFixed(0)} after`);
  });

  test('is over when the clock says so, painted or not', () => {
    const scene = new Scene().start({ durationMs: 1400 });
    scene.clock.now += 1399;
    assert.equal(scene.dust.expired(scene.clock.now), false);
    scene.clock.now += 1;
    assert.equal(scene.dust.expired(scene.clock.now), true);
  });

  test('can be ended at once, either way', () => {
    for (const reverse of [false, true]) {
      const scene = new Scene().start({ reverse });
      for (let i = 0; i < 20; i++) scene.step();
      scene.dust.finish();
      assert.deepEqual([scene.dust.active, scene.dust.particles.length], [false, 0]);
      assert.equal(scene.step(), false);
      assert.equal(reverse ? scene.untouched() : scene.gone(), 1);
    }
  });

  test('can be shown by itself on top of the live picture', () => {
    const scene = new Scene().start();
    while (scene.dust.active) scene.step();
    const paintOnly = () => {
      scene.clock.now += FRAME_MS;
      scene.canvas.pixels.set(scene.room);
      return scene.dust.renderSpecks(scene.canvas.getContext('2d'));
    };
    assert.equal(paintOnly(), true);
    assert.ok(scene.specks().length > 50);
    let pictures = 0;
    while (paintOnly()) assert.ok(++pictures < 100, 'the dust never settles');
    assert.deepEqual(scene.specks(), []);
    assert.equal(paintOnly(), false);
  });
});

test('moving about once you are gone raises no dust', () => {
  const scene = new Scene().start().finish();
  for (const shift of [6, 14, 25]) {
    const moved = (x, y) => body(x - shift, y);
    scene.mask = scene.mask.map((_, i) => (moved(i % W, Math.floor(i / W)) ? 1 : 0));
    assert.equal(scene.step(), false);
    assert.deepEqual(scene.specks(), [], `after ${shift} px`);
  }
});

describe('coming back', () => {
  test('has the dust land as each part of you turns solid, and none after', () => {
    const scene = new Scene().start({ reverse: true });
    while (scene.dust.active) scene.step();
    assert.equal(scene.dust.particles.length, 0);
  });

  test('starts from an empty room', () => {
    const scene = new Scene().start({ reverse: true });
    scene.step(1);
    assert.deepEqual(scene.specks(), []);
  });

  for (const direction of DIRECTIONS) {
    test(`puts all of you back, ${direction}`, () => {
      // The camera's own picture takes over after the last speck has landed, so
      // a few pixels along the edge may still be settling here; content.test.mjs
      // holds the picture after that to being exactly the camera's.
      const scene = new Scene().start({ direction }).finish().start({ direction, reverse: true }).finish();
      assert.ok(scene.untouched() > 0.99, `${percent(scene.untouched())} of you is back`);
      assert.deepEqual(scene.specks({ outside: true }), [], 'stray dust');
    });
  }

  test('works when you fill the whole picture', () => {
    const scene = new Scene().show(() => true).start({ reverse: true }).finish();
    assert.ok(scene.untouched() > 0.99);
  });
});
