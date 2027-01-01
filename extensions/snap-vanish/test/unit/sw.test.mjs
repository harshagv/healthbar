// The service worker: where the keyboard shortcut goes, and the toolbar badge.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './support/browser.mjs';
import { Clock, asSeen, loadScripts, matches, settle } from './support/world.mjs';

/** A browser window with `tabs`, one of which may be `active`. */
function worker(tabs, { deliver = async () => ({ ok: true }), storage = new FakeStorage() } = {}) {
  const listeners = {}, sent = [], badges = {}, colours = {}, clock = new Clock();
  const on = (name) => ({ addListener: (fn) => { listeners[name] = fn; } });
  loadScripts(['src/sw.js'], {
    clock,
    globals: {
      chrome: {
        commands: { onCommand: on('command') },
        runtime: { onMessage: on('message'), onInstalled: on('installed') },
        storage: storage.api,
        tabs: {
          onRemoved: on('removed'),
          query: async ({ active, url }) => tabs.filter((tab) => (active ? tab.active : url.some((p) => matches(p, tab.url)))).map(asSeen),
          sendMessage: async (id, msg) => { sent.push([id, structuredClone(msg)]); return deliver(id, msg); },
        },
        action: {
          getBadgeText: async ({ tabId }) => badges[tabId] ?? '',
          setBadgeText: ({ tabId, text }) => { badges[tabId] = text; },
          setBadgeBackgroundColor: ({ tabId, color }) => { colours[tabId] = color; },
        },
      },
    },
  });
  return {
    sent, badges, colours, clock, storage,
    close: async (tabId) => { await listeners.removed(tabId, {}); },
    install: async (reason) => { await listeners.installed({ reason }); },
    /** What a page or frame that opens in tab `id` is told. */
    hello: async (id = 7) => {
      let answer;
      assert.equal(listeners.message({ type: 'sv:hello' }, { tab: { id } }, (r) => { answer = JSON.stringify(r); }), true);
      await settle();
      return JSON.parse(answer);   // which is how Chrome delivers it
    },
    press: async (command = 'toggle-vanish') => { await listeners.command(command); await settle(); },
    hear: (msg, sender, reply = () => {}) => listeners.message(msg, sender, reply),
  };
}

const NEWS = { id: 1, url: 'https://news.example.com/', active: true };
const TOGGLE = { type: 'sv:toggle', source: 'hotkey' };

describe('the keyboard shortcut', () => {
  test('goes to the meeting in front, on every site the extension runs on', async () => {
    for (const url of [
      'https://meet.google.com/abc-defg-hij', 'https://teams.microsoft.com/v2/', 'https://teams.live.com/v2/',
      'https://us05web.zoom.us/wc/123/start', 'https://zoom.us/wc/123/start',
    ]) {
      const sw = worker([{ id: 6, url: 'https://meet.google.com/other' }, { id: 7, url, active: true }]);
      await sw.press();
      assert.deepEqual(sw.sent, [[7, TOGGLE]], url);
    }
  });

  test('reaches the meeting while you are reading something else', async () => {
    const sw = worker([NEWS, { id: 2, url: 'https://teams.live.com/v2/' }]);
    await sw.press();
    assert.deepEqual(sw.sent, [[2, TOGGLE]]);
  });

  test('does nothing without a meeting', async () => {
    const sw = worker([NEWS]);
    await sw.press();
    assert.deepEqual(sw.sent, []);
  });

  test('does nothing for other commands', async () => {
    const sw = worker([{ id: 7, url: 'https://meet.google.com/abc', active: true }]);
    await sw.press('something-else');
    assert.deepEqual(sw.sent, []);
  });

  test('fails quietly in a meeting the extension is not running in', async () => {
    const sw = worker([{ id: 7, url: 'https://meet.google.com/abc', active: true }], { deliver: () => Promise.reject(new Error('Receiving end does not exist.')) });
    await sw.press();
    assert.equal(sw.sent.length, 1);
  });
});

describe('the keyboard shortcut, with several meetings open', () => {
  const LOBBY = { id: 7, url: 'https://meet.google.com/lobby', active: true };
  const CALL = { id: 2, url: 'https://teams.live.com/v2/' }, OLD = { id: 3, url: 'https://meet.google.com/old' };
  const toggled = (sw) => sw.sent.filter(([, msg]) => msg.type === 'sv:toggle').map(([id]) => id);
  /** Only tab 2 has a call in it. */
  const deliver = async (id, msg) => {
    if (id === 2) return msg.type === 'sv:status' ? { ok: true, visible: true } : { ok: true, visible: false };
    return { ok: msg.type === 'sv:status', idle: true };
  };

  test('goes to the one with the call when another meeting page is in front', async () => {
    const sw = worker([LOBBY, OLD, CALL], { deliver });
    await sw.press();
    assert.deepEqual(toggled(sw), [7, 2]);
    assert.deepEqual(sw.badges, {});
  });

  test('goes to the one with the call when none of them is in front', async () => {
    const sw = worker([NEWS, OLD, CALL], { deliver });
    await sw.press();
    assert.deepEqual(toggled(sw), [2]);
  });
});

describe('a shortcut that did not work', () => {
  const MEETING = { id: 7, url: 'https://meet.google.com/abc', active: true };

  test('shows on the toolbar button for a moment', async () => {
    const sw = worker([MEETING], { deliver: async () => ({ ok: false, reason: 'no room captured' }) });
    await sw.press();
    assert.equal(sw.badges[7], '!');
    await sw.clock.advance(3500);
    assert.equal(sw.badges[7], '');
  });

  test('does not cover up that you are gone', async () => {
    const sw = worker([MEETING], { deliver: async () => ({ ok: false, reason: 'already animating' }) });
    sw.hear({ type: 'sv:state', visible: false }, { tab: { id: 7 } });
    await sw.press();
    await sw.clock.advance(3500);
    assert.equal(sw.badges[7], 'OFF');
  });
});

describe('the frames of a meeting page', () => {
  test('are all told when you vanish in one of them', async () => {
    const sw = worker([]);
    sw.hear({ type: 'sv:state', visible: false }, { tab: { id: 7 } });
    assert.deepEqual(sw.sent, [[7, { type: 'sv:follow', visible: false }]]);
  });

  test('learn that you are gone when they open later', async () => {
    const sw = worker([]);
    assert.equal((await sw.hello()).visible, true);
    sw.hear({ type: 'sv:state', visible: false }, { tab: { id: 7 } });
    assert.equal((await sw.hello()).visible, false);
  });
});

describe('a meeting page that is reloaded while you are gone', () => {
  const tab = { id: 7 };
  const vanish = (sw) => {
    sw.hear({ type: 'sv:state', visible: false }, { tab });
    sw.hear({ type: 'sv:room', room: 'JPEG' }, { tab });
  };

  test('learns that you are, gets the room, and has the badge back that Chrome cleared', async () => {
    const sw = worker([]);
    vanish(sw);
    sw.badges[7] = '';
    assert.deepEqual(await sw.hello(), { visible: false, room: 'JPEG' });
    assert.equal(sw.badges[7], 'OFF');
  });

  test('learns it from a service worker that has been asleep meanwhile', async () => {
    const before = worker([]);
    vanish(before);
    assert.equal((await worker([], { storage: before.storage }).hello()).visible, false);
  });

  test('is the only one: other tabs, and this one once you are back, know nothing of it', async () => {
    const sw = worker([]);
    vanish(sw);
    assert.deepEqual(await sw.hello(8), { visible: true });
    sw.hear({ type: 'sv:state', visible: true }, { tab });
    assert.deepEqual(await sw.hello(), { visible: true });
    assert.deepEqual(sw.storage.session, {});
  });

  test('leaves nothing behind when the tab is closed', async () => {
    const sw = worker([]);
    vanish(sw);
    await sw.close(7);
    assert.deepEqual(sw.storage.session, {});
  });

  test('nothing of it goes to the disk, or to your other computers', () => {
    const sw = worker([]);
    vanish(sw);
    assert.deepEqual([sw.storage.values, sw.storage.synced], [{}, {}]);
  });
});

describe('the settings that used to be synced', () => {
  const setUp = (here, synced) => {
    const sw = worker([], { storage: new FakeStorage(here) });
    Object.assign(sw.storage.synced, synced);
    return sw;
  };

  test('come along in an update, and stay where they are for computers that have not had it', async () => {
    const sw = setUp({}, { enabled: false, sensitivity: 0.8 });
    await sw.install('update');
    assert.deepEqual(sw.storage.values, { enabled: false, sensitivity: 0.8 });
    assert.deepEqual(sw.storage.synced, { enabled: false, sensitivity: 0.8 });
  });

  test('never replace any of this computer', async () => {
    const sw = setUp({ sensitivity: 0.2 }, { enabled: false, sensitivity: 0.8 });
    await sw.install('update');
    assert.deepEqual(sw.storage.values, { sensitivity: 0.2 });
  });

  test('are left alone when Chrome itself was updated, or the extension is new here', async () => {
    for (const reason of ['chrome_update', 'install']) {
      const sw = setUp({}, { enabled: false });
      await sw.install(reason);
      assert.deepEqual(sw.storage.values, {});
    }
  });
});

describe('the toolbar badge', () => {
  test('says OFF on the tab you vanished in, and nothing once you are back', () => {
    const sw = worker([]);
    sw.hear({ type: 'sv:state', visible: false }, { tab: { id: 7 } });
    assert.deepEqual(sw.badges, { 7: 'OFF' });
    assert.ok(sw.colours[7]);
    sw.hear({ type: 'sv:state', visible: true }, { tab: { id: 7 } });
    assert.deepEqual(sw.badges, { 7: '' });
  });

  test('is left alone by anything else', () => {
    const sw = worker([]);
    sw.hear({ type: 'sv:status' }, { tab: { id: 7 } });
    sw.hear({ type: 'sv:state', visible: false }, {});
    sw.hear(undefined, { tab: { id: 7 } });
    assert.deepEqual(sw.badges, {});
  });
});
