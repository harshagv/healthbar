// Vanishing and coming back, as the other participants see and hear it.
//
// Runs without the model files, as after a clone without fetch-vendor.sh: then
// the room is exactly what "Capture empty room" saw, which makes the picture
// repeatable. The dust, the shutter and the microphone are the same code either
// way; what the models add is in models.test.mjs and snap.test.mjs.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { cannotRun, openBrowser, SAME_PICTURE } from './harness/meeting.mjs';
import { chestIsGone, difference, dustBeside, emptyRoom, personAt, tilesOf } from './harness/scene.mjs';

const room = tilesOf(emptyRoom);

describe('vanishing into a captured room, without the model files', { skip: cannotRun({ models: false }) }, () => {
  let browser;
  before(async () => { browser = await openBrowser({ models: 'missing' }); });
  after(() => browser?.close());

  test('your camera and microphone still work without the model files', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.ready();
    await meeting.othersSee(personAt(), { forFrames: 10 });
    assert.ok(await meeting.othersHear() > 0.1);
  });

  test('before a room is known you do not vanish: the others keep seeing and hearing you', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.ready();
    await meeting.othersSee(personAt());
    const since = await meeting.now();
    await meeting.snap();
    assert.ok(await meeting.othersHear() > 0.1);
    for (const { tiles } of await meeting.film(since)) {
      assert.ok(difference(tiles, tilesOf(personAt())) <= SAME_PICTURE);
    }
  });

  test('vanishing leaves the empty room, without a trace of you and without a sound', async (t) => {
    const { meeting } = await browser.joinCall(t);
    await meeting.vanish();
    const since = await meeting.now();
    browser.camera.show(personAt(100));   // whatever you do now is nobody's business
    assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
    browser.camera.show(personAt(230));
    await meeting.othersSee(emptyRoom, { forFrames: 10 });
    for (const { tiles } of await meeting.film(since)) assert.ok(difference(tiles, room) <= SAME_PICTURE);
  });

  test('once the others see the empty room, moving does not give you away', async (t) => {
    const { meeting } = await browser.joinCall(t);
    await meeting.snap();
    // Not from the first such frame: a few last specks may still drift together
    // into one that shows. Some are in the air yet when you move, and should be.
    const { at } = await meeting.othersSee(emptyRoom, { forFrames: 10 });
    browser.camera.show(personAt(80));
    await meeting.othersSee(emptyRoom, { forFrames: 30 });
    const worst = Math.max(...(await meeting.film(at)).map(({ tiles }) => difference(tiles, room)));
    assert.ok(worst <= SAME_PICTURE, `something up to ${Math.round(worst)} of 255 levels off showed up in the empty room`);
  });

  test('snapping again brings back your picture and your voice', async (t) => {
    const { meeting } = await browser.joinCall(t);
    await meeting.vanish();
    await meeting.snap();
    await meeting.othersSee(personAt(), { forFrames: 10 });
    assert.ok(await meeting.othersHear() > 0.1);
  });

  test('the dust blows the way you chose', async (t) => {
    for (const [dustDirection, upwind] of [['left', 'right'], ['right', 'left']]) {
      const { meeting } = await browser.joinCall(t, { settings: { dustDirection } });
      const since = await meeting.now();
      await meeting.snap();
      await meeting.othersSee(emptyRoom);
      const blown = { left: 0, right: 0 };
      for (const { tiles } of await meeting.film(since)) {
        const { left, right } = dustBeside(tiles, SAME_PICTURE);
        blown.left += left;
        blown.right += right;
      }
      assert.ok(blown[dustDirection] > 10 * blown[upwind], `${dustDirection}: ${JSON.stringify(blown)}`);
    }
  });

  test('the dust takes as long as you chose', async (t) => {
    const lasted = [];
    for (const dustDurationMs of [400, 1600]) {
      const { meeting } = await browser.joinCall(t, { settings: { dustDurationMs } });
      const since = await meeting.now();
      await meeting.snap();
      await meeting.othersSee(emptyRoom);
      lasted.push((await meeting.film(since)).find(({ tiles }) => chestIsGone(tiles)).at - since);
    }
    assert.ok(lasted[1] > 2 * lasted[0], `the chest dissolved after ${lasted.map(Math.round)} ms`);
  });
});
