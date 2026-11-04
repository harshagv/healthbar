/*
 * Snap Vanish — pipeline (isolated world).
 *
 * Runs the camera → segmentation → compositing loop and paints the result
 * into the canvas the page shim is sending to the meeting. Lives in the
 * isolated world on purpose: WASM and model files load under the extension's
 * CSP here, not the meeting site's.
 *
 * Degrades rather than dies. If the MediaPipe models are missing (you loaded
 * the folder without running scripts/fetch-vendor.sh) the extension still
 * works: snapping falls back to the keyboard shortcut and the popup button,
 * and the person mask is derived by differencing against a captured plate.
 */
(() => {
  'use strict';
  const SV = globalThis.SV;
  const TAG = '[SnapVanish]';
  const CHANNEL = '__snapvanish';

  const state = {
    visible: true,
    ready: false,
    mlReady: false,
    /** True once the user explicitly captured an empty room. */
    plateCaptured: false,
    /**
     * Two separate things, deliberately not one field. `mlError` is set once
     * at startup and must survive; `notice` is a transient "can't do that yet"
     * message. Sharing one field meant the first refusal overwrote the model
     * failure and hid the only message that explained what was wrong.
     */
    mlError: null,
    notice: null,
  };

  let srcVideo = null, outCanvas = null, outCtx = null;
  let width = 0, height = 0;
  let plate = null, dust = null, snapper = null, clicker = null;
  let mlWorker = null;
  /** One frame in flight at a time — queueing would grow latency unboundedly. */
  let mlBusy = false;
  let pendingHands = null;
  let work = null, workCtx = null;
  let personMask = null;
  let lastHandAt = 0;

  const toPage = (type, payload) =>
    window.postMessage({ channel: CHANNEL, dir: 'ext->page', type, payload }, '*');

  // ---------------------------------------------------------------- helpers

  function waitForShim() {
    return new Promise((resolve) => {
      let obs = null, poll = null, done = false;

      // Both watchers are needed: the observer catches the elements being
      // added, the poll catches videoWidth becoming non-zero later when
      // metadata loads — that isn't a DOM mutation. Whichever wins must tear
      // down the other, or the loser runs for the lifetime of the tab.
      const finish = (v, c) => {
        if (done) return true;
        done = true;
        if (obs) obs.disconnect();
        if (poll !== null) clearInterval(poll);
        resolve({ v, c });
        return true;
      };

      const find = () => {
        const v = document.getElementById('__snapvanish_src');
        const c = document.getElementById('__snapvanish_out');
        return v && c && v.videoWidth > 0 ? finish(v, c) : false;
      };

      if (find()) return;
      obs = new MutationObserver(find);
      obs.observe(document.documentElement, { childList: true, subtree: true });
      poll = setInterval(find, 250);
    });
  }

  /** Nearest-neighbour resample of a model mask into frame resolution. */
  function resampleMask(src, sw, sh, dw, dh) {
    if (sw === dw && sh === dh) return src;
    const out = new Float32Array(dw * dh);
    for (let y = 0; y < dh; y++) {
      const sy = ((y * sh / dh) | 0) * sw;
      const dy = y * dw;
      for (let x = 0; x < dw; x++) out[dy + x] = src[sy + ((x * sw / dw) | 0)];
    }
    return out;
  }

  /** Fallback mask: anything far from the learned plate is probably a person. */
  function maskFromPlate(frame) {
    if (!plate || plate.coverage < 0.5) return null;
    const n = width * height;
    const out = personMask && personMask.length === n ? personMask : new Float32Array(n);
    const px = frame.data, pd = plate.data;
    for (let i = 0; i < n; i++) {
      const p = i * 4, s = i * 3;
      const d = Math.abs(px[p] - pd[s]) + Math.abs(px[p + 1] - pd[s + 1]) + Math.abs(px[p + 2] - pd[s + 2]);
      out[i] = d > 70 ? 1 : d > 40 ? (d - 40) / 30 : 0;
    }
    return out;
  }

  const vendorUrl = (p) => chrome.runtime.getURL(`src/vendor/${p}`);

  const REQUIRED_VENDOR = [
    'vision_bundle.mjs',
    'vision_wasm_internal.js',
    'vision_wasm_internal.wasm',
    'selfie_segmenter.tflite',
    'hand_landmarker.task',
  ];

  /**
   * Distinguish "the files aren't there" from "the files are there but
   * something else broke". Guessing between those two wasted a debugging
   * round, so now we check rather than assume.
   */
  async function probeVendor() {
    const missing = [];
    for (const f of REQUIRED_VENDOR) {
      try {
        const r = await fetch(vendorUrl(f));
        if (!r.ok) { missing.push(`${f} (HTTP ${r.status})`); continue; }
        // Only the headers matter here. Cancelling the body keeps this from
        // pulling ~17MB of wasm on every page load just to prove it exists.
        const len = r.headers.get('content-length');
        try { await r.body?.cancel(); } catch (_) {}
        // Absent header means "unknown", not "empty" — don't fail on it.
        if (len !== null && Number(len) === 0) missing.push(`${f} (empty)`);
      } catch (e) {
        // A TypeError fetching our own extension URL means the request was
        // refused, not that the file is absent — typically the page's CSP
        // reaching into the content script. Say which, so this doesn't send
        // anyone off re-downloading files that are already on disk.
        const why = e instanceof TypeError ? 'request blocked (likely page CSP)' : `${e.name}: ${e.message}`;
        missing.push(`${f} — ${why}`);
      }
    }
    return missing;
  }

  const asBlobUrl = async (path, type) => {
    const r = await fetch(vendorUrl(path));
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    const b = await r.blob();
    return URL.createObjectURL(type ? new Blob([b], { type }) : b);
  };

  const asBuffer = async (path) => {
    const r = await fetch(vendorUrl(path));
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    return r.arrayBuffer();
  };

  /**
   * Start MediaPipe inside a blob worker.
   *
   * It cannot run here. MediaPipe loads its WASM glue with a <script> tag,
   * which executes in the page's realm, then checks `self.ModuleFactory` —
   * which in this isolated world is a different global that never gets set.
   * That is the "ModuleFactory not set." failure. In a worker it uses
   * importScripts instead, so the realm that defines it is the one that
   * reads it.
   *
   * Everything is handed over as same-origin blobs and ArrayBuffers, so no
   * cross-origin fetch or page CSP is involved. Meet's script-src allows
   * blob:, which is what makes this route viable at all.
   */
  async function loadML() {
    const missing = await probeVendor();
    if (missing.length) {
      throw new Error(`vendor files unreachable: ${missing.join(', ')} — run scripts/fetch-vendor.sh and reload the extension`);
    }

    const [workerSrc, wasmGlueSrc, bundleUrl, wasmBinaryUrl, segModel, handModel] =
      await Promise.all([
        fetch(chrome.runtime.getURL('src/ml-worker.js')).then((r) => r.text()),
        fetch(vendorUrl('vision_wasm_internal.js')).then((r) => r.text()),
        asBlobUrl('vision_bundle.mjs', 'text/javascript'),
        asBlobUrl('vision_wasm_internal.wasm', 'application/wasm'),
        asBuffer('selfie_segmenter.tflite'),
        asBuffer('hand_landmarker.task'),
      ]);

    // The WASM glue is concatenated into the worker's own source rather than
    // loaded with importScripts. Meet sets require-trusted-types-for 'script'
    // and a blob worker inherits that CSP, so importScripts(string) is refused
    // outright. Running the glue as part of the worker's top-level script
    // defines `var ModuleFactory` — which becomes self.ModuleFactory — without
    // going near a Trusted Types sink. MediaPipe then skips its own loader
    // because we hand it an empty wasmLoaderPath.
    const composed = `${wasmGlueSrc}\n;\n${workerSrc}`;

    // Classic worker on purpose: module workers have no importScripts, which
    // would send MediaPipe back to the script-tag path that fails above.
    const workerUrl = URL.createObjectURL(new Blob([composed], { type: 'text/javascript' }));
    mlWorker = new Worker(workerUrl);
    URL.revokeObjectURL(workerUrl);

    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('worker did not report ready within 30s')), 30000);
      mlWorker.addEventListener('message', function onInit(e) {
        if (e.data.type === 'ready') {
          clearTimeout(timer);
          mlWorker.removeEventListener('message', onInit);
          resolve();
        } else if (e.data.type === 'error' && e.data.fatal) {
          clearTimeout(timer);
          mlWorker.removeEventListener('message', onInit);
          reject(new Error(e.data.message));
        }
      });
      mlWorker.addEventListener('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`worker failed to start: ${err.message || 'unknown'}`));
      });
    });

    mlWorker.postMessage(
      { type: 'init', bundleUrl, wasmBinaryUrl, segModel, handModel },
      [segModel, handModel]
    );
    await ready;

    mlWorker.addEventListener('message', onWorkerResult);

    state.mlReady = true;
    state.mlError = null;
    console.debug(TAG, 'models ready (worker)');
  }

  /** Latest inference result. The pipeline is one frame behind; at 30fps the
   *  mask is ~33ms stale, which is invisible and keeps the main thread free. */
  function onWorkerResult(e) {
    const d = e.data;
    if (d.type === 'error') {
      if (!d.fatal) state.notice = d.message;
      mlBusy = false;
      return;
    }
    if (d.type !== 'result') return;
    mlBusy = false;

    if (d.mask && width && height) {
      personMask = resampleMask(d.mask, d.maskW, d.maskH, width, height);
    }
    if (d.landmarks) pendingHands = { landmarks: d.landmarks, ts: d.ts };
  }

  // ----------------------------------------------------------------- vanish

  function setMic(enabled) {
    if (!SV.settings.muteOnVanish) return;
    toPage('set-mic', { enabled });
    if (SV.settings.syncAppMuteButton) sendAppMuteHotkey();
  }

  /**
   * Best effort only. track.enabled already guarantees the meeting hears
   * silence; this exists so the app's own mic button doesn't keep showing
   * "live" while you're muted. Apps that check isTrusted will ignore it.
   */
  function sendAppMuteHotkey() {
    const h = location.hostname;
    let init = null;
    if (h.includes('meet.google.com')) {
      init = { key: 'd', code: 'KeyD', ctrlKey: !navigator.platform.includes('Mac'), metaKey: navigator.platform.includes('Mac') };
    } else if (h.includes('teams')) {
      init = { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true };
    } else if (h.includes('zoom.us')) {
      init = { key: 'a', code: 'KeyA', altKey: true };
    }
    if (!init) return;
    for (const type of ['keydown', 'keyup']) {
      document.dispatchEvent(new KeyboardEvent(type, { ...init, bubbles: true, cancelable: true }));
    }
  }

  /** Can we actually produce a clean empty room right now? */
  function plateUsable() {
    return state.plateCaptured || (state.mlReady && plate && plate.coverage > 0.5);
  }

  function toggleVanish(source = 'snap') {
    if (!state.ready) return { ok: false, reason: 'not ready yet' };
    if (dust && dust.active) return { ok: false, reason: 'already animating' };

    // Vanishing without a believable room behind you is the speckled mess
    // this used to produce. Refuse and say what to do instead.
    if (state.visible && !plateUsable()) {
      const reason = state.mlReady
        ? 'still learning the room — move about for a few seconds, or step out of frame and hit Capture empty room'
        : 'no room captured — step out of frame and hit Capture empty room';
      state.notice = reason;
      console.warn(TAG, 'refusing to vanish:', reason);
      return { ok: false, reason };
    }

    state.visible = !state.visible;
    dust.start({
      direction: SV.settings.dustDirection,
      durationMs: SV.settings.dustDurationMs,
      reverse: state.visible,
    });
    setMic(state.visible);
    chrome.runtime.sendMessage({ type: 'sv:state', visible: state.visible }).catch(() => {});
    console.debug(TAG, state.visible ? 'reappearing' : 'vanishing', `(${source})`);
    return { ok: true, visible: state.visible };
  }

  // ------------------------------------------------------------- main loop

  async function frame(now) {
    if (srcVideo.readyState < 2) return schedule();

    if (srcVideo.videoWidth && srcVideo.videoWidth !== width) {
      width = srcVideo.videoWidth;
      height = srcVideo.videoHeight;
      outCanvas.width = width;
      outCanvas.height = height;
      work = new OffscreenCanvas(width, height);
      workCtx = work.getContext('2d', { willReadFrequently: true });
      plate.resize(width, height);
      dust.resize(width, height);
    }

    workCtx.drawImage(srcVideo, 0, 0, width, height);
    const frameData = workCtx.getImageData(0, 0, width, height);

    // --- person mask: hand the frame to the worker, use whatever came back.
    // Inference is async now, so the mask in `personMask` is from the previous
    // round trip. At 30fps that's ~33ms stale, which nobody can see, and it
    // keeps segmentation off the main thread entirely.
    if (state.mlReady && mlWorker) {
      if (!mlBusy) {
        mlBusy = true;
        const wantHands = SV.settings.enabled && now - lastHandAt > 50;
        if (wantHands) lastHandAt = now;
        createImageBitmap(srcVideo)
          .then((bitmap) => {
            mlWorker.postMessage({ type: 'frame', bitmap, ts: Math.round(now), wantHands }, [bitmap]);
          })
          .catch((e) => { mlBusy = false; state.notice = String(e); });
      }
    } else {
      personMask = maskFromPlate(frameData);
    }

    // --- learn the room (never while dissolving: the body is half gone)
    if (state.visible && !dust.active) plate.update(frameData, personMask);

    // --- snap detection, on whatever landmarks the worker last returned
    if (pendingHands && SV.settings.enabled) {
      const { landmarks, ts } = pendingHands;
      pendingHands = null;
      const th = SV.thresholds();
      if (snapper.update(landmarks, ts, th)) {
        const confirmed = !SV.settings.requireAudioConfirm ||
                          !clicker.running ||
                          clicker.recentClick(th.audioWindowMs);
        if (confirmed) toggleVanish('snap');
        else console.debug(TAG, 'gesture seen but no click — ignoring');
      }
    }

    // --- compose
    const settled = !dust.active && dust.particles.length === 0;
    if (state.visible && settled) {
      outCtx.drawImage(srcVideo, 0, 0, width, height);
    } else if (!state.visible && settled) {
      // Fully vanished: the empty room and nothing else. This is an explicit
      // branch rather than "let the dissolve reach 1" because the steady state
      // must not depend on the mask being perfect — a few pixels the segmenter
      // scores just under the person threshold would otherwise linger forever
      // as a ghost of you.
      outCtx.drawImage(plate.render(), 0, 0, width, height);
    } else {
      outCtx.drawImage(plate.render(), 0, 0, width, height);
      dust.render(outCtx, frameData, personMask);
    }

    schedule();
  }

  function schedule() {
    if (srcVideo.requestVideoFrameCallback) {
      srcVideo.requestVideoFrameCallback((now) => frame(now));
    } else {
      requestAnimationFrame((now) => frame(now));
    }
  }

  // ------------------------------------------------------------------ init

  async function init() {
    await SV.loadSettings();
    const { v, c } = await waitForShim();
    srcVideo = v;
    outCanvas = c;
    outCtx = outCanvas.getContext('2d');

    width = srcVideo.videoWidth;
    height = srcVideo.videoHeight;
    work = new OffscreenCanvas(width, height);
    workCtx = work.getContext('2d', { willReadFrequently: true });

    plate = new SV.BackgroundPlate(width, height);
    dust = new SV.DustRenderer(width, height);
    snapper = new SV.SnapDetector();
    clicker = new SV.ClickDetector();

    try {
      await loadML();
    } catch (e) {
      // Report what actually went wrong. An earlier version hardcoded
      // "models missing" here, which sent debugging down the wrong path when
      // the files were present and the import was the thing failing.
      console.error(TAG, 'model init failed — running in fallback mode:', e);
      state.mlError = e.message || String(e);
    }

    if (SV.settings.requireAudioConfirm) {
      try {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
        await clicker.start(mic);
      } catch (e) {
        console.warn(TAG, 'no mic for click confirmation:', e);
      }
    }

    state.ready = true;
    schedule();
    console.debug(TAG, `ready ${width}x${height}, ml=${state.mlReady}`);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    switch (msg?.type) {
      case 'sv:toggle': {
        const r = toggleVanish(msg.source || 'popup');
        reply?.({ ...r, visible: state.visible });
        break;
      }
      case 'sv:capture-plate':
        if (state.ready && workCtx) {
          workCtx.drawImage(srcVideo, 0, 0, width, height);
          plate.captureFull(workCtx.getImageData(0, 0, width, height));
          state.plateCaptured = true;
          state.notice = null;
          reply?.({ ok: true });
        } else reply?.({ ok: false, reason: 'camera not running yet' });
        break;
      case 'sv:status': {
        // Report the shim's own elements too. "Script present but never
        // started" and "script absent" look identical from the popup
        // otherwise, and they need completely different fixes.
        const srcEl = document.getElementById('__snapvanish_src');
        reply?.({
          ok: true,
          ready: state.ready,
          visible: state.visible,
          mlReady: state.mlReady,
          plateReady: plateUsable(),
          coverage: plate ? Math.round(plate.coverage * 100) : 0,
          shimHooked: !!srcEl,
          videoWidth: srcEl ? srcEl.videoWidth : 0,
          // Reference comparison, not location.href — reading top.location
          // across origins throws a SecurityError.
          frame: window === window.top ? 'top' : 'iframe',
          mlError: state.mlError,
          notice: state.notice,
        });
        break;
      }
      default:
        return false;
    }
    return true;   // keep the channel open for the async reply
  });

  init().catch((e) => console.error(TAG, 'init failed:', e));
})();
