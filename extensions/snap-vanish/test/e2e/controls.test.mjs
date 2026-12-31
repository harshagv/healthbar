// The popup, the keyboard shortcut and the toolbar badge, used the way you use
// them: the real popup over a real meeting tab, with real clicks and key
// presses. The model files are left out, for the reason given in vanish.test.mjs.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { cannotRun, openBrowser, until } from './harness/meeting.mjs';
import { emptyRoom, personAt } from './harness/scene.mjs';

describe('the controls', { skip: cannotRun({ models: false }) }, () => {
  let browser;
  before(async () => { browser = await openBrowser({ models: 'missing' }); });
  after(() => browser?.close());

  const badge = () => browser.inWorker(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return chrome.action.getBadgeText({ tabId: tab.id });
  });
  const stored = (key) => browser.inWorker(async (k) => (await chrome.storage.sync.get(k))[k], key);

  test('the popup opens without errors and shows the current settings and shortcut', async (t) => {
    await browser.openMeeting(t, { settings: { sensitivity: 0.8, dustDurationMs: 2500, dustDirection: 'up', muteOnVanish: false } });
    const popup = await browser.openPopup(t);
    assert.match(await popup.read('textContent', '#shortcut'), /Y$/);
    const shown = await popup.evaluate(() => Object.fromEntries(
      [...document.querySelectorAll('input, select')].map((el) => [el.id, el.type === 'checkbox' ? el.checked : el.value])));
    assert.deepEqual(shown, {
      enabled: true, sensitivity: '0.8', dustDurationMs: '2500', dustDirection: 'up',
      requireAudioConfirm: true, muteOnVanish: false, syncAppMuteButton: false,
    });
    assert.deepEqual(popup.errors, []);
  });

  test('the popup says what to do before the camera is on, and when no room is known yet', async (t) => {
    const meeting = await browser.openMeeting(t);
    let popup = await browser.openPopup(t);
    await popup.says(/turn your camera off and on again/i);
    assert.equal(await popup.read('disabled', '#snapNow'), true);
    await popup.close();

    await meeting.join();
    await meeting.ready();
    popup = await browser.openPopup(t);
    assert.equal(await popup.read('disabled', '#snapNow'), false);
    await popup.click('#snapNow');
    await popup.says(/hit capture empty room and step out of frame/i);
  });

  test('without the model files the popup says why there is no gesture detection, and how to fix it', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.ready();
    const popup = await browser.openPopup(t);
    const text = await popup.says(/no gesture detection/i);
    assert.match(text, /vision_bundle\.mjs/);
    assert.match(text, /fetch-vendor\.sh/);
  });

  test('without the model files the popup does not blame the page for blocking them', async (t) => {
    // content.js says why it tells the two apart: guessing wrong "wasted a
    // debugging round". Nothing is blocked here, the files are not there.
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.ready();
    const popup = await browser.openPopup(t);
    assert.doesNotMatch(await popup.says(/no gesture detection/i), /blocked|CSP/);
  });

  test('"Capture empty room" and "Snap now" work with the mouse, and the badge shows that you are gone', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.ready();
    const popup = await browser.openPopup(t);
    await meeting.skipCountdown();

    browser.camera.show(emptyRoom);
    await meeting.othersSee(emptyRoom);
    await popup.click('#capturePlate');
    await popup.says(/empty room captured/i);
    browser.camera.show(personAt());
    await meeting.othersSee(personAt());
    assert.equal(await badge(), '');

    await popup.click('#snapNow');
    await meeting.othersSee(emptyRoom);
    assert.equal(await badge(), 'OFF');

    await popup.click('#snapNow');
    await meeting.othersSee(personAt());
    assert.equal(await badge(), '');
  });

  test('"Capture empty room" gives you five seconds to step out of the picture', async (t) => {
    const meeting = await browser.openMeeting(t);
    await meeting.join();
    await meeting.ready();
    await meeting.othersSee(personAt());
    const popup = await browser.openPopup(t);
    const pressedAt = Date.now();
    await popup.click('#capturePlate');
    await popup.says(/step out of the picture.*[45]/i);
    browser.camera.show(emptyRoom);
    await until('the room is captured', async () => (await meeting.status()).plateReady, 8000);
    assert.ok(Date.now() - pressedAt >= 5000, 'the picture was taken too early');
    browser.camera.show(personAt());
    await meeting.othersSee(personAt());
    await meeting.vanish();
  });

  test('what you change in the popup is still there when you open it again', async (t) => {
    await browser.openMeeting(t);
    let popup = await browser.openPopup(t);
    await popup.click('#muteOnVanish');
    await popup.click('.switch');
    await popup.evaluate(() => {
      const select = document.querySelector('#dustDirection');
      select.value = 'scatter';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await until('the last change is saved', async () => await stored('dustDirection') === 'scatter', 3000);
    await popup.close();

    popup = await browser.openPopup(t);
    assert.equal(await popup.read('value', '#dustDirection'), 'scatter');
    assert.equal(await popup.read('checked', '#muteOnVanish'), false);
    assert.equal(await popup.read('checked', '#enabled'), false);
  });

  test('a change in the popup takes effect in the call that is running', async (t) => {
    const { meeting } = await browser.joinCall(t);
    const popup = await browser.openPopup(t);
    await popup.click('#muteOnVanish');
    await until('it is saved', async () => await stored('muteOnVanish') === false, 3000);
    await popup.close();
    await meeting.snap();
    await meeting.othersSee(emptyRoom);
    assert.ok(await meeting.othersHear() > 0.1);
  });

  test('outside a meeting the popup says so and offers nothing to click', async (t) => {
    await browser.openAnotherTab(t);
    const popup = await browser.openPopup(t);
    await popup.says(/not a meeting tab/i);
    assert.equal(await popup.read('disabled', '#snapNow'), true);
    assert.equal(await popup.read('disabled', '#capturePlate'), true);
  });

  test('the popup finds the camera when the meeting page contains other frames of the same site', async (t) => {
    // Every frame runs the content script, and which one answers the popup
    // first is up to chance, tab by tab. Twelve frames and two tabs leave that
    // chance next to nothing (1 in 169).
    for (let tab = 1; tab <= 2; tab++) {
      const meeting = await browser.openMeeting(t);
      await meeting.evaluate(() => Promise.all(Array.from({ length: 12 }, () => new Promise((loaded) => {
        const frame = document.createElement('iframe');
        frame.src = 'https://meet.google.com/helper';
        frame.onload = () => loaded();
        document.body.append(frame);
      }))));
      await meeting.join();
      await meeting.othersSee(personAt(), { forFrames: 10 });
      const popup = await browser.openPopup(t);
      assert.equal(await popup.read('disabled', '#snapNow'), false,
        `"Snap now" is disabled and the popup says: ${await popup.read('textContent', '#status')}`);
      await popup.close();
    }
  });

  test('the popup offers to reload the tab only where the extension is not running: in a call that would throw you out', async (t) => {
    const shown = (popup) => popup.evaluate(() => document.querySelector('#reloadTab').getClientRects().length > 0);
    await browser.joinCall(t);
    const popup = await browser.openPopup(t);
    assert.equal(await shown(popup), false);
    await popup.close();
    await browser.openAnotherTab(t);
    assert.equal(await shown(await browser.openPopup(t)), false);
  });

  test("vanishing also presses the meeting app's own mute key, once its button was used, unless you switched that off", async (t) => {
    for (const [syncAppMuteButton, used] of [[true, true], [true, false], [false, true]]) {
      const { meeting } = await browser.joinCall(t, { settings: { syncAppMuteButton } });
      await meeting.useMuteButton('enabled', { acceptsKeys: false });
      if (used) for (let i = 0; i < 2; i++) { await meeting.evaluate(() => app.click()); await sleep(100); }
      await meeting.evaluate(() => {
        window.muteKey = 0;
        document.addEventListener('keydown', (e) => { if (e.code === 'KeyD' && (e.metaKey || e.ctrlKey)) window.muteKey++; });
      });
      await meeting.snap();
      await meeting.othersSee(emptyRoom);
      await sleep(1000);
      // Twice, because this app does not react to it.
      assert.equal(await meeting.evaluate(() => window.muteKey), syncAppMuteButton && used ? 2 : 0);
    }
  });

  test('mute yourself and vanish at once while the page is busy, and you come back muted', async (t) => {
    const { meeting } = await browser.joinCall(t, { settings: { syncAppMuteButton: true } });
    await meeting.useMuteButton('enabled');
    for (let i = 0; i < 2; i++) { await meeting.evaluate(() => app.click()); await sleep(100); }
    for (const [reacts, busy] of [['first', 500], ['last', 500]]) {
      const click = meeting.evaluate((r, ms) => {
        const until = performance.now() + ms;
        if (r === 'first') app.click();
        while (performance.now() < until);
        if (r === 'last') app.click();
      }, reacts, busy);
      await sleep(150);
      await Promise.all([click, meeting.snap()]);
      await meeting.othersSee(emptyRoom);
      await sleep(1000);
      await meeting.snap();
      await meeting.othersSee(personAt());
      await sleep(400);
      assert.deepEqual([await meeting.evaluate(() => app.muted), await meeting.othersHear()], [true, 0], `the app reacts ${reacts}`);
      await meeting.evaluate(() => app.click());
      await sleep(100);
    }
  });

  // The two kinds of app in which we cannot simply see whether you are muted.
  for (const how of ['gain', 'second track']) {
    test(`you come back as muted as you were, in an app that mutes with: ${how}`, async (t) => {
      const { meeting } = await browser.joinCall(t, { settings: { syncAppMuteButton: true } });
      await meeting.useMuteButton(how);
      const state = async () => ({ muted: await meeting.evaluate(() => app.muted), heard: await meeting.othersHear() > 0.1 });
      for (const muted of [false, true]) {
        if (muted) await meeting.evaluate(() => app.click());
        assert.deepEqual(await state(), { muted, heard: !muted }, 'control: before vanishing');
        await meeting.snap();
        await meeting.othersSee(emptyRoom);
        await sleep(900);
        assert.equal(await meeting.othersHear(), 0, 'the others can hear you while you are gone');
        await meeting.snap();
        await meeting.othersSee(personAt());
        await sleep(400);
        assert.deepEqual(await state(), { muted, heard: !muted }, 'after coming back');
      }
    });
  }

  test('the keyboard shortcut makes you vanish while you are looking at another tab', async (t) => {
    const { meeting } = await browser.joinCall(t);
    const anotherTab = await browser.openAnotherTab(t);
    await until('the meeting tab is in the background', () => meeting.evaluate(() => document.hidden));
    await anotherTab.pressShortcut();
    assert.equal(await meeting.othersHear(), 0, 'the others can hear you');
    await meeting.othersSee(emptyRoom);
  });
});

describe('the controls of a freshly installed extension', { skip: cannotRun({ models: false }) }, () => {
  let browser;
  before(async () => { browser = await openBrowser({ models: 'missing', installed: false }); });
  after(() => browser?.close());

  test('in a meeting that was already open, the popup offers a reload, after which everything works', async (t) => {
    const meeting = await browser.openMeeting(t);
    await browser.install();
    const popup = await browser.openPopup(t);
    await popup.says(/this tab needs a reload/i);
    await popup.click('#reloadTab');
    await until('the page is back', () => meeting.evaluate(() => performance.now() < 5000 && !!window.meeting && document.readyState === 'complete').catch(() => false));
    await popup.says(/turn your camera off and on again|not started|never intercepted/i);
    await meeting.join();
    await until('"Snap now" can be clicked', async () => !(await popup.read('disabled', '#snapNow')), 5000);
  });

  // Last, because it uses up what chrome.storage allows an extension per minute.
  test('dragging the duration slider back and forth still saves where you let go', async (t) => {
    await browser.openMeeting(t);
    const popup = await browser.openPopup(t);
    const { x, y, width } = await popup.middleOf('#dustDurationMs');
    const [left, right] = [x - width / 2 + 2, x + width / 2 - 2];
    const drag = async (from, to) => {
      for (let step = 1; step <= 40; step++) await popup.mouse('mouseMoved', from + ((to - from) * step) / 40, y);
    };
    await popup.mouse('mousePressed', left, y);
    for (let sweep = 0; sweep < 2; sweep++) {
      await drag(left, right);
      await drag(right, left);
    }
    await drag(left, right);
    await popup.mouse('mouseReleased', right, y);
    assert.equal(await popup.read('value', '#dustDurationMs'), '4000', 'control: the slider is at its right end');
    await until('the value is saved', async () => await stored('dustDurationMs') === 4000, 3000)
      .catch(async () => assert.fail(`the slider is at 4000 ms, but ${await stored('dustDurationMs')} was saved`));
    assert.equal(await popup.read('textContent', '#dustDurationOut'), '4.0s');
  });

  const stored = (key) => browser.inWorker(async (k) => (await chrome.storage.sync.get(k))[k], key);
});
