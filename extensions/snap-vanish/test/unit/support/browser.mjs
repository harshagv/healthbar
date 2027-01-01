// A browser small enough to read: a page whose own scripts and content scripts
// share a DOM but not their globals, a camera with a scene in front of it, a
// microphone, the model worker, and Chrome's messaging and storage. The
// extension's files run in it unmodified, in the order the manifest lists them.
import { loadScripts, scriptsFor, settle } from './world.mjs';
import { FakeCanvas, FakeImageData } from './canvas.mjs';
import { FakeStream, FakeTrack } from './media.mjs';

export const EXTENSION_ORIGIN = 'chrome-extension://snap-vanish/';
const REPAINT_MS = 1000 / 60;

// -------------------------------------------------------- in front of the camera

/** A wall that gets lighter to one side, with a window and a shelf. */
const roomColour = (x, y) => {
  if (x > 0.08 && x < 0.3 && y > 0.1 && y < 0.4) return [190, 205, 215];
  if (y > 0.55 && y < 0.62) return [110, 80, 60];
  return [90 + 60 * x, 85 + 50 * x, 70 + 40 * y];
};

/** Nothing in the room is this blue, so the fake segmenter can go by colour. */
const SHIRT = [25, 45, 230];
export const isPerson = (r, g, b) => b > 200 && r < 60;

/** Head and shoulders centred on `person.x`, cut off by the bottom edge. */
const covers = (person, x, y) => {
  if (!person) return false;
  const dx = (x - person.x) / 0.4;
  return y > 0.55 ? Math.abs(dx) < 0.5 : Math.hypot(dx * 1.6, (y - 0.38) / 0.45) < 0.42;
};

export class Camera {
  /** Where you are sitting, or null when you have stepped out. */
  person = { x: 0.5 };
  /** Set when it goes on being there but sends no more pictures. */
  frozen = false;

  constructor({ width = 64, height = 48, frameRate = 30 } = {}) { Object.assign(this, { width, height, frameRate }); }

  /** The scene as pixels; pass null for the same room without you in it. */
  picture(person = this.person) {
    const { width, height } = this;
    const key = `${width}x${height} ${person?.x}`;
    if (this.latest?.key !== key) {
      const pixels = new Uint8ClampedArray(width * height * 4);
      for (let y = 0, p = 0; y < height; y++) {
        for (let x = 0; x < width; x++, p += 4) {
          const u = (x + 0.5) / width, v = (y + 0.5) / height;
          pixels.set(covers(person, u, v) ? SHIRT : roomColour(u, v), p);
          pixels[p + 3] = 255;
        }
      }
      this.latest = { key, pixels };
    }
    return this.latest.pixels;
  }
}

// ------------------------------------------------------------- one frame of a tab

export class Page {
  /**
   * @param {object} o.models     { present, loadMs, latencyMs, firstMs } of the model worker, and later on
   *                              `hangs`, or `crashed` for a graphics process that went away
   * @param {Function} o.askForMic what the microphone permission question comes to
   * @param {boolean} o.readsTracks whether this browser has MediaStreamTrackProcessor
   * @param {object} o.notes       what an earlier page in this tab left in its sessionStorage
   * @param {boolean} o.helperFrame an iframe from the meeting's own site, without the call
   */
  constructor({ extension, clock, camera, url, platform = 'MacIntel', models = {}, askForMic = async () => {}, readsTracks = true, helperFrame = false, notes = {} }) {
    Object.assign(this, { extension, clock, camera, platform, askForMic, readsTracks, location: new URL(url) });
    this.models = { present: true, loadMs: 100, latencyMs: 15, ...models };
    this.elements = [];
    this.observers = new Set();
    this.listeners = [];
    this.keys = [];             // key events the extension sent to the meeting
    this.fetched = [];          // every address it asked for
    this.opened = [];           // every stream the browser gave out, with its tracks, and to whom
    this.uncaught = [];         // what a browser would only have logged to the console
    this.onFrame = [];
    this.onRepaint = [];
    this.onHide = [];
    this.notes = notes;         // sessionStorage, which the next page in the tab finds as it was left
    this.nextFrame = this.nextRepaint = clock.now;
    this.clickedAt = -Infinity;
    // Each world of each page has classes of its own to patch, as in Chrome.
    this.media = Object.fromEntries(['page', 'extension'].map((world) => [world, {
      MediaStreamTrack: class MediaStreamTrack extends FakeTrack {
        get enabled() { return this.on; }
        set enabled(value) { this.on = !!value; }
      },
      MediaStream: class MediaStream extends FakeStream {},
    }]));
    /** What the hands are doing: ms → landmark sets. */
    this.hands = () => [];

    const document = this.#document();
    const inFrame = helperFrame && { top: {} };
    this.main = loadScripts(scriptsFor('MAIN'), { clock, globals: { ...this.#globals(document, 'page'), ...inFrame } });
    this.isolated = loadScripts(scriptsFor('ISOLATED'), {
      clock, globals: { ...this.#globals(document, 'extension'), ...inFrame, chrome: extension.contentApi(this) },
    });
  }

  #document() {
    return {
      documentElement: {
        appendChild: (el) => { this.elements.push(el); queueMicrotask(() => { for (const o of [...this.observers]) o.changed([]); }); },
      },
      createElement: (tag) => {
        const el = tag === 'video' ? new FakeVideo(this) : new PageCanvas(this.media.page);
        return Object.assign(el, { remove: () => { this.elements = this.elements.filter((e) => e !== el); } });
      },
      getElementById: (id) => this.elements.find((e) => e.id === id) ?? null,
      dispatchEvent: (e) => { this.keys.push(e); return true; },
    };
  }

  #globals(document, world) {
    const page = this;
    // One class per world: a patch the page's scripts see is not seen by the
    // content script, and the other way round.
    class MediaDevices { getUserMedia(constraints) { return page.openDevices(constraints, world); } }
    // The form from before promises, which Chrome still has.
    class Navigator {
      webkitGetUserMedia(constraints, done, failed) { page.openDevices(constraints, world).then(done, failed); }
    }
    return {
      document, MediaDevices, Navigator, MessageChannel: FakeMessageChannel, Event, DOMException, ...this.media[world],
      // Pictures straight off a track, which goes on in a hidden tab. Without
      // it there is only the video element's callback.
      ...(this.readsTracks && { MediaStreamTrackProcessor: class { constructor({ track }) { this.readable = new Pictures(page, track); } } }),
      location: this.location,
      navigator: Object.assign(new Navigator(), { mediaDevices: new MediaDevices(), platform: this.platform }),
      OffscreenCanvas: FakeCanvas,
      ImageData: FakeImageData,
      MutationObserver: class {
        constructor(changed) { this.changed = changed; }
        observe() { page.observers.add(this); }
        disconnect() { page.observers.delete(this); }
      },
      KeyboardEvent: class { constructor(type, init) { Object.assign(this, { type, ...init }); } },
      AudioContext: class { constructor() { return new FakeAudioContext(page); } },
      Worker: class { constructor() { return new FakeModels(page); } },
      Blob: class {},
      URL: { createObjectURL: () => 'blob:models', revokeObjectURL() {} },
      addEventListener: (type, fn) => {
        if (type === 'message') page.listeners.push({ world, fn });
        if (type === 'pagehide') page.onHide.push(fn);
      },
      sessionStorage: {
        getItem: (k) => page.notes[k] ?? null,
        setItem: (k, v) => { page.notes[k] = v; },
        removeItem: (k) => { delete page.notes[k]; },
      },
      postMessage: (data) => page.post(data),
      requestAnimationFrame: (fn) => page.onRepaint.push(fn),
      createImageBitmap: async (from) => ({ width: from.videoWidth ?? from.width, height: from.videoHeight ?? from.height, pixels: from.pixels.slice(), close() {} }),
      fetch: (address) => page.#fetch(address),
    };
  }

  /** window.postMessage in this page. `from` is whoever called it, if not the page itself: an embedded frame, say. */
  post(data, from) {
    queueMicrotask(() => {
      for (const { world, fn } of this.listeners) {
        fn({ data: structuredClone(data), source: from ?? (world === 'page' ? this.main : this.isolated).self });
      }
    });
  }

  /** The browser's own getUserMedia, underneath whatever the page sees. */
  async openDevices(constraints, by) {
    if (by === 'extension') await this.askForMic();
    const { MediaStream, MediaStreamTrack } = this.media[by];
    const tracks = [];
    if (constraints?.audio) tracks.push(new MediaStreamTrack('audio', { label: 'Built-in microphone' }));
    if (constraints?.video) {
      const { width, height, frameRate } = this.camera;
      tracks.push(new MediaStreamTrack('video', { label: 'Built-in camera', settings: { width, height, frameRate }, source: this.camera }));
    }
    const stream = new MediaStream(tracks);
    this.opened.push({ by, stream, tracks: stream.getTracks() });
    return stream;
  }

  async #fetch(address) {
    this.fetched.push(address);
    const missing = !this.models.present && address.includes('/vendor/');
    return {
      ok: !missing, status: missing ? 404 : 200, headers: new Map([['content-length', '1']]), body: { async cancel() {} },
      text: async () => '', blob: async () => ({}), arrayBuffer: async () => new ArrayBuffer(1),
    };
  }

  /** Chrome leaves the page: for another one, or to load it again. */
  hide() { for (const fn of this.onHide) fn(); }

  /** What the meeting's own code calls to get the camera. */
  getUserMedia(constraints = { video: true, audio: true }) {
    return this.main.self.navigator.mediaDevices.getUserMedia(constraints);
  }

  /** Lets time pass, with the camera delivering pictures and the page repainting. */
  async run(ms) {
    const end = this.clock.now + ms;
    for (;;) {
      const at = Math.min(this.nextFrame, this.nextRepaint);
      if (at > end) break;
      await this.clock.advance(Math.max(0, at - this.clock.now));
      if (at === this.nextRepaint) {
        this.nextRepaint += REPAINT_MS;
        this.#call(this.onRepaint, at);
      }
      if (at === this.nextFrame) {
        this.nextFrame += 1000 / this.camera.frameRate;
        this.#call(this.onFrame, at);
      }
      await settle();
    }
    await this.clock.advance(end - this.clock.now);
  }

  /** Runs what was asked for this moment; one that fails does not stop the others. */
  #call(callbacks, at) {
    for (const fn of callbacks.splice(0)) {
      new Promise((resolve) => resolve(fn(at))).catch((e) => this.uncaught.push(e));
    }
  }
}

/** Delivers in a task of its own, as the real one does. Node's would keep the process alive. */
class FakeMessageChannel {
  port1 = { onmessage: null };
  port2 = { postMessage: (data) => setImmediate(() => this.port1.onmessage({ data })) };
}

class PageCanvas extends FakeCanvas {
  constructor(media) { super(); this.media = media; }
  setAttribute() {}
  captureStream(frameRate) {
    const { MediaStream, MediaStreamTrack } = this.media;
    return new MediaStream([new MediaStreamTrack('video', { label: '', settings: { frameRate }, source: this })]);
  }
}

/** What a MediaStreamTrackProcessor gives out: every new picture, until the track ends. */
class Pictures {
  constructor(page, track) { Object.assign(this, { page, track }); }
  getReader() { return this; }
  read() {
    const { page, track } = this;
    return new Promise((resolve) => {
      const wait = () => page.onFrame.push(() => {
        if (track.readyState === 'ended') return resolve({ done: true });
        if (track.source.frozen) return wait();
        const { width, height } = track.source;
        resolve({ done: false, value: { displayWidth: width, displayHeight: height, width, height, pixels: track.source.picture(), close() {} } });
      });
      wait();
    });
  }
  async cancel() {}
}

class FakeVideo {
  constructor(page) { this.page = page; }
  setAttribute() {}
  async play() {}
  get camera() {
    const track = this.srcObject?.getVideoTracks()[0];
    return track?.readyState === 'live' ? track.source : null;
  }
  /** A camera that stopped leaves its last picture up. */
  get shown() {
    if (this.camera) this.last = { width: this.camera.width, height: this.camera.height, pixels: this.camera.picture() };
    return this.last;
  }
  get videoWidth() { return this.shown?.width ?? 0; }
  get videoHeight() { return this.shown?.height ?? 0; }
  get pixels() { return this.shown.pixels; }
  get readyState() { return this.shown ? 4 : 0; }
  requestVideoFrameCallback(fn) {
    const request = { cancelled: false };
    const wait = () => this.page.onFrame.push((now) => {
      if (request.cancelled) return;
      if (this.camera && !this.camera.frozen) fn(now); else wait();
    });
    wait();
    return request;
  }
  cancelVideoFrameCallback(request) { request.cancelled = true; }
}

/** Hears a quiet room, and a sharp crack across the spectrum when `page.click()` is called. */
class FakeAudioContext {
  state = 'running';
  sampleRate = 48_000;
  constructor(page) { this.page = page; }
  createMediaStreamSource(stream) { this.stream = stream; return { connect() {} }; }
  createAnalyser() {
    const { page } = this;
    return {
      fftSize: 2048,
      get frequencyBinCount() { return this.fftSize / 2; },
      getFloatFrequencyData: (out) => {
        const age = page.clock.now - page.clickedAt;
        out.fill(this.stream.getAudioTracks().some((t) => t.carries) && age >= 0 && age < 20 ? -50 : -95);
      },
    };
  }
  async close() { this.state = 'closed'; }
}

/** Stands in for MediaPipe: tells the person by colour, and asks the page about the hands. */
class FakeModels {
  #listeners = new Set();
  constructor(page) { this.page = page; }
  addEventListener(type, fn) { if (type === 'message') this.#listeners.add(fn); }
  terminate() { this.#listeners.clear(); }
  removeEventListener(_type, fn) { this.#listeners.delete(fn); }
  #answer(data, ms) { this.page.clock.setTimeout(() => { for (const fn of [...this.#listeners]) fn({ data }); }, ms); }

  postMessage(msg) {
    const { loadMs, latencyMs, firstMs = latencyMs, hangs, crashed } = this.page.models;
    const answersIn = this.asked ? latencyMs : firstMs;
    if (msg.type === 'init') return this.#answer({ type: 'ready', masks: true, note: null }, loadMs);
    this.asked = true;
    if (hangs) return;
    if (crashed) return this.#answer({ type: 'error', fatal: true, message: 'the graphics process has restarted' }, latencyMs);
    const { width: maskW, height: maskH } = msg.bitmap;
    this.#answer({
      type: 'result', ts: msg.ts, mask: softMask(msg.bitmap), maskW, maskH,
      landmarks: msg.wantHands ? this.page.hands(msg.ts) : null,
    }, answersIn);
  }
}

const masks = new WeakMap();   // the same picture always gets the same mask

/** Person confidence per pixel. The real model's edge is a ramp, not a step. */
function softMask({ width, height, pixels }) {
  if (masks.has(pixels)) return masks.get(pixels).slice();
  const reach = Math.max(1, Math.round(width * 0.012));
  const mask = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let hits = 0, all = 0;
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          if (x + dx < 0 || y + dy < 0 || x + dx >= width || y + dy >= height) continue;
          const p = ((y + dy) * width + x + dx) * 4;
          all++;
          if (isPerson(pixels[p], pixels[p + 1], pixels[p + 2])) hits++;
        }
      }
      mask[y * width + x] = hits / all;
    }
  }
  masks.set(pixels, mask);
  return mask.slice();
}

// ------------------------------------------------------- Chrome around the page

/**
 * chrome.storage as the extension uses it: on this computer (`values`), on all
 * of yours (`synced`), and in memory until the browser quits (`session`).
 */
export class FakeStorage {
  #listeners = [];
  synced = {};
  session = {};

  constructor(values = {}) {
    this.values = values;
    this.api = {
      local: this.#area('local', values),
      sync: this.#area('sync', this.synced),
      session: this.#area('session', this.session),
      onChanged: { addListener: (fn) => this.#listeners.push(fn) },
    };
  }

  #area(name, values) {
    const change = (set, removed) => {
      const changes = {};
      for (const [k, newValue] of Object.entries(set)) changes[k] = { oldValue: values[k], newValue };
      // Chrome leaves `newValue` out altogether when a key is removed.
      for (const k of removed) { changes[k] = { oldValue: values[k] }; delete values[k]; }
      Object.assign(values, set);
      for (const fn of this.#listeners) fn(changes, name);
    };
    return {
      /** Everything, the keys in a list, or those of an object that has the defaults. */
      get: async (wanted) => {
        if (!Array.isArray(wanted)) return { ...wanted, ...values };
        return Object.fromEntries(wanted.filter((k) => k in values).map((k) => [k, values[k]]));
      },
      set: async (set) => change(structuredClone(set), []),
      remove: async (keys) => change({}, [keys].flat()),
    };
  }
}

/** The extension's own messaging, between a tab's frames and everything else. */
export class Extension {
  #frames = new Map();           // page → its content script's listeners
  announced = [];                // what content scripts told the rest of the extension
  /** What a page or a frame that has just opened hears about its tab. */
  hello = async () => ({ visible: true });

  constructor(settings = {}) { this.storage = new FakeStorage({ ...settings }); }

  contentApi(page) {
    this.#frames.set(page, []);
    return {
      storage: this.storage.api,
      runtime: {
        id: 'snap-vanish',
        getURL: (path) => EXTENSION_ORIGIN + path,
        onMessage: { addListener: (fn) => this.#frames.get(page).push(fn) },
        sendMessage: async (msg) => (msg.type === 'sv:hello' ? this.hello() : void this.announced.push(structuredClone(msg))),
      },
    };
  }

  /**
   * chrome.tabs.sendMessage: every frame in the tab hears it and the first to
   * answer wins. Helper iframes come first because that is what Chrome does:
   * with one on the page, it was the iframe that answered every single time.
   */
  tell(msg, { frameId } = {}) {
    const frames = [...this.#frames.values()];
    const listeners = frameId === undefined ? frames.reverse().flat() : frames[frameId] ?? [];
    if (!listeners.length) return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
    return new Promise((resolve) => {
      const waiting = listeners.map((fn) => fn(structuredClone(msg), { id: 'snap-vanish' }, (r) => resolve(structuredClone(r))));
      if (!waiting.includes(true)) resolve(undefined);
    });
  }
}
