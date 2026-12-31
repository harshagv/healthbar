// What a call gets from your camera and microphone while you are visible: the
// same as without the extension. Runs the extension as released, real models
// included.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { cannotRun, openBrowser, SAME_PICTURE, until } from './harness/meeting.mjs';
import { difference, HEIGHT, personAt, tilesOf, WIDTH, widescreen } from './harness/scene.mjs';

const LOW_RESOLUTION = { width: { exact: 160 }, height: { exact: 120 } };
const WIDESCREEN = { width: { exact: 320 }, height: { exact: 180 } };

describe('your camera and microphone in a call', { skip: cannotRun({ models: true }) }, () => {
  let browser;
  before(async () => { browser = await openBrowser(); });
  after(() => browser?.close());

  test('the others see and hear you as if the extension were not there', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    const { width, height } = await meeting.othersSee(personAt());
    assert.deepEqual({ width, height }, { width: WIDTH, height: HEIGHT });
    browser.camera.show(personAt(100));
    await meeting.othersSee(personAt(100));
    assert.ok(await meeting.othersHear() > 0.1);
    assert.deepEqual(meeting.errors, []);
  });

  test('your picture is as fluid as the webcam itself', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.modelsReady();
    const share = await meeting.shareOfFramesReceived({ enough: 0.8, tries: 12 });
    assert.ok(share > 0.8, `the others received ${Math.round(share * 100)}% of the webcam's frames`);
  });

  test('your picture keeps moving while another tab is in front', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.modelsReady();
    await browser.openAnotherTab(t);
    await until('the meeting tab is in the background', () => meeting.evaluate(() => document.hidden));
    const share = await meeting.shareOfFramesReceived({ enough: 0.5, tries: 4 });
    assert.ok(share > 0.5, `the others received ${Math.round(share * 100)}% of the webcam's frames`);
  });

  test('your picture does not wait for you to answer the microphone prompt', async (t) => {
    // Chrome asks when an app that only wanted the camera has no permission for
    // the microphone yet, because the extension then opens one for itself.
    const meeting = await browser.openMeeting(t);
    await meeting.evaluateInExtension(() => { MediaDevices.prototype.getUserMedia = () => new Promise(() => {}); });
    await meeting.join({ video: true });
    await meeting.othersSee(personAt());
  });

  test('turning the camera off in the meeting releases the webcam', async (t) => {
    const meeting = await browser.openMeeting(t);
    const stream = await meeting.join({ video: true });
    await meeting.othersSee(personAt());
    assert.deepEqual((await meeting.webcam()).live, ['video'], 'control: the webcam is in use');
    await stream.turnCameraOff();
    assert.deepEqual((await meeting.webcam()).live, []);
  });

  test('leaving the call releases the microphone, including the one the extension opened for itself', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.evaluateInExtension(() => {
      const getUserMedia = MediaDevices.prototype.getUserMedia;
      globalThis.openedByExtension = [];
      MediaDevices.prototype.getUserMedia = async function (constraints) {
        const stream = await getUserMedia.call(this, constraints);
        globalThis.openedByExtension.push(...stream.getTracks());
        return stream;
      };
    });
    const stream = await meeting.join();
    await meeting.ready();
    await stream.leave();
    assert.deepEqual((await meeting.webcam()).live, []);
    await until('the extension lets go of its microphone', () => meeting.evaluateInExtension(() =>
      globalThis.openedByExtension.every((track) => track.readyState === 'ended')), 2000);
  });

  test('turning the camera off and on again brings your picture back', async (t) => {
    const meeting = await browser.openMeeting(t);
    const stream = await meeting.join();
    await meeting.othersSee(personAt());
    await stream.turnCameraOff();
    browser.camera.show(personAt(100));
    await meeting.join({ video: true });
    await meeting.othersSee(personAt(100), { forFrames: 10 });
  });

  test('the app can switch to a lower resolution during a call', async (t) => {
    const meeting = await browser.openMeeting(t);
    const stream = await meeting.join();
    await meeting.othersSee(personAt());
    await meeting.join({ video: LOW_RESOLUTION });
    await stream.turnCameraOff();
    const { width, height } = await meeting.othersSee(personAt(), { forFrames: 10 });
    assert.deepEqual({ width, height }, { width: 160, height: 120 });
  });

  test('the app can switch from 4:3 to widescreen during a call', async (t) => {
    const meeting = await browser.openMeeting(t);
    const stream = await meeting.join();
    await meeting.othersSee(personAt());
    await meeting.join({ video: WIDESCREEN });
    await stream.turnCameraOff();
    const { width, height } = await meeting.othersSee(widescreen(personAt(), 180), { forFrames: 10, withinFrames: 60 });
    assert.deepEqual({ width, height }, { width: 320, height: 180 });
  });

  // Apps open the camera a second time for a preview in their settings, say.
  test('opening the camera a second time does not interrupt the picture being sent', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.ready();
    const { at } = await meeting.othersSee(personAt());
    // One request may get away with it: whether a blank frame is sent depends
    // on the moment. It happened about every other time, so ask a dozen times.
    for (let i = 0; i < 12; i++) {
      await meeting.open({ video: true });
      await meeting.othersSee(personAt(), { forFrames: 3 });
    }
    const worst = Math.max(...(await meeting.film(at)).map(({ tiles }) => difference(tiles, tilesOf(personAt()))));
    assert.ok(worst <= SAME_PICTURE, `the others got a frame that is up to ${Math.round(worst)} of 255 levels off`);
  });

  test('opening the camera a second time in another size does not resize the picture being sent', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.ready();
    const { at } = await meeting.othersSee(personAt());
    await meeting.open({ video: LOW_RESOLUTION });
    await meeting.othersSee(personAt(), { forFrames: 10 });
    const sizes = new Set((await meeting.film(at)).map(({ width, height }) => `${width}x${height}`));
    assert.deepEqual([...sizes], [`${WIDTH}x${HEIGHT}`]);
  });

  test('closing a second camera request again leaves the call running', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.ready();
    await meeting.othersSee(personAt());
    const preview = await meeting.open({ video: true });
    await preview.leave();
    browser.camera.show(personAt(100));
    await meeting.othersSee(personAt(100), { withinFrames: 60 });
  });

  test('a camera error reaches the meeting app unchanged', async (t) => {
    const meeting = await browser.openMeeting(t);
    const error = await meeting.evaluate(() =>
      navigator.mediaDevices.getUserMedia({ video: { width: { exact: 99999 } } }).catch(({ name, constraint }) => ({ name, constraint })));
    assert.deepEqual(error, { name: 'OverconstrainedError', constraint: 'width' });
  });

  test('the call gets the plain webcam when the effect cannot be set up', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.evaluate(() => {
      HTMLCanvasElement.prototype.captureStream = () => { throw new Error('no canvas capture here'); };
    });
    await meeting.join();
    await meeting.othersSee(personAt());
  });

  test('the call goes on when the extension is updated in the middle of it', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.ready();
    await meeting.othersSee(personAt());
    await browser.install();
    browser.camera.show(personAt(100));
    await meeting.othersSee(personAt(100), { forFrames: 10 });
  });

  for (const [site, url] of [
    ['Teams for work', 'https://teams.microsoft.com/v2/'],
    ['personal Teams', 'https://teams.live.com/meet/9876543210'],
    ['Zoom on the web', 'https://app.zoom.us/wc/9876543210/join'],
  ]) {
    test(`${site} gets your picture through the extension as well`, async (t) => {
      const meeting = await browser.openMeeting(t, { url });
      await meeting.join();
      await meeting.ready();
      await meeting.othersSee(personAt());
    });
  }
});
