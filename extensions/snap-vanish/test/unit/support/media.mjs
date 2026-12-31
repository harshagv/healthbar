// Tracks and streams that behave like the browser's: a copy of a track is a
// track of its own, and only a live, enabled one carries anything.

let serial = 0;

/** What the browser does itself when it copies a track, without asking any script. */
const copyOf = (track) => Object.assign(new track.constructor(track.kind, track), { on: track.on, readyState: track.readyState });

export class FakeTrack {
  #listeners = [];

  /** `enabled` as the browser itself keeps it. Scripts see it through the accessor of their MediaStreamTrack. */
  on = true;

  constructor(kind, { label = kind, settings = {}, source = null } = {}) {
    Object.assign(this, { kind, label, settings, source, id: `${kind}-${++serial}`, readyState: 'live' });
  }

  /** Whether anything but silence or black comes out of it. */
  get carries() { return this.on && this.readyState === 'live'; }

  getSettings() { return { ...this.settings }; }

  clone() { return copyOf(this); }

  stop() { this.readyState = 'ended'; }

  /** The device itself went away: unplugged, out of range, taken by the system. */
  unplug() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }

  addEventListener(type, fn) { this.#listeners.push([type, fn]); }

  dispatchEvent(event) {
    this[`on${event.type}`]?.(event);
    for (const [type, fn] of this.#listeners) if (type === event.type) fn(event);
    return true;
  }
}

export class FakeStream {
  #tracks;

  constructor(from = []) { this.#tracks = [...(from.getTracks?.() ?? from)]; }

  getTracks() { return [...this.#tracks]; }
  getVideoTracks() { return this.#tracks.filter((t) => t.kind === 'video'); }
  getAudioTracks() { return this.#tracks.filter((t) => t.kind === 'audio'); }
  removeTrack(track) { this.#tracks = this.#tracks.filter((t) => t !== track); }
  clone() { return new this.constructor(this.#tracks.map(copyOf)); }
}
