// The popup: what it tells you about the call, and what its controls do.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts, settle } from './support/world.mjs';
import { Extension, Page } from './support/browser.mjs';
import { Call } from './support/call.mjs';
import { openPopup, popupControls } from './support/popup.mjs';

const { DEFAULTS } = loadScripts(['src/lib/settings.js'], { globals: { chrome: {} } }).SV;

/** What a content script answers when everything is fine. */
const FINE = {
  ok: true, ready: true, visible: true, mlReady: true, plateReady: true, coverage: 84,
  shimHooked: true, videoWidth: 1280, frame: 'top', mlError: null, notice: null,
};
const popupOver = (status) => openPopup({ answer: () => status });

describe('the settings in the popup', () => {
  test('are the ones you saved', async () => {
    const popup = await openPopup({ extension: new Extension({ sensitivity: 0.8, dustDurationMs: 2500, dustDirection: 'up', muteOnVanish: false }) });
    assert.equal(popup.sensitivity.value, '0.8');
    assert.equal(popup.sensitivityOut.textContent, '80%');
    assert.equal(popup.dustDurationMs.value, '2500');
    assert.equal(popup.dustDurationOut.textContent, '2.5s');
    assert.equal(popup.dustDirection.value, 'up');
    assert.equal(popup.muteOnVanish.checked, false);
    assert.equal(popup.requireAudioConfirm.checked, true);
  });

  test('start out as the ones the call uses', async () => {
    const popup = await openPopup();
    for (const [name, value] of Object.entries(DEFAULTS)) {
      const control = popup[name];
      assert.ok(control, `there is no control for ${name}`);
      assert.equal(control.attrs.type === 'checkbox' ? control.checked : control.value, typeof value === 'boolean' ? value : String(value), name);
    }
    assert.equal(popup.sensitivityOut.textContent, '50%');
    assert.equal(popup.dustDurationOut.textContent, '1.4s');
  });

  test('are saved as you change them, one at a time', async () => {
    const popup = await openPopup();
    const changes = {
      enabled: false, sensitivity: 0.75, dustDurationMs: 3000, dustDirection: 'scatter',
      requireAudioConfirm: false, muteOnVanish: false, syncAppMuteButton: true,
    };
    assert.deepEqual(Object.keys(changes).sort(), Object.keys(DEFAULTS).sort());
    const saved = {};
    for (const [name, value] of Object.entries(changes)) {
      await popup[name].set(value);
      saved[name] = value;
      assert.deepEqual(structuredClone(popup.extension.storage.values), saved);
    }
    assert.equal(popup.sensitivityOut.textContent, '75%');
    assert.equal(popup.dustDurationOut.textContent, '3.0s');
  });

  test('are saved once, where you let go of a slider, and follow it until then', async () => {
    const popup = await openPopup();
    let writes = 0;
    const { set } = popup.extension.storage.api.local;
    popup.extension.storage.api.local.set = (values) => { writes++; return set(values); };
    for (const ms of [1500, 2000, 2500]) await popup.dustDurationMs.drag(ms);
    assert.equal(popup.dustDurationOut.textContent, '2.5s');
    assert.equal(writes, 0);
    await popup.dustDurationMs.set(3000);
    assert.equal(writes, 1);
  });

  test('go back to what is saved when Chrome refuses a change, and say so', async () => {
    const popup = await openPopup();
    popup.extension.storage.api.local.set = () => Promise.reject(new Error('MAX_WRITE_OPERATIONS_PER_MINUTE'));
    await popup.muteOnVanish.set(false);
    assert.equal(popup.muteOnVanish.checked, true);
    assert.match(popup.says, /did not save/);
  });

  test('offer every direction the dust knows', () => {
    assert.deepEqual(popupControls().dustDirection.options, ['right', 'left', 'up', 'scatter']);
  });

  test('show the shortcut Chrome has given the extension, or that there is none', async () => {
    assert.equal((await openPopup({ shortcut: '⇧⌘Y' })).shortcut.textContent, '⇧⌘Y');
    const popup = await openPopup({ shortcut: '' });
    assert.equal(popup.shortcut.textContent, 'unset');
    await popup.editShortcut.click();
    assert.deepEqual(popup.opened, ['chrome://extensions/shortcuts']);
  });
});

describe('what the popup says', () => {
  const NOBODY = () => { throw new Error('Could not establish connection. Receiving end does not exist.'); };
  const off = (popup) => {
    assert.equal(popup.snapNow.disabled, popup.capturePlate.disabled, 'one button is usable and the other is not');
    return popup.snapNow.disabled;
  };

  test('when you are not in a meeting', async () => {
    for (const url of ['https://example.com/', 'https://www.google.com/search?q=meet.google.com', 'chrome://extensions/']) {
      const popup = await openPopup({ tab: { id: 1, url }, answer: NOBODY });
      assert.match(popup.says, /Not a meeting tab/, url);
      assert.ok(off(popup), url);
    }
  });

  test('on every site the extension runs on', async () => {
    for (const url of ['https://meet.google.com/abc', 'https://teams.microsoft.com/v2/', 'https://teams.live.com/v2/', 'https://us05web.zoom.us/wc/1']) {
      const popup = await openPopup({ tab: { id: 1, url }, answer: () => FINE });
      assert.equal(popup.says, 'Visible · room learned 84%', url);
      assert.equal(popup.mood, '');
    }
  });

  test('when the tab was open before the extension was installed', async () => {
    const popup = await openPopup({ answer: NOBODY });
    assert.match(popup.says, /not running in this tab/);
    assert.match(popup.says, /needs a reload/);
    assert.ok(off(popup));
    assert.equal(popup.reloadRow.hidden, false);
    await popup.reloadTab.click();
    assert.deepEqual(popup.reloaded, [1]);
    assert.match(popup.says, /Reloading/);
    assert.equal(popup.reloadRow.hidden, true);
  });

  test('when the page has not answered yet', async () => {
    const popup = await popupOver(undefined);
    assert.match(popup.says, /has not started yet/);
    assert.ok(off(popup));
    assert.equal(popup.reloadRow.hidden, true);
  });

  test('when the camera was never intercepted', async () => {
    const popup = await popupOver({ ...FINE, ready: false, shimHooked: false, videoWidth: 0 });
    assert.match(popup.says, /camera was never intercepted/);
    assert.equal(popup.mood, 'warn');
    assert.ok(off(popup));
  });

  test('when the camera is there but nothing is running yet', async () => {
    const popup = await popupOver({ ...FINE, ready: false });
    assert.match(popup.says, /Camera caught.*1280px/);
    assert.ok(off(popup));
  });

  test('while it is learning the room', async () => {
    const popup = await popupOver({ ...FINE, plateReady: false, coverage: 12 });
    assert.match(popup.says, /Learning the room — 12%/);
    assert.equal(popup.mood, 'warn');
    assert.ok(!off(popup));
  });

  test('not that it is learning when it cannot tell you from the room', async () => {
    const popup = await popupOver({ ...FINE, masks: false, plateReady: false, coverage: 0, mlError: 'cannot tell you from the room' });
    assert.equal(popup.says, 'Visible · no room captured yet\n\ncannot tell you from the room');
  });

  test('when you have vanished', async () => {
    assert.equal((await popupOver({ ...FINE, visible: false })).says, 'Vanished · room learned 84%');
  });

  test('when the models are missing, together with why it would not vanish', async () => {
    const popup = await popupOver({ ...FINE, mlReady: false, mlError: 'HTTP 404', notice: 'no room captured' });
    assert.match(popup.says, /Fallback mode \(no gesture detection\)\.\nHTTP 404\n\nno room captured/);
    assert.equal(popup.mood, 'err');
    assert.ok(!off(popup));
  });

  test('when you are gone but can be heard, and when the camera is off', async () => {
    assert.match((await popupOver({ ...FINE, visible: false, muted: false })).says, /^Vanished .*\n\nThe others can still hear you/);
    assert.doesNotMatch((await popupOver({ ...FINE, visible: false, muted: true })).says, /hear you/);
    assert.match((await popupOver({ ...FINE, visible: false, camera: false })).says, /^Vanished · camera off/);
  });

  test('when it is switched off', async () => {
    const popup = await popupOver({ ...FINE, enabled: false });
    assert.match(popup.says, /^Switched off/);
    assert.ok(off(popup));
  });

  test('how long you have left to step out of the picture', async () => {
    const popup = await popupOver({ ...FINE, captureIn: 3 });
    assert.match(popup.says, /Step out of the picture.*3/);
    assert.equal(popup.capturePlate.disabled, true);
    assert.match((await popupOver({ ...FINE, captureIn: 3, mlReady: false })).says, /nothing checks that you are gone/);
  });

  test('again as the call moves on, while the popup stays open', async () => {
    let status = { ...FINE, ready: false };
    const popup = await openPopup({ answer: () => status });
    assert.ok(off(popup));
    status = FINE;
    await popup.clock.advance(2000);
    assert.equal(popup.says, 'Visible · room learned 84%');
    assert.ok(!off(popup));
  });
});

describe('the buttons, in a real call', () => {
  const popupIn = (call) => openPopup({ extension: call.extension, clock: call.clock });
  /** Long enough for the popup to have asked again. */
  const wait = async (call) => { await call.run(2000); await settle(); };

  test('"Snap now" makes you vanish and come back', async () => {
    const call = await Call.joinAndCapture();
    const popup = await popupIn(call);
    await popup.snapNow.click();
    await call.runUntilStill();
    assert.equal(popup.says, 'Vanished · room learned 100%');
    assert.equal(call.showsYou, false);
    await popup.snapNow.click();
    await call.runUntilStill();
    assert.equal(popup.says, 'Visible · room learned 100%');
  });

  test('"Snap now" says why when it will not', async () => {
    const popup = await openPopup({ answer: (msg) => (msg.type === 'sv:status' ? FINE : { ok: false, reason: 'already animating' }) });
    await popup.snapNow.click();
    assert.equal(popup.says, 'already animating');
    assert.equal(popup.mood, 'warn');
  });

  test('"Capture empty room" takes the room as it is now', async () => {
    const call = await Call.join({ models: { present: false } });
    const popup = await popupIn(call);
    call.camera.person = null;
    await call.run(200);
    await popup.capturePlate.click();
    await call.run(5100);
    assert.equal(popup.says, 'Empty room captured.');
    assert.equal((await call.status()).plateReady, true);
  });

  test('"Capture empty room" counts down, and says when you are still in the picture', async () => {
    const call = await Call.join();
    const popup = await popupIn(call);
    await popup.capturePlate.click();
    await call.run(1500);
    assert.match(popup.says, /Step out of the picture.*4/);
    await call.run(4000);
    assert.match(popup.says, /still in the picture/);
  });

  test('work when the meeting page has frames of its own besides the call', async () => {
    // Chrome loads the content scripts into every frame of the site, and the
    // first one to answer is the one the popup hears.
    const call = await Call.joinAndCapture();
    new Page({ extension: call.extension, clock: call.clock, camera: call.camera, url: 'https://meet.google.com/frame', helperFrame: true });
    const popup = await popupIn(call);
    await wait(call);
    assert.equal(popup.says, 'Visible · room learned 100%');
    assert.equal(popup.snapNow.disabled, false);
  });
});
