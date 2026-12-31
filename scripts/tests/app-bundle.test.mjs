// build.sh and make, and that every app in the repo gives them what they need. The
// compiler and codesign are stubs, so this checks what goes into a bundle, not the
// Swift. No app is launched.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { APPS, Checkout, ROOT, plistValue, render, step, workflow } from './helpers.mjs';

/** A checkout of build.sh and the apps, and a compiler that only notes what it was
 *  asked for and drops an empty program where the real one would. */
function buildable(t) {
  const checkout = new Checkout(t);
  cpSync(join(ROOT, 'build.sh'), checkout.path('build.sh'));
  for (const app of APPS) {
    for (const part of ['Resources', `${app}.entitlements`]) {
      const from = join(ROOT, 'apps', app, part);
      if (existsSync(from)) cpSync(from, checkout.path('apps', app, part), { recursive: true });
    }
  }
  const log = join(checkout.base, 'commands');
  const bin = checkout.path('.build/release');
  writeFileSync(log, '');
  checkout.stub('swift', `
    echo "swift $*" >> '${log}'
    if [[ "$*" == *--show-bin-path* ]]; then echo '${bin}'; exit; fi
    mkdir -p '${bin}'
    while [[ "$1" != --product ]]; do shift; done
    echo "program $2" > '${bin}'/"$2"`);
  checkout.stub('codesign', `echo "codesign $*" >> '${log}'`);

  return Object.assign(checkout, {
    commands: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean),
    build: (args, env) => checkout.run('bash', [checkout.path('build.sh'), ...args], { env, cwd: checkout.base }),
    bundle: (app, ...path) => join(bin, `${app}.app`, 'Contents', ...path),
  });
}

describe('build.sh', () => {
  test('refuses an app that does not exist, names the ones that do, and compiles nothing', (t) => {
    const checkout = buildable(t);
    const { status, log } = checkout.build(['release', 'Uprigth']);
    assert.notEqual(status, 0);
    assert.match(log, /Uprigth/);
    for (const app of APPS) assert.match(log, new RegExp(`^ +${app}$`, 'm'));
    assert.deepEqual(checkout.commands(), []);
  });

  test('builds a release of Upright when told nothing else', (t) => {
    const checkout = buildable(t);
    assert.equal(checkout.build([]).status, 0);
    assert.ok(existsSync(checkout.bundle('Upright', 'MacOS/Upright')));
    assert.match(checkout.commands()[0], /-c release .*--product Upright\b/);
  });

  // SwiftPM's own sandbox cannot start inside Homebrew's.
  test('turns the SwiftPM sandbox off, which building under Homebrew depends on', (t) => {
    const checkout = buildable(t);
    checkout.build(['release', 'Upright']);
    const compiles = checkout.commands().filter((line) => line.startsWith('swift build'));
    assert.ok(compiles.length > 0);
    assert.ok(compiles.every((line) => line.includes('--disable-sandbox')));
  });

  // macOS kills an app that claims the headphone-motion entitlement without a
  // Developer ID to back it, as soon as it is launched.
  test('signs without entitlements unless there is a real identity to sign with', (t) => {
    const checkout = buildable(t);
    checkout.build(['release', 'Upright']);
    const [adHoc] = checkout.commands().filter((line) => line.startsWith('codesign'));
    assert.match(adHoc, /--sign - /);
    assert.doesNotMatch(adHoc, /entitlements/);

    checkout.build(['release', 'Upright'], { SIGN_IDENTITY: 'Developer ID Application: Someone (TEAMID)' });
    const signed = checkout.commands().at(-1);
    assert.match(signed, /--sign Developer ID Application: Someone \(TEAMID\)/);
    assert.match(signed, /--entitlements \S*Upright\.entitlements/);
  });

  // Every app's resources land in the one bin directory that all of them share.
  test('puts an app\'s own resources in its bundle and nobody else\'s', (t) => {
    const checkout = buildable(t);
    const resources = ['Upright_Upright.bundle', 'Upright_MiniMe.bundle'];
    for (const name of resources) {
      mkdirSync(checkout.path('.build/release', name), { recursive: true });
      writeFileSync(checkout.path('.build/release', name, 'resource'), '');
    }
    for (const app of ['Upright', 'MiniMe']) {
      assert.equal(checkout.build(['release', app]).status, 0);
      const inside = readdirSync(checkout.bundle(app, 'Resources')).filter((name) => name.endsWith('.bundle'));
      assert.deepEqual(inside, [`Upright_${app}.bundle`]);
    }
  });

  test('starts from an empty bundle, so nothing is left over from the last build', (t) => {
    const checkout = buildable(t);
    checkout.build(['release', 'Upright']);
    writeFileSync(checkout.bundle('Upright', 'Resources/stale'), '');
    checkout.build(['release', 'Upright']);
    assert.ok(!existsSync(checkout.bundle('Upright', 'Resources/stale')));
  });
});

describe('make', () => {
  /** The real Makefile, except that /Applications is a folder of the test's own and
   *  build.sh and open only do as much as the test can see. */
  function makeable(t) {
    const checkout = new Checkout(t, {
      'build.sh': `#!/bin/bash\necho "build $*"\nmkdir -p "../built/$2.app" && echo new > "../built/$2.app/version"\n`,
    });
    const applications = join(checkout.base, 'Applications');
    checkout.write('Makefile', readFileSync(join(ROOT, 'Makefile'), 'utf8').replaceAll('/Applications', applications));
    checkout.run('chmod', ['+x', 'build.sh']);
    mkdirSync(applications);
    checkout.stub('swift', `echo '${checkout.base}/built'`);
    checkout.stub('open', 'echo "open ${1##*/}"');
    return Object.assign(checkout, {
      applications,
      make: (...args) => {
        const { status, log } = checkout.run('make', ['--silent', ...args]);
        assert.equal(status, 0, log);
        return log.trim().split('\n');
      },
    });
  }

  test('run builds an app and opens it: Upright, or the one that is named', (t) => {
    const checkout = makeable(t);
    assert.deepEqual(checkout.make('run'), ['build release Upright', 'open Upright.app']);
    assert.deepEqual(checkout.make('run', 'APP=MiniMe'), ['build release MiniMe', 'open MiniMe.app']);
    assert.deepEqual(checkout.make('minime'), ['build release MiniMe', 'open MiniMe.app']);
  });

  test('install puts a fresh build in place of the old app, and uninstall takes it away', (t) => {
    const checkout = makeable(t);
    const installed = join(checkout.applications, 'MiniMe.app');
    mkdirSync(installed);
    writeFileSync(join(installed, 'left over'), '');
    checkout.make('install', 'APP=MiniMe');
    assert.deepEqual(readdirSync(installed), ['version']);
    checkout.make('uninstall', 'APP=MiniMe');
    assert.deepEqual(readdirSync(checkout.applications), []);
  });
});

describe('the packages people download', () => {
  // The cask downloads <App>.zip and installs the <App>.app it finds at the top.
  test('the zip has the app at its top level, and the notes give its checksum and the way past Gatekeeper', (t) => {
    const { build } = workflow('release.yml').jobs;
    const context = { matrix: { app: 'Upright' }, steps: { version: { outputs: { version: '1.2.3' } } } };
    const checkout = new Checkout(t, { '.build/arm64/release/Upright.app/Contents/Info.plist': 'plist' });
    checkout.commit('feat: something');
    checkout.stub('hdiutil', 'echo image > "${@: -1}"');
    const { status, output, log } = checkout.runStep(step(build, 'Package zip + dmg'), context);
    assert.equal(status, 0, log);

    const published = render(step(build, 'Publish GitHub Release').with.files, context).trim().split('\n');
    assert.deepEqual(published.filter((file) => !existsSync(checkout.path(file))), []);
    assert.ok(published.includes('Upright.zip') && published.includes('Upright.dmg'));

    const inZip = checkout.run('unzip', ['-Z1', 'Upright.zip']).log.split('\n');
    assert.ok(inZip.includes('Upright.app/Contents/Info.plist'));
    assert.equal(output.sha256, checkout.run('shasum', ['-a', '256', 'Upright.zip']).log.split(' ')[0]);

    const notes = checkout.read(published.find((file) => file.endsWith('.txt')));
    assert.match(notes, /xattr -dr com\.apple\.quarantine "\/Applications\/Upright\.app"/);
    assert.ok(notes.includes(output.sha256));
  });
});

describe('every app', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'healthbar-manifest-'));
  after(() => rmSync(scratch, { recursive: true, force: true }));
  // SwiftPM never tidies its temporary files, so it gets a place that will be deleted.
  const manifest = JSON.parse(execFileSync('swift', ['package', '--scratch-path', join(scratch, 'build'), 'dump-package'],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env, TMPDIR: scratch } }));

  for (const app of APPS) {
    const plist = join(ROOT, 'apps', app, 'Resources/Info.plist');
    const has = (key) => { try { return plistValue(plist, key); } catch { return undefined; } };

    test(`${app} is a product in Package.swift, built from its own directory`, () => {
      const product = manifest.products.find(({ name }) => name === app);
      assert.ok(product && 'executable' in product.type, `no executable product called ${app}`);
      const target = manifest.targets.find(({ name }) => name === product.targets[0]);
      assert.equal(target.path, `apps/${app}/Sources`);
    });

    test(`${app} has an Info.plist that matches what is built`, () => {
      assert.equal(has('CFBundleExecutable'), app);
      assert.equal(has('CFBundlePackageType'), 'APPL');
      assert.match(has('CFBundleIdentifier'), /^[\w-]+(\.[\w-]+)+$/);
      // CI raises this by splitting it at the dots.
      assert.match(has('CFBundleShortVersionString'), /^\d+\.\d+\.\d+$/);
      const { version } = manifest.platforms.find(({ platformName }) => platformName === 'macos');
      assert.equal(has('LSMinimumSystemVersion'), version);
    });

    test(`${app} runs as a menu-bar agent, without a Dock icon`, () => {
      assert.equal(has('LSUIElement'), 'true');
    });

    test(`${app} comes out of build.sh as a complete bundle`, (t) => {
      const checkout = buildable(t);
      const { status, log } = checkout.build(['release', app]);
      assert.equal(status, 0, log);
      assert.equal(readFileSync(checkout.bundle(app, 'MacOS', app), 'utf8'), `program ${app}\n`);
      assert.deepEqual(readFileSync(checkout.bundle(app, 'Info.plist')), readFileSync(plist));
      assert.equal(existsSync(checkout.bundle(app, 'Resources/AppIcon.icns')),
        existsSync(join(ROOT, 'apps', app, 'Resources/AppIcon.icns')));
    });
  }

  // On the Mac that built it, an app can also find its resources in the build folder.
  // Only a copy that has been taken away from there shows what everyone else gets.
  test('MiniMe finds its sprites on a Mac that did not build it', (t) => {
    const checkout = buildable(t);
    const built = checkout.path('.build/release');
    // What SwiftPM makes of the resources Package.swift declares, under the name it
    // gives them.
    const { path: from, resources } = manifest.targets.find(({ name }) => name === 'MiniMe');
    const resourceBundle = `${manifest.name}_MiniMe.bundle`;
    mkdirSync(built, { recursive: true });
    for (const { path } of resources) cpSync(join(ROOT, from, path), join(built, resourceBundle, path), { recursive: true });
    assert.equal(checkout.build(['release', 'MiniMe']).status, 0);
    const app = join(checkout.base, 'MiniMe.app');
    renameSync(checkout.bundle('MiniMe', '..'), app);
    rmSync(built, { recursive: true });

    // Not MiniMe itself, which would put a character on the screen: its code without
    // the entry point, and in place of that one line that loads the sprites. It gets an
    // identifier of its own, to stay away from MiniMe's settings.
    checkout.run('plutil', ['-replace', 'CFBundleIdentifier', '-string', 'test.healthbar.sprites', join(app, 'Contents/Info.plist')]);
    checkout.write('probe/main.swift', 'print(SpriteLibrary.shared.isLoaded ? "loaded" : "nothing loaded")\n');
    // What SwiftPM generates for a target with resources, ending in exit and not a crash.
    checkout.write('probe/resource_bundle_accessor.swift', `
      import Foundation
      extension Foundation.Bundle {
        static let module: Bundle = {
          let mainPath = Bundle.main.bundleURL.appendingPathComponent("${resourceBundle}").path
          let buildPath = "${join(built, resourceBundle)}"
          guard let bundle = Bundle(path: mainPath) ?? Bundle(path: buildPath) else {
            print("could not load resource bundle: from \\(mainPath) or \\(buildPath)")
            exit(1)
          }
          return bundle
        }()
      }`);
    const sources = join(ROOT, 'apps/MiniMe/Sources');
    const code = readdirSync(sources).filter((file) => file.endsWith('.swift')).map((file) => join(sources, file))
      .filter((file) => !readFileSync(file, 'utf8').includes('@main'));
    const probe = join(app, 'Contents/MacOS/probe');
    const compiled = checkout.run('swiftc', ['-module-name', 'MiniMe', '-suppress-warnings', '-o', probe,
      'probe/main.swift', 'probe/resource_bundle_accessor.swift', ...code]);
    assert.equal(compiled.status, 0, compiled.log);
    assert.equal(checkout.run(probe, []).log.trim(), 'loaded');
  });

  // Without a reason to show in the prompt, macOS ends the app the moment it
  // touches the sensor.
  for (const [app, key] of [['Upright', 'NSMotionUsageDescription'], ['MiniMe', 'NSCameraUsageDescription']]) {
    test(`${app} says why it wants the sensor it uses`, () => {
      const reason = plistValue(join(ROOT, 'apps', app, 'Resources/Info.plist'), key);
      assert.ok(reason.startsWith(app), reason);
    });
  }
});
