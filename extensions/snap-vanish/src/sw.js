/* Snap Vanish — service worker.
 * Routes the keyboard shortcut to the meeting tab with the call in it, mirrors
 * vanish state onto the toolbar badge, keeps a tab's frames in agreement, and
 * remembers for a page that is reloaded that you are gone. */
'use strict';

const MEETING = /^https:\/\/(meet\.google\.com|teams\.(microsoft|live)\.com|[^/]*\.?zoom\.us)\//;
const MEETINGS = ['https://meet.google.com/*', 'https://teams.microsoft.com/*', 'https://teams.live.com/*', 'https://*.zoom.us/*'];
const TOGGLE = { type: 'sv:toggle', source: 'hotkey' };

/** Undefined when no content script in that tab answers. */
const ask = (tab, msg) => chrome.tabs.sendMessage(tab.id, msg).catch(() => undefined);

/** Of several meeting tabs, the one with a call in it. Those without answer late, and say so. */
function tabWithCall(tabs) {
  if (tabs.length < 2) return tabs[0];
  return Promise.any(tabs.map(async (tab) => {
    const status = await ask(tab, { type: 'sv:status' });
    if (!status || status.idle) throw new Error('no call here');
    return tab;
  })).catch(() => undefined);
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-vanish') return;
  const [front] = await chrome.tabs.query({ active: true, currentWindow: true });
  const inFront = front?.url && MEETING.test(front.url);
  let answer = inFront ? await ask(front, TOGGLE) : undefined;
  if (!answer || answer.idle) {
    // No call in front. Look in the other meeting tabs, so the shortcut still
    // works while you're reading something else.
    const others = (await chrome.tabs.query({ url: MEETINGS })).filter((tab) => tab.id !== front?.id);
    const tab = await tabWithCall(others);
    if (!tab && !inFront) return;
    if (tab) answer = await ask(tab, TOGGLE) ?? answer;
  }
  // You pressed it to be gone. If you are not, that must not pass unnoticed.
  if (front && !answer?.ok) await flash(front.id);
});

/** A brief "!" on the toolbar button. The popup says what the matter is. */
async function flash(tabId) {
  if (await chrome.action.getBadgeText({ tabId })) return;   // OFF says it better
  badge(tabId, '!', '#d97706');
  setTimeout(async () => {
    // Unless you have vanished after all in the meantime.
    if (await chrome.action.getBadgeText({ tabId }) === '!') badge(tabId, '');
  }, 3000);
}

function badge(tabId, text, color = '#7c3aed') {
  chrome.action.setBadgeText({ tabId, text });
  chrome.action.setBadgeBackgroundColor({ tabId, color });
}

/**
 * The tabs you are gone in, each with a picture of the empty room. The badge
 * can't tell: Chrome clears it with every page a tab loads. This is memory, never
 * written to disk, and it is cleared when you come back or close the tab.
 */
const memory = chrome.storage.session;
const goneIn = (tabId) => `gone-${tabId}`;
const roomIn = (tabId) => `room-${tabId}`;
const forget = (tabId) => memory.remove([goneIn(tabId), roomIn(tabId)]);

chrome.tabs.onRemoved.addListener(forget);

/** To a page or a frame that has just opened: are you gone, and what was your room like? */
async function welcome(tabId) {
  const { [goneIn(tabId)]: gone = false, [roomIn(tabId)]: room } = await memory.get([goneIn(tabId), roomIn(tabId)]);
  if (gone) badge(tabId, 'OFF');
  return { visible: !gone, room };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const tabId = sender.tab?.id;
  if (tabId == null) return;
  if (msg?.type === 'sv:state') {
    if (msg.visible) forget(tabId); else memory.set({ [goneIn(tabId)]: true });
    badge(tabId, msg.visible ? '' : 'OFF');
    // The microphone may be in another frame of the page than the camera.
    ask(sender.tab, { type: 'sv:follow', visible: msg.visible });
  } else if (msg?.type === 'sv:room') {
    memory.set({ [roomIn(tabId)]: msg.room }).catch(() => {});   // too big: then it is black
  } else if (msg?.type === 'sv:hello') {
    welcome(tabId).then(reply, () => reply(undefined));
    return true;   // keep the channel open for the async reply
  }
});

/** Settings were synced up to 0.1.1. They stay on this computer now, and start out as they were. */
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const { local, sync } = chrome.storage;
  if (reason !== 'update' || Object.keys(await local.get()).length) return;
  await local.set(await sync.get());
});
