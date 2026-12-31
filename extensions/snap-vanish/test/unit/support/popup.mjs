// The popup opened over a tab: the controls popup.html declares, driven by
// popup.js as it ships.
import { Clock, asSeen, loadScripts, read, settle } from './world.mjs';
import { Extension } from './browser.mjs';

const attributes = (text) =>
  Object.fromEntries([...text.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name, value ?? true]));

class Control {
  #value = '';
  #listeners = [];

  constructor(attrs, options) {
    Object.assign(this, { attrs, options, id: attrs.id, hidden: 'hidden' in attrs, disabled: false, checked: false, textContent: '', className: attrs.class ?? '' });
  }

  get value() { return this.#value; }
  set value(v) {
    const { type, min, max, step } = this.attrs;
    // Browsers keep a slider on its scale and a menu on its options.
    if (type === 'range') this.#value = String(+(Math.round((Math.min(max, Math.max(min, v)) - min) / step) * step + +min).toFixed(6));
    else if (this.options) this.#value = this.options.includes(v) ? v : '';
    else this.#value = String(v);
  }

  addEventListener(type, fn) { this.#listeners.push([type, fn]); }

  async #fire(type) {
    for (const [t, fn] of this.#listeners) if (t === type) fn({ type, target: this, preventDefault() {} });
    await settle();
  }

  async click() { if (!this.disabled) await this.#fire('click'); }
  /** Moving a slider without letting go of it yet. */
  async drag(to) { this.value = to; await this.#fire('input'); }
  /** What a person does to it: drag, tick or choose. */
  async set(to) {
    if (this.attrs.type === 'checkbox') this.checked = to; else this.value = to;
    await this.#fire('input');
    await this.#fire('change');
  }
}

/** Every element popup.html gives an id. */
export function popupControls() {
  const html = read('src/popup/popup.html');
  const found = [...html.matchAll(/<(\w+)\s([^>]*\bid="[^>]*)>/g)].map(([tag, name, text]) => {
    const rest = html.slice(html.indexOf(tag));
    const options = name === 'select' ? [...rest.slice(0, rest.indexOf('</select>')).matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]) : undefined;
    return new Control(attributes(text), options);
  });
  return Object.fromEntries(found.map((control) => [control.id, control]));
}

/**
 * Opens the popup over `tab`. `answer` replies to messages sent to that tab;
 * by default whatever content scripts `extension` has in it do.
 */
export async function openPopup({
  tab = { id: 1, url: 'https://meet.google.com/abc-defg-hij' },
  extension = new Extension(), clock = new Clock(), shortcut = '⇧⌘Y',
  answer = (msg, options) => extension.tell(msg, options),
} = {}) {
  const $ = popupControls();
  const opened = [], reloaded = [];
  loadScripts(['src/popup/popup.js'], {
    clock,
    globals: {
      document: { getElementById: (id) => $[id] ?? null },
      chrome: {
        storage: extension.storage.api,
        commands: { getAll: async () => [{ name: '_execute_action', shortcut: '' }, { name: 'toggle-vanish', shortcut }] },
        tabs: {
          query: async () => (tab ? [asSeen(tab)] : []),
          sendMessage: async (_id, msg, options) => answer(msg, options),
          reload: async (id) => { reloaded.push(id); },
          create: async ({ url }) => { opened.push(url); },
        },
      },
    },
  });
  await settle();
  return { ...$, extension, clock, opened, reloaded, get says() { return $.status.textContent; }, get mood() { return $.status.className.replace('status', '').trim(); } };
}
