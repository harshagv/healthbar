/* Snap Vanish — service worker.
 * Routes the keyboard shortcut to the meeting tab with the call in it, mirrors
 * vanish state onto the toolbar badge, and keeps a tab's frames in agreement. */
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

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const tabId = sender.tab?.id;
  if (tabId == null) return;
  if (msg?.type === 'sv:state') {
    badge(tabId, msg.visible ? '' : 'OFF');
    // The microphone may be in another frame of the page than the camera.
    ask(sender.tab, { type: 'sv:follow', visible: msg.visible });
  } else if (msg?.type === 'sv:hello') {
    chrome.action.getBadgeText({ tabId }).then((text) => reply({ visible: text !== 'OFF' }));
    return true;   // keep the channel open for the async reply
  }
});
