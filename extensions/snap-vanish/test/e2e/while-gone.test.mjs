// Things that change while you are gone, or that were not the usual way to
// begin with: the camera, its resolution, the microphone. None of them may show
// or let hear someone who believes to be gone, or leave the call broken.
//
// Without the model files, for the reason given in vanish.test.mjs.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { cannotRun, openBrowser, until } from './harness/meeting.mjs';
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

describe('reloading the meeting page while you are gone', { skip: cannotRun({ models: false }) }, () => {
  const CALL = { video: true, audio: true };
  /** The room went through a JPEG. */
  const ROOM = { tolerance: 14, forFrames: 10 };

  let browser;
  before(async () => { browser = await openBrowser({ models: 'missing' }); });
  after(() => browser?.close());

  const neverSeen = async (meeting) => {
    const film = await meeting.film(0);
    assert.ok(film.length > 5, 'control: the others get a picture');
    for (const { tiles } of film) assert.ok(traceOfYou(tiles) < 2, 'the others saw you');
  };

  test('leaves you gone, with your room in the picture, until you snap', async (t) => {
    const { meeting } = await browser.joinCall(t);
    await meeting.vanish();
    for (let times = 0; times < 2; times++) {
      await meeting.reload({ joining: CALL });
      await meeting.othersSee(emptyRoom, ROOM);
      assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
      await neverSeen(meeting);
      assert.equal(await meeting.badge(), 'OFF');
    }
    await meeting.snap();
    await meeting.othersSee(personAt());
    assert.ok(await meeting.othersHear() > 0.1, 'the sound did not come back');
    assert.equal(await meeting.badge(), '');

    await meeting.reload({ joining: CALL });
    await meeting.othersSee(personAt(), { forFrames: 10 });
    assert.ok(await meeting.othersHear() > 0.1, 'back is back, also after another reload');
  });

  test('without the camera leaves you silent, and the shortcut brings you back', async (t) => {
    const { meeting } = await browser.joinCall(t);
    await meeting.vanish();
    await meeting.reload({ joining: { audio: true } });
    assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
    const popup = await browser.openPopup(t);
    await popup.says(/Vanished · camera off[^]*before this page was loaded/);
    await popup.close();
    await meeting.snap();
    await until('you can be heard again', async () => await meeting.othersHear() > 0.1, 5000);
    assert.equal(await meeting.badge(), '');
  });

  test('leaves you gone when it was the page that crashed', async (t) => {
    const { meeting } = await browser.joinCall(t);
    await meeting.vanish();
    await meeting.reload({ joining: CALL, crashed: true });
    await meeting.othersSee(emptyRoom, ROOM);
    assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
    await neverSeen(meeting);
  });

  test('leaves you gone when the extension was updated in between', async (t) => {
    const { meeting } = await browser.joinCall(t);
    await meeting.vanish();
    await browser.install();
    await meeting.reload({ joining: CALL });
    assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
    await neverSeen(meeting);
    await until('the badge says so', async () => await meeting.badge() === 'OFF', 3000);
    await meeting.snap();
    await meeting.othersSee(personAt());
  });

  test('does not concern the next tab', async (t) => {
    const { meeting } = await browser.joinCall(t);
    await meeting.vanish();
    const other = await browser.openMeeting(t);
    await other.join();
    await other.othersSee(personAt(), { forFrames: 5 });
  });
});

describe('another computer on which you use Snap Vanish', { skip: cannotRun({ models: false }) }, () => {
  let browser;
  before(async () => { browser = await openBrowser({ models: 'missing' }); });
  after(() => browser?.close());

  test('cannot bring you back by switching it off there', async (t) => {
    const { meeting } = await browser.joinCall(t);
    await meeting.vanish();
    await browser.inWorker(() => chrome.storage.sync.set({ enabled: false, muteOnVanish: false }));
    await meeting.othersSee(emptyRoom, { forFrames: 20 });
    assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
  });

  test('had settings in common with this one, which are kept in the update', async () => {
    const kept = { sensitivity: 0.7, muteOnVanish: false };
    const setUp = (local) => browser.inWorker(async (values, here) => {
      await chrome.storage.local.clear();
      await chrome.storage.local.set(here);
      await chrome.storage.sync.set(values);
    }, kept, local);
    const here = () => browser.inWorker(() => chrome.storage.local.get());
    await browser.inWorker(() => chrome.storage.sync.clear());
    await setUp({});
    await browser.install();
    await until('they have moved here', async () => (await here()).sensitivity === 0.7, 3000);
    assert.deepEqual(await here(), kept);
    // Only once: from then on it is this computer that counts.
    await setUp({ sensitivity: 0.2 });
    await browser.install();
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await here(), { sensitivity: 0.2 });
  });
});
