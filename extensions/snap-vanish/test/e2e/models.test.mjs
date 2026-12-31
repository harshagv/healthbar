// What the models add: they learn the room without your doing, and cut you out
// of it. This is the extension as released, with MediaPipe's real segmenter
// looking at a drawn person, which it accepts as one (see harness/scene.mjs).
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { cannotRun, openBrowser, SAME_PICTURE } from './harness/meeting.mjs';
import { difference, emptyRoom, personAt, tilesOf, traceOfYou } from './harness/scene.mjs';

/**
 * Of the 255 levels between black and white. A room without you measures 0 give
 * or take 0.5, you in your seat 96. From about 4 a face shows on a plain wall.
 */
const NO_TRACE = 2;

/** Close enough to tell that it is the room, with you gone. How clean it is has tests of its own. */
const ROUGHLY = { tolerance: 25, forFrames: 30 };

describe('with the real models', { skip: cannotRun({ models: true }) }, () => {
  let browser;
  before(async () => { browser = await openBrowser(); });
  after(() => browser?.close());

  async function joined(t) {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.modelsReady();
    await meeting.ready();
    return meeting;
  }

  /** Sit for a second, lean out of the picture for a second, and sit down again. */
  async function moveAbout() {
    const path = Array.from({ length: 17 }, (_, i) => 160 + i * 10);
    const follow = async (steps) => {
      for (const x of steps) {
        browser.camera.show(personAt(x));
        await sleep(33);
      }
    };
    await sleep(1000);
    await follow(path);
    await sleep(1000);
    await follow(path.toReversed());
  }

  test("the models start under Meet's content security policy", async (t) => {
    const meeting = await browser.openMeeting(t);
    const refusesPlainStrings = await meeting.evaluate(() => {
      try {
        document.createElement('script').src = 'https://meet.google.com/script.js';
        return false;
      } catch (error) {
        return error instanceof TypeError;
      }
    });
    assert.ok(refusesPlainStrings, 'control: the page enforces Trusted Types');
    await meeting.join();
    await meeting.modelsReady();
    assert.deepEqual(meeting.errors, []);
  });

  test('once you have moved about you can vanish without capturing the room, and come back', async (t) => {
    const meeting = await joined(t);
    await moveAbout();
    await meeting.othersSee(personAt());
    await meeting.snap();
    await meeting.othersSee(emptyRoom, ROUGHLY);
    assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
    await meeting.snap();
    await meeting.othersSee(personAt(), { forFrames: 10 });
    assert.ok(await meeting.othersHear() > 0.1);
  });

  /** Learns the room by itself, vanishes into it and comes back. */
  async function worksIn(meeting) {
    await moveAbout();
    await meeting.othersSee(personAt());
    await meeting.snap();
    await meeting.othersSee(emptyRoom, ROUGHLY);
    await meeting.snap();
    await meeting.othersSee(personAt(), { forFrames: 10 });
  }

  test('that also works after turning the camera off and on again', async (t) => {
    const meeting = await browser.openMeeting(t);
    const stream = await meeting.join();
    await meeting.modelsReady();
    await stream.turnCameraOff();
    await sleep(500);
    await meeting.join({ video: true });
    await worksIn(meeting);
  });

  test('and when the app opens the camera again before it closes the first', async (t) => {
    const meeting = await browser.openMeeting(t);
    const stream = await meeting.join();
    await meeting.modelsReady();
    await meeting.join({ video: { width: { exact: 160 }, height: { exact: 120 } } });
    await sleep(300);
    await stream.turnCameraOff();
    await worksIn(meeting);
  });

  test('and when the first picture of the camera comes later than the models', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.evaluate(() => { webcam.slowStart = 4000; });
    await meeting.join();
    await meeting.modelsReady();
    assert.equal((await meeting.status()).videoWidth, 0, 'control: there is no picture yet');
    await meeting.othersSee(personAt());
    await worksIn(meeting);
  });

  test('the learned room shows no trace of you', async (t) => {
    const meeting = await joined(t);
    await moveAbout();
    await meeting.othersSee(personAt());
    await meeting.snap();
    const { tiles } = await meeting.othersSee(emptyRoom, ROUGHLY);
    const trace = traceOfYou(tiles);
    assert.ok(trace < NO_TRACE, `your outline is still there, ${trace.toFixed(1)} levels strong`);
  });

  test('a captured room shows no trace of you', async (t) => {
    const meeting = await joined(t);
    browser.camera.show(emptyRoom);
    await sleep(1000);   // you do not press the button the moment you are out of the picture,
    await meeting.captureEmptyRoom();
    await sleep(500);    // nor snap the moment you are back
    await meeting.snap();
    const { tiles } = await meeting.othersSee(emptyRoom, ROUGHLY);
    const trace = traceOfYou(tiles);
    assert.ok(trace < NO_TRACE, `your outline is still there, ${trace.toFixed(1)} levels strong`);
  });

  test('if you have not moved since you joined, snapping does not leave a smeared silhouette', async (t) => {
    const meeting = await joined(t);
    await sleep(2000);
    await meeting.snap();
    await sleep(3500);   // the dust has blown, or the snap was refused, which is fine too
    const { tiles } = await meeting.lastFrame();
    const refused = difference(tiles, tilesOf(personAt())) <= SAME_PICTURE;
    const trace = traceOfYou(tiles);
    assert.ok(refused || trace < NO_TRACE, `a silhouette is left, ${trace.toFixed(1)} levels strong`);
  });

  test('nothing is sent to the network during a call', async (t) => {
    const meeting = await browser.openMeeting(t);
    const contacted = await meeting.watchNetwork();
    await meeting.evaluate(() => fetch('https://meet.google.com/by-the-app-itself'));
    await meeting.join();
    await meeting.modelsReady();
    await meeting.ready();
    await meeting.captureEmptyRoom();
    await meeting.snap();
    await meeting.othersSee(emptyRoom, ROUGHLY);
    assert.deepEqual(contacted(), ['https://meet.google.com/by-the-app-itself']);
  });
});

describe('while the models are still loading', { skip: cannotRun({ models: true }) }, () => {
  let browser;
  before(async () => { browser = await openBrowser({ models: 'slow' }); });
  after(() => browser?.close());

  test('the others already see you, not a black picture', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.othersSee(personAt());
    assert.equal((await meeting.status()).mlReady, false, 'control: the models are not there yet');
  });
});
