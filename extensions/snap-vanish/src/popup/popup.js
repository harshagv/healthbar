/* Snap Vanish — popup. */
'use strict';

const DEFAULTS = {
  enabled: true,
  sensitivity: 0.5,
  dustDurationMs: 1400,
  dustDirection: 'right',
  requireAudioConfirm: true,
  muteOnVanish: true,
  syncAppMuteButton: false,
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

/** The answer to something you just did. Stays up for a moment before the status returns. */
let answerUntil = 0;
function answer(text, kind) {
  setStatus(text, kind);
  answerUntil = performance.now() + 1500;
}

function paintOutputs() {
  $('sensitivityOut').textContent = `${Math.round($('sensitivity').value * 100)}%`;
  $('dustDurationOut').textContent = `${($('dustDurationMs').value / 1000).toFixed(1)}s`;
}

async function load() {
  const values = await chrome.storage.sync.get(DEFAULTS);
  for (const k of [...RANGES, ...SELECTS]) $(k).value = values[k];
  for (const k of CHECKS) $(k).checked = !!values[k];
  paintOutputs();
}

/** What the popup shows is what is saved: if Chrome refuses, go back to what it has. */
async function save(k, value) {
  try {
    await chrome.storage.sync.set({ [k]: value });
  } catch (e) {
    await load();
    answer(`Chrome did not save that: ${e.message}`, 'err');
  }
}

function wire() {
  for (const k of RANGES) {
    $(k).addEventListener('input', paintOutputs);
    // Only where you let go. Chrome allows 120 writes a minute, which dragging
    // uses up in no time, and drops the rest.
    $(k).addEventListener('change', () => save(k, Number($(k).value)));
  }
  for (const k of CHECKS) {
    $(k).addEventListener('change', () => save(k, $(k).checked));
  }
  for (const k of SELECTS) {
    $(k).addEventListener('change', () => save(k, $(k).value));
  }

  $('snapNow').addEventListener('click', async () => {
    const r = await send({ type: 'sv:toggle', source: 'popup' });
    if (r && !r.ok) answer(r.reason || 'Could not toggle.', 'warn');
    else refreshStatus();
  });
  $('capturePlate').addEventListener('click', async () => {
    // Answered when it is done. The countdown until then comes with the status.
    const countdown = setInterval(refreshStatus, 250);
    const r = await send({ type: 'sv:capture-plate' });
    clearInterval(countdown);
    if (r?.ok) answer('Empty room captured.');
    else answer(r?.reason || 'Could not capture the room.', 'warn');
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
  if (performance.now() < answerUntil) return;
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

  $('reloadRow').hidden = true;
  if (s.enabled === false) {
    $('snapNow').disabled = true;
    $('capturePlate').disabled = true;
    setStatus('Switched off. Your camera goes straight through, and snaps and the shortcut do nothing.');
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
  const counting = typeof s.captureIn === 'number';
  // Where there is no WebGL only the hand model runs, and nothing knows you from the room.
  const learns = s.mlReady && s.masks !== false;
  $('snapNow').disabled = false;
  $('capturePlate').disabled = counting;

  if (counting) {
    setStatus(
      `Step out of the picture — taking it in ${s.captureIn}…` +
      (learns ? '' : '\nWithout the models nothing checks that you are gone.'),
      'warn'
    );
    return;
  }

  // How things stand comes first, always. The model failure and any transient
  // notice are different messages and both matter, so show both rather than
  // letting one mask the other.
  const lines = [];
  if (s.camera === false) {
    lines.push(`${s.visible ? 'Visible' : 'Vanished'} · camera off`);
  } else if (s.visible && !s.plateReady) {
    lines.push(!learns ? 'Visible · no room captured yet' :
      `Learning the room — ${s.coverage}%. Lean to both sides, or roll your chair aside, to show what is behind you. Or capture it.`);
  } else {
    lines.push(`${s.visible ? 'Visible' : 'Vanished'} · room learned ${s.coverage}%`);
  }
  if (!s.visible && s.muted === false) lines.push('The others can still hear you.');
  if (s.mlLoading) lines.push('Loading the models for gesture detection…');
  else if (!s.mlReady) lines.push(`Fallback mode (no gesture detection).\n${s.mlError || 'unknown reason'}`);
  else if (s.mlError) lines.push(s.mlError);
  if (s.notice) lines.push(s.notice);

  const learning = lines[0].startsWith('Learning');
  setStatus(lines.join('\n\n'), !s.mlReady && !s.mlLoading ? 'err' : learning || lines.length > 1 ? 'warn' : '');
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
