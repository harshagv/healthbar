// What the settings are when you have never touched them, when you have, and
// when Chrome cannot say.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './support/world.mjs';
import { FakeStorage } from './support/browser.mjs';

const load = (storage) => loadScripts(['src/lib/settings.js'], { globals: { chrome: { storage } } });

/** Objects from another global never count as deeply equal to ours. */
const plain = (value) => structuredClone(value);

describe('settings', () => {
  test('out of the box: on, confirmed by the sound, and muting the mic', () => {
    const { SV } = load(new FakeStorage().api);
    const { enabled, requireAudioConfirm, muteOnVanish } = SV.settings;
    assert.deepEqual({ enabled, requireAudioConfirm, muteOnVanish }, { enabled: true, requireAudioConfirm: true, muteOnVanish: true });
  });

  test('are what you saved, and the defaults for anything you never touched', async () => {
    const { SV } = load(new FakeStorage({ sensitivity: 0.8, muteOnVanish: false }).api);
    assert.deepEqual(plain(await SV.loadSettings()), { ...plain(SV.DEFAULTS), sensitivity: 0.8, muteOnVanish: false });
  });

  test('change at once when the popup changes one, and only that one', async () => {
    const storage = new FakeStorage({ sensitivity: 0.8 });
    const { SV } = load(storage.api);
    await SV.loadSettings();
    await storage.api.sync.set({ dustDirection: 'left' });
    assert.deepEqual(plain(SV.settings), { ...plain(SV.DEFAULTS), sensitivity: 0.8, dustDirection: 'left' });
  });

  test('ignore what the browser keeps elsewhere', () => {
    let changed;
    const { SV } = load({ onChanged: { addListener: (fn) => { changed = fn; } } });
    changed({ enabled: { newValue: false } }, 'local');
    assert.equal(SV.settings.enabled, true);
  });

  test('go back to the default when a saved one is removed', async () => {
    const storage = new FakeStorage({ sensitivity: 0.8 });
    const { SV } = load(storage.api);
    await SV.loadSettings();
    await storage.api.sync.remove('sensitivity');
    assert.equal(SV.settings.sensitivity, SV.DEFAULTS.sensitivity);
  });

  test('reach everyone who asked to be told, even after one of them fails', async () => {
    const storage = new FakeStorage();
    const { SV, log } = load(storage.api);
    const heard = [];
    SV.onSettingsChange(() => { throw new Error('broken listener'); });
    SV.onSettingsChange((settings) => heard.push(settings.sensitivity));
    await storage.api.sync.set({ sensitivity: 0.2 });
    assert.deepEqual(heard, [0.2]);
    assert.match(log[0].text, /broken listener/);
  });

  test('are the defaults when the browser cannot read them', async () => {
    const refusing = { sync: { get: () => Promise.reject(new Error('storage is unavailable')) } };
    for (const storage of [refusing, undefined]) {
      const { SV } = load(storage);
      assert.deepEqual(plain(await SV.loadSettings()), plain(SV.DEFAULTS));
    }
  });
});
