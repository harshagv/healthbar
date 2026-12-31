// Loads the extension's classic scripts the way Chrome does: into a global of
// their own, with only the browser APIs a test hands them. Time and chance are
// inputs, so a test gives the same answer on every machine and every run.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const ROOT = new URL('../../../', import.meta.url);

export const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');
export const urlOf = (path) => new URL(path, ROOT);
export const manifest = JSON.parse(read('manifest.json'));

/** The scripts the manifest loads into `world`, in the order Chrome runs them. */
export const scriptsFor = (world) =>
  manifest.content_scripts.filter((c) => c.world === world).flatMap((c) => c.js);

/** Whether a Chrome match pattern such as https://*.zoom.us/* covers `url`. */
export function matches(pattern, url) {
  const [, scheme, host, path] = /^(https?):\/\/([^/]+)(\/.*)$/.exec(pattern);
  const { protocol, hostname, pathname } = new URL(url);
  const any = host.startsWith('*.') ? host.slice(2) : null;
  return protocol === `${scheme}:` &&
    (any ? hostname === any || hostname.endsWith(`.${any}`) : hostname === host) &&
    new RegExp(`^${path.replace(/[.?+^$()[\]{}|\\]/g, '\\$&').replaceAll('*', '.*')}$`).test(pathname);
}

/** Tabs as chrome.tabs reports them: the address only where the manifest gives access to it. */
export const asSeen = ({ url, ...tab }) =>
  (manifest.host_permissions.some((p) => matches(p, url)) ? { ...tab, url } : tab);

/** Lets every promise callback that is already due run. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Same sequence every run, so "random" noise never decides a test. */
export function seededRandom(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stands still until a test moves it. */
export class Clock {
  // A page is already some seconds old by the time a camera is running, and
  // the code under test uses 0 to mean "never".
  constructor(startMs = 60_000) {
    this.now = startMs;
    this.timers = new Map();
    this.lastId = 0;
  }

  setTimeout = (fn, ms = 0, ...args) => this.#add(fn, ms, args, false);
  setInterval = (fn, ms = 0, ...args) => this.#add(fn, ms, args, true);
  clear = (id) => { this.timers.delete(id); };

  #add(fn, ms, args, repeats) {
    const id = ++this.lastId;
    this.timers.set(id, { fn, args, due: this.now + ms, every: repeats ? Math.max(1, ms) : null });
    return id;
  }

  /** Moves time on, running what falls due in order. */
  async advance(ms) {
    const end = this.now + ms;
    for (;;) {
      const next = [...this.timers].filter(([, t]) => t.due <= end).sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0];
      if (!next) break;
      const [id, timer] = next;
      this.now = Math.max(this.now, timer.due);
      if (timer.every) timer.due += timer.every; else this.timers.delete(id);
      timer.fn(...timer.args);
      await settle();
    }
    this.now = end;
    await settle();
  }
}

/**
 * Runs `scripts` in a fresh global that has nothing but `globals` in it.
 * `log` collects what they print, so a test can read it and a run stays quiet.
 */
export function loadScripts(scripts, { globals = {}, clock = new Clock(), seed = 1 } = {}) {
  const log = [];
  const say = (level) => (...args) => log.push({ level, text: args.map(String).join(' ') });
  const context = vm.createContext({
    console: { debug: say('debug'), log: say('log'), info: say('info'), warn: say('warn'), error: say('error') },
    performance: { now: () => clock.now },
    setTimeout: clock.setTimeout, clearTimeout: clock.clear,
    setInterval: clock.setInterval, clearInterval: clock.clear,
    ...globals,
  });
  const self = vm.runInContext('globalThis', context);
  vm.runInContext('Math', context).random = seededRandom(seed);
  self.window = self;
  self.self = self;
  self.top ??= self;
  for (const path of scripts) vm.runInContext(read(path), context, { filename: path });
  return { self, SV: self.SV, clock, log };
}
