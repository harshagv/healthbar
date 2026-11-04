/* Snap Vanish — service worker.
 * Routes the keyboard shortcut to whichever meeting tab is in front, and
 * mirrors vanish state onto the toolbar badge. */
'use strict';

const MEETING = /^https:\/\/(meet\.google\.com|teams\.(microsoft|live)\.com|[^/]*\.?zoom\.us)\//;

async function activeMeetingTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.url && MEETING.test(tab.url)) return tab;
  // Fall back to any meeting tab, so the shortcut still works while you're
  // reading something else in another tab.
  const tabs = await chrome.tabs.query({ url: ['https://meet.google.com/*', 'https://teams.microsoft.com/*', 'https://teams.live.com/*', 'https://*.zoom.us/*'] });
  return tabs[0] || null;
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-vanish') return;
  const tab = await activeMeetingTab();
  if (!tab) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'sv:toggle', source: 'hotkey' });
  } catch (_) {
    // No content script in that tab yet — nothing to toggle.
  }
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== 'sv:state') return;
  const tabId = sender.tab?.id;
  if (tabId == null) return;
  chrome.action.setBadgeText({ tabId, text: msg.visible ? '' : 'OFF' });
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#7c3aed' });
});
