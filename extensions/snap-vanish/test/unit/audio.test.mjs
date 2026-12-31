// The ear. It never decides anything by itself; it only has to know whether
// something clicked at about the same moment as the gesture.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Clock, loadScripts } from './support/world.mjs';

const REPAINT_MS = 1000 / 60;
/** The window content.js allows at the default sensitivity. */
const WINDOW_MS = 310;

// ------------------------------------------------------------------------ sounds
// Each is a level in dB for a pitch and a moment; the loudest one is what shows.

const quietRoom = () => -95;
const fan = (hz) => -62 - hz / 1000;
const together = (...sounds) => (hz, ms) => Math.max(...sounds.map((s) => s(hz, ms)));
const between = (from, ms, level) => (hz, t) => (t >= from && t < from + ms ? level(hz, t - from) : -Infinity);

/** A finger snap: about ten milliseconds of crack, most of it above 2 kHz. */
const click = (at) => between(at, 10, (hz) => (hz > 1800 ? -45 : -65));
/**
 * The same as a microphone gets it in a real room: the walls hand it back, and
 * the further away you are the more of what arrives is echo.
 */
const echoing = (at, { rt60, metres, level = 0 }) => {
  const spread = 10 * Math.log10(10 / (rt60 * 1000 / 13.8));            // ten ms of sound, over the whole echo
  const direct = 20 * Math.log10(0.057 * Math.sqrt(40 / rt60) / metres); // against all of the echo, in 40 m3
  const echo = between(at, 1500, (hz, ms) => (hz > 1800 ? -45 : -65) + spread - direct - (60 * ms) / (rt60 * 1000));
  const both = together(click(at), echo);
  return (hz, ms) => both(hz, ms) + level;
};
/** A door, or a knock on the desk: all of it well below 2 kHz. */
const thump = (at) => between(at, 120, (hz) => (hz < 400 ? -30 : hz < 1500 ? -60 : -110));
/** The "s" of a word: as high as a snap and nearly as loud, but it goes on. */
const sibilant = (at) => between(at, 160, (hz, ms) => (hz > 3000 ? -60 : -80) - Math.max(0, 20 - ms) / 2);

// ------------------------------------------------------------------------ the mic

/** An AudioContext whose analyser obeys the Web Audio rules on window, bins and smoothing. */
function fakeAudio({ sound, clock, sampleRate = 48_000, startsSuspended = false, neverResumes = false }) {
  const contexts = [];
  const beats = [];   // sounds that are playing, each with the moment it ends
  class AudioContext {
    state = startsSuspended ? 'suspended' : 'running';
    sampleRate = sampleRate;
    constructor() { contexts.push(this); }
    createMediaStreamSource() { return { connect() {} }; }
    destination = {};
    get currentTime() { return clock.now / 1000; }
    resume() {
      if (neverResumes) return new Promise(() => {});
      this.state = 'running';
      return Promise.resolve();
    }
    createConstantSource() {
      const beat = { offset: { value: 1 }, connect() {}, start() {}, stop(at) { beat.ends = at * 1000; beats.push(beat); } };
      return beat;
    }
    async close() { this.state = 'closed'; }
    createAnalyser() {
      const context = this;
      let smoothed = null;
      return {
        fftSize: 2048,
        smoothingTimeConstant: 0.8,
        get frequencyBinCount() { return this.fftSize / 2; },
        getFloatFrequencyData(out) {
          smoothed ??= new Float64Array(out.length);
          const span = (this.fftSize / sampleRate) * 1000, looks = 16;
          for (let bin = 0; bin < out.length; bin++) {
            const hz = (bin * sampleRate) / this.fftSize;
            let power = 0;
            for (let k = 0; k < looks; k++) power += 10 ** (sound(hz, clock.now - ((k + 0.5) / looks) * span) / 10) / looks;
            smoothed[bin] = smoothed[bin] * this.smoothingTimeConstant + Math.sqrt(power) * (1 - this.smoothingTimeConstant);
            out[bin] = context.state === 'running' ? 20 * Math.log10(smoothed[bin]) : -Infinity;
          }
        },
      };
    }
  }
  return { AudioContext, contexts, beats };
}

/** Starts listening to `sound`, whose moments count from zero. */
async function listenTo(sound, { repaintMs = REPAINT_MS, ...options } = {}) {
  const clock = new Clock();
  const from = clock.now;
  const repaints = [];
  const { AudioContext, contexts, beats } = fakeAudio({ clock, sound: (hz, t) => sound(hz, t - from), ...options });
  const tab = {
    document: { hidden: false }, watchers: new Set(),
    show(inFront) { this.document.hidden = !inFront; for (const fn of this.watchers) fn(); },
  };
  const { SV } = loadScripts(['src/lib/audio.js'], {
    clock,
    globals: {
      AudioContext, document: tab.document, requestAnimationFrame: (fn) => repaints.push(fn),
      addEventListener: (type, fn) => { if (type === 'visibilitychange') tab.watchers.add(fn); },
      removeEventListener: (type, fn) => { if (type === 'visibilitychange') tab.watchers.delete(fn); },
    },
  });
  const ear = new SV.ClickDetector();
  await ear.start({});
  const run = async (ms) => {
    for (const end = clock.now + ms; clock.now + repaintMs <= end;) {
      await clock.advance(repaintMs);
      if (!tab.document.hidden) for (const fn of repaints.splice(0)) fn(clock.now);
      for (const beat of beats.filter((b) => b.ends <= clock.now)) { beats.splice(beats.indexOf(beat), 1); beat.onended(); }
    }
  };
  return { ear, run, repaints, contexts, tab, beats, from };
}

const heard = async (sound, ms, options) => {
  const { ear, run } = await listenTo(sound, options);
  await run(ms);
  return ear.recentClick(WINDOW_MS);
};

describe('the click of a snap', () => {
  test('is heard in a quiet room', async () => {
    assert.equal(await heard(together(quietRoom, click(1000)), 1100), true);
  });

  test('is heard wherever it falls between two repaints', async () => {
    for (let ms = 0; ms < REPAINT_MS; ms += 2) {
      assert.equal(await heard(together(quietRoom, click(1000 + ms)), 1100), true, `${ms} ms after a repaint`);
    }
  });

  test('is heard over a running fan', async () => {
    assert.equal(await heard(together(quietRoom, fan, click(3000)), 3100), true);
  });

  test('is heard through a 44.1 kHz microphone too', async () => {
    assert.equal(await heard(together(quietRoom, click(1000)), 1100, { sampleRate: 44_100 }), true);
  });

  test('is heard in rooms that echo, near and far, loud and quiet, at 60 and 120 repaints a second', async () => {
    for (const rt60 of [0.2, 0.4, 0.6, 0.9]) {
      for (const metres of [0.5, 1]) {
        for (const [level, room] of [[0, -95], [-25, -95], [-50, -130]]) {
          for (const repaintMs of [1000 / 60, 1000 / 120]) {
            const sound = together(() => room, echoing(1000 + 10 * metres, { rt60, metres, level }));
            assert.equal(await heard(sound, 1200, { repaintMs }), true,
              `${rt60} s of echo, ${metres} m away, ${level} dB, every ${repaintMs.toFixed(0)} ms`);
          }
        }
      }
    }
  });

  test('counts from when it began, however long the echo kept it uncertain', async () => {
    const { ear, run, from } = await listenTo(together(quietRoom, echoing(1000, { rt60: 0.9, metres: 1 })));
    await run(1200);
    const began = ear.lastClickAt - from;
    assert.ok(began >= 1000 && began <= 1000 + 2 * REPAINT_MS, `${began.toFixed(0)} ms instead of 1000`);
  });

  test('is heard again when you snap a second time', async () => {
    assert.equal(await heard(together(quietRoom, click(500), click(2000)), 2100), true);
  });

  test('is forgotten once the window has passed', async () => {
    const { ear, run } = await listenTo(together(quietRoom, click(1000)));
    await run(1250);
    assert.equal(ear.recentClick(WINDOW_MS), true);
    await run(150);
    assert.equal(ear.recentClick(WINDOW_MS), false);
  });
});

describe('not the click of a snap', () => {
  test('silence', async () => {
    assert.equal(await heard(() => -Infinity, 1000), false);
  });

  test('a fan, however loud, that has been running all along', async () => {
    assert.equal(await heard(together(quietRoom, fan), 3000), false);
  });

  test('a fan that cuts out for a moment and comes back', async () => {
    const stutter = (hz, ms) => (ms > 3000 && ms < 3150 ? -Infinity : fan(hz));
    assert.equal(await heard(together(quietRoom, stutter), 3300), false);
  });

  test('noise that swells slowly', async () => {
    assert.equal(await heard((_hz, ms) => -95 + Math.min(40, ms / 50), 2000), false);
  });

  test('a door closing or a knock on the desk', async () => {
    assert.equal(await heard(together(quietRoom, thump(1000)), 1150), false);
  });

  test('a tap turned on, which starts as suddenly as a snap but runs on', async () => {
    const tap = between(1000, 2000, (hz) => (hz > 1500 ? -52 : -70));
    assert.equal(await heard(together(quietRoom, tap), 1200), false);
  });

  test('the "s" in something you are saying', async () => {
    assert.equal(await heard(together(quietRoom, sibilant(1000)), 1250), false);
  });
});

describe('listening', () => {
  test('wakes an audio context that the browser created suspended', async () => {
    assert.equal(await heard(together(quietRoom, click(1000)), 1100, { startsSuspended: true }), true);
  });

  test('uses one audio context however often it is started', async () => {
    const { ear, contexts } = await listenTo(quietRoom);
    await ear.start({});
    assert.equal(contexts.length, 1);
  });

  test('stops for good when told to, and gives the audio context back', async () => {
    const { ear, run, repaints, contexts } = await listenTo(together(quietRoom, click(1000)));
    await run(500);
    ear.stop();
    await run(600);
    assert.equal(ear.running, false);
    assert.equal(ear.recentClick(WINDOW_MS), false);
    assert.equal(repaints.length, 0);
    assert.equal(contexts[0].state, 'closed');
    ear.stop();
  });

  test('lets go of the microphone when it stops', async () => {
    const { ear } = await listenTo(quietRoom);
    ear.stop();
    let live = 2;
    const track = () => ({ stop: () => { live--; } });
    const microphone = [track(), track()];
    await ear.start({ getTracks: () => microphone });
    ear.stop();
    assert.equal(live, 0);
  });

  test('does not carry a click over into the next time', async () => {
    const { ear, run } = await listenTo(together(quietRoom, click(1000)));
    await run(1100);
    assert.equal(ear.recentClick(WINDOW_MS), true);
    ear.stop();
    await ear.start({});
    assert.equal(ear.recentClick(WINDOW_MS), false);
  });

  test('has heard nothing yet on a page that has only just opened', () => {
    const clock = new Clock(50);
    const { SV } = loadScripts(['src/lib/audio.js'], { clock });
    assert.equal(new SV.ClickDetector().recentClick(WINDOW_MS), false);
  });

  test('starts even if the browser keeps the audio context waiting', { timeout: 5000 }, async () => {
    const { ear, run } = await listenTo(together(quietRoom, click(1000)), { startsSuspended: true, neverResumes: true });
    assert.equal(ear.running, true);
    await run(1100);
    assert.equal(ear.recentClick(WINDOW_MS), false);
  });

  test('goes on while another tab is in front, where nothing is repainted', async () => {
    const { ear, run, tab, beats } = await listenTo(together(quietRoom, click(1000), click(3000)));
    await run(200);
    tab.show(false);
    await run(900);
    assert.equal(ear.recentClick(WINDOW_MS), true, 'a click in the background');
    tab.show(true);
    await run(500);
    assert.equal(beats.length, 0, 'still being woken by the audio clock');
    await run(1500);
    assert.equal(ear.recentClick(WINDOW_MS), true, 'a click after coming back');
  });

  test('can be started again after being stopped', async () => {
    const { ear, run, contexts } = await listenTo(together(quietRoom, click(1000)));
    ear.stop();
    await ear.start({});
    await run(1100);
    assert.equal(contexts.length, 2);
    assert.equal(ear.recentClick(WINDOW_MS), true);
  });
});
