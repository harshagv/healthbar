// A video call with the extension in it, driven from the outside: what you do in
// front of the camera, what you press, and what the others see and hear.
import { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Clock } from './world.mjs';
import { Camera, Extension, Page, isPerson } from './browser.mjs';
import { landmarks, poseAt, snapping } from './hand.mjs';

/** Calls of the test that is running. */
const calls = [];

// The extension survives a picture it cannot process, by sending the plain
// camera instead. That must not hide from a test that it does so all the time.
afterEach(() => {
  for (const call of calls.splice(0)) {
    const trouble = call.page.isolated.log.filter(({ text }) => /\] (a picture|a camera) could not/.test(text));
    if (!call.expectsTrouble) assert.deepEqual(trouble.map(({ text }) => text), []);
  }
});

export class Call {
  /** Set by the tests that are about pictures that cannot be processed. */
  expectsTrouble = false;

  /** Opens a meeting tab. The meeting has not asked for the camera yet. */
  constructor({ url = 'https://meet.google.com/abc-defg-hij', settings, camera, ...page } = {}) {
    this.clock = new Clock();
    this.extension = new Extension(settings);
    this.camera = new Camera(camera);
    this.page = new Page({ ...page, url, clock: this.clock, camera: this.camera, extension: this.extension });
    calls.push(this);
  }

  /** A call that has been going long enough for the extension to be running. */
  static async join(options) {
    const call = new Call(options);
    await call.openCamera();
    await call.run(500);
    return call;
  }

  /** …in which you stepped out of the picture and captured the empty room. */
  static async joinAndCapture(options) {
    const call = await Call.join(options);
    call.camera.person = null;
    await call.run(200);
    await call.captureRoom();
    call.camera.person = { x: 0.5 };
    await call.run(200);
    return call;
  }

  /** …and long enough for it to know the whole room, because you moved about. */
  static async joinAndSettleIn(options) {
    const call = await Call.join(options);
    for (const x of [0.5, 0.2, 0.8, 0.5]) {
      call.camera.person = { x };
      await call.run(1500);
    }
    return call;
  }

  /** The meeting asks for camera and microphone and uses what it gets. */
  async openCamera(constraints) {
    this.stream = await this.page.getUserMedia(constraints);
    return this.stream;
  }

  run(ms) { return this.page.run(ms); }

  /** Longer than any dissolve at the default duration, dust included. */
  async runUntilStill() { await this.run(5000); }

  /** Sends the extension a message and waits for the answer. */
  async ask(type) {
    const answer = this.extension.tell({ type });
    await this.run(300);
    return answer;
  }

  /** "Capture empty room", and the wait until it is done. */
  async captureRoom() {
    const answer = this.extension.tell({ type: 'sv:capture-plate' });
    await this.run(5500);
    return answer;
  }

  status() { return this.ask('sv:status'); }
  toggle() { return this.ask('sv:toggle'); }

  /** The extension is updated behind this page, which goes on with the old script. */
  updateExtension() {
    const { runtime } = this.page.isolated.self.chrome;
    runtime.id = undefined;
    runtime.sendMessage = () => { throw new Error('Extension context invalidated.'); };
  }

  // ------------------------------------------------- what the others get

  /** The picture going out right now. */
  get picture() {
    const { source } = this.stream.getVideoTracks()[0];
    return source === this.camera ? this.camera.picture() : source.pixels;
  }

  /** The room as it would look with nobody in it. */
  get emptyRoom() { return this.camera.picture(null); }

  get showsYou() {
    const p = this.picture;
    for (let i = 0; i < p.length; i += 4) if (isPerson(p[i], p[i + 1], p[i + 2])) return true;
    return false;
  }

  /** Whether the others can hear you on any of `tracks`. */
  hears(tracks = this.stream.getAudioTracks()) { return tracks.some((t) => t.carries); }

  // ------------------------------------------------- what you do

  /**
   * Snaps your fingers in front of the camera. `click` is when the sound
   * reaches the microphone, in ms after the flick; null for a silent one.
   */
  async snap({ click = 0, view = {} } = {}) {
    const from = this.clock.now, flickAt = 450;
    const aspect = this.camera.width / this.camera.height;
    this.page.hands = (ts) => [landmarks(poseAt(snapping({ flickAt }), ts - from), { yaw: -45, aspect, ...view })];
    if (click !== null) this.clock.setTimeout(() => { this.page.clickedAt = this.clock.now; }, flickAt + click);
    await this.run(1100);
    this.page.hands = () => [];
  }
}

/** The largest difference between two pictures, in levels out of 255. */
export function difference(a, b) {
  if (a.length !== b.length) return Infinity;
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  return worst;
}
