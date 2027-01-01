/*
 * Snap Vanish — pipeline (isolated world).
 *
 * Runs the camera → segmentation → compositing loop and paints the result
 * into the canvases the page shim is sending to the meeting. Lives in the
 * isolated world on purpose: WASM and model files load under the extension's
 * CSP here, not the meeting site's.
 *
 * Two promises shape everything below, in this order. While you are gone nobody
 * sees or hears you, whatever happens to the camera, the models or the meeting.
 * And the call never breaks because of us: the camera goes through from the
 * first picture, before the models have loaded and after they have failed.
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

  /**
   * How much of the room behind you must be known. What is missing is painted
   * over from around it, and up to about this much of a gap that does not show.
   */
  const BEHIND_YOU = 0.85;
  /** From this share of the picture on, somebody is in it. */
  const SOMEBODY = 0.01;
  /** A mask older than this says nothing about where you are now, ms. */
  const MASK_IS_OLD = 2000;
  /** The models have hung if a frame takes them longer than this, ms. */
  const NO_ANSWER = 5000;
  /** …except for the first one, ms: that is when the graphics card compiles them. */
  const FIRST_ANSWER = 30000;
  /** How long after it began a click may be recognised as one, ms. */
  const CLICK_FADES = 150;
  /** How long a page waits to hear whether you are gone, ms. The shim waits as long. */
  const ASKING = 3000;

  const state = {
    /** Shared by every camera in this page, and by its microphones. */
    visible: true,
    mlReady: false,
    /**
     * Two separate things, deliberately not one field. `mlError` says what is
     * wrong with the models and stays until they work; `notice` is a transient
     * "can't do that yet" message. Sharing one field meant the first refusal
     * overwrote the model failure and hid the only message that explained what
     * was wrong.
     */
    mlError: null,
    notice: null,
    /** When the countdown of "Capture empty room" ends, or null. */
    captureAt: null,
  };

  /** Cameras the meeting has open, by the number the shim gave them. */
  const feeds = new Map();
  /** Rooms of cameras that are off now: off and on again must not cost you a captured room. */
  const rooms = new Map();
  /** The room as it was when you vanished, for a camera that has none of its own. */
  let lastRoom = null;

  /** What the shim says about the meeting's own microphone. */
  let mic = { live: false, wanted: false, device: undefined };
  /** The meeting got a camera that does not go through us. */
  let plainCamera = false;

  let settingsLoaded = false;
  let hadCamera = false;
  let turnedAt = -Infinity;
  /** You vanished before this page was loaded, and have not come back yet. */
  let stillGone = false;
  /** Set once the extension has been reloaded behind this page: see retire(). */
  let retired = false;

  const toPage = (type, payload) =>
    window.postMessage({ channel: CHANNEL, dir: 'ext->page', type, payload }, '*');

  /** chrome.* throws instead of rejecting once the extension was reloaded behind this page. */
  async function tell(msg) {
    try { return await chrome.runtime.sendMessage(msg); } catch (_) { return undefined; }
  }

  const inUse = () => settingsLoaded && !retired && SV.settings.enabled;

  // ---------------------------------------------------------------- helpers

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

  /** Fallback mask: anything far from the known room is probably a person. */
  function maskFromPlate(frame, plate, reuse) {
    const n = plate.width * plate.height;
    const out = reuse && reuse.length === n ? reuse : new Float32Array(n);
    const px = frame.data, pd = plate.data;
    for (let i = 0; i < n; i++) {
      const p = i * 4, s = i * 3;
      const d = Math.abs(px[p] - pd[s]) + Math.abs(px[p + 1] - pd[s + 1]) + Math.abs(px[p + 2] - pd[s + 2]);
      out[i] = d > 70 ? 1 : d > 40 ? (d - 40) / 30 : 0;
    }
    return out;
  }

  /** How much of the picture is taken up by people. Every 16th pixel will do. */
  function shareOfPeople(mask) {
    let n = 0;
    for (let i = 0; i < mask.length; i += 16) if (mask[i] > 0.5) n++;
    return (n * 16) / mask.length;
  }

  function copyOf(plate) {
    const copy = new SV.BackgroundPlate(plate.width, plate.height);
    copy.data.set(plate.data);
    copy.seen.set(plate.seen);
    copy.dirty = true;
    return copy;
  }

  /** Draws `room` over the whole canvas, cropping what does not fit its shape. */
  function drawCovering(ctx, room, width, height) {
    const scale = Math.max(width / room.width, height / room.height);
    const w = Math.round(room.width * scale), h = Math.round(room.height * scale);
    ctx.drawImage(room, Math.round((width - w) / 2), Math.round((height - h) / 2), w, h);
  }

  // --------------------------------------------- one camera, on its way out

  /**
   * A camera request of the meeting: the real camera comes in through the
   * shim's <video>, and what the others see goes out through its canvas. Each
   * has a room, a mask and dust of its own; that you are gone, they share.
   */
  class Feed {
    constructor(id, device) {
      this.id = id;
      this.device = device;
      this.video = document.getElementById(`__snapvanish_src-${id}`);
      this.canvas = document.getElementById(`__snapvanish_out-${id}`);
      this.ctx = this.canvas.getContext('2d');
      this.width = this.canvas.width;
      this.height = this.canvas.height;
      this.open = true;

      /** Set by prepare(), all of them or none. Until then the camera only passes through. */
      this.plate = null;
      this.dust = null;
      this.work = null;
      this.workCtx = null;
      this.prepareAt = -Infinity;
      /** True once the user explicitly captured an empty room. */
      this.captured = false;
      /** Whether the room was known when you vanished, so that it may be shown. */
      this.sure = false;

      this.mask = null;
      this.maskAt = -Infinity;
      this.people = 0;
      this.learnFrom = 0;

      this.frameAt = -Infinity;
      this.askedAt = -Infinity;
      /** Set while "Capture empty room" waits for a picture without anybody in it. */
      this.taking = null;
      this.failed = false;

      if (!state.visible) {
        try { this.prepare(); } catch (_) { /* step() tries again; the others get the last room, or black */ }
        this.paintRoom();
      }
      this.run();
    }

    // ---- in: the camera's pictures

    /**
     * Pictures are taken off the track itself. The obvious ways to follow a
     * <video>, requestVideoFrameCallback and requestAnimationFrame, both stop
     * while another tab is in front, and the others are left with a still.
     */
    async run() {
      try {
        const track = this.video.srcObject.getVideoTracks()[0];
        // Only the newest picture: queueing would grow latency unboundedly.
        this.reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
        while (this.open) {
          const { value: picture, done } = await this.reader.read();
          if (done) return;
          if (this.open) this.step(picture, picture.displayWidth, picture.displayHeight);
          picture.close();
        }
      } catch (_) {
        this.waitForPicture();
      }
    }

    /** Without that: the video's own callback, or a slow timer when it does not come. */
    waitForPicture() {
      if (!this.open) return;
      const { video } = this;
      const next = () => {
        clearTimeout(timer);
        video.cancelVideoFrameCallback(callback);
        if (this.open && video.readyState >= 2) this.step(video, video.videoWidth, video.videoHeight);
        this.waitForPicture();
      };
      const timer = setTimeout(next, 250);
      const callback = video.requestVideoFrameCallback(next);
    }

    close() {
      this.open = false;
      this.reader?.cancel().catch(() => {});
      if (!this.plate) return;
      const sure = state.visible ? this.knowsRoom : this.sure;
      rooms.set(this.device, { plate: this.plate, captured: this.captured, sure });
      if (!sure) return;
      try { lastRoom = this.pictureOfRoom(); } catch (_) { /* then the one before has to do */ }
    }

    /** One picture from the camera. Nothing that goes wrong with it may stop the next one. */
    step(picture, width, height) {
      const now = performance.now();
      this.frameAt = now;
      watchModels(now);
      try {
        if (width !== this.width || height !== this.height) this.resize(width, height);
        const ask = this.ready && state.mlReady && inUse() && isTurnOf(this, now);
        // Without a segmenter, comparing with a room we know has to do.
        const compare = this.ready && !(state.mlReady && models.masks) && inUse() && (this.captured || this.sure || this.taking);
        const dissolving = this.dust?.active;
        let frame = null;
        if (ask || compare || dissolving) {
          this.workCtx.drawImage(picture, 0, 0, width, height);
          // Reading pixels back is the expensive part, and once you are gone nobody needs them.
          if (compare || dissolving || state.visible) frame = this.workCtx.getImageData(0, 0, width, height);
        }
        if (compare) this.compare(frame);
        this.paint(picture, frame);
        if (ask) askModels(this, frame, now);
        this.failed = false;
      } catch (e) {
        this.rescue(picture, e);
      }
      // After the first picture is out, because setting up the dust takes a
      // moment, and apart from it, so that no trouble with a picture can keep
      // this from being done.
      if (inUse() && !this.ready && now >= this.prepareAt) {
        try {
          this.prepare();
        } catch (e) {
          this.prepareAt = now + 1000;
          console.warn(TAG, 'a camera could not be set up:', e);
        }
      }
      confirmSnap(now);
      if (!retired && state.visible && !chrome.runtime?.id) retire();
    }

    get ready() { return this.plate !== null; }

    prepare() {
      const { width, height } = this;
      const work = new OffscreenCanvas(width, height);
      const workCtx = work.getContext('2d', { willReadFrequently: true });
      const dust = new SV.DustRenderer(width, height);

      // The same camera may have been here before, or still be on in another
      // request: that is how meetings change its resolution.
      let known = rooms.get(this.device);
      for (const other of feeds.values()) {
        if (other === this || other.device !== this.device || !other.plate) continue;
        known = { plate: copyOf(other.plate), captured: other.captured, sure: other.sure };
      }
      const plate = known?.plate ?? new SV.BackgroundPlate(width, height);
      const kept = !!known && ((known.plate.width === width && known.plate.height === height) || known.plate.resize(width, height));
      rooms.delete(this.device);
      Object.assign(this, { work, workCtx, dust, plate, captured: kept && known.captured, sure: kept && known.sure });
    }

    /** The camera changed its resolution, or this is the first we hear of it. */
    resize(width, height) {
      this.width = width;
      this.height = height;
      // Assigning either one blanks the canvas; paint() follows right away.
      this.canvas.width = width;
      this.canvas.height = height;
      this.mask = null;   // belongs to a picture of another size
      if (!this.ready) return;
      try {
        this.work.width = width;
        this.work.height = height;
        if (this.dust.active) this.dust.finish();
        this.dust.resize(width, height);
        if (!this.plate.resize(width, height)) this.captured = this.sure = false;
      } catch (e) {
        this.plate = null;   // half of it has the new size: start over with prepare()
        this.captured = this.sure = false;
        throw e;
      }
    }

    // ---- what is room and what is you

    /**
     * The models have looked at `frame`. The mask belongs to that very picture
     * and to no other: used on a later one, whatever part of you had moved out
     * of it would be learned into the room, and stay, because you then sit in
     * front of it.
     */
    see(frame, mask, at) {
      const people = shareOfPeople(mask);
      // Nobody is gone from one mask to the next, but masks do come back empty
      // while the graphics process is going down. Don't learn from those yet.
      if (this.people > 0.02 && people < 0.002) this.learnFrom = at + 500;
      this.people = people;
      this.mask = mask;
      this.maskAt = at;
      if (!frame) return;
      if (this.taking && at >= this.taking.since && at >= this.learnFrom) {
        this.taken(frame, people >= SOMEBODY
          ? 'somebody is still in the picture — hit Capture empty room again and step out of frame until it is done'
          : null);
      } else if (state.visible && !this.dust.active && at >= this.learnFrom) {
        this.plate.update(frame, mask);
      }
    }

    /** The same without a segmenter: whatever differs from the known room is you. */
    compare(frame) {
      if (this.taking) this.taken(frame, null);
      this.mask = maskFromPlate(frame, this.plate, this.mask);
      if (state.visible && !this.dust.active) this.plate.update(frame, this.mask);
    }

    /** Takes the next picture as the empty room. Resolves to why not, or null. */
    takeRoom() {
      return new Promise((resolve) => {
        const taking = this.taking = { since: performance.now(), resolve };
        setTimeout(() => {
          if (this.taking === taking) this.taken(null, 'the camera or the person detection is not answering, so the room was not captured');
        }, 3000);
      });
    }

    taken(frame, reason) {
      if (!reason) {
        this.plate.captureFull(frame);
        this.captured = true;
      }
      this.taking.resolve(reason);
      this.taking = null;
    }

    /** How far we are with the room, 0..1. At 1 it is good enough to vanish into. */
    get learned() {
      if (!this.ready) return 0;
      if (this.captured) return 1;
      // The part you sit in front of is the part that counts, and the last to be seen.
      return Math.min(1, this.plate.coverage / 0.5, this.plate.behind(this.mask) / BEHIND_YOU);
    }

    /** Can we actually produce a clean empty room right now? */
    get knowsRoom() {
      if (!this.captured && (!state.mlReady || performance.now() - this.maskAt > MASK_IS_OLD)) return false;
      return this.learned === 1;
    }

    // ---- out: what the others see

    paint(picture, frame) {
      const { ctx, dust, width, height } = this;
      if (dust?.active) {
        this.paintRoom();
        dust.render(ctx, frame, this.mask);
        return;
      }
      // Fully vanished is the empty room and nothing else. This is a branch of
      // its own rather than "let the dissolve reach 1" because the steady state
      // must not depend on the mask being perfect — a few pixels the segmenter
      // scores just under the person threshold would otherwise linger forever
      // as a ghost of you.
      if (state.visible) ctx.drawImage(picture, 0, 0, width, height);
      else this.paintRoom();
      if (dust?.particles.length) dust.renderSpecks(ctx);
    }

    /** Never the camera: a room we are not sure of may have you in it. */
    paintRoom() {
      const { ctx, width, height } = this;
      if (this.sure) ctx.drawImage(this.plate.render(), 0, 0, width, height);
      else if (lastRoom) drawCovering(ctx, lastRoom, width, height);
      else {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, width, height);
      }
    }

    pictureOfRoom() {
      const copy = new OffscreenCanvas(this.width, this.height);
      copy.getContext('2d').drawImage(this.plate.render(), 0, 0);
      return copy;
    }

    /** Something of ours failed: give up on the effect for this picture, not on the call. */
    rescue(picture, error) {
      if (!this.failed) console.warn(TAG, 'a picture could not be processed:', error);
      this.failed = true;
      try {
        if (this.dust?.active) this.dust.finish();
        if (state.visible) this.ctx.drawImage(picture, 0, 0, this.width, this.height);
        else this.paintRoom();
      } catch (_) {
        if (state.visible) return;
        this.sure = false;
        lastRoom = null;
        this.paintRoom();
      }
    }

    /** You have just vanished, or come back. */
    turn() {
      if (!state.visible) {
        this.sure = this.knowsRoom;
        if (this.sure) lastRoom = this.pictureOfRoom();
      }
      const { dustDirection: direction, dustDurationMs: durationMs } = SV.settings;
      // Dust needs pictures to move in. When the camera has stopped sending
      // them, the last one it sent still shows you.
      if (!this.sure || performance.now() - this.frameAt > 500) { this.finish(); return; }
      this.dust.start({ direction, durationMs, reverse: state.visible });
      setTimeout(() => { if (this.dust.active && this.dust.expired(performance.now())) this.finish(); }, durationMs + 300);
    }

    /** Ends a dissolve at once, also if not one more picture arrives. */
    finish() {
      if (this.dust?.active) this.dust.finish();
      if (!state.visible) this.paintRoom();
    }
  }

  // ------------------------------------------------------------- the models

  const models = {
    worker: null,
    /** Whether it can tell people from the room. The hand model works without. */
    masks: false,
    /** One frame in flight at a time — queueing would grow latency unboundedly. */
    asked: null,
    /** Whether there has been an answer since the last start. */
    answered: false,
    errors: 0,
    /** Bumped whenever they are stopped, so that a start still under way knows. */
    run: 0,
    wanted: false,
    restarts: 0,
    restartedAt: -Infinity,
  };
  let lastHandAt = 0;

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
      } catch (_) {
        missing.push(f);
      }
    }
    if (!missing.length) return null;
    // Fetching our own extension URL fails with the same TypeError whether the
    // file is absent or the request was refused, typically by the page's CSP
    // reaching into the content script. A file that is there for certain tells
    // the two apart, so this doesn't send anyone off re-downloading files that
    // are already on disk.
    const blocked = await fetch(chrome.runtime.getURL('src/ml-worker.js')).then(() => false, () => true);
    return blocked
      ? `vendor files unreachable, requests are blocked (likely page CSP): ${missing.join(', ')}`
      : `vendor files missing: ${missing.join(', ')} — run scripts/fetch-vendor.sh and reload the extension`;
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
    const problem = await probeVendor();
    if (problem) throw new Error(problem);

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
    const worker = new Worker(workerUrl);
    URL.revokeObjectURL(workerUrl);

    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('worker did not report ready within 30s')), 30000);
        worker.addEventListener('message', function onInit({ data }) {
          if (data.type !== 'ready' && !data.fatal) return;
          clearTimeout(timer);
          worker.removeEventListener('message', onInit);
          if (data.type === 'ready') resolve({ worker, masks: data.masks, note: data.note });
          else reject(new Error(data.message));
        });
        worker.addEventListener('error', (err) => {
          clearTimeout(timer);
          reject(new Error(`worker failed to start: ${err.message || 'unknown'}`));
        });
        worker.postMessage(
          { type: 'init', bundleUrl, wasmBinaryUrl, segModel, handModel },
          [segModel, handModel]
        );
      });
    } catch (e) {
      worker.terminate();
      throw e;
    } finally {
      // Both are loaded by now, and a restart makes new ones.
      URL.revokeObjectURL(bundleUrl);
      URL.revokeObjectURL(wasmBinaryUrl);
    }
  }

  async function startModels() {
    const run = ++models.run;
    models.wanted = true;
    try {
      const { worker, masks, note } = await loadML();
      if (run !== models.run) { worker.terminate(); return; }
      models.worker = worker;
      models.masks = masks;
      models.answered = false;
      models.errors = 0;
      worker.addEventListener('message', onAnswer);
      worker.addEventListener('error', (e) => { if (worker === models.worker) modelsFailed(e.message || 'the worker died'); });
      state.mlReady = true;
      state.mlError = note;
      console.debug(TAG, 'models ready (worker)');
    } catch (e) {
      if (run !== models.run) return;
      // Report what actually went wrong. An earlier version hardcoded
      // "models missing" here, which sent debugging down the wrong path when
      // the files were present and the import was the thing failing.
      console.error(TAG, 'model init failed — running in fallback mode:', e);
      state.mlError = e.message || String(e);
    }
    sync();
  }

  function stopModels() {
    models.run++;
    models.wanted = false;
    models.worker?.terminate();
    models.worker = models.asked = null;
    state.mlReady = false;
    gestureAt = null;
  }

  /**
   * They worked and have stopped: a graphics process that crashed, a worker
   * that hangs. Until they are back nothing is learned and vanishing without a
   * captured room is refused, or you would end up in the picture of the room.
   */
  function modelsFailed(why) {
    console.warn(TAG, 'the models have stopped working:', why);
    stopModels();
    const now = performance.now();
    if (now - models.restartedAt > 60000) models.restarts = 0;
    models.restartedAt = now;
    const again = models.restarts++ < 3;
    state.mlError = `the detection has stopped working (${why}) — ${again ? 'starting it again' : 'reload the tab to try again'}`;
    models.wanted = true;   // or sync() would start them right away
    if (again) setTimeout(() => { if (models.wanted && !models.worker && inUse()) startModels(); }, 1000);
    sync();
  }

  function watchModels(now) {
    if (models.asked && now - models.asked.at > (models.answered ? NO_ANSWER : FIRST_ANSWER)) modelsFailed('no answer');
  }

  /** Whether a camera has pictures for the models. One in trouble must not keep the others waiting. */
  const canAsk = (feed, now) => feed.ready && !feed.failed && now - feed.frameAt < 500;

  /** Several cameras take turns; the one that has waited longest goes first. */
  function isTurnOf(feed, now) {
    if (models.asked) return false;
    for (const other of feeds.values()) {
      if (other !== feed && other.askedAt < feed.askedAt && canAsk(other, now)) return false;
    }
    return true;
  }

  /** Hands are followed from picture to picture, so in one camera only: the latest. */
  const watchesHands = (feed) => feed === [...feeds.values()].findLast((f) => canAsk(f, performance.now()));

  function askModels(feed, frame, now) {
    const wantHands = watchesHands(feed) && now - lastHandAt > 50;
    if (wantHands) lastHandAt = now;
    const { worker } = models;
    const asked = models.asked = { feed, frame, width: feed.width, height: feed.height, at: now };
    feed.askedAt = now;
    // Of the canvas the frame was read from, not of the camera, which may have moved on.
    createImageBitmap(feed.work)
      .then((bitmap) => {
        if (worker !== models.worker) { bitmap.close(); return; }
        worker.postMessage({ type: 'frame', bitmap, ts: Math.round(now), wantHands }, [bitmap]);
      })
      .catch((e) => { if (models.asked === asked) askedInVain(String(e)); });
  }

  /** Once is a hiccup. All the time, or without a graphics context, is a failure. */
  function askedInVain(message, forGood = false) {
    models.asked = null;
    if (forGood || ++models.errors >= 5) modelsFailed(message);
  }

  /** The pipeline is one frame behind; at 30fps the mask is ~33ms stale, which
   *  is invisible in the dust and keeps the main thread free. */
  function onAnswer({ data: d }) {
    if (d.type === 'error') { askedInVain(d.message, d.fatal); return; }
    if (d.type !== 'result' || !models.asked) return;
    const { feed, frame, width, height, at } = models.asked;
    models.asked = null;
    models.answered = true;
    models.errors = 0;
    if (!feed.open || width !== feed.width || height !== feed.height) return;
    if (d.mask) feed.see(frame, resampleMask(d.mask, d.maskW, d.maskH, width, height), at);
    if (d.landmarks) onHands(feed, d.landmarks, at);
  }

  // --------------------------------------------------------------- the snap

  const snapper = new SV.SnapDetector();
  const clicker = new SV.ClickDetector();
  let handsIn = null;
  /** When the hand made a snap that nobody has heard yet, or null. */
  let gestureAt = null;
  /** The microphone we listen on for the click; ours, not the meeting's. */
  let listening = null;

  function onHands(feed, landmarks, at) {
    if (feed !== handsIn) snapper.reset();
    handsIn = feed;
    if (snapper.update(landmarks, at, SV.thresholds(), feed.width / feed.height)) gestureAt = at;
    confirmSnap(performance.now());
  }

  /**
   * The sound may reach us before the picture does or, from a Bluetooth
   * headset, well after. So a movement waits for its click as long as a click
   * would have waited for it.
   */
  function confirmSnap(now) {
    if (gestureAt === null) return;
    const { audioWindowMs } = SV.thresholds();
    const heard = !SV.settings.requireAudioConfirm || !clicker.running ||
                  Math.abs(clicker.lastClickAt - gestureAt) <= audioWindowMs;
    // A click is known to be one only when it fades, a while after it began.
    if (!heard && now <= gestureAt + audioWindowMs + CLICK_FADES) return;
    gestureAt = null;
    if (heard) toggleVanish('snap');
    else console.debug(TAG, 'gesture seen but no click — ignoring');
  }

  /** Opens our microphone when a snap has to be heard, and lets go of it when not. */
  async function syncListening() {
    const wanted = inUse() && state.mlReady && feeds.size > 0 && SV.settings.requireAudioConfirm;
    if (wanted ? listening && listening.device === mic.device : !listening) return;
    if (listening) {
      const { stream } = listening;
      listening = null;
      clicker.stop();
      stream?.getTracks().forEach((track) => track.stop());
    }
    if (!wanted) return;

    const mine = listening = { device: mic.device, stream: null, error: null };
    try {
      // The meeting's own microphone, as that is the one near you. Without the
      // clean-up meant for speech, which takes a click for noise.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        ...(mine.device && { deviceId: mine.device }),
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      } });
      if (listening !== mine) { stream.getTracks().forEach((track) => track.stop()); return; }
      mine.stream = stream;
      // Unplugged: try again with whatever is there now. Until then the
      // movement alone has to do, as it does without any microphone.
      stream.getAudioTracks()[0].addEventListener('ended', () => {
        if (listening !== mine) return;
        clicker.stop();
        setTimeout(() => { if (listening === mine) { listening = null; syncListening(); } }, 1000);
      });
      await clicker.start(stream);
    } catch (e) {
      console.warn(TAG, 'no mic for click confirmation:', e);
      mine.stream?.getTracks().forEach((track) => track.stop());
      mine.error = e;
    }
  }

  // ----------------------------------------------------------------- vanish

  /**
   * The app's mute key, pressed for you and not yet taken back; `seen` once it
   * showed. The key is a toggle, so pressed at the wrong moment it puts someone
   * on air who had muted themselves. Hence:
   *
   * - Only in an app that has switched its microphone on or off by itself
   *   before. Then we can see whether you are muted. Others mute in a way that
   *   does not show, and their button stays as it is.
   * - Not at once but a moment after you vanished, when the app has dealt with
   *   whatever you did last. You are silent already; this is only the button.
   * - Taken back right away if nothing shows. Either the app ignores such keys,
   *   and then twice, or it is slow, and then it ends up as you left it.
   */
  let keyPress = null;
  let keyTimer;
  let appShows = false;
  const KEY_WAITS = 500, KEY_SHOWS = 300;
  let mutedNow = false;

  /** Tells the shim how things stand; it silences every microphone the meeting has, or gets. */
  function syncMic() {
    const muted = !state.visible && SV.settings.muteOnVanish;
    toPage('state', { gone: !state.visible, muted });
    if (muted === mutedNow) return;
    mutedNow = muted;
    clearTimeout(keyTimer);
    // By way of the page's queue, behind anything the shim has reported by then.
    if (muted) keyTimer = setTimeout(() => toPage('key'), KEY_WAITS);
    else takeKeyBack();
  }

  function pressKey() {
    if (!mutedNow || keyPress || !SV.settings.syncAppMuteButton || !appShows || !mic.wanted) return;
    sendAppMuteHotkey();
    const press = keyPress = { seen: false };
    setTimeout(() => { if (keyPress === press && !press.seen) takeKeyBack(); }, KEY_SHOWS);
  }

  function takeKeyBack() {
    if (!keyPress) return;
    keyPress = null;
    sendAppMuteHotkey();
  }

  function onMic(next) {
    if (!keyPress && mic.live && next.live && next.wanted !== mic.wanted) appShows = true;
    if (keyPress && next.wanted !== mic.wanted) {
      // First the microphone goes off, and that is the key. When it goes on
      // again that is you, using the app's button, and it stays as you set it.
      if (next.wanted) keyPress = null; else keyPress.seen = true;
    }
    // Muting by closing the microphone is no reason to listen on another one.
    mic = { ...next, device: next.device ?? mic.device };
    syncListening();
  }

  /**
   * Best effort only. The shim already guarantees the meeting hears silence;
   * this exists so the app's own mic button doesn't keep showing "live" while
   * you're muted. Apps that check isTrusted will ignore it.
   */
  function sendAppMuteHotkey() {
    const h = location.hostname;
    const mac = navigator.platform.includes('Mac');
    let init = null;
    if (h.includes('meet.google.com')) {
      init = { key: 'd', code: 'KeyD', ctrlKey: !mac, metaKey: mac };
    } else if (h.includes('teams')) {
      init = { key: 'M', code: 'KeyM', ctrlKey: !mac, metaKey: mac, shiftKey: true };
    } else if (h.includes('zoom.us')) {
      init = { key: 'a', code: 'KeyA', altKey: true };
    }
    if (!init) return;
    for (const type of ['keydown', 'keyup']) {
      document.dispatchEvent(new KeyboardEvent(type, { ...init, bubbles: true, cancelable: true }));
    }
  }

  const sending = () => [...feeds.values()].filter((feed) => feed.frameAt > 0);

  /**
   * Why the room can't be shown right now, or null. Vanishing without a
   * believable room behind you is the speckled mess this used to produce.
   */
  function whyNoRoom() {
    if (sending().every((feed) => feed.knowsRoom)) return null;
    if (sending().some((feed) => feed.failed || (!feed.ready && feed.prepareAt > 0))) {
      return 'the picture of your camera cannot be processed — if that does not pass, reload the tab';
    }
    const capture = 'hit Capture empty room and step out of frame';
    if (state.mlReady && models.masks) return `still learning the room — lean to both sides, or roll your chair aside, to show what is behind you, or ${capture}`;
    if (models.wanted && !state.mlError) return `the models are still loading — wait a moment, or ${capture}`;
    return `no room captured — ${capture}`;
  }

  /** Says no, and keeps saying why in the popup for a while, as long as it is `stillSo`. */
  function refuse(reason, stillSo = () => true) {
    state.notice = { reason, stillSo, until: performance.now() + 15000 };
    console.warn(TAG, 'refusing:', reason);
    return { ok: false, reason };
  }

  /** What the popup should say besides visible or vanished, or null. */
  function currentNotice() {
    const { notice } = state;
    if (notice && (performance.now() > notice.until || !notice.stillSo())) state.notice = null;
    if (state.notice) return state.notice.reason;
    if (stillGone) {
      return `gone since before this page was loaded — snap or hit Snap now to come back${lastRoom ? '' : ' (until then the others get black)'}`;
    }
    if (!state.visible && [...feeds.values()].some((feed) => !feed.sure)) {
      return 'the room this camera sees is not known, so the others get the last one that was, or black, until you come back';
    }
    if (listening?.error && SV.settings.requireAudioConfirm) {
      return 'no microphone to hear the snap with, so the movement alone is enough';
    }
    return null;
  }

  function toggleVanish(source = 'snap') {
    if (!inUse()) return { ok: false, reason: 'Snap Vanish is switched off' };
    const now = performance.now();
    for (const { dust } of feeds.values()) if (dust?.active && dust.expired(now)) dust.finish();
    if ([...feeds.values()].some((feed) => feed.dust?.active)) return { ok: false, reason: 'already animating' };

    if (state.visible) {
      if (plainCamera) return refuse('the meeting has your camera without Snap Vanish in between — turn your camera off and on again');
      const reason = whyNoRoom();
      if (reason) return refuse(reason, () => whyNoRoom() !== null);
    }
    turnedAt = now;
    setVisible(!state.visible);
    tell({ type: 'sv:state', visible: state.visible });
    if (!state.visible) keepRoom();
    console.debug(TAG, state.visible ? 'reappearing' : 'vanishing', `(${source})`);
    return { ok: true, visible: state.visible };
  }

  function setVisible(visible) {
    state.visible = visible;
    state.notice = null;
    if (visible) stillGone = false;
    syncMic();
    for (const feed of feeds.values()) {
      try { feed.turn(); } catch (e) { feed.rescue(null, e); }
    }
  }

  /** Another frame of this meeting vanished or came back: yours is the same you. */
  function follow(visible) {
    if (visible === state.visible || retired || performance.now() - turnedAt < 1000) return;
    setVisible(visible);
  }

  // ------------------------------------------------- gone, and the page reloaded

  /** Leaves the room with the service worker, for this page's successor to show. */
  async function keepRoom() {
    try {
      const jpeg = await lastRoom.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
      const room = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(jpeg);
      });
      if (!state.visible) tell({ type: 'sv:room', room });
    } catch (_) { /* then the others get black after a reload, but never you */ }
  }

  /** The other end of it. Not by fetch() of a data: URL, which the page's CSP may refuse. */
  async function restoreRoom(room) {
    try {
      const jpeg = new Blob([Uint8Array.from(atob(room), (c) => c.charCodeAt(0))], { type: 'image/jpeg' });
      const picture = await createImageBitmap(jpeg);
      const canvas = new OffscreenCanvas(picture.width, picture.height);
      canvas.getContext('2d').drawImage(picture, 0, 0);
      lastRoom ??= canvas;
    } catch (_) { /* as above */ }
  }

  /**
   * An update makes the service worker forget, and "reload the tab" is just what
   * you are told to do after one. So a script left behind by an update puts a
   * note in the tab for the next one: that you are gone, and nothing else.
   */
  const NOTE = '__snapvanish_gone';
  window.addEventListener('pagehide', () => {
    if (state.visible || chrome.runtime?.id) return;
    try { sessionStorage.setItem(NOTE, '1'); } catch (_) { /* the site may not store anything */ }
  });

  function takeNote() {
    try {
      const gone = sessionStorage.getItem(NOTE) !== null;
      sessionStorage.removeItem(NOTE);
      return gone;
    } catch (_) {
      return false;
    }
  }

  /** Asks whether you are gone in this tab, and if so, sees to it that you are gone here too. */
  async function askWhetherGone() {
    const noted = window === window.top && takeNote();
    if (noted) tell({ type: 'sv:state', visible: false });
    const answer = await tell({ type: 'sv:hello' });
    if (!noted && answer?.visible !== false) return;
    follow(false);
    if (state.visible) return;
    stillGone = window === window.top;
    if (answer?.room) await restoreRoom(answer.room);
  }

  /**
   * "Capture empty room". You press it on the laptop you are sitting at, so
   * there is time to step away. The countdown runs here and not in the popup,
   * which closes as soon as you click anywhere else.
   */
  async function captureRoom() {
    if (!inUse()) return { ok: false, reason: 'Snap Vanish is switched off' };
    if (!sending().length) return { ok: false, reason: 'camera not running yet' };
    if (state.captureAt !== null) return { ok: false, reason: 'already counting down' };
    // The others are looking at the room. Whatever is captured goes straight out.
    const gone = 'come back first — while you are gone, the others would see whatever is captured';
    if (!state.visible) return refuse(gone);

    state.notice = null;
    state.captureAt = performance.now() + SV.CAPTURE_COUNTDOWN_MS;
    await new Promise((resolve) => setTimeout(resolve, SV.CAPTURE_COUNTDOWN_MS));
    state.captureAt = null;
    if (!state.visible) return refuse(gone);
    if (!inUse() || !sending().length) return refuse('the camera was turned off, so the room was not captured');
    const reasons = await Promise.all(sending().map((feed) => feed.takeRoom()));
    const reason = reasons.find(Boolean);
    return reason ? refuse(reason) : { ok: true };
  }

  // ------------------------------------------------------------------ in step

  /** Brings models, microphones and cameras in line with the settings and the call. */
  function sync() {
    if (!settingsLoaded) return;
    if (!inUse()) {
      if (!state.visible) {
        setVisible(true);
        tell({ type: 'sv:state', visible: true });
      }
      for (const feed of feeds.values()) feed.finish();
      if (models.wanted) stopModels();
      state.mlError = null;
    } else if (feeds.size && !models.wanted) {
      startModels();
    }
    syncMic();
    syncListening();
  }

  /**
   * The extension was updated, reloaded or removed while this page stayed open.
   * Neither the popup nor the shortcut reaches this script any more, so it only
   * passes the camera on from here. Not while you are gone, though: a snap can
   * still bring you back, and nothing else should.
   */
  function retire() {
    retired = true;
    console.debug(TAG, 'extension reloaded — passing the camera through until the tab is');
    sync();
  }

  // From the shim. Embedded frames can post here too; those don't count.
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.channel !== CHANNEL) return;
    if (d.dir !== 'page->ext') { if (d.type === 'key') pressKey(); return; }   // our own, see syncMic()
    const { id, device, live } = d.payload || {};
    switch (d.type) {
      case 'source-ready':
        hadCamera = true;
        if (!document.getElementById(`__snapvanish_src-${id}`)) break;   // closed again already
        feeds.set(id, new Feed(id, device));
        sync();
        break;
      case 'source-stopped': {
        const feed = feeds.get(id);
        feeds.delete(id);
        feed?.close();
        sync();
        break;
      }
      case 'mic': onMic(d.payload); break;
      case 'plain-camera': plainCamera = live; break;
    }
  });

  /** Whether the call is in this frame. Every frame of the site runs this script. */
  const inCall = () => feeds.size > 0 || (hadCamera && (mic.live || !state.visible));

  function status() {
    const feed = sending().at(-1);
    const plateReady = !!feed && whyNoRoom() === null;
    // Reaches 1 exactly when vanishing is allowed.
    const learned = feed ? Math.min(...sending().map((f) =>
      ((state.visible ? f.knowsRoom : f.sure) ? 1 : Math.min(0.99, f.learned)))) : 0;
    const left = state.captureAt === null ? null : Math.max(1, Math.ceil((state.captureAt - performance.now()) / 1000));
    return {
      ok: true,
      enabled: SV.settings.enabled,
      ready: (inCall() || stillGone) && (feeds.size === 0 || !!feed),
      visible: state.visible,
      muted: mutedNow,
      mlReady: state.mlReady,
      masks: models.masks,
      mlLoading: models.wanted && !state.mlReady && !state.mlError,
      plateReady,
      coverage: Math.floor(100 * learned),
      // Report the shim's own elements too. "Script present but never
      // started" and "script absent" look identical from the popup
      // otherwise, and they need completely different fixes.
      shimHooked: hadCamera,
      camera: feeds.size > 0,
      videoWidth: feed ? feed.width : 0,
      // Reference comparison, not location.href — reading top.location
      // across origins throws a SecurityError.
      frame: window === window.top ? 'top' : 'iframe',
      captureIn: left,
      mlError: state.mlError,
      notice: currentNotice(),
    };
  }

  function answerWithoutCall({ type, source }) {
    if (type === 'sv:status') return status();
    // Without a camera there is nothing to vanish from. But still gone from
    // before, you are muted here, and there has to be a way back.
    if (type === 'sv:toggle' && stillGone) return toggleVanish(source || 'popup');
    return { ok: false, reason: 'not ready yet — no camera in this page' };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === 'sv:follow') { follow(msg.visible); return false; }
    if (!['sv:toggle', 'sv:capture-plate', 'sv:status'].includes(msg?.type)) return false;
    if (!inCall()) {
      // The first answer wins, and it should be that of the frame with the call.
      setTimeout(() => reply({ ...answerWithoutCall(msg), idle: true }), 150);
    } else if (msg.type === 'sv:toggle') {
      reply({ ...toggleVanish(msg.source || 'popup'), visible: state.visible });
    } else if (msg.type === 'sv:capture-plate') {
      captureRoom().then(reply);
    } else {
      reply(status());
    }
    return true;   // keep the channel open for the async reply
  });

  SV.onSettingsChange(sync);
  SV.loadSettings().then(async () => {
    // A page that is reloaded while you are gone, or a frame that opens then,
    // must not show you, or let you be heard. The shim hands nothing out before
    // it is told how things stand, but like the shim we don't wait forever.
    await Promise.race([askWhetherGone(), new Promise((resolve) => setTimeout(resolve, ASKING))]);
    settingsLoaded = true;
    sync();
  });
})();
