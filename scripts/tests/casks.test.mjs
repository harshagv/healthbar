// The Homebrew casks: that each one downloads something CI really publishes, and
// that the script which updates them does so.

import assert from 'node:assert/strict';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { APPS, Checkout, ROOT, eventEnv, fixture, infoPlist, plistValue, step, workflow } from './helpers.mjs';

const released = (app) => plistValue(join(ROOT, 'apps', app, 'Resources/Info.plist'), 'CFBundleShortVersionString');

/** The stanzas of a cask that matter here. */
function parseCask(source) {
  const stanza = (pattern) => source.match(pattern)?.[1];
  return {
    token: stanza(/^cask "([^"]+)" do/m),
    version: stanza(/^ {2}version "([^"]*)"/m),
    sha256: stanza(/^ {2}sha256 "([^"]*)"/m),
    url: stanza(/^ {2}url "([^"]*)"/m),
    app: stanza(/^ {2}app "([^"]*)"/m),
    macos: stanza(/^ {2}depends_on macos: :(\w+)/m),
    arch: stanza(/^ {2}depends_on arch: :(\w+)/m),
  };
}

const sha256 = (contents) => createHash('sha256').update(contents).digest('hex');

for (const app of APPS) {
  describe(`the cask for ${app}`, () => {
    const file = `Casks/${app.toLowerCase()}.rb`;
    const source = existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), 'utf8') : '';
    const cask = parseCask(source);

    test('exists under the app\'s own name, and is valid Ruby', (t) => {
      assert.equal(cask.token, app.toLowerCase());
      assert.equal(cask.app, `${app}.app`);
      const { status, log } = new Checkout(t).run('ruby', ['-c', join(ROOT, file)]);
      assert.equal(status, 0, log);
    });

    // Homebrew refuses a download that does not match, so a placeholder means the
    // app cannot be installed at all.
    test('has the checksum of a real file', () => {
      assert.match(cask.sha256, /^[0-9a-f]{64}$/);
      assert.ok(new Set(cask.sha256).size > 4, `${cask.sha256} is a placeholder; run scripts/update-cask.sh ${app}`);
      assert.notEqual(cask.sha256, sha256(''), 'that is the checksum of an empty download');
    });

    // The tag is the app's own, or the v<version> of a release of every app.
    test('downloads the file CI publishes, from a tag CI makes', (t) => {
      const checkout = new Checkout(t, fixture({ apps: { [app]: cask.version } }));
      checkout.commit('feat: something');
      const { output } = checkout.runStep(
        step(workflow('release.yml').jobs.build, 'Resolve version'),
        { matrix: { app }, needs: { plan: { outputs: { mode: 'auto', bump: 'patch' } } }, github: { run_number: 1 } },
        eventEnv());
      assert.equal(output.version, cask.version);
      const url = cask.url.replaceAll('#{version}', cask.version);
      assert.ok([output.tag, `v${cask.version}`].some((tag) =>
        url === `https://github.com/harshagv/healthbar/releases/download/${tag}/${app}.zip`), url);
    });

    // CI writes the version it released into Info.plist. A cask left behind goes on
    // installing the old one.
    test('installs the version that was last released', () => {
      assert.equal(cask.version, released(app), `run scripts/update-cask.sh ${app}`);
    });

    test('asks for the same macOS as the app', () => {
      const names = { 14: 'sonoma', 15: 'sequoia', 26: 'tahoe' };
      const minimum = plistValue(join(ROOT, 'apps', app, 'Resources/Info.plist'), 'LSMinimumSystemVersion');
      assert.equal(cask.macos, names[parseInt(minimum, 10)]);
    });

    // CI builds on Apple Silicon, for Apple Silicon, and says so in the release notes.
    // Unless the cask says it too, Homebrew gives an Intel Mac an app it cannot open.
    test('is offered to Apple Silicon Macs only, which is all CI builds for', () => {
      assert.equal(cask.arch, 'arm64');
    });

    // It has no window and no Dock icon, so nobody notices that the old version is
    // still the one running after an upgrade.
    test('quits the app on the way out', () => {
      const id = plistValue(join(ROOT, 'apps', app, 'Resources/Info.plist'), 'CFBundleIdentifier');
      assert.match(source, new RegExp(`^ {2}uninstall quit: "${id}"$`, 'm'));
    });
  });
}

describe('update-cask.sh', () => {
  const ZIP = 'the bytes of a published zip';

  /** The script with this repo's casks, and these releases on GitHub: a map from tag
   *  and zip to contents, each with its dmg. The versions in Info.plist are old, as they are here until
   *  somebody pulls what CI committed. */
  function updater(t, releases) {
    const checkout = new Checkout(t, {
      'apps/Upright/Resources/Info.plist': infoPlist('1.2.2'),
      'apps/MiniMe/Resources/Info.plist': infoPlist('4.5.5'),
    });
    for (const [asset, contents] of Object.entries(releases)) {
      const [tag, file] = asset.split('/');
      checkout.publish(tag, { [file]: contents, [file.replace('.zip', '.dmg')]: '' });
    }
    for (const path of ['Casks', 'scripts/update-cask.sh']) {
      cpSync(join(ROOT, path), checkout.path(path), { recursive: true });
    }
    const run = (command, env) => checkout.run('bash', ['-c', command], { env });
    return Object.assign(checkout, {
      command: run,
      cask: (name) => parseCask(checkout.read(`Casks/${name}.rb`)),
    });
  }

  /** A tap with the cask of the version before, and a remote. */
  function tapFor(t) {
    const tap = new Checkout(t, { 'Casks/upright.rb': 'the cask of the version before' });
    tap.commit('Add upright cask');
    return Object.assign(tap, { remote: tap.addRemote() });
  }

  test('puts the newest published version and the checksum of its zip into the cask', (t) => {
    const checkout = updater(t, {
      'v1.2.3/Upright.zip': ZIP, 'minime-v4.5.6/MiniMe.zip': `${ZIP}, the other one`,
      'v1.2.2/Upright.zip': 'old', 'v1.0.10/Upright.zip': 'older', 'v9.9.9/Something.zip': 'not an app',
    });
    const before = { upright: checkout.read('Casks/upright.rb'), minime: checkout.read('Casks/minime.rb') };

    const upright = checkout.command('scripts/update-cask.sh');
    assert.equal(upright.status, 0, upright.log);
    assert.equal(checkout.cask('upright').version, '1.2.3');
    assert.equal(checkout.cask('upright').sha256, sha256(ZIP));
    assert.equal(checkout.read('Casks/minime.rb'), before.minime);

    const minime = checkout.command('scripts/update-cask.sh MiniMe');
    assert.equal(minime.status, 0, minime.log);
    assert.equal(checkout.cask('minime').version, '4.5.6');
    assert.equal(checkout.cask('minime').sha256, sha256(`${ZIP}, the other one`));

    const rest = (text) => text.split('\n').filter((line) => !/^ {2}(version|sha256) /.test(line));
    assert.deepEqual(rest(checkout.read('Casks/upright.rb')), rest(before.upright));
  });

  // Homebrew downloads whatever address comes out of the cask.
  const address = (cask) => cask.url.replaceAll('#{version}', cask.version).split('/download/')[1];

  test('follows MiniMe to a release of every app, and back to its own', (t) => {
    const checkout = updater(t, { 'minime-v4.5.6/MiniMe.zip': 'old', 'v5.0.0/MiniMe.zip': ZIP, 'v5.0.0/Upright.zip': 'other' });
    assert.equal(checkout.command('scripts/update-cask.sh MiniMe').status, 0);
    assert.equal(address(checkout.cask('minime')), 'v5.0.0/MiniMe.zip');
    assert.equal(checkout.cask('minime').sha256, sha256(ZIP));

    checkout.publish('minime-v5.0.1', { 'MiniMe.zip': 'newer', 'MiniMe.dmg': '' });
    assert.equal(checkout.command('scripts/update-cask.sh MiniMe').status, 0);
    assert.equal(address(checkout.cask('minime')), 'minime-v5.0.1/MiniMe.zip');
    assert.equal(checkout.cask('minime').sha256, sha256('newer'));
  });

  test('takes an app\'s own release over one of every app with the same version', (t) => {
    const checkout = updater(t, { 'v0.1.1/MiniMe.zip': 'old', 'minime-v0.1.1/MiniMe.zip': ZIP, 'minime-v0.1.2/MiniMe.zip': 'new' });
    assert.equal(checkout.command('scripts/update-cask.sh MiniMe 0.1.1').status, 0);
    assert.equal(address(checkout.cask('minime')), 'minime-v0.1.1/MiniMe.zip');
    assert.equal(checkout.cask('minime').sha256, sha256(ZIP));
  });

  test('leaves the cask alone when the release is not there', (t) => {
    const nothing = updater(t, {}), other = updater(t, { 'v1.2.3/Upright.zip': ZIP });
    for (const [checkout, command] of [[nothing, 'scripts/update-cask.sh'], [other, 'scripts/update-cask.sh Upright 1.2.4']]) {
      const before = checkout.read('Casks/upright.rb');
      const { status, log } = checkout.command(command);
      assert.notEqual(status, 0);
      assert.match(log, /Upright\.zip/);
      assert.equal(checkout.read('Casks/upright.rb'), before);
    }
  });

  // Whoever finishes that release uploads the zip again, with another checksum.
  test('passes over a release whose upload broke off', (t) => {
    const checkout = updater(t, { 'v1.2.3/Upright.zip': ZIP });
    checkout.publish('v1.2.4', { 'Upright.zip': 'to be replaced', 'MiniMe.zip': '', 'MiniMe.dmg': '' });
    assert.notEqual(checkout.command('scripts/update-cask.sh Upright 1.2.4').status, 0);
    const { status, log } = checkout.command('scripts/update-cask.sh');
    assert.equal(status, 0, log);
    assert.equal(checkout.cask('upright').version, '1.2.3');
    assert.equal(checkout.cask('upright').sha256, sha256(ZIP));
  });

  test('says so when there is no such app', (t) => {
    const { status, log } = updater(t, {}).command('scripts/update-cask.sh Uprigth');
    assert.notEqual(status, 0);
    assert.match(log, /uprigth/i);
  });

  // Whatever the README tells you to type, taken from the README.
  test('takes an explicit version the way the README says', (t) => {
    const example = readFileSync(join(ROOT, 'README.md'), 'utf8')
      .match(/`(scripts\/update-cask\.sh [^`]*?(\d+\.\d+\.\d+))`/);
    if (!example) return t.skip('the README gives no such example any more');
    const [, command, version] = example;
    const checkout = updater(t, { [`v${version}/Upright.zip`]: ZIP });
    const { status, log } = checkout.command(command);
    assert.equal(status, 0, `${command}: ${log}`);
    assert.equal(checkout.cask('upright').version, version);
  });

  test('with TAP_DIR, commits here, copies the cask to the tap and pushes both', (t) => {
    const checkout = updater(t, { 'v1.2.3/Upright.zip': ZIP });
    checkout.commit('feat: something');
    checkout.addRemote();
    const tap = tapFor(t);

    const { status, log } = checkout.command('scripts/update-cask.sh', { TAP_DIR: tap.dir });
    assert.equal(status, 0, log);
    for (const repo of [checkout, tap]) {
      assert.equal(repo.git('show', 'origin/main:Casks/upright.rb'), checkout.read('Casks/upright.rb').trim());
      assert.equal(repo.git('status', '--short'), '');
    }
  });

  test('run again after a push to the tap failed, it does get the cask there', (t) => {
    const checkout = updater(t, { 'v1.2.3/Upright.zip': ZIP });
    checkout.commit('feat: something');
    checkout.addRemote();
    const tap = tapFor(t);
    const { remote } = tap;
    const update = () => checkout.command('scripts/update-cask.sh', { TAP_DIR: tap.dir });

    tap.git('remote', 'set-url', 'origin', `${remote}.unreachable`);
    assert.notEqual(update().status, 0);
    tap.git('remote', 'set-url', 'origin', remote);
    const { status, log } = update();
    assert.equal(status, 0, log);
    assert.equal(tap.git('show', 'origin/main:Casks/upright.rb'), checkout.read('Casks/upright.rb').trim());
  });

  // The same, with the push itself turned down, which leaves a commit in the tap.
  test('gets a cask to the tap that an earlier run committed but could not push', (t) => {
    const checkout = updater(t, { 'v1.2.3/Upright.zip': ZIP });
    checkout.commit('feat: something');
    checkout.addRemote();
    const tap = tapFor(t);
    const update = () => checkout.command('scripts/update-cask.sh', { TAP_DIR: tap.dir });
    const hook = join(tap.remote, 'hooks/pre-receive');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

    const refused = update();
    assert.notEqual(refused.status, 0);
    assert.doesNotMatch(refused.log, /brew reinstall/);
    assert.equal(tap.git('rev-list', '--count', 'origin/main..main'), '1');
    rmSync(hook);
    const { status, log } = update();
    assert.equal(status, 0, log);
    assert.equal(tap.git('show', 'origin/main:Casks/upright.rb'), checkout.read('Casks/upright.rb').trim());
  });

  test('pushes nothing, and says so, when the cask is up to date', (t) => {
    const checkout = updater(t, { 'v1.2.3/Upright.zip': ZIP });
    checkout.commit('feat: something');
    checkout.addRemote();
    const tap = tapFor(t);
    const update = () => checkout.command('scripts/update-cask.sh', { TAP_DIR: tap.dir });
    assert.equal(update().status, 0);

    for (const repo of [checkout, tap]) repo.commit('wip: not ready to be seen');
    const { status, log } = update();
    assert.equal(status, 0, log);
    assert.match(log, /nothing to push/);
    assert.doesNotMatch(log, /pushed|updated/);
    for (const repo of [checkout, tap]) assert.equal(repo.git('rev-list', '--count', 'origin/main..main'), '1');
  });

  // CI commits the released version to main, so right after a release GitHub is ahead.
  test('works straight after a release, before anybody has pulled', (t) => {
    const checkout = updater(t, { 'v1.2.3/Upright.zip': ZIP });
    checkout.commit('feat: something [release]');
    checkout.addRemote();
    checkout.write('apps/Upright/Resources/Info.plist', infoPlist('1.2.3'));
    checkout.commit('chore: record released versions [skip ci]');
    checkout.git('push', '--quiet');
    checkout.git('reset', '--quiet', '--hard', 'HEAD~1');
    checkout.write('notes.txt', 'something of the owner\'s that is not committed');
    const tap = tapFor(t);

    const { status, log } = checkout.command('scripts/update-cask.sh', { TAP_DIR: tap.dir });
    assert.equal(status, 0, log);
    for (const repo of [checkout, tap]) {
      assert.equal(repo.git('show', 'origin/main:Casks/upright.rb'), checkout.read('Casks/upright.rb').trim());
    }
    assert.equal(checkout.git('status', '--short'), '?? notes.txt');
  });
});

// The repo was called upright before it became healthbar. GitHub forwards the old
// address only for as long as nobody creates a repo by that name.
test('links to the project use the name it has now', () => {
  const tracked = ['README.md', 'CONTRIBUTING.md', 'build.sh', 'Casks', 'apps', 'scripts/update-cask.sh', '.github'];
  const files = tracked.flatMap((path) => {
    if (/\.\w+$/.test(path) && !path.startsWith('.')) return [path];
    return readdirSync(join(ROOT, path), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(swift|rb|md|yml|plist|sh)$/.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name).slice(ROOT.length));
  });
  assert.ok(files.length > 20);
  const stale = files.filter((file) => /github\.com\/harshagv\/(?!healthbar\b|homebrew-tap\b)/.test(readFileSync(join(ROOT, file), 'utf8')));
  assert.deepEqual(stale, []);
});
