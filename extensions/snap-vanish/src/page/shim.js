/*
 * Snap Vanish — camera shim (MAIN world, document_start)
 *
 * This is the only code that runs in the meeting page's own JavaScript world,
 * and it is deliberately tiny. All it does is intercept getUserMedia so the
 * meeting receives a canvas we control instead of the raw camera.
 *
 * Why split the extension across two worlds at all:
 *   - A MediaStream handed to the page must be *created* in the page's world,
 *     or the page can't use it. Hence this file.
 *   - The segmentation model, WASM and compositing must NOT run here: the
 *     meeting site's Content-Security-Policy governs anything this world
 *     fetches or instantiates, and Meet/Teams CSP is strict. That work happens
 *     in the isolated world (src/content.js), where the extension's own CSP
 *     applies instead.
 *
 * The two worlds meet in the DOM, which they share: this file creates a
 * <video> holding the real camera and a <canvas> that becomes the outgoing
 * track. The isolated world reads the former and paints the latter. No
 * MediaStream ever has to cross the world boundary, because structured clone
 * can't carry one.
 */
(() => {
  'use strict';

  const TAG = '[SnapVanish]';
  const SRC_ID = '__snapvanish_src';
  const OUT_ID = '__snapvanish_out';
  const CHANNEL = '__snapvanish';

  if (window.__snapVanishShimInstalled) return;
  window.__snapVanishShimInstalled = true;

  /** Audio tracks we've handed out, so a vanish can silence them. */
  const liveAudioTracks = new Set();
  let outputCanvas = null;
  let sourceVideo = null;

  const offscreenStyle =
    'position:fixed!important;left:-10000px!important;top:0!important;' +
    'width:2px!important;height:2px!important;opacity:0!important;' +
    'pointer-events:none!important;z-index:-1!important;';

  function ensureElements(width, height) {
    if (!sourceVideo) {
      sourceVideo = document.createElement('video');
      sourceVideo.id = SRC_ID;
      sourceVideo.muted = true;
      sourceVideo.playsInline = true;
      sourceVideo.autoplay = true;
      sourceVideo.setAttribute('style', offscreenStyle);
      (document.documentElement || document).appendChild(sourceVideo);
    }
    if (!outputCanvas) {
      outputCanvas = document.createElement('canvas');
      outputCanvas.id = OUT_ID;
      outputCanvas.setAttribute('style', offscreenStyle);
      (document.documentElement || document).appendChild(outputCanvas);
    }
    if (width && height) {
      // Only resize when it actually changes; assigning width/height clears
      // the canvas and would flash a blank frame into the call.
      if (outputCanvas.width !== width) outputCanvas.width = width;
      if (outputCanvas.height !== height) outputCanvas.height = height;
    }
    return { sourceVideo, outputCanvas };
  }

  function post(type, payload) {
    window.postMessage({ channel: CHANNEL, dir: 'page->ext', type, payload }, '*');
  }

  /**
   * Replace the video track of `real` with one painted by the isolated world.
   * Audio is passed through untouched so the meeting's own mute button still
   * works; we only flip `enabled` on it when vanishing.
   */
  async function wrapStream(real) {
    const videoTrack = real.getVideoTracks()[0];
    for (const a of real.getAudioTracks()) liveAudioTracks.add(a);

    if (!videoTrack) return real;   // audio-only request: nothing to do

    const s = videoTrack.getSettings ? videoTrack.getSettings() : {};
    const width = s.width || 1280;
    const height = s.height || 720;
    const frameRate = Math.round(s.frameRate || 30);

    const { sourceVideo: vid, outputCanvas: canvas } = ensureElements(width, height);

    vid.srcObject = real;
    try { await vid.play(); } catch (_) { /* autoplay of a muted element rarely fails */ }

    // Paint one frame immediately. captureStream on a never-drawn canvas can
    // produce a track that stays "muted" and the meeting shows a black tile.
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const out = canvas.captureStream(frameRate);
    const outTrack = out.getVideoTracks()[0];

    // Ending the real camera when the meeting ends the fake one keeps the
    // webcam LED honest — otherwise it stays lit after the call.
    const origStop = outTrack.stop.bind(outTrack);
    outTrack.stop = () => {
      try { videoTrack.stop(); } catch (_) {}
      post('source-stopped', {});
      origStop();
    };

    post('source-ready', { width, height, frameRate });

    return new MediaStream([outTrack, ...real.getAudioTracks()]);
  }

  function patch(obj, key) {
    const original = obj[key];
    if (typeof original !== 'function' || original.__snapVanishPatched) return;

    const patched = async function (constraints) {
      const real = await original.call(this, constraints);
      if (!constraints || !constraints.video) {
        for (const a of real.getAudioTracks()) liveAudioTracks.add(a);
        return real;
      }
      try {
        return await wrapStream(real);
      } catch (err) {
        // Never break the user's call because our effect failed.
        console.warn(TAG, 'falling back to the real camera:', err);
        return real;
      }
    };
    patched.__snapVanishPatched = true;
    // Meeting apps sometimes feature-detect by stringifying; look native.
    Object.defineProperty(patched, 'toString', {
      value: () => original.toString(),
    });
    obj[key] = patched;
  }

  if (navigator.mediaDevices) {
    patch(navigator.mediaDevices, 'getUserMedia');
    if (window.MediaDevices) patch(MediaDevices.prototype, 'getUserMedia');
  }

  // Commands from the isolated world: mute/unmute the live mic.
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.channel !== CHANNEL || d.dir !== 'ext->page') return;

    if (d.type === 'set-mic') {
      const enabled = !!d.payload.enabled;
      for (const t of liveAudioTracks) {
        if (t.readyState === 'ended') { liveAudioTracks.delete(t); continue; }
        t.enabled = enabled;
      }
    } else if (d.type === 'ping') {
      post('pong', { hasSource: !!sourceVideo, hasOutput: !!outputCanvas });
    }
  });

  console.debug(TAG, 'camera shim installed');
})();
