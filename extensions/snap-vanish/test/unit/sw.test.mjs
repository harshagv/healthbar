// The service worker: where the keyboard shortcut goes, and the toolbar badge.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Clock, asSeen, loadScripts, matches, settle } from './support/world.mjs';

/** A browser window with `tabs`, one of which may be `active`. */
function worker(tabs, { deliver = async () => ({ ok: true }) } = {}) {
  const listeners = {}, sent = [], badges = {}, colours = {}, clock = new Clock();
  const on = (name) => ({ addListener: (fn) => { listeners[name] = fn; } });
  loadScripts(['src/sw.js'], {
    clock,
    globals: {
      chrome: {
        commands: { onCommand: on('command') },
        runtime: { onMessage: on('message') },
        tabs: {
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
    sent, badges, colours, clock,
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
    const hello = async () => {
      let answer;
      assert.equal(sw.hear({ type: 'sv:hello' }, { tab: { id: 7 } }, (r) => { answer = r; }), true);
      await settle();
      return structuredClone(answer);
    };
    assert.deepEqual(await hello(), { visible: true });
    sw.hear({ type: 'sv:state', visible: false }, { tab: { id: 7 } });
    assert.deepEqual(await hello(), { visible: false });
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
