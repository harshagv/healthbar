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
 * The two worlds meet in the DOM, which they share: for every camera request
 * this file creates a <video> holding the real camera and a <canvas> that
 * becomes the outgoing track. The isolated world reads the former and paints
 * the latter. No MediaStream ever has to cross the world boundary, because
 * structured clone can't carry one.
 */
(() => {
  'use strict';

  const TAG = '[SnapVanish]';
  const SRC_ID = '__snapvanish_src';
  const OUT_ID = '__snapvanish_out';
  const CHANNEL = '__snapvanish';

  if (window.__snapVanishShimInstalled) return;
  window.__snapVanishShimInstalled = true;

  /** What the isolated world last told us: are you gone, and is your mic to be silent. */
  let gone = false, muted = false;

  /**
   * Every microphone track the meeting got, copies included → what the meeting
   * last asked of it. The track itself is on only while the meeting wants it on
   * AND you are not muted by us. Keeping the two apart is what lets you come
   * back exactly as muted as you were. It outlives the track, because meetings
   * open the next microphone the way they left the last one.
   */
  const mics = new WeakMap();

  /**
   * The microphones that can still be heard, and every video track the meeting
   * holds → the camera behind it, copies included.
   *
   * Never hold these weakly. A meeting may keep nothing but the <video> or the
   * worker a track plays in, and then Chrome collects the track's object while
   * its sound and picture go on: you could be heard while you are gone, and
   * the camera would be switched off in the middle of a call. The price is that
   * a copy the meeting drops without stopping it keeps the camera on until the
   * tab is closed.
   */
  const liveMics = new Set();
  const pictures = new Map();
  let requests = 0;

  /**
   * You may be gone already: the page was reloaded, or this is an embedded frame
   * that opens late. The isolated world asks, and until it has told us the
   * meeting gets nothing. That takes a few ms; should no answer ever come, the
   * call goes on without one.
   */
  let answered;
  const answer = new Promise((resolve) => {
    answered = resolve;
    setTimeout(resolve, 3000);
  });

  function post(type, payload) {
    window.postMessage({ channel: CHANNEL, dir: 'page->ext', type, payload }, '*');
  }

  // ---------------------------------------------- the tracks the meeting holds

  const Track = MediaStreamTrack.prototype;
  const enabled = Object.getOwnPropertyDescriptor(Track, 'enabled');
  const { clone, stop } = Track;
  const cloneStream = MediaStream.prototype.clone;

  const applyMic = (track) => enabled.set.call(track, mics.get(track) && !muted);

  function addMic(track, wanted = enabled.get.call(track)) {
    mics.set(track, wanted);
    liveMics.add(track);
    applyMic(track);
    track.addEventListener('ended', reportMic);
    fresh.add(track);
    later.port2.postMessage(null);
  }

  /**
   * Tracks too new to say anything about: one is always on at first, and only
   * then does the meeting switch it off. So each waits for a task of its own.
   * Not for a timer: those take up to a second in a background tab.
   */
  const fresh = new Set();
  const later = new MessageChannel();
  later.port1.onmessage = () => {
    const [first] = fresh;
    fresh.delete(first);
    reportMic();
  };

  /**
   * Whether the meeting has a microphone, has it on, and which one it is. On
   * means every track of it: some keep a second one open to notice you talking
   * while you are muted.
   *
   * Told at once. Had it to wait its turn on a busy page, you could mute
   * yourself, vanish, and be taken for somebody on air.
   */
  function reportMic() {
    for (const track of liveMics) if (track.readyState === 'ended') liveMics.delete(track);
    const live = [...liveMics].filter((track) => !fresh.has(track));
    post('mic', {
      live: live.length > 0,
      wanted: live.length > 0 && live.every((track) => mics.get(track)),
      device: live.at(-1)?.getSettings().deviceId,
    });
  }

  function addPicture(track, camera) {
    pictures.set(track, camera);
    camera.tracks.add(track);
  }

  /** The camera goes off with the last copy of its picture, and not before. */
  function dropPicture(track) {
    const camera = pictures.get(track);
    if (!camera) return;
    pictures.delete(track);
    camera.tracks.delete(track);
    if (camera.tracks.size === 0) camera.release();
  }

  // Meeting apps sometimes feature-detect by stringifying; look native.
  function lookNative(patched, original) {
    Object.defineProperty(patched, 'toString', { value: () => original.toString() });
    return patched;
  }

  // On the prototype, so that no track gets past: not the copies, and not one
  // the meeting handles through MediaStreamTrack.prototype itself.
  Object.defineProperty(Track, 'enabled', {
    ...enabled,
    get() { return mics.has(this) ? mics.get(this) : enabled.get.call(this); },
    set(value) {
      if (!mics.has(this)) { enabled.set.call(this, value); return; }
      mics.set(this, !!value);
      applyMic(this);
      reportMic();
    },
  });

  Track.clone = lookNative(function () {
    const copy = clone.call(this);
    if (mics.has(this)) addMic(copy, mics.get(this));
    if (pictures.has(this)) addPicture(copy, pictures.get(this));
    return copy;
  }, clone);

  Track.stop = lookNative(function () {
    stop.call(this);
    if (mics.has(this)) reportMic();
    dropPicture(this);
  }, stop);

  // The browser copies the tracks of a stream itself, without track.clone().
  MediaStream.prototype.clone = lookNative(function () {
    const ours = this.getTracks().some((track) => mics.has(track) || pictures.has(track));
    return ours ? new MediaStream(this.getTracks().map((track) => track.clone())) : cloneStream.call(this);
  }, cloneStream);

  // ------------------------------------------------------- the camera request

  const offscreenStyle =
    'position:fixed!important;left:-10000px!important;top:0!important;' +
    'width:2px!important;height:2px!important;opacity:0!important;' +
    'pointer-events:none!important;z-index:-1!important;';

  function addElement(tag, id) {
    const el = document.createElement(tag);
    el.id = id;
    el.setAttribute('style', offscreenStyle);
    (document.documentElement || document).appendChild(el);
    return el;
  }

  /**
   * Replace the video track of `real` with one painted by the isolated world.
   * Audio is passed through untouched so the meeting's own mute button still
   * works; we only silence it while you are gone.
   *
   * Each request gets a video and a canvas of its own. Meetings open the camera
   * a second time for a preview, or to switch cameras, and with shared elements
   * that took over the running call, and closing it left the call black.
   */
  function wrapStream(real, source) {
    const s = source.getSettings ? source.getSettings() : {};
    const id = ++requests;
    const video = addElement('video', `${SRC_ID}-${id}`);
    const canvas = addElement('canvas', `${OUT_ID}-${id}`);
    try {
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.srcObject = new MediaStream([source]);   // not `real`, which is emptied below
      // Not awaited: it only settles once the first picture arrives, and a slow
      // camera must not keep the whole meeting waiting for its stream.
      video.play().catch(() => { /* autoplay of a muted element rarely fails */ });

      canvas.width = s.width || 1280;
      canvas.height = s.height || 720;

      // Paint one frame immediately. captureStream on a never-drawn canvas can
      // produce a track that stays "muted" and the meeting shows a black tile.
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const [track] = canvas.captureStream(Math.round(s.frameRate || 30)).getVideoTracks();
      const camera = {
        tracks: new Set(),
        // Ending the real camera when the meeting ends the fake one keeps the
        // webcam LED honest — otherwise it stays lit after the call.
        release() {
          source.stop();
          video.srcObject = null;   // or the browser keeps the element, and all it holds
          video.remove();
          canvas.remove();
          post('source-stopped', { id });
        },
      };
      addPicture(track, camera);
      // Unplugged, or taken away by the system. The meeting can only say so if
      // its own track ends too, and stop() never fires 'ended' by itself.
      source.addEventListener('ended', () => {
        for (const copy of [...camera.tracks]) {
          copy.stop();
          copy.dispatchEvent(new Event('ended'));
        }
      });
      post('source-ready', { id, device: s.deviceId || source.label });
      const ours = new MediaStream([track, ...real.getAudioTracks()]);
      // Chrome keeps the original long after everything is off, and by way of
      // the microphone it would keep ours too, canvas and all.
      for (const each of real.getTracks()) real.removeTrack(each);
      return ours;
    } catch (err) {
      video.remove();
      canvas.remove();
      throw err;
    }
  }

  /** The meeting has the plain camera, copies included, and that cannot vanish. */
  function passThrough(source) {
    const camera = { tracks: new Set(), release: () => post('plain-camera', { live: false }) };
    addPicture(source, camera);
    source.addEventListener('ended', () => [...camera.tracks].forEach(dropPicture));
    post('plain-camera', { live: true });
  }

  /** What the meeting gets for a stream the browser has just opened. */
  function handOut(real) {
    for (const track of real.getAudioTracks()) addMic(track);
    const [source] = real.getVideoTracks();
    if (!source) return real;   // audio-only request: nothing to do
    try {
      return wrapStream(real, source);
    } catch (err) {
      if (gone) {
        // The plain camera would show someone who believes to be gone.
        for (const track of real.getTracks()) track.stop();
        throw new DOMException('Could not start video source', 'NotReadableError');
      }
      // Never break the user's call because our effect failed.
      console.warn(TAG, 'falling back to the real camera:', err);
      passThrough(source);
      return real;
    }
  }

  function patch(obj, key) {
    const original = obj[key];
    if (typeof original !== 'function' || original.__snapVanishPatched) return;

    const patched = lookNative(async function (constraints) {
      const real = await original.call(this, constraints);
      await answer;
      return handOut(real);
    }, original);
    patched.__snapVanishPatched = true;
    obj[key] = patched;
  }

  /** The old forms with callbacks. Chrome still has them, and they reach the same camera. */
  function patchOld(key) {
    const original = Navigator.prototype[key];
    if (typeof original !== 'function') return;
    Navigator.prototype[key] = lookNative(function (constraints, done, failed) {
      if (typeof done !== 'function') return original.apply(this, arguments);
      return original.call(this, constraints, async (real) => {
        await answer;
        let stream;
        try { stream = handOut(real); } catch (err) { failed?.(err); return; }
        done(stream);
      }, failed);
    }, original);
  }
  patchOld('getUserMedia');
  patchOld('webkitGetUserMedia');

  if (navigator.mediaDevices) {
    patch(navigator.mediaDevices, 'getUserMedia');
    if (window.MediaDevices) patch(MediaDevices.prototype, 'getUserMedia');
  }

  // From the isolated world: whether you are gone, and whether that mutes you.
  window.addEventListener('message', (e) => {
    const d = e.data;
    // Frames embedded in the meeting can post here as well, and must not get
    // to switch your microphone on. Only this window's own messages count.
    if (e.source !== window || !d || d.channel !== CHANNEL || d.dir !== 'ext->page') return;
    if (d.type !== 'state') return;
    ({ gone, muted } = d.payload);
    liveMics.forEach(applyMic);
    answered();
  });

  console.debug(TAG, 'camera shim installed');
})();
