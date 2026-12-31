// The manifest, held against the files it names and the README that explains it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { manifest, matches, read, scriptsFor, urlOf } from './support/world.mjs';

const SITES = ['https://meet.google.com/*', 'https://teams.microsoft.com/*', 'https://teams.live.com/*', 'https://*.zoom.us/*'];

describe('the manifest', () => {
  test('is one Chrome accepts: version 3, with a name, a description and a plain version number', () => {
    assert.equal(manifest.manifest_version, 3);
    assert.ok(manifest.name.length <= 75 && manifest.description.length <= 132);
    assert.match(manifest.version, /^\d{1,5}(\.\d{1,5}){0,3}$/);
  });

  test('names only files that exist', () => {
    const files = [
      manifest.background.service_worker, manifest.action.default_popup,
      ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon),
      ...manifest.content_scripts.flatMap((c) => c.js),
      ...manifest.web_accessible_resources.flatMap((r) => r.resources).filter((f) => !f.includes('*')),
    ];
    assert.deepEqual(files.filter((f) => !existsSync(urlOf(f))), []);
  });

  test('has icons of the size it says', () => {
    for (const [size, file] of Object.entries(manifest.icons)) {
      const png = readFileSync(urlOf(file));
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [+size, +size], file);
    }
  });

  test('asks for Meet, Teams and Zoom and no other site, and is the same everywhere it says so', () => {
    assert.deepEqual(manifest.host_permissions, SITES);
    for (const part of [...manifest.content_scripts, ...manifest.web_accessible_resources]) assert.deepEqual(part.matches, SITES);
  });

  test('asks for no permission it does not use', () => {
    const own = readdirSync(urlOf('src/'), { recursive: true }).filter((f) => f.endsWith('.js') && !f.startsWith('vendor'));
    const code = own.map((f) => read(`src/${f}`)).join('\n');
    assert.deepEqual(manifest.permissions.filter((p) => !new RegExp(`chrome\\??\\.${p}\\b`).test(code)), []);
  });

  test('puts only the camera shim into the page itself, before the page can ask for the camera', () => {
    assert.deepEqual(scriptsFor('MAIN'), ['src/page/shim.js']);
    for (const c of manifest.content_scripts) assert.deepEqual([c.run_at, c.all_frames], ['document_start', true]);
  });

  test('loads every library before the script that uses them', () => {
    const libraries = readdirSync(urlOf('src/lib/')).filter((f) => f.endsWith('.js')).map((f) => `src/lib/${f}`);
    const loaded = scriptsFor('ISOLATED');
    assert.equal(loaded.at(-1), 'src/content.js');
    assert.deepEqual(loaded.slice(0, -1).sort(), libraries.sort());
  });

  test('lets the content script reach the model worker and the models', () => {
    const { resources } = manifest.web_accessible_resources[0];
    assert.ok(resources.includes('src/ml-worker.js') && resources.includes('src/vendor/*'));
  });

  test('gives the keyboard shortcut the README promises', () => {
    const { suggested_key: keys } = manifest.commands['toggle-vanish'];
    assert.deepEqual([keys.default, keys.mac], ['Ctrl+Shift+Y', 'Command+Shift+Y']);
    assert.match(read('README.md'), /`Cmd\/Ctrl \+ Shift \+ Y`/);
  });
});

test('match patterns are read the way Chrome reads them', () => {
  assert.ok(matches('https://*.zoom.us/*', 'https://us05web.zoom.us/wc/1'));
  assert.ok(matches('https://*.zoom.us/*', 'https://zoom.us/'));
  assert.ok(!matches('https://*.zoom.us/*', 'https://evilzoom.us/'));
  assert.ok(!matches('https://meet.google.com/*', 'http://meet.google.com/'));
});
