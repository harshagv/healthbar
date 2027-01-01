// The finger snap, from the camera frame to what the others see. MediaPipe's
// hand model is the one thing replaced here (harness/in-page/scripted-hand.js
// says why), so these tests say nothing about how well real hands are read.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { cannotRun, openBrowser, SAME_PICTURE, until } from './harness/meeting.mjs';
import { difference, emptyRoom, fingersFlicked, fingersPressed, personAt, tilesOf } from './harness/scene.mjs';

const ROUGHLY = { tolerance: 25 };   // how clean the room is has tests in models.test.mjs

describe('snapping your fingers', { skip: cannotRun({ models: true }) }, () => {
  let browser;
  before(async () => { browser = await openBrowser({ models: 'scripted hand' }); });
  after(() => browser?.close());

  /** In a call with a captured room; the extension listens to a microphone on which only the test clicks. */
  async function inCall(t, settings) {
    const meeting = await browser.openMeeting(t, { settings });
    await meeting.evaluateInExtension(() => {
      const audio = new AudioContext();
      const microphone = audio.createMediaStreamDestination();
      MediaDevices.prototype.getUserMedia = async () => microphone.stream;
      // Like a real snap: a broadband crack that dies away within a few ms.
      // The noise is computed, so that it is the same in every run.
      const crack = audio.createBuffer(1, audio.sampleRate * 0.06, audio.sampleRate);
      const samples = crack.getChannelData(0);
      for (let i = 0, noise = 1; i < samples.length; i++) {
        noise = (noise * 48271) % 2147483647;
        samples[i] = 0.8 * (noise / 1073741823.5 - 1) * Math.exp(-i / (audio.sampleRate * 0.008));
      }
      const { start } = SV.ClickDetector.prototype;
      SV.ClickDetector.prototype.start = function (stream) {
        globalThis.detector = this;
        return start.call(this, stream);
      };
      globalThis.click = () => {
        const source = audio.createBufferSource();
        source.buffer = crack;
        source.connect(microphone);
        source.start();
      };
    });
    await meeting.join();
    await meeting.modelsReady();
    await meeting.ready();
    await meeting.captureEmptyRoom();
    if (settings?.requireAudioConfirm !== false) {
      // A click can get lost while Chrome is still starting up the sound. So
      // a sound check, and then quiet for so long that it no longer counts.
      await until('the extension hears the microphone', () => meeting.evaluateInExtension(() => {
        globalThis.click();
        return globalThis.detector.lastClickAt > 0;
      }));
      await sleep(600);
    }
    // The detector ignores a snap that follows another within 700 ms, and to
    // begin with it counts from the moment the page opened. Only a test is
    // quick enough to notice.
    await until('the page is a second old', async () => await meeting.now() > 1000);
    return meeting;
  }

  const click = (meeting) => meeting.evaluateInExtension(() => globalThis.click());

  async function snapFingers(meeting, { audibly }) {
    browser.camera.show(fingersPressed);
    await sleep(250);
    if (audibly) await click(meeting);
    browser.camera.show(fingersFlicked);
    await sleep(200);
    browser.camera.show(personAt());
  }

  async function stillThere(meeting) {
    const { at } = await meeting.othersSee(personAt());
    await meeting.othersSee(personAt(), { forFrames: 20 });
    for (const { tiles } of await meeting.film(at)) {
      assert.ok(difference(tiles, tilesOf(personAt())) <= SAME_PICTURE, 'the others should still see you');
    }
  }

  test('an audible snap makes you vanish, and the next one brings you back', async (t) => {
    const meeting = await inCall(t);
    await snapFingers(meeting, { audibly: true });
    await meeting.othersSee(emptyRoom, { ...ROUGHLY, forFrames: 30 });
    assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
    await snapFingers(meeting, { audibly: true });
    await meeting.othersSee(personAt(), { forFrames: 10 });
    assert.ok(await meeting.othersHear() > 0.1);
  });

  test('the movement without the sound does nothing', async (t) => {
    const meeting = await inCall(t);
    await snapFingers(meeting, { audibly: false });
    await stillThere(meeting);
  });

  test('the sound without the movement does nothing', async (t) => {
    const meeting = await inCall(t);
    await click(meeting);
    await stillThere(meeting);
  });

  test('the movement is enough once "Confirm with the snap sound" is off', async (t) => {
    const meeting = await inCall(t, { requireAudioConfirm: false });
    await snapFingers(meeting, { audibly: false });
    await meeting.othersSee(emptyRoom, ROUGHLY);
  });

  test('snapping does nothing while the switch in the popup is off', async (t) => {
    const meeting = await inCall(t);
    await browser.inWorker(() => chrome.storage.local.set({ enabled: false }));
    await until('the extension steps aside', async () => !(await meeting.status()).mlReady);
    await snapFingers(meeting, { audibly: true });
    await stillThere(meeting);
  });
});
