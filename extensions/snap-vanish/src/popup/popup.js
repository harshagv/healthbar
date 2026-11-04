/* Snap Vanish — popup. */
'use strict';

const DEFAULTS = {
  enabled: true,
  sensitivity: 0.5,
  dustDurationMs: 1400,
  dustDirection: 'right',
  requireAudioConfirm: true,
  muteOnVanish: true,
  syncAppMuteButton: true,
};

const $ = (id) => document.getElementById(id);
const statusEl = $('status');

const RANGES = ['sensitivity', 'dustDurationMs'];
const CHECKS = ['enabled', 'requireAudioConfirm', 'muteOnVanish', 'syncAppMuteButton'];
const SELECTS = ['dustDirection'];

function setStatus(text, kind = '') {
  statusEl.textContent = text;
  statusEl.className = `status ${kind}`.trim();
}

function paintOutputs(values) {
  $('sensitivityOut').textContent = `${Math.round(values.sensitivity * 100)}%`;
  $('dustDurationOut').textContent = `${(values.dustDurationMs / 1000).toFixed(1)}s`;
}

async function load() {
  const values = await chrome.storage.sync.get(DEFAULTS);
  for (const k of [...RANGES, ...SELECTS]) $(k).value = values[k];
  for (const k of CHECKS) $(k).checked = !!values[k];
  paintOutputs(values);
}

function wire() {
  for (const k of RANGES) {
    $(k).addEventListener('input', async () => {
      const value = k === 'sensitivity' ? parseFloat($(k).value) : parseInt($(k).value, 10);
      await chrome.storage.sync.set({ [k]: value });
      paintOutputs(await chrome.storage.sync.get(DEFAULTS));
    });
  }
  for (const k of CHECKS) {
    $(k).addEventListener('change', () => chrome.storage.sync.set({ [k]: $(k).checked }));
  }
  for (const k of SELECTS) {
    $(k).addEventListener('change', () => chrome.storage.sync.set({ [k]: $(k).value }));
  }

  $('snapNow').addEventListener('click', async () => {
    const r = await send({ type: 'sv:toggle', source: 'popup' });
    if (r && !r.ok) setStatus(r.reason || 'Could not toggle.', 'warn');
  });
  $('capturePlate').addEventListener('click', async () => {
    const r = await send({ type: 'sv:capture-plate' });
    if (r?.ok) setStatus('Empty room captured.');
  });

  $('reloadTab').addEventListener('click', async () => {
    const tab = await activeTab();
    if (!tab) return;
    await chrome.tabs.reload(tab.id);
    setStatus('Reloading… rejoin the call and allow the camera.');
    $('reloadRow').hidden = true;
  });

  $('editShortcut').addEventListener('click', (e) => {
    e.preventDefault();
    // chrome://extensions/shortcuts can't be opened with tabs.create from a
    // popup link, but it can be navigated to explicitly.
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

/**
 * Set when sendMessage finds nobody listening. That specific failure almost
 * always means the tab predates the extension being loaded or reloaded —
 * Chrome does not retro-inject content scripts into open tabs — rather than
 * anything being broken, so it gets its own message and a reload button.
 */
let noContentScript = false;

async function send(msg) {
  const tab = await activeTab();
  if (!tab) return null;
  try {
    const r = await chrome.tabs.sendMessage(tab.id, msg);
    noContentScript = false;
    return r;
  } catch (e) {
    noContentScript = /Receiving end does not exist|Could not establish connection/i
      .test(e?.message || '');
    return null;
  }
}

async function refreshStatus() {
  const tab = await activeTab();
  const onMeeting = tab?.url && /meet\.google\.com|teams\.(microsoft|live)\.com|zoom\.us/.test(tab.url);
  if (!onMeeting) {
    setStatus('Not a meeting tab. Open Meet, Teams or Zoom.', 'warn');
    $('snapNow').disabled = true;
    $('capturePlate').disabled = true;
    return;
  }

  const s = await send({ type: 'sv:status' });
  if (!s?.ok) {
    $('snapNow').disabled = true;
    $('capturePlate').disabled = true;
    if (noContentScript) {
      $('reloadRow').hidden = false;
      setStatus(
        'Snap Vanish is not running in this tab.\n' +
        'Chrome only injects into tabs opened after the extension was loaded, ' +
        'so this tab needs a reload.',
        'warn'
      );
    } else {
      setStatus('Snap Vanish is loaded here but has not started yet — waiting for the camera.', 'warn');
    }
    return;
  }

  if (!s.ready) {
    // Script is alive, so the question is whether the camera shim ever caught
    // a getUserMedia call.
    setStatus(
      s.shimHooked
        ? `Camera caught, waiting for frames (${s.videoWidth || 0}px)…`
        : 'Running, but the camera was never intercepted. Turn your camera off and on again in the call.',
      'warn'
    );
    $('snapNow').disabled = true;
    $('capturePlate').disabled = true;
    return;
  }
  $('reloadRow').hidden = true;
  $('snapNow').disabled = false;
  $('capturePlate').disabled = false;

  // The model failure and any transient notice are different messages and both
  // matter, so show both rather than letting one mask the other.
  const lines = [];
  if (!s.mlReady) {
    lines.push(`Fallback mode (no gesture detection).\n${s.mlError || 'unknown reason'}`);
  }
  if (s.notice) lines.push(s.notice);

  if (lines.length) {
    setStatus(lines.join('\n\n'), s.mlReady ? 'warn' : 'err');
  } else if (!s.plateReady) {
    setStatus(`Learning the room — ${s.coverage}%. Move about, or step out of frame and capture.`, 'warn');
  } else {
    setStatus(`${s.visible ? 'Visible' : 'Vanished'} · room learned ${s.coverage}%`);
  }
}

async function showShortcut() {
  const cmds = await chrome.commands.getAll();
  const c = cmds.find((x) => x.name === 'toggle-vanish');
  $('shortcut').textContent = c?.shortcut || 'unset';
}

(async () => {
  wire();
  await load();
  await showShortcut();
  await refreshStatus();
  setInterval(refreshStatus, 1500);
})();
