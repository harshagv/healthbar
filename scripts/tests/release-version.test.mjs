// Which version a release gets, where it is written, and how it is recorded.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Checkout, evaluate, eventEnv, fixture, plistValue, render, step, workflow } from './helpers.mjs';

const release = workflow('release.yml');
const plistOf = (app) => `apps/${app}/Resources/Info.plist`;
const PLAN = step(release.jobs.plan, 'Work out what to build and whether to publish');
const RESOLVE = step(release.jobs.build, 'Resolve version');

/** Runs "Resolve version" for one app and reports what it decided and stamped. */
function resolve(t, app, { mode = 'auto', bump = 'patch', tags = [], ref, apps } = {}) {
  const checkout = new Checkout(t, fixture({ apps }));
  checkout.commit('feat: something', tags);
  const { status, output, log } = checkout.runStep(
    RESOLVE,
    { matrix: { app }, needs: { plan: { outputs: { mode, bump } } }, github: { run_number: 57 } },
    eventEnv({ ref }));
  assert.equal(status, 0, log);
  return {
    ...output,
    stamped: plistValue(checkout.path(plistOf(app)), 'CFBundleShortVersionString'),
    build: plistValue(checkout.path(plistOf(app)), 'CFBundleVersion'),
  };
}

/** A whole run: plans it, works out a version for each app it picked, and makes the
 *  tags and releases that publishing would. Returns the versions by app, what was
 *  uploaded where and any warnings, or the log of the step that refused. `only` builds
 *  one app, and `planned` is the first attempt's plan, which "Re-run failed jobs" keeps. */
function releaseRun(checkout, event, { inputs = {}, only, planned = checkout.runStep(PLAN, { inputs }, eventEnv(event)) } = {}) {
  if (planned.status !== 0) return { refused: planned.log };
  const versions = {}, uploads = [], warnings = [];
  const publish = step(release.jobs.build, 'Publish GitHub Release');
  for (const app of JSON.parse(planned.output.apps).filter((name) => !only || name === only)) {
    const context = { matrix: { app }, needs: { plan: { outputs: planned.output } }, github: { run_number: 57 } };
    const resolved = checkout.runStep(RESOLVE, context, eventEnv(event));
    checkout.git('checkout', '--quiet', '.'); // every job starts from a clean checkout
    if (resolved.status !== 0) return { refused: resolved.log };
    versions[app] = resolved.output.version;
    warnings.push(...resolved.log.match(/^::warning::.*$/gm) ?? []);
    context.steps = { version: { outputs: resolved.output } };
    if (!evaluate(publish.if, context)) continue;
    const tag = render(publish.with.tag_name, context);
    if (!checkout.git('tag', '-l', tag)) checkout.git('tag', tag);
    const files = render(publish.with.files, context).trim().split('\n');
    checkout.publish(tag, Object.fromEntries(files.map((file) => [file, `${app} ${resolved.output.version}`])));
    uploads.push(...files.map((file) => `${tag}/${file}`));
  }
  return { versions, uploads, warnings, planned };
}

describe('the next version', () => {
  const tags = ['v0.1.1', 'v0.1.2', 'minime-v0.4.7', 'snap-vanish-v3.0.0'];

  for (const [bump, upright, minime] of [
    ['patch', '0.1.3', '0.4.8'],
    ['minor', '0.2.0', '0.5.0'],
    ['major', '1.0.0', '1.0.0'],
  ]) {
    test(`is the app's own latest tag with the ${bump} part raised`, (t) => {
      assert.equal(resolve(t, 'Upright', { bump, tags }).version, upright);
      assert.equal(resolve(t, 'MiniMe', { bump, tags }).version, minime);
    });
  }

  test('is tagged v<version> for Upright and <app>-v<version> for the rest', (t) => {
    assert.equal(resolve(t, 'Upright', { tags }).tag, 'v0.1.3');
    assert.equal(resolve(t, 'MiniMe', { tags }).tag, 'minime-v0.4.8');
  });

  test('follows the highest tag by number, not by spelling or by age', (t) => {
    const { version } = resolve(t, 'Upright', { tags: ['v0.10.0', 'v0.9.0', 'v0.2.30'] });
    assert.equal(version, '0.10.1');
  });

  test('comes from the tags even where Info.plist disagrees', (t) => {
    const { version } = resolve(t, 'Upright', { tags: ['v0.3.0'], apps: { Upright: '9.9.9' } });
    assert.equal(version, '0.3.1');
  });

  // "The latest git tag is the source of truth for what was last released", and
  // v1.2.3 released every app as 1.2.3.
  test('goes on from a release of every app, rather than back below it', (t) => {
    const checkout = new Checkout(t, fixture());
    checkout.commit('feat: something', ['v0.1.2', 'minime-v0.1.0', 'v1.2.3']);
    releaseRun(checkout, { ref: 'refs/tags/v1.2.3' });
    checkout.commit('feat: something more [release]');
    assert.deepEqual(releaseRun(checkout).versions, { MiniMe: '1.2.4', Upright: '1.2.4' });
  });

  test('does not take Upright\'s own releases for releases of every app', (t) => {
    const checkout = new Checkout(t, fixture());
    checkout.commit('feat: something', ['v0.1.2', 'minime-v0.1.0']);
    checkout.publish('v0.1.2', { 'Upright.zip': '', 'Upright.dmg': '' });
    checkout.commit('feat: something more [release]');
    assert.deepEqual(releaseRun(checkout).versions, { MiniMe: '0.1.1', Upright: '0.1.3' });
  });

  // Capitals and upright-v<version> are not how CI writes a tag, but both are taken.
  for (const [ref, versions] of [
    ['upright-v0.2.0', { MiniMe: '0.1.1', Upright: '0.2.1' }],
    ['MiniMe-v0.2.0', { MiniMe: '0.2.1', Upright: '0.1.3' }],
  ]) {
    test(`goes on from ${ref} pushed by hand`, (t) => {
      const checkout = new Checkout(t, fixture());
      checkout.commit('feat: something', ['v0.1.2', 'minime-v0.1.0', ref]);
      assert.equal(Object.values(releaseRun(checkout, { ref: `refs/tags/${ref}` }).versions).join(), '0.2.0');
      checkout.commit('feat: something more [release]');
      assert.deepEqual(releaseRun(checkout).versions, versions);
    });
  }

  // Info.plist may say 1.0, and a first release goes out under what it says.
  for (const first of ['1.0', '2']) {
    test(`goes on from a first release called ${first}`, (t) => {
      const checkout = new Checkout(t, fixture({ apps: { MiniMe: first } }));
      checkout.commit('feat: something [release]', ['v0.1.2']);
      assert.equal(releaseRun(checkout).versions.MiniMe, first);
      const next = `${first}.0.0`.split('.').slice(0, 2).concat('1').join('.');
      for (const version of [next, next.replace(/1$/, '2')]) {
        checkout.commit('feat: something more [release]');
        const { versions, uploads } = releaseRun(checkout);
        assert.equal(versions.MiniMe, version);
        assert.ok(uploads.includes(`minime-v${version}/MiniMe.zip`));
      }
    });
  }

  test('ignores a draft, which nobody can have installed', (t) => {
    const checkout = new Checkout(t, fixture());
    checkout.commit('feat: something [release]', ['v0.1.2', 'minime-v0.1.0']);
    checkout.publish('v9.0.0', { 'MiniMe.zip': '' }, { draft: true });
    assert.equal(releaseRun(checkout).versions.MiniMe, '0.1.1');
  });

  test('is not guessed at when GitHub cannot say what has been released', (t) => {
    const checkout = new Checkout(t, fixture());
    checkout.commit('feat: something [release]', ['v0.1.2', 'minime-v0.1.0']);
    checkout.stub('gh', 'echo "HTTP 502" >&2; exit 1');
    assert.match(releaseRun(checkout).refused, /HTTP 502/);
  });

  test('can still be worked out once a release candidate has been tagged', (t) => {
    const { version } = resolve(t, 'Upright', { tags: ['v0.1.2', 'v0.2.0-rc1'] });
    assert.match(version, /^\d+\.\d+\.\d+$/);
  });

  for (const bump of ['patch', 'minor', 'major']) {
    test(`is the one in Info.plist for an app never released, whatever the bump (${bump})`, (t) => {
      const { version, tag } = resolve(t, 'MiniMe', { bump, tags: ['v0.1.1', 'v0.1.2'] });
      assert.equal(version, '0.1.0');
      assert.equal(tag, 'minime-v0.1.0');
    });
  }
});

describe('a tag pushed by hand', () => {
  test('releases at exactly the version it names, for every app it covers', (t) => {
    const byHand = { mode: 'tag', ref: 'refs/tags/v2.3.4', tags: ['v2.3.4'] };
    assert.equal(resolve(t, 'Upright', byHand).version, '2.3.4');
    assert.equal(resolve(t, 'MiniMe', byHand).version, '2.3.4');
  });

  test('releases one app at exactly the version it names', (t) => {
    const { version, tag } = resolve(t, 'MiniMe', { mode: 'tag', ref: 'refs/tags/minime-v0.5.0' });
    assert.equal(version, '0.5.0');
    assert.equal(tag, 'minime-v0.5.0');
  });

  // A file uploaded to a release that already has one by that name replaces it.
  test('does not have one app overwrite files of another', (t) => {
    const { files, tag_name: name } = step(release.jobs.build, 'Publish GitHub Release').with;
    const uploads = ['MiniMe', 'Upright'].flatMap((app) => {
      const outputs = resolve(t, app, { mode: 'tag', ref: 'refs/tags/v1.2.3', tags: ['v1.2.3'] });
      const context = { matrix: { app }, steps: { version: { outputs } }, github: { ref_name: 'v1.2.3' } };
      return render(files, context).trim().split('\n').map((file) => `${render(name, context)}/${file}`);
    });
    assert.ok(uploads.length > 2);
    assert.deepEqual(uploads.filter((file, i) => uploads.indexOf(file) !== i), []);
  });

  // Refusing a suffix is fine, and so is taking it at its word. Publishing a version
  // that nobody typed is not.
  for (const version of ['1.2.3-rc1', '1.2.3-dev', '1.2.3-preview']) {
    test(`with a suffix is refused, or released as just what it says (v${version})`, (t) => {
      const checkout = new Checkout(t, fixture());
      checkout.commit('feat: something', [`v${version}`]);
      const { refused, versions } = releaseRun(checkout, { ref: `refs/tags/v${version}` });
      if (!refused) assert.deepEqual(versions, { MiniMe: version, Upright: version });
    });
  }
});

// The casks pin the checksum of a published zip, and no two builds give the same one.
describe('a version that is out already', () => {
  const RELEASED = {
    MiniMe: ['minime-v0.1.1/MiniMe.zip', 'minime-v0.1.1/MiniMe.dmg', 'minime-v0.1.1/INSTALL-MiniMe.txt'],
    Upright: ['v0.1.3/Upright.zip', 'v0.1.3/Upright.dmg', 'v0.1.3/INSTALL-Upright.txt'],
  };
  const toRelease = (t) => {
    const checkout = new Checkout(t, fixture());
    checkout.commit('feat: something', ['v0.1.2', 'minime-v0.1.0']);
    checkout.commit('feat: something more [release]');
    return checkout;
  };

  test('is not released again, or under another number, by running the release again', (t) => {
    const checkout = toRelease(t);
    assert.deepEqual(releaseRun(checkout).uploads, [...RELEASED.MiniMe, ...RELEASED.Upright]);
    const again = releaseRun(checkout, { attempt: 2 });
    assert.deepEqual(again.versions, { MiniMe: '0.1.1', Upright: '0.1.3' });
    assert.deepEqual(again.uploads, []);
    // All green and nothing released: say so to whoever wanted a new version.
    assert.equal(again.warnings.length, 2);
    for (const warning of again.warnings) assert.match(warning, /already published on .*start a new run/);
  });

  for (const only of [undefined, 'Upright']) {
    test(`does not keep a second attempt from releasing the app that failed (re-running ${only ?? 'all jobs'})`, (t) => {
      const checkout = toRelease(t);
      releaseRun(checkout, {}, { only: 'MiniMe' });
      assert.deepEqual(releaseRun(checkout, { attempt: 2 }, { only }).uploads, RELEASED.Upright);
    });
  }

  test('is finished by a second attempt if the first got only some of its files up', (t) => {
    const checkout = toRelease(t);
    checkout.git('tag', 'v0.1.3');
    checkout.publish('v0.1.3', { 'Upright.zip': '' });
    const { uploads, warnings } = releaseRun(checkout, { attempt: 2 }, { only: 'Upright' });
    assert.deepEqual(uploads, RELEASED.Upright);
    assert.deepEqual(warnings, []);
  });

  test('is finished by re-running the failed jobs of a tag, and only those', (t) => {
    const checkout = new Checkout(t, fixture());
    checkout.commit('feat: something', ['v1.2.3']);
    const event = { ref: 'refs/tags/v1.2.3' };
    const { planned } = releaseRun(checkout, event, { only: 'MiniMe' });
    assert.match(releaseRun(checkout, { ...event, attempt: 2 }).refused, /::error::MiniMe\.zip is already published.*"Re-run failed jobs"/);
    const { uploads } = releaseRun(checkout, { ...event, attempt: 2 }, { only: 'Upright', planned });
    assert.deepEqual(uploads, ['v1.2.3/Upright.zip', 'v1.2.3/Upright.dmg', 'v1.2.3/INSTALL-Upright.txt']);
  });

  test('does not stand in the way of another release of the same commit that is asked for', (t) => {
    const checkout = toRelease(t);
    releaseRun(checkout);
    const { versions } = releaseRun(checkout, { event: 'workflow_dispatch' }, { inputs: { publish: true, bump: 'minor', app: 'all' } });
    assert.deepEqual(versions, { MiniMe: '0.2.0', Upright: '0.2.0' });
  });

  test('is not replaced by pushing its tag again, or by running that tag again', (t) => {
    const checkout = new Checkout(t, fixture());
    checkout.commit('feat: something', ['v1.2.3']);
    const event = { ref: 'refs/tags/v1.2.3' };
    assert.equal(releaseRun(checkout, event).uploads.length, 6);
    for (const attempt of [1, 2]) {
      assert.match(releaseRun(checkout, { ...event, attempt }).refused, /::error::.*already published on v1\.2\.3/);
    }
  });

  // v0.1.2 is Upright's own release. Pushed again it would mean every app. And the
  // button on a run that was turned down is the one that runs it again.
  test('is not joined by another app when its tag is pushed again', (t) => {
    const checkout = new Checkout(t, fixture());
    checkout.commit('feat: something', ['v0.1.2']);
    checkout.publish('v0.1.2', { 'Upright.zip': '', 'Upright.dmg': '' });
    for (const attempt of [1, 2, 3]) {
      const { refused } = releaseRun(checkout, { ref: 'refs/tags/v0.1.2', attempt });
      assert.match(refused, /::error::Upright\.zip is already published/);
    }
  });
});

describe('the built bundle', () => {
  test('carries the version its tag names, and the run number as its build number', (t) => {
    const { version, stamped, build } = resolve(t, 'Upright', { tags: ['v0.1.2'] });
    assert.equal(stamped, version);
    assert.equal(build, '57');
  });

  test('keeps the version in Info.plist, and gets no tag, when nothing is being released', (t) => {
    const { version, tag, stamped } = resolve(t, 'Upright', { mode: 'none', tags: ['v0.1.2'], apps: { Upright: '0.1.0' } });
    assert.equal(version, '0.1.0');
    assert.equal(stamped, '0.1.0');
    assert.equal(tag, '');
  });
});

describe('recording a release', () => {
  const job = release.jobs['record-versions'];
  const context = { needs: { plan: { outputs: { apps: '["MiniMe","Upright"]' } } } };

  /** Main as it was when the release started, and the tags the release then made. */
  function released(t, tags) {
    const checkout = new Checkout(t, fixture());
    checkout.commit('feat: something [release]');
    checkout.addRemote();
    for (const tag of tags) {
      checkout.git('push', '--quiet', 'origin', `HEAD:refs/tags/${tag}`);
    }
    return checkout;
  }

  function record(checkout) {
    const written = checkout.runStep(step(job, 'Write released versions into Info.plist'), context);
    assert.equal(written.status, 0, written.log);
    if (!evaluate(step(job, 'Commit').if, { env: written.env })) return false;
    const committed = checkout.runStep(step(job, 'Commit'), context);
    assert.equal(committed.status, 0, committed.log);
    return true;
  }

  test('puts the released versions on main', (t) => {
    const checkout = released(t, ['v0.1.3', 'minime-v0.1.0', 'minime-v0.1.1']);
    assert.ok(record(checkout));
    checkout.git('fetch', '--quiet');
    assert.equal(checkout.git('rev-parse', 'origin/main'), checkout.git('rev-parse', 'HEAD'));
    assert.equal(plistValue(checkout.path(plistOf('Upright')), 'CFBundleShortVersionString'), '0.1.3');
    assert.equal(plistValue(checkout.path(plistOf('MiniMe')), 'CFBundleShortVersionString'), '0.1.1');
  });

  test('goes on from a first release called 1.0', (t) => {
    const checkout = released(t, ['v0.1.2', 'minime-v1.0']);
    assert.ok(record(checkout));
    assert.equal(plistValue(checkout.path(plistOf('MiniMe')), 'CFBundleShortVersionString'), '1.0');
  });

  test('changes the version and nothing else', (t) => {
    const checkout = released(t, ['v0.1.3']);
    record(checkout);
    const changed = checkout.git('show', '--format=', '--unified=0').split('\n').filter((line) => /^[-+] /.test(line));
    assert.deepEqual(changed.map((line) => line.replace(/\s+/g, '')),
      ['-<string>0.1.2</string>', '+<string>0.1.3</string>']);
  });

  test('does not set off another release or build', (t) => {
    const checkout = released(t, ['v0.1.3']);
    record(checkout);
    const message = checkout.git('log', '-1', '--format=%B');
    assert.match(message, /\[skip ci\]/);
    assert.doesNotMatch(message, /\[release/);
  });

  test('does not record a release candidate', (t) => {
    const checkout = released(t, ['v0.1.3', 'v0.2.0-rc1', 'minime-v0.1.0']);
    assert.ok(record(checkout));
    assert.equal(plistValue(checkout.path(plistOf('Upright')), 'CFBundleShortVersionString'), '0.1.3');
  });

  test('commits nothing when main already has the versions', (t) => {
    assert.equal(record(released(t, ['v0.1.2', 'minime-v0.1.0'])), false);
  });

  test('happens only for versions CI chose itself, on main', () => {
    const when = (mode, ref) => evaluate(job.if, { needs: { plan: { outputs: { mode } } }, github: { ref } });
    assert.equal(when('auto', 'refs/heads/main'), true);
    assert.equal(when('auto', 'refs/heads/experiment'), false);
    assert.equal(when('none', 'refs/heads/main'), false);
    assert.equal(when('tag', 'refs/tags/v1.2.3'), false);
  });

  test('runs after every app has been published, never alongside', () => {
    assert.ok(job.needs.includes('build'));
  });
});

// Steps run where their job says. PlistBuddy, plutil, ditto and hdiutil exist only
// on a Mac, and BSD sed wants an argument after -i that GNU sed takes for a script.
test('jobs on Linux runners use no Mac-only commands', () => {
  for (const file of ['release.yml', 'extensions.yml']) {
    for (const [name, job] of Object.entries(workflow(file).jobs)) {
      if (!job['runs-on'].startsWith('ubuntu')) continue;
      const shell = job.steps.map(({ run = '' }) => run.replace(/^\s*#.*$/gm, '')).join('\n');
      assert.doesNotMatch(shell, /PlistBuddy|plutil|\bditto\b|hdiutil|codesign|sed -i ''/, `${file}, job ${name}`);
    }
  }
});
