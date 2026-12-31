// Things that change while you are gone, or that were not the usual way to
// begin with: the camera, its resolution, the microphone. None of them may show
// or let hear someone who believes to be gone, or leave the call broken.
//
// Without the model files, for the reason given in vanish.test.mjs.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { cannotRun, openBrowser } from './harness/meeting.mjs';
import { emptyRoom, personAt, traceOfYou } from './harness/scene.mjs';

const LOW_RESOLUTION = { width: { exact: 160 }, height: { exact: 120 } };

describe('while you are gone', { skip: cannotRun({ models: false }) }, () => {
  let browser;
  before(async () => { browser = await openBrowser({ models: 'missing' }); });
  after(() => browser?.close());

  test('turning the camera off and on again never shows you', async (t) => {
    const { meeting, stream } = await browser.joinCall(t);
    await meeting.vanish();
    const since = await meeting.now();
    await stream.turnCameraOff();
    await meeting.join({ video: true });
    await meeting.othersSee(emptyRoom, { forFrames: 10 });
    for (const { tiles } of await meeting.film(since)) assert.ok(traceOfYou(tiles) < 2);
    await meeting.snap();
    await meeting.othersSee(personAt());
  });

  test('a second camera request never shows you, in either picture', async (t) => {
    const { meeting } = await browser.joinCall(t);
    await meeting.vanish();
    const since = await meeting.now();
    const second = await meeting.open({ video: true });
    await meeting.othersSee(emptyRoom, { forFrames: 10 });
    await second.send();
    await meeting.othersSee(emptyRoom, { forFrames: 10 });
    for (const { tiles } of await meeting.film(since)) assert.ok(traceOfYou(tiles) < 2);
  });

  test('the others still see the room when the resolution changes', async (t) => {
    const { meeting, stream } = await browser.joinCall(t);
    await meeting.vanish();
    await meeting.join({ video: LOW_RESOLUTION });
    await stream.turnCameraOff();
    // More tolerant than usual: a room that was scaled down is soft at the edges.
    const { tiles } = await meeting.othersSee(emptyRoom, { tolerance: 25, forFrames: 10, withinFrames: 60 });
    assert.ok(traceOfYou(tiles) < 2);
  });

  test('the picture never turns black, even if the resolution changed after the room was captured', async (t) => {
    const { meeting, stream } = await browser.joinCall(t);
    await meeting.join({ video: LOW_RESOLUTION });
    await stream.turnCameraOff();
    await meeting.othersSee(personAt(), { forFrames: 2 });   // the first may still be the old camera's
    const since = await meeting.now();
    await meeting.snap();
    await meeting.othersHear();   // 1.2 s: the dust has blown, or the snap was refused, which is fine too
    for (const { tiles } of await meeting.film(since)) assert.ok(Math.max(...tiles) > 100, 'the picture turned black');
  });

  test('the others go on seeing the room when the extension is updated', async (t) => {
    const { meeting } = await browser.joinCall(t);
    await meeting.vanish();
    const since = await meeting.now();
    await browser.install();
    browser.camera.show(personAt(100));
    await meeting.othersSee(emptyRoom, { forFrames: 20 });
    for (const { tiles } of await meeting.film(since)) assert.ok(traceOfYou(tiles) < 2);
  });

  for (const [use, where] of [['video', 'the <video> it plays in'], ['worker', 'the worker that reads it']]) {
    test(`you are neither seen nor heard in a meeting that keeps your stream only in ${where}`, async (t) => {
      const meeting = await browser.openMeeting(t);
      await meeting.openAndForget(use);
      await meeting.ready();
      await meeting.captureEmptyRoom();
      await meeting.collectGarbage();
      browser.camera.show(personAt(100));
      await meeting.othersSee(personAt(100), { forFrames: 10 });
      assert.ok(await meeting.othersHear() > 0.1, 'the sound stopped');

      await meeting.snap();
      await meeting.othersSee(emptyRoom, { forFrames: 10 });
      assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
      await meeting.collectGarbage();
      await meeting.othersSee(emptyRoom, { forFrames: 10 });
      assert.equal(await meeting.othersHear(), 0, 'the others can hear you');

      await meeting.snap();
      await meeting.othersSee(personAt(100), { forFrames: 10 });
      assert.ok(await meeting.othersHear() > 0.1, 'the sound did not come back');
    });
  }

  test('a microphone the app opened separately from the camera is muted as well', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join({ audio: true });
    await meeting.join({ video: true });
    await meeting.ready();
    await meeting.captureEmptyRoom();
    assert.ok(await meeting.othersHear() > 0.1, 'control: they could hear you');
    await meeting.snap();
    await meeting.othersSee(emptyRoom);
    assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
  });

  test('a microphone the app opens after you vanished stays silent', async (t) => {
    const { meeting } = await browser.joinCall(t);
    await meeting.snap();
    await meeting.othersSee(emptyRoom);
    await meeting.join({ audio: true });   // the headset was plugged in, say
    assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
  });

  test('if you were muted before you vanished, coming back does not put you on air', async (t) => {
    const { meeting, stream } = await browser.joinCall(t);
    await stream.mute();
    await meeting.snap();
    await meeting.othersSee(emptyRoom);
    await meeting.snap();
    await meeting.othersSee(personAt());
    assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
  });

  test('the others still hear you if you switched off "Mute my mic when I vanish"', async (t) => {
    const { meeting } = await browser.joinCall(t, { settings: { muteOnVanish: false } });
    await meeting.snap();
    await meeting.othersSee(emptyRoom);
    assert.ok(await meeting.othersHear() > 0.1);
  });
});
