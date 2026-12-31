// The zip people load into Chrome: that it is complete, that broken ones are
// refused, and that a second extension would get through the same workflow.

import assert from 'node:assert/strict';
import { cpSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, test } from 'node:test';
import { Checkout, EXTENSIONS, ROOT, eventEnv, step, workflow } from './helpers.mjs';

const { discover, package: job } = workflow('extensions.yml').jobs;

/** Stands in for the network: whatever is asked for arrives, as a small file
 *  naming the address it came from. */
const CURL = `
while [ $# -gt 0 ]; do
  case "$1" in
    -o) shift; dest="$1" ;;
    https://*) url="$1" ;;
  esac
  shift
done
echo "contents of $url" > "$dest"`;

/** A checkout with one extension from this repo in it, as git has it: without the
 *  vendored files, or anything Finder has left there. */
function withExtension(t, name) {
  const checkout = new Checkout(t);
  const source = join(ROOT, 'extensions', name);
  cpSync(source, checkout.path('extensions', name), {
    recursive: true,
    filter: (path) => !path.endsWith('.DS_Store')
      && (dirname(relative(source, path)) !== 'src/vendor' || path.endsWith('.gitkeep')),
  });
  checkout.stub('curl', CURL);
  return checkout;
}

const context = (extension) => ({ matrix: { extension } });
const runStep = (checkout, name, extension) => checkout.runStep(step(job, name), context(extension));

/** Runs the whole workflow, up to the upload. Returns the zip's name, version and
 *  contents, or the log of the step that refused. */
function attempt(checkout, extension, event) {
  let output;
  for (const [from, name] of [
    [discover, 'Work out which extensions to build'],
    [job, 'Validate manifest and scripts'],
    [job, 'Fetch vendored runtime'],
    [job, 'Build zip'],
  ]) {
    const result = checkout.runStep(step(from, name), context(extension), eventEnv(event));
    if (result.status !== 0) return { refused: `${name}: ${result.log}` };
    output = result.output;
  }
  const listing = checkout.run('unzip', ['-Z1', `${output.name}.zip`]).log.trim().split('\n');
  return { ...output, files: listing.filter((path) => !path.endsWith('/')) };
}

/** The same, for an extension that should get through. */
function build(checkout, extension) {
  const built = attempt(checkout, extension);
  assert.ok(!built.refused, built.refused);
  return built;
}

/** Every file a manifest names. Patterns are left out: what they match is fetched. */
function filesNamedBy(manifest) {
  const icons = (value) => (typeof value === 'string' ? [value] : Object.values(value ?? {}));
  return [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    manifest.options_page,
    manifest.options_ui?.page,
    ...icons(manifest.icons),
    ...icons(manifest.action?.default_icon),
    ...(manifest.content_scripts ?? []).flatMap(({ js = [], css = [] }) => [...js, ...css]),
    ...(manifest.web_accessible_resources ?? []).flatMap(({ resources }) => resources),
  ].filter((path) => path && !path.includes('*'));
}

for (const name of EXTENSIONS) {
  describe(name, () => {
    const root = join(ROOT, 'extensions', name);
    const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));

    test('every file the manifest names exists', () => {
      const missing = filesNamedBy(manifest).filter((path) => !existsSync(join(root, path)));
      assert.deepEqual(missing, []);
    });

    test('every script, style sheet and image its pages name exists', () => {
      for (const page of [manifest.action?.default_popup, manifest.options_page].filter(Boolean)) {
        const html = readFileSync(join(root, page), 'utf8');
        const references = [...html.matchAll(/\b(?:src|href)="([^"#:]+)"/g)].map(([, path]) => path);
        const missing = references.filter((path) => !existsSync(join(root, dirname(page), path)));
        assert.deepEqual(missing, [], page);
      }
    });

    test('the zip unpacks to one folder with the manifest at its root, which is what "Load unpacked" wants', (t) => {
      const { name: zip, version, files } = build(withExtension(t, name), name);
      assert.equal(version, manifest.version);
      assert.equal(zip, `${name}-${manifest.version}`);
      assert.ok(files.every((path) => path.startsWith(`${zip}/`)));
      assert.ok(files.includes(`${zip}/manifest.json`));
    });

    test('the zip holds everything Chrome loads, vendored files included, and none of the tooling', (t) => {
      const checkout = withExtension(t, name);
      const { name: zip, files } = build(checkout, name);
      const inZip = new Set(files.map((path) => path.slice(zip.length + 1)));

      assert.deepEqual(filesNamedBy(manifest).filter((path) => !inZip.has(path)), []);
      const vendor = readdirSync(checkout.path('extensions', name, 'src/vendor')).filter((file) => file !== '.gitkeep');
      assert.ok(vendor.length > 0);
      assert.deepEqual(vendor.filter((file) => !inZip.has(`src/vendor/${file}`)), []);
      assert.deepEqual([...inZip].filter((path) => /^scripts\/|^test\/|\.gitignore$|\.gitkeep$/.test(path)), []);
    });

    // The release is named after the tag, the zip after the manifest. Where the two
    // differ nobody can tell which version they are getting.
    test('a tag for a version the manifest does not have is refused, or becomes the version', (t) => {
      const { refused, version } = attempt(withExtension(t, name), name, { ref: `refs/tags/${name}-v99.0.0` });
      if (!refused) assert.equal(version, '99.0.0');
    });

    test('a tag for the version in the manifest is packaged', (t) => {
      const { refused, version } = attempt(withExtension(t, name), name, { ref: `refs/tags/${name}-v${manifest.version}` });
      assert.ok(!refused, refused);
      assert.equal(version, manifest.version);
    });

    // Nothing is published, so there is no name for the zip to disagree with.
    test('a manual run can package the extension from any tag', (t) => {
      const { refused } = attempt(withExtension(t, name), name, { event: 'workflow_dispatch', ref: `refs/tags/${name}-v99.0.0` });
      assert.ok(!refused, refused);
    });
  });
}

describe('validation', () => {
  /** An extension with this manifest and these files. */
  const extension = (t, manifest, files = {}) => {
    const all = { 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Tidy Tabs', version: '0.1.0', ...manifest }), ...files };
    return new Checkout(t, Object.fromEntries(Object.entries(all).map(([path, text]) => [`extensions/tidy-tabs/${path}`, text])));
  };
  const complete = {
    background: { service_worker: 'src/sw.js' },
    action: { default_popup: 'src/popup.html' },
    content_scripts: [{ matches: ['https://example.com/*'], js: ['src/content.js'] }],
  };
  const files = { 'src/sw.js': '', 'src/popup.html': '', 'src/content.js': '', 'icons/icon.png': '' };

  test('passes a complete extension', (t) => {
    const { status, log } = runStep(extension(t, complete, files), 'Validate manifest and scripts', 'tidy-tabs');
    assert.equal(status, 0, log);
  });

  for (const missing of ['src/sw.js', 'src/popup.html', 'src/content.js']) {
    test(`refuses an extension whose ${missing} is missing, and says which file it is`, (t) => {
      const { [missing]: _, ...rest } = files;
      const { status, log } = runStep(extension(t, complete, rest), 'Validate manifest and scripts', 'tidy-tabs');
      assert.notEqual(status, 0);
      assert.match(log, new RegExp(`::error::.*${missing}`));
    });
  }

  test('refuses an extension with a script that does not parse', (t) => {
    const broken = { ...files, 'src/content.js': 'function (' };
    const { status, log } = runStep(extension(t, complete, broken), 'Validate manifest and scripts', 'tidy-tabs');
    assert.notEqual(status, 0);
    assert.match(log, /::error::.*content\.js/);
  });

  // "Adding an extension = a directory under extensions/ with a manifest.json."
  // Chrome needs neither a service worker, a popup nor icons, so CI may not either.
  test('a valid extension with only a content script is packaged like any other', (t) => {
    const checkout = extension(t,
      { content_scripts: [{ matches: ['https://example.com/*'], js: ['src/content.js'] }] },
      { 'src/content.js': 'console.log("hello");' });
    assert.ok(build(checkout, 'tidy-tabs').files.includes('tidy-tabs-0.1.0/src/content.js'));
  });
});

describe('fetch-vendor.sh', () => {
  const fetch = (checkout) => checkout.run('bash', ['extensions/snap-vanish/scripts/fetch-vendor.sh']);
  const vendored = (checkout) => {
    const dir = checkout.path('extensions/snap-vanish/src/vendor');
    return readdirSync(dir).filter((file) => file !== '.gitkeep').map((file) => join(dir, file));
  };

  test('fetches every vendored file the extension asks for', (t) => {
    const checkout = withExtension(t, 'snap-vanish');
    const { status, log } = fetch(checkout);
    assert.equal(status, 0, log);
    const source = readFileSync(join(ROOT, 'extensions/snap-vanish/src/content.js'), 'utf8');
    const wanted = new Set(source.match(/\b[\w-]+\.(?:mjs|wasm|tflite|task)\b|\bvision_\w+\.js\b/g));
    assert.ok(wanted.size > 0);
    const have = vendored(checkout).map((path) => path.split('/').pop());
    assert.deepEqual([...wanted].filter((file) => !have.includes(file)), []);
    // Megabytes that everybody would download for nothing. VERSION says what the rest is.
    assert.deepEqual(have.filter((file) => file !== 'VERSION' && !wanted.has(file)), []);
  });

  test('stops at a download that fails, and leaves no half-finished file to be taken for a good one', (t) => {
    const checkout = withExtension(t, 'snap-vanish');
    checkout.stub('curl', `${CURL}\n[[ "$url" == *.tflite ]] && exit 22; exit 0`);
    assert.notEqual(fetch(checkout).status, 0);
    assert.deepEqual(vendored(checkout).filter((path) => path.endsWith('.tflite')), []);
  });

  // The script's own words: "A CDN 404 page is a 200 with HTML in it; catch that
  // before it becomes a baffling WASM error at runtime."
  for (const [what, page] of [['an empty file', ''], ['a web page', '<!DOCTYPE html><title>404 Not Found</title>']]) {
    test(`refuses ${what} sent in place of the real one`, (t) => {
      const checkout = withExtension(t, 'snap-vanish');
      checkout.stub('curl', `${CURL}\nprintf '%s' '${page}' > "$dest"`);
      assert.notEqual(fetch(checkout).status, 0);
      assert.deepEqual(vendored(checkout).filter((path) => statSync(path).size === page.length), []);
    });
  }

  test('does not fetch again what is already there', (t) => {
    const checkout = withExtension(t, 'snap-vanish');
    assert.equal(fetch(checkout).status, 0);
    checkout.stub('curl', 'exit 1');
    assert.equal(fetch(checkout).status, 0);
  });

  test('replaces what is there once the script asks for another version', (t) => {
    const checkout = withExtension(t, 'snap-vanish');
    const script = 'extensions/snap-vanish/scripts/fetch-vendor.sh';
    assert.equal(fetch(checkout).status, 0);
    checkout.write(script, checkout.read(script).replace(/^VERSION=.*$/m, 'VERSION="99.0.0"'));
    assert.equal(fetch(checkout).status, 0);
    assert.match(checkout.read('extensions/snap-vanish/src/vendor/vision_bundle.mjs'), /@99\.0\.0\//);
  });

  test('does not take a half-finished change of version for a finished one', (t) => {
    const checkout = withExtension(t, 'snap-vanish');
    const script = 'extensions/snap-vanish/scripts/fetch-vendor.sh';
    assert.equal(fetch(checkout).status, 0);
    checkout.write(script, checkout.read(script).replace(/^VERSION=.*$/m, 'VERSION="99.0.0"'));
    checkout.stub('curl', `${CURL}\n[[ "$url" == *.wasm ]] && exit 22; exit 0`);
    assert.notEqual(fetch(checkout).status, 0);
    checkout.stub('curl', CURL);
    assert.equal(fetch(checkout).status, 0);
    assert.match(checkout.read('extensions/snap-vanish/src/vendor/vision_wasm_internal.wasm'), /@99\.0\.0\//);
  });

  test('gets the old files back when a change of version fails half way and is undone', (t) => {
    const checkout = withExtension(t, 'snap-vanish');
    const script = 'extensions/snap-vanish/scripts/fetch-vendor.sh';
    const before = checkout.read(script);
    assert.equal(fetch(checkout).status, 0);
    checkout.write(script, before.replace(/^VERSION=.*$/m, 'VERSION="99.0.0"'));
    checkout.stub('curl', `${CURL}\n[[ "$url" == *.wasm ]] && exit 22; exit 0`);
    assert.notEqual(fetch(checkout).status, 0);
    checkout.write(script, before);
    checkout.stub('curl', CURL);
    assert.equal(fetch(checkout).status, 0);
    assert.doesNotMatch(checkout.read('extensions/snap-vanish/src/vendor/vision_bundle.mjs'), /@99\.0\.0\//);
  });
});
