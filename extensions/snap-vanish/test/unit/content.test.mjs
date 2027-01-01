// The whole thing in a call: page shim, content script and libraries as Chrome
// loads them, judged by what the others in the meeting see and hear.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Call, difference } from './support/call.mjs';
import { EXTENSION_ORIGIN, isPerson } from './support/browser.mjs';

/** Learning blends 8% a picture, so this much of a strong contrast may linger. */
const FAINT = 16;

const NOT_READY = /not ready/;
const NO_ROOM = /Capture empty room/;

const assertEmptyRoom = (call) => {
  const off = difference(call.picture, call.emptyRoom);
  assert.ok(off <= FAINT, `the picture is up to ${off} levels away from the empty room`);
};
const assertCamera = (call, what) => assert.equal(difference(call.picture, call.camera.picture()), 0, what);

describe('in a call', () => {
  test('the others see exactly what your camera sees', async () => {
    const call = await Call.join();
    for (const x of [0.3, 0.7]) {
      call.camera.person = { x };
      await call.run(200);
      assertCamera(call);
    }
  });

  test('vanishing leaves them an empty room and silence, and tells the toolbar', async () => {
    const call = await Call.joinAndSettleIn();
    assert.deepEqual(await call.toggle(), { ok: true, visible: false });
    await call.runUntilStill();
    assertEmptyRoom(call);
    assert.equal(call.hears(), false);
    assert.deepEqual(call.extension.announced, [{ type: 'sv:state', visible: false }]);
  });

  test('the room stays empty while you walk about in it', async () => {
    const call = await Call.joinAndSettleIn();
    await call.toggle();
    await call.runUntilStill();
    for (const x of [0.2, 0.5, 0.9]) {
      call.camera.person = { x };
      await call.run(1500);
      assertEmptyRoom(call);
    }
  });

  test('coming back gives them your picture and your voice again', async () => {
    const call = await Call.joinAndSettleIn();
    await call.toggle();
    await call.runUntilStill();
    assert.deepEqual(await call.toggle(), { ok: true, visible: true });
    await call.runUntilStill();
    assertCamera(call);
    assert.equal(call.hears(), true);
    assert.deepEqual(call.extension.announced.at(-1), { type: 'sv:state', visible: true });
  });

  test('walking back in front of a captured room leaves no trail of you in it', async () => {
    const call = await Call.join();
    call.camera.person = null;
    await call.run(300);
    await call.captureRoom();
    for (let x = 1.25; x > 0.5; x -= 0.03) {
      call.camera.person = { x };
      await call.run(1000 / 30);
    }
    await call.toggle();
    await call.runUntilStill();
    assertEmptyRoom(call);
  });

  test('the dust takes as long as the setting says', async () => {
    const quick = await Call.joinAndSettleIn({ settings: { dustDurationMs: 400 } });
    const slow = await Call.joinAndSettleIn({ settings: { dustDurationMs: 4000 } });
    for (const call of [quick, slow]) { call.toggle(); await call.run(1200); }
    const left = (call) => { let n = 0; const p = call.picture; for (let i = 0; i < p.length; i += 4) if (isPerson(p[i], p[i + 1], p[i + 2])) n++; return n; };
    assert.equal(left(quick), 0);
    assert.ok(left(slow) > 500, `${left(slow)} pixels of you left after 1.2 of 4 seconds`);
  });

  test('a setting changed in the popup applies to the next vanish', async () => {
    const call = await Call.joinAndSettleIn();
    await call.extension.storage.api.local.set({ muteOnVanish: false });
    await call.toggle();
    await call.runUntilStill();
    assertEmptyRoom(call);
    assert.equal(call.hears(), true);
  });

  test('switching "mute my mic" off while you are gone does not leave you muted for good', async () => {
    const call = await Call.joinAndSettleIn();
    await call.toggle();
    await call.runUntilStill();
    await call.extension.storage.api.local.set({ muteOnVanish: false });
    await call.toggle();
    await call.runUntilStill();
    assert.equal(call.hears(), true);
  });

  test('without the models, a captured room is enough to vanish', async () => {
    const call = await Call.join({ models: { present: false } });
    const { reason } = await call.toggle();
    assert.match(reason, NO_ROOM);
    assert.doesNotMatch(reason, /learning/, 'without the models it never learns the room by itself');
    call.camera.person = null;
    await call.run(300);
    assert.deepEqual(await call.captureRoom(), { ok: true });
    call.camera.person = { x: 0.5 };
    await call.run(500);
    assert.equal((await call.toggle()).ok, true);
    assert.ok(call.showsYou, 'gone at once instead of turning to dust');
    await call.runUntilStill();
    assertEmptyRoom(call);
  });
});

describe('vanishing is refused', () => {
  test('until the camera is running', async () => {
    const call = new Call();
    const answer = await call.toggle();
    assert.equal(answer.ok, false);
    assert.match(answer.reason, NOT_READY);
    assert.equal((await call.ask('sv:capture-plate')).ok, false);
  });

  test('until the room is known, saying what to do about it, and you stay on camera', async () => {
    const call = new Call();
    await call.openCamera();
    await call.run(200);
    const answer = await call.extension.tell({ type: 'sv:toggle' });
    assert.equal(answer.ok, false);
    assert.match(answer.reason, NO_ROOM);
    await call.run(100);
    assertCamera(call);
    assert.equal(call.hears(), true);
    assert.deepEqual(call.extension.announced, []);
  });

  test('while the dust is still flying', async () => {
    const call = await Call.joinAndSettleIn();
    await call.toggle();
    assert.equal((await call.toggle()).ok, false);
    await call.runUntilStill();
    assertEmptyRoom(call);
  });
});

describe('a camera that comes on when the models are already running', () => {
  /** Learns the room of what is now the camera, vanishes and comes back. */
  async function worksIn(call) {
    for (const x of [0.2, 0.8, 0.5]) { call.camera.person = { x }; await call.run(1500); }
    assert.deepEqual(await call.toggle(), { ok: true, visible: false });
    await call.runUntilStill();
    assertEmptyRoom(call);
    assert.deepEqual(await call.toggle(), { ok: true, visible: true });
    await call.runUntilStill();
    assertCamera(call);
  }

  test('because it was turned off and on', async () => {
    const call = await Call.join();
    call.stream.getVideoTracks()[0].stop();
    await call.run(500);
    await call.openCamera();
    await worksIn(call);
  });

  test('because another one takes its place', async () => {
    const call = await Call.join();
    const first = call.stream;
    Object.assign(call.camera, { width: 96, height: 54 });
    await call.openCamera();
    await call.run(200);
    first.getTracks().forEach((track) => track.stop());
    await worksIn(call);
  });

  test('because its first picture is a long time coming', async () => {
    const call = new Call();
    call.camera.frozen = true;
    await call.openCamera();
    await call.run(3000);
    call.camera.frozen = false;
    await worksIn(call);
  });

  test('because the one before went off when there was no memory left to copy its room', async () => {
    const call = await Call.joinAndCapture();
    const { self } = call.page.isolated;
    const { OffscreenCanvas } = self;
    self.OffscreenCanvas = class { constructor() { throw new Error('out of memory'); } };
    call.stream.getVideoTracks()[0].stop();
    await call.run(500);
    self.OffscreenCanvas = OffscreenCanvas;
    await call.openCamera();
    await call.run(500);
    assert.deepEqual(await call.toggle(), { ok: true, visible: false }, 'the captured room is lost');
    await call.runUntilStill();
    assertEmptyRoom(call);
  });

  test('and cannot be set up at first, does not hold up the one that can', async () => {
    const call = await Call.join();
    call.expectsTrouble = true;
    const { self } = call.page.isolated;
    const { OffscreenCanvas } = self;
    self.OffscreenCanvas = class { constructor() { throw new Error('out of memory'); } };
    const second = await call.page.getUserMedia({ video: true });
    const share = async () => (await call.status()).coverage;
    for (const x of [0.2, 0.8, 0.5]) { call.camera.person = { x }; await call.run(1500); }
    assert.match((await call.toggle()).reason, /cannot be processed/);
    assertCamera(call);
    second.getTracks().forEach((track) => track.stop());
    await call.run(100);
    assert.equal(await share(), 100, 'the first camera learned nothing meanwhile');

    call.stream = await call.page.getUserMedia({ video: true, audio: true });
    await call.run(500);
    self.OffscreenCanvas = OffscreenCanvas;
    await worksIn(call);
  });
});

describe('"Capture empty room"', () => {
  test('gives you five seconds to step away, and says how many are left', async () => {
    const call = await Call.join();
    let answer;
    call.extension.tell({ type: 'sv:capture-plate' }).then((r) => { answer = r; });
    await call.run(1500);
    assert.equal((await call.status()).captureIn, 4);
    call.camera.person = null;
    await call.run(3000);
    assert.equal(answer, undefined);
    await call.run(1000);
    assert.deepEqual(answer, { ok: true });
    assert.equal((await call.status()).captureIn, null);
  });

  test('is refused when you are still in the picture', async () => {
    const call = await Call.join();
    const { ok, reason } = await call.captureRoom();
    assert.equal(ok, false);
    assert.match(reason, /still in the picture/);
    assert.match((await call.toggle()).reason, NO_ROOM);
  });

  test('is refused while you are gone, and does not show you', async () => {
    const call = await Call.joinAndCapture();
    await call.toggle();
    await call.runUntilStill();
    assert.equal((await call.captureRoom()).ok, false);
    assertEmptyRoom(call);
  });
});

describe('when the detection stops working', () => {
  for (const [what, why] of [['hangs', 'hangs'], ['crashed', 'lost the graphics process']]) {
    test(`because it ${why}, you are not learned into the room`, async () => {
      const call = await Call.joinAndSettleIn();
      call.page.models[what] = true;
      await call.run(10_000);
      call.camera.person = { x: 0.3 };
      await call.run(5000);
      assert.match((await call.toggle()).reason, NO_ROOM);
      assertCamera(call);
    });
  }

  test('unless it only takes its time over the first picture', async () => {
    const call = new Call({ models: { firstMs: 12_000 } });
    await call.openCamera();
    await call.run(11_000);
    assert.equal((await call.status()).mlError, null);
    for (const x of [0.2, 0.8, 0.5]) { call.camera.person = { x }; await call.run(1500); }
    assert.equal((await call.toggle()).ok, true);
  });

  test('it is started again, and you can vanish as before', async () => {
    const call = await Call.joinAndSettleIn();
    call.page.models.crashed = true;
    await call.run(200);
    call.page.models.crashed = false;
    await call.run(3000);
    const { mlReady, mlError } = await call.status();
    assert.deepEqual({ mlReady, mlError }, { mlReady: true, mlError: null });
    assert.equal((await call.toggle()).ok, true);
    await call.runUntilStill();
    assertEmptyRoom(call);
  });

  test('while you are gone, you stay gone', async () => {
    const call = await Call.joinAndSettleIn();
    await call.toggle();
    await call.runUntilStill();
    call.page.models.crashed = true;
    for (const x of [0.3, 0.7]) {
      call.camera.person = { x };
      await call.run(3000);
      assertEmptyRoom(call);
    }
  });
});

describe('a camera that stops, changes or comes back while you are gone', () => {
  const goneFrom = async (call) => { assert.equal((await call.toggle()).ok, true); await call.runUntilStill(); return call; };

  test('shows the room, not the last picture of you, when it froze in the middle of the dust', async () => {
    const call = await Call.joinAndCapture();
    await call.toggle();
    call.camera.frozen = true;
    await call.runUntilStill();
    assertEmptyRoom(call);
  });

  test('shows the room when it was frozen already', async () => {
    const call = await Call.joinAndCapture();
    call.camera.frozen = true;
    await call.run(1000);
    await call.toggle();
    await call.run(500);
    assertEmptyRoom(call);
  });

  test('shows the room when it is turned off and on again', async () => {
    const call = await goneFrom(await Call.joinAndCapture());
    call.stream.getVideoTracks()[0].stop();
    await call.run(500);
    await call.openCamera();
    for (let i = 0; i < 5; i++) { await call.run(300); assertEmptyRoom(call); }
  });

  test('can be turned off before you vanish, and does not show you when it comes on', async () => {
    const call = await Call.joinAndCapture();
    call.stream.getVideoTracks()[0].stop();
    await call.run(500);
    assert.deepEqual(await call.toggle(), { ok: true, visible: false });
    await call.openCamera();
    for (let i = 0; i < 5; i++) { assert.equal(call.showsYou, false); await call.run(300); }
  });

  test('still shows the room after a change of resolution', async () => {
    const call = await goneFrom(await Call.joinAndCapture());
    Object.assign(call.camera, { width: 32, height: 24 });
    await call.run(1000);
    assert.equal(call.showsYou, false);
    assert.equal(call.picture.length, 32 * 24 * 4);
  });

  test('never shows you when it is another camera, whose room is not known', async () => {
    const call = await goneFrom(await Call.joinAndCapture());
    call.stream.getVideoTracks()[0].stop();
    Object.assign(call.camera, { width: 96, height: 54 });
    await call.openCamera({ video: true });
    for (let i = 0; i < 5; i++) { await call.run(300); assert.equal(call.showsYou, false); }
    assert.match((await call.status()).notice, /not known/);
  });
});

describe('a page that was reloaded while you were gone', () => {
  /** …and has asked for camera and microphone as soon as it could. */
  const reloaded = async ({ constraints, ...options } = {}) => {
    const call = new Call(options);
    call.extension.hello = async () => ({ visible: false });
    await call.openCamera(constraints);
    await call.run(500);
    return call;
  };
  const AUDIO = { audio: true };

  test('shows black instead of you when it has no picture of the room, and says why', async () => {
    const call = await reloaded();
    assert.equal(call.showsYou, false);
    assert.equal(call.hears(), false);
    const { ready, visible, notice } = await call.status();
    assert.deepEqual([ready, visible], [true, false]);
    assert.match(notice, /before this page was loaded.*Snap now.*black/);
  });

  test('shows you again once you come back, and says no more about it', async () => {
    const call = await reloaded();
    assert.deepEqual(await call.toggle(), { ok: true, visible: true });
    await call.run(200);
    assertCamera(call);
    assert.equal(call.hears(), true);
    assert.equal((await call.status()).notice, null);
    assert.deepEqual(call.extension.announced, [{ type: 'sv:state', visible: true }]);
  });

  test('does not leave you muted without a way back when the camera is off', async () => {
    const call = await reloaded({ constraints: AUDIO });
    assert.equal(call.hears(), false);
    const { ready, visible, camera } = await call.status();
    assert.deepEqual([ready, visible, camera], [true, false, false]);
    assert.deepEqual(await call.toggle(), { ok: true, visible: true, idle: true }, 'a tab with a call in it goes first');
    assert.equal(call.hears(), true);
    // That was the way back. Vanishing still takes a camera.
    assert.match((await call.toggle()).reason, NOT_READY);
    assert.equal(call.hears(), true);
  });

  test('has you back when Snap Vanish was switched off in between', async () => {
    const call = await reloaded({ settings: { enabled: false } });
    assertCamera(call);
    assert.equal(call.hears(), true);
    assert.deepEqual(call.extension.announced, [{ type: 'sv:state', visible: true }]);
  });

  test('knows it from the page before when an update made the extension forget', async () => {
    const old = await Call.joinAndSettleIn();
    await old.toggle();
    await old.runUntilStill();
    old.updateExtension();
    old.page.hide();

    const call = await Call.join({ notes: old.page.notes });
    assert.equal(call.showsYou, false);
    assert.equal(call.hears(), false);
    assert.deepEqual(call.extension.announced, [{ type: 'sv:state', visible: false }], 'the extension is to know again');
    assert.deepEqual(call.page.notes, {}, 'the note is for one page only');
  });

  test('finds no such note when you were there, or the extension knows anyway', async () => {
    const there = await Call.join();
    there.updateExtension();
    there.page.hide();
    const known = await Call.joinAndSettleIn();
    await known.toggle();
    known.page.hide();
    assert.deepEqual([there.page.notes, known.page.notes], [{}, {}]);
  });
});

describe('the settings, changed during a call', () => {
  const set = (call, values) => call.extension.storage.api.local.set(values);
  const ownMics = (call) => call.page.opened.filter((o) => o.by === 'extension' && o.stream.getTracks().some((t) => t.readyState === 'live')).length;

  test('switched off, it brings you back, lets go of the microphone and passes the camera on', async () => {
    const call = await Call.joinAndCapture();
    await call.toggle();
    await call.runUntilStill();
    await set(call, { enabled: false });
    await call.run(500);
    assertCamera(call);
    assert.equal(call.hears(), true);
    assert.equal(ownMics(call), 0);
    assert.deepEqual(call.extension.announced.at(-1), { type: 'sv:state', visible: true });
    const { enabled, mlReady } = await call.status();
    assert.deepEqual({ enabled, mlReady }, { enabled: false, mlReady: false });
    assert.match((await call.toggle()).reason, /switched off/);
    assert.match((await call.ask('sv:capture-plate')).reason, /switched off/);
    assertCamera(call);
  });

  test('switched on again, it knows the room it knew', async () => {
    const call = await Call.joinAndCapture();
    await set(call, { enabled: false });
    await call.run(500);
    await set(call, { enabled: true });
    await call.run(1000);
    assert.equal(ownMics(call), 1);
    assert.equal((await call.toggle()).ok, true);
  });

  test('"Confirm with the snap sound" opens the microphone when ticked, and lets go of it when not', async () => {
    const call = await Call.joinAndCapture({ settings: { requireAudioConfirm: false } });
    assert.equal(ownMics(call), 0);
    await set(call, { requireAudioConfirm: true });
    await call.run(500);
    assert.equal(ownMics(call), 1);
    await set(call, { requireAudioConfirm: false });
    await call.run(500);
    assert.equal(ownMics(call), 0);
  });

  test('snaps are heard again after the microphone they were heard with is unplugged', async () => {
    const call = await Call.joinAndCapture();
    call.page.opened.find((o) => o.by === 'extension').stream.getAudioTracks()[0].unplug();
    await call.run(2000);
    assert.equal(ownMics(call), 1);
    await call.snap({ click: null });
    assert.equal((await call.status()).visible, true, 'the sound is not asked for any more');
    await call.snap();
    assert.equal((await call.status()).visible, false);
  });

  test('"Mute my mic" ticked while you are gone mutes you, and unticked lets the others hear you', async () => {
    const call = await Call.joinAndCapture({ settings: { muteOnVanish: false } });
    await call.toggle();
    await call.runUntilStill();
    assert.equal((await call.status()).muted, false);
    await set(call, { muteOnVanish: true });
    await call.run(100);
    assert.equal(call.hears(), false);
    await set(call, { muteOnVanish: false });
    await call.run(100);
    assert.equal(call.hears(), true);
  });
});

describe('snapping your fingers', () => {
  const visible = async (call) => (await call.status()).visible;

  test('makes you vanish, and again makes you come back', async () => {
    const call = await Call.joinAndCapture();
    await call.snap();
    assert.equal(await visible(call), false);
    await call.runUntilStill();
    await call.snap();
    assert.equal(await visible(call), true);
  });

  test('needs both the gesture and the sound', async () => {
    const call = await Call.joinAndCapture();
    await call.snap({ click: null });
    assert.equal(await visible(call), true, 'a silent gesture');
    call.page.clickedAt = call.clock.now;
    await call.run(1000);
    assert.equal(await visible(call), true, 'a click without a gesture');
  });

  test('is confirmed by a click up to a quarter of a second off, before or after', async () => {
    // README: "a sharp 2–8kHz transient within ~250ms of the gesture". Bluetooth
    // microphones run well behind the picture.
    const ignored = [];
    for (const click of [-150, -50, 0, 100, 200]) {
      const call = await Call.joinAndCapture();
      await call.snap({ click });
      if (await visible(call)) ignored.push(`${click} ms`);
    }
    assert.deepEqual(ignored, [], 'ignored when the click came this long after the flick');
  });

  test('needs no sound when you have turned that off', async () => {
    const call = await Call.joinAndCapture({ settings: { requireAudioConfirm: false } });
    await call.snap({ click: null });
    assert.equal(await visible(call), false);
  });

  test('still works when the microphone was refused', async () => {
    const call = await Call.joinAndCapture({ askForMic: () => Promise.reject(new Error('denied')) });
    await call.snap({ click: null });
    assert.equal(await visible(call), false);
  });

  test('does nothing while the extension is switched off', async () => {
    const call = await Call.joinAndCapture();
    await call.extension.storage.api.local.set({ enabled: false });
    await call.snap();
    assert.equal(await visible(call), true);
  });

  test('works in a wide picture as well as in a square one, whichever way your hand points', async () => {
    // Landmarks are fractions of the picture's width and height, which are not the same length.
    const missed = { square: [], wide: [] };
    for (const [shape, width] of [['square', 36], ['wide', 64]]) {
      for (const roll of [0, 45, 90, 135, 180, 225, 270, 315]) {
        const call = await Call.joinAndCapture({ camera: { width, height: 36, frameRate: 25 } });
        const before = await visible(call);
        await call.snap({ view: { yaw: -60, pitch: 20, roll } });
        if (await visible(call) === before) missed[shape].push(`${roll}°`);
      }
    }
    assert.deepEqual(missed, { square: [], wide: [] }, 'missed with the hand turned');
  });
});

describe('the meeting keeps your camera', () => {
  test('in a browser that cannot read pictures off a track, and there you can vanish too', async () => {
    const call = await Call.joinAndSettleIn({ readsTracks: false });
    assertCamera(call);
    assert.equal((await call.toggle()).ok, true);
    await call.runUntilStill();
    assertEmptyRoom(call);
  });

  test('while the models are still loading', async () => {
    const call = new Call({ models: { loadMs: 5000 } });
    await call.openCamera();
    await call.run(1000);
    assertCamera(call, 'a second into the call the others do not see your camera');
  });

  test('while the browser is still asking you about the microphone', async () => {
    const call = new Call({ askForMic: () => new Promise(() => {}) });
    await call.openCamera({ video: true });
    await call.run(10_000);
    assertCamera(call, 'ten seconds into the call the others do not see your camera');
  });

  test('after one picture that could not be processed', async () => {
    const call = await Call.join();
    call.expectsTrouble = true;
    const context = Object.getPrototypeOf(new call.page.isolated.self.OffscreenCanvas(1, 1).getContext('2d'));
    const { getImageData } = context;
    let failures = 0;
    context.getImageData = () => { context.getImageData = getImageData; failures++; throw new Error('out of memory'); };
    await call.run(500);
    assert.equal(failures, 1);
    call.camera.person = { x: 0.2 };
    await call.run(500);
    assertCamera(call, 'the video has stopped');
  });

  test('when you snap after the extension was reloaded behind the call', async () => {
    const call = await Call.joinAndCapture();
    // Chrome throws this rather than rejecting, once the old extension is gone.
    call.page.isolated.self.chrome.runtime.sendMessage = () => { throw new Error('Extension context invalidated.'); };
    await call.snap();
    await call.runUntilStill();
    // Vanishing or not are both fine; a picture stuck halfway is not.
    if (call.showsYou) assertCamera(call, 'the video has stopped'); else assertEmptyRoom(call);
    call.camera.person = { x: 0.2 };
    await call.run(500);
    if (call.showsYou) assertCamera(call, 'the video has stopped'); else assertEmptyRoom(call);
  });

  test('and a snap brings you back, when the extension was updated while you were gone', async () => {
    const call = await Call.joinAndCapture();
    await call.toggle();
    await call.runUntilStill();
    call.updateExtension();
    await call.run(2000);
    assertEmptyRoom(call);
    assert.equal(call.hears(), false);
    await call.snap();
    await call.runUntilStill();
    assertCamera(call);
    assert.equal(call.hears(), true);
  });

  test('when it switches to a camera of the same width and another height', async () => {
    const call = await Call.join({ camera: { width: 64, height: 48 } });
    call.stream.getVideoTracks()[0].stop();
    call.camera.height = 36;
    await call.openCamera();
    await call.run(500);
    assertCamera(call, 'the picture is distorted');
  });

  test('when it switches to a camera of another size after the room was captured', async () => {
    const call = await Call.join({ models: { present: false } });
    call.camera.person = null;
    await call.run(300);
    await call.captureRoom();
    call.camera.person = { x: 0.5 };
    call.stream.getVideoTracks()[0].stop();
    Object.assign(call.camera, { width: 96, height: 54 });
    await call.openCamera();
    await call.run(500);
    // The captured room does not fit any more: refusing is fine, a black picture is not.
    if ((await call.toggle()).ok) {
      await call.runUntilStill();
      assertEmptyRoom(call);
    }
  });
});

describe('keeping to itself', () => {
  test('nothing is fetched from anywhere but the extension', async () => {
    const call = await Call.joinAndSettleIn();
    await call.toggle();
    await call.runUntilStill();
    assert.ok(call.page.fetched.length > 0);
    assert.deepEqual(call.page.fetched.filter((address) => !address.startsWith(EXTENSION_ORIGIN)), []);
  });

  test('the microphone it listens on is let go when the call ends', async () => {
    const call = await Call.join();
    call.stream.getTracks().forEach((track) => track.stop());
    await call.run(2000);
    const open = call.page.opened.filter((o) => o.by === 'extension' && o.stream.getTracks().some((t) => t.readyState === 'live'));
    assert.equal(open.length, 0, 'the browser keeps showing that the tab is recording');
  });
});

describe('what the popup is told', () => {
  test('how things stand', async () => {
    const call = await Call.joinAndSettleIn();
    const { ready, visible, mlReady, plateReady, coverage, shimHooked, videoWidth, mlError, notice } = await call.status();
    assert.deepEqual({ ready, visible, mlReady, plateReady, coverage, shimHooked, videoWidth, mlError, notice },
      { ready: true, visible: true, mlReady: true, plateReady: true, coverage: 100, shimHooked: true, videoWidth: 64, mlError: null, notice: null });
  });

  test('how far the room is known, reaching 100 when it is enough to vanish and not before', async () => {
    const call = await Call.join();
    const seen = [];
    for (let lean = 0; lean <= 0.4; lean += 0.02) {
      for (const x of [0.5 - lean, 0.5 + lean, 0.5]) { call.camera.person = { x }; await call.run(400); }
      const { coverage, plateReady } = await call.status();
      seen.push(coverage);
      assert.equal(coverage === 100, plateReady, `${coverage}%`);
      if (plateReady) break;
      assert.match((await call.toggle()).reason, NO_ROOM);
    }
    assert.ok(seen.length > 3 && seen.at(-1) === 100, seen.join(' '));
    assert.deepEqual(seen, seen.toSorted((a, b) => a - b));
    assert.equal((await call.toggle()).ok, true);
  });

  test('why the models did not load, and a refusal on top of that rather than instead', async () => {
    const call = await Call.join({ models: { present: false } });
    await call.toggle();
    const { mlReady, mlError, notice } = await call.status();
    assert.equal(mlReady, false);
    assert.match(mlError, /selfie_segmenter\.tflite.*fetch-vendor\.sh/);
    assert.match(notice, NO_ROOM);
  });

  test('nothing about an earlier refusal once vanishing has worked', async () => {
    const call = new Call();
    await call.openCamera();
    await call.run(200);
    assert.equal((await call.extension.tell({ type: 'sv:toggle' })).ok, false);
    assert.match((await call.status()).notice, NO_ROOM);
    call.camera.person = null;
    await call.captureRoom();
    call.camera.person = { x: 0.5 };
    assert.equal((await call.toggle()).ok, true);
    assert.equal((await call.status()).notice, null);
  });
});

describe("the meeting's own mute key", () => {
  /** A call in which you have asked for the key to be pressed. */
  const joinSynced = ({ settings, ...options } = {}) =>
    Call.joinAndCapture({ ...options, settings: { syncAppMuteButton: true, ...settings } });

  test('is left alone unless you ask for it', async () => {
    const call = await Call.joinAndCapture();
    const app = await appInUse(call);
    await snapped(call);
    assert.equal(app.onAir, false);
    await snapped(call);
    assert.deepEqual([presses(call), app.onAir], [0, true]);
  });

  /** The keys the meeting sees when you vanish, as "Meta+D". */
  async function keysOnVanish(options) {
    const call = await joinSynced(options);
    await appInUse(call);
    await snapped(call);
    const names = { ctrlKey: 'Ctrl', metaKey: 'Cmd', altKey: 'Alt', shiftKey: 'Shift' };
    return call.page.keys.map((k) => `${k.type} ${[...Object.keys(names).filter((m) => k[m]).map((m) => names[m]), k.key.toUpperCase()].join('+')}`);
  }
  const pressed = (combination) => [`keydown ${combination}`, `keyup ${combination}`];
  const meet = 'https://meet.google.com/abc-defg-hij', teams = 'https://teams.microsoft.com/v2/', home = 'https://teams.live.com/v2/';

  test('is the one Meet uses', async () => {
    assert.deepEqual(await keysOnVanish({ url: meet, platform: 'MacIntel' }), pressed('Cmd+D'));
    assert.deepEqual(await keysOnVanish({ url: meet, platform: 'Win32' }), pressed('Ctrl+D'));
  });

  test('is the one Teams uses on Windows', async () => {
    for (const url of [teams, home]) assert.deepEqual(await keysOnVanish({ url, platform: 'Win32' }), pressed('Ctrl+Shift+M'));
  });

  test('is the one Teams uses on a Mac', async () => {
    for (const url of [teams, home]) assert.deepEqual(await keysOnVanish({ url, platform: 'MacIntel' }), pressed('Cmd+Shift+M'));
  });

  test('is left alone when that is switched off, or when the mic is not to be muted', async () => {
    assert.deepEqual(await keysOnVanish({ settings: { syncAppMuteButton: false } }), []);
    assert.deepEqual(await keysOnVanish({ settings: { muteOnVanish: false } }), []);
  });

  /**
   * A meeting app with a mute button. How it mutes differs, and so does what we
   * can see of it: `closing` is the only track we may ever get to know about
   * when it is muted, and a `gain` node is no property of any track.
   */
  class App {
    muted = false;
    constructor(call, how, { acceptsKeys = true } = {}) {
      Object.assign(this, { call, how, track: call.stream.getAudioTracks()[0] });
      if (how === 'second track') this.track = this.track.clone();   // the first one goes on listening
      const { keys } = call.page;
      const push = keys.push.bind(keys);
      keys.push = (e) => { if (acceptsKeys && e.type === 'keydown') this.click(); return push(e); };
    }

    async click() {
      this.muted = !this.muted;
      if (this.how === 'gain') return;
      if (this.how !== 'closing') { this.track.enabled = !this.muted; return; }
      this.track.stop();
      if (!this.muted) [this.track] = (await this.call.page.getUserMedia({ audio: true })).getAudioTracks();
    }

    /** Whether the others hear you. */
    get onAir() { return this.track.carries && !(this.how === 'gain' && this.muted); }
  }
  /** An app whose mute button you have used before in this call, and left on air. */
  async function appInUse(call, how = 'enabled', options) {
    const app = new App(call, how, options);
    for (let i = 0; i < 2; i++) { await app.click(); await call.run(100); }
    return app;
  }
  const presses = (call) => call.page.keys.filter((k) => k.type === 'keydown').length;
  const snapped = async (call) => { assert.equal((await call.toggle()).ok, true); await call.runUntilStill(); };

  test('is pressed again when you come back, and leaves you on air as before', async () => {
    const call = await joinSynced();
    await appInUse(call);
    await snapped(call);
    assert.equal(presses(call), 1);
    assert.equal(call.hears(), false);
    await snapped(call);
    assert.equal(presses(call), 2);
    assert.equal(call.hears(), true);
  });

  test('is not pressed when you were muted already: it would put you on air', async () => {
    const call = await joinSynced();
    const app = await appInUse(call);
    await app.click();
    await call.run(100);
    await snapped(call);
    await snapped(call);
    assert.equal(presses(call), 0);
    assert.equal(call.hears(), false);
  });

  test('is not pressed when you muted yourself the moment before, however busy the page or slow the app', async () => {
    for (const reactsAfter of [0, 50, 400]) {
      const call = await joinSynced();
      const app = await appInUse(call);
      // The click, and vanishing before word of it can have got around.
      app.muted = true;
      if (reactsAfter) call.page.clock.setTimeout(() => { app.track.enabled = false; }, reactsAfter);
      else app.track.enabled = false;
      await snapped(call);
      await snapped(call);
      assert.deepEqual([presses(call), app.muted, app.onAir], [0, true, false], `the app reacts after ${reactsAfter} ms`);
    }
  });

  test('is not pressed before the app has shown that it switches the microphone itself', async () => {
    const call = await joinSynced();
    const app = new App(call, 'enabled');
    await snapped(call);
    assert.equal(call.hears(), false);
    await snapped(call);
    assert.deepEqual([presses(call), app.muted, app.onAir], [0, false, true]);
  });

  test('is not pressed any more when you are back that quickly', async () => {
    const call = await joinSynced({ settings: { dustDurationMs: 100 } });
    const app = await appInUse(call);
    await call.toggle();
    await call.run(150);
    assert.equal((await call.toggle()).ok, true);
    await call.runUntilStill();
    assert.deepEqual([presses(call), app.muted, app.onAir], [0, false, true]);
  });

  test('is not pressed when your microphone has been unplugged', async () => {
    const call = await joinSynced();
    call.stream.getAudioTracks()[0].unplug();
    await call.run(100);
    await snapped(call);
    assert.equal(presses(call), 0);
  });

  test('is taken back at once by a second press where it shows no effect, and then left alone', async () => {
    const call = await joinSynced();
    await appInUse(call, 'enabled', { acceptsKeys: false });
    await snapped(call);
    assert.equal(presses(call), 2);
    await snapped(call);
    assert.equal(presses(call), 2);
    assert.equal(call.hears(), true);
  });

  test('is not pressed on the way back when you used the button of the app meanwhile', async () => {
    const call = await joinSynced();
    const app = await appInUse(call);
    await snapped(call);
    for (let i = 0; i < 2; i++) { app.click(); await call.run(100); }
    await snapped(call);
    assert.equal(presses(call), 1);
    assert.equal(app.onAir, false);
  });

  test('is pressed on the way back although the app opened the microphone again meanwhile', async () => {
    const call = await joinSynced();
    const app = await appInUse(call);
    await snapped(call);
    app.track.stop();
    [app.track] = (await call.page.getUserMedia({ audio: true })).getAudioTracks();
    app.track.enabled = !app.muted;
    await call.run(100);
    await snapped(call);
    assert.deepEqual([app.muted, app.onAir], [false, true]);
  });

  for (const how of ['enabled', 'closing', 'second track', 'gain']) {
    test(`leaves everything as you had it, in an app that mutes with: ${how}`, async () => {
      for (const acceptsKeys of [true, false]) {
        const call = await joinSynced();
        const app = await appInUse(call, how, { acceptsKeys });
        for (const mutedBefore of [false, true]) for (const clicks of [0, 1, 2]) {
          if (app.muted !== mutedBefore) await app.click();
          await call.run(200);
          const what = `${mutedBefore ? 'muted' : 'on air'} before, key ${acceptsKeys ? 'accepted' : 'ignored'}, ${clicks} clicks while gone`;
          await snapped(call);
          assert.equal(app.onAir, false, `heard while gone: ${what}`);
          for (let i = 0; i < clicks; i++) { await app.click(); await call.run(200); }
          assert.equal(app.onAir, false, `heard while gone: ${what}`);
          const chosen = clicks ? app.muted : mutedBefore;
          await snapped(call);
          assert.deepEqual({ muted: app.muted, onAir: app.onAir }, { muted: chosen, onAir: !chosen }, what);
        }
        if (how === 'gain' || how === 'closing') assert.equal(presses(call), 0, 'pressed without being able to see the effect');
      }
    });
  }
});
