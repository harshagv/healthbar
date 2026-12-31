// What a push, a tag or a manual run builds, and whether it publishes.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Checkout, evaluate, eventEnv, fixture, render, startsOnTag, step, workflow } from './helpers.mjs';

const release = workflow('release.yml');
const extensions = workflow('extensions.yml');

/** Runs the job that decides, for one event on a repo. */
function plan(t, { event, ref, message = 'fix: something', inputs = {}, repo } = {}) {
  const checkout = new Checkout(t, fixture(repo));
  checkout.commit(message);
  const { status, output, log } = checkout.runStep(
    step(release.jobs.plan, 'Work out what to build and whether to publish'), { inputs }, eventEnv({ event, ref }));
  return { status, log, mode: output.mode, bump: output.bump, apps: output.apps && JSON.parse(output.apps) };
}

/** The same, for the extensions workflow. Returns the extensions it would build. */
function planExtensions(t, { event, ref, repo } = {}) {
  const checkout = new Checkout(t, fixture(repo));
  checkout.commit('fix: something');
  const { status, output, log } = checkout.runStep(
    step(extensions.jobs.discover, 'Work out which extensions to build'), {}, eventEnv({ event, ref }));
  assert.equal(status, 0, log);
  return JSON.parse(output.extensions);
}

const tag = (name) => ({ ref: `refs/tags/${name}` });
const dispatch = (inputs) => ({ event: 'workflow_dispatch', inputs: { publish: false, bump: 'patch', app: 'all', ...inputs } });

describe('tags', () => {
  test('v1.2.3 releases every app together', (t) => {
    const { apps, mode } = plan(t, tag('v1.2.3'));
    assert.deepEqual(apps, ['MiniMe', 'Upright']);
    assert.equal(mode, 'tag');
  });

  test('v1.2.3 does not start the extensions workflow', () => {
    assert.ok(startsOnTag(release, 'v1.2.3'));
    assert.ok(!startsOnTag(extensions, 'v1.2.3'));
  });

  test('minime-v0.1.0 releases MiniMe alone', (t) => {
    const { apps, mode } = plan(t, tag('minime-v0.1.0'));
    assert.deepEqual(apps, ['MiniMe']);
    assert.equal(mode, 'tag');
    assert.deepEqual(planExtensions(t, tag('minime-v0.1.0')), []);
  });

  test('snap-vanish-v0.1.0 releases that extension, and no app', (t) => {
    const { status, apps, mode } = plan(t, tag('snap-vanish-v0.1.0'));
    assert.equal(status, 0);
    assert.deepEqual(apps, []);
    assert.equal(mode, 'none');
    assert.deepEqual(planExtensions(t, tag('snap-vanish-v0.1.0')), ['snap-vanish']);
  });

  for (const typo of ['minme-v0.1.0', 'snap-vansh-v0.1.0', 'snap-v0.1.0']) {
    test(`${typo}, a misspelt name, fails loudly instead of releasing nothing`, (t) => {
      assert.ok(startsOnTag(release, typo));
      const { status, log, apps } = plan(t, tag(typo));
      assert.notEqual(status, 0);
      assert.match(log, new RegExp(`::error::.*${typo}`));
      assert.equal(apps, undefined);
    });
  }

  // "Adding an app = a directory" and "adding an extension = a directory": the
  // name is up to whoever adds it, and may well begin with a v.
  test('an app whose name begins with v can be released alone', (t) => {
    const { apps } = plan(t, { ...tag('vitals-v0.1.0'), repo: { apps: { Upright: '0.1.2', Vitals: '0.1.0' } } });
    assert.deepEqual(apps, ['Vitals']);
  });

  test('an extension whose name begins with v does not release the apps', (t) => {
    for (const name of ['vanish', 'v8-tools']) {
      const { apps } = plan(t, { ...tag(`${name}-v0.1.0`), repo: { extensions: [name] } });
      assert.deepEqual(apps, []);
    }
  });

  test('upright-v0.2.0 releases Upright alone', (t) => {
    assert.deepEqual(plan(t, tag('upright-v0.2.0')).apps, ['Upright']);
  });

  // The next version is worked out from this one, so a tag it cannot be worked out
  // from would stop every release after it as well.
  for (const name of ['v1.2.3-rc1', 'v1.2.3-dev', 'v1.2.3-v2', 'v1.2', 'v0.1.08', 'v', 'vnext', 'minime-v0.2.0-preview', 'minime-vv1.0.0']) {
    test(`${name}, which is no version, is refused before any Mac is started`, (t) => {
      const { status, log, apps } = plan(t, tag(name));
      assert.notEqual(status, 0);
      assert.match(log, new RegExp(`::error::.*${name}`));
      assert.equal(apps, undefined);
    });
  }
});

describe('commit messages on main', () => {
  for (const [flag, bump] of [['[release]', 'patch'], ['[release:minor]', 'minor'], ['[release:major]', 'major']]) {
    test(`${flag} publishes every app with a ${bump} bump`, (t) => {
      const { apps, mode, bump: planned } = plan(t, { message: `feat: something new ${flag}` });
      assert.deepEqual(apps, ['MiniMe', 'Upright']);
      assert.equal(mode, 'auto');
      assert.equal(planned, bump);
    });
  }

  test('the flag is found in the body of the message too', (t) => {
    const { mode, bump } = plan(t, { message: 'feat: something new\n\nMore about it.\n\n[release:minor]' });
    assert.deepEqual([mode, bump], ['auto', 'minor']);
  });

  test('without a flag every app is built and none is published', (t) => {
    const { status, apps, mode } = plan(t, { message: 'docs: describe how a release works' });
    assert.equal(status, 0);
    assert.deepEqual(apps, ['MiniMe', 'Upright']);
    assert.equal(mode, 'none');
  });

  test('a pull request publishes nothing, whatever its commits say', (t) => {
    const { mode } = plan(t, { event: 'pull_request', ref: 'refs/pull/7/merge', message: 'feat: new [release]' });
    assert.equal(mode, 'none');
  });
});

describe('manual runs', () => {
  test('build everything and publish nothing by default', (t) => {
    const { apps, mode } = plan(t, dispatch());
    assert.deepEqual(apps, ['MiniMe', 'Upright']);
    assert.equal(mode, 'none');
  });

  test('publish with the chosen bump when asked to', (t) => {
    const { apps, mode, bump } = plan(t, dispatch({ publish: true, bump: 'major' }));
    assert.deepEqual(apps, ['MiniMe', 'Upright']);
    assert.deepEqual([mode, bump], ['auto', 'major']);
  });

  test('can be limited to one app, in any capitalisation', (t) => {
    for (const app of ['MiniMe', 'minime']) {
      assert.deepEqual(plan(t, dispatch({ publish: true, app })).apps, ['MiniMe']);
    }
  });

  test('fail loudly when the app does not exist', (t) => {
    const { status, log } = plan(t, dispatch({ publish: true, app: 'MinMe' }));
    assert.notEqual(status, 0);
    assert.match(log, /::error::.*MinMe/);
  });

  // The input is described as "Publish a GitHub Release (otherwise build only)",
  // and GitHub lets you start a manual run from a tag as well as from a branch.
  test('publish nothing with publish switched off, even when started from a tag', (t) => {
    const { mode } = plan(t, { ...dispatch({ publish: false }), ...tag('v0.1.2') });
    assert.equal(mode, 'none');
  });

  test('build only the chosen app when started from a tag', (t) => {
    assert.deepEqual(plan(t, { ...dispatch({ app: 'minime' }), ...tag('v0.1.2') }).apps, ['MiniMe']);
  });

  // The next version, with the code of an old one in it.
  test('refuse to publish from a tag', (t) => {
    const { status, log, mode } = plan(t, { ...dispatch({ publish: true }), ...tag('v0.1.2') });
    assert.notEqual(status, 0);
    assert.match(log, /::error::.*v0\.1\.2/);
    assert.equal(mode, undefined);
  });

  test('package every extension and publish none, from a tag as from a branch', (t) => {
    const repo = { extensions: ['snap-vanish', 'tidy-tabs'] };
    for (const from of [{}, tag('snap-vanish-v0.1.0'), tag('v0.1.2')]) {
      assert.deepEqual(planExtensions(t, { event: 'workflow_dispatch', repo, ...from }), repo.extensions);
    }
    const { if: condition } = step(extensions.jobs.package, 'Attach to release');
    const github = { event_name: 'workflow_dispatch', ref: 'refs/tags/snap-vanish-v0.1.0' };
    assert.equal(evaluate(condition, { github }), false);
  });
});

describe('discovery', () => {
  test('a new app or extension is picked up without touching the workflows', (t) => {
    const repo = { apps: { MiniMe: '0.1.0', Upright: '0.1.2', Zen: '0.1.0' }, extensions: ['snap-vanish', 'tidy-tabs'] };
    assert.deepEqual(plan(t, { repo }).apps, ['MiniMe', 'Upright', 'Zen']);
    assert.deepEqual(planExtensions(t, { repo }), ['snap-vanish', 'tidy-tabs']);
  });

  test('an app that build.sh could not package stops the run before any Mac is started', (t) => {
    const checkout = new Checkout(t, { ...fixture(), 'apps/Zen/Sources/main.swift': '' });
    checkout.commit('feat: start on Zen');
    const { status, log } = checkout.runStep(
      step(release.jobs.plan, 'Work out what to build and whether to publish'), { inputs: {} }, eventEnv());
    assert.notEqual(status, 0);
    assert.match(log, /::error::.*Zen/);
  });
});

describe('publishing', () => {
  const planned = (outputs) => ({
    needs: { plan: { outputs } }, github: { ref: 'refs/heads/main' }, steps: { version: { outputs: { done: 'false' } } },
  });

  test('only a release run gets as far as publishing', () => {
    const { if: condition } = step(release.jobs.build, 'Publish GitHub Release');
    assert.equal(evaluate(condition, planned({ mode: 'none' })), false);
    assert.equal(evaluate(condition, planned({ mode: 'auto' })), true);
    assert.equal(evaluate(condition, planned({ mode: 'tag' })), true);
  });

  test('an empty list of apps starts no build', () => {
    assert.equal(evaluate(release.jobs.build.if, planned({ apps: '[]' })), false);
    assert.equal(evaluate(release.jobs.build.if, planned({ apps: '["MiniMe"]' })), true);
  });

  test('apps are published one after another, so they cannot race to create a tag', () => {
    const parallel = release.jobs.build.strategy['max-parallel'];
    assert.equal(evaluate(parallel, planned({ mode: 'auto' })), 1);
    assert.equal(evaluate(parallel, planned({ mode: 'tag' })), 1);
  });

  test('an extension is attached to a release on a tag and never otherwise', () => {
    const { if: condition } = step(extensions.jobs.package, 'Attach to release');
    assert.equal(evaluate(condition, { github: { ref: 'refs/tags/snap-vanish-v0.1.0' } }), true);
    assert.equal(evaluate(condition, { github: { ref: 'refs/heads/main' } }), false);
  });

  // "Tags and releases are exempt: cancelling half way would leave a release with
  // only some of its apps attached." When a run is queued GitHub reads
  // cancel-in-progress from that new run, not from the one already going, so what
  // counts is what the newcomer asks for.
  const { group, 'cancel-in-progress': cancel } = release.concurrency;
  const run = (github, inputs = {}) => ({ github: { ref: 'refs/heads/main', event: {}, ...github }, inputs });
  const push = (message, ref) => run({ event_name: 'push', event: { head_commit: { message } }, ...(ref && { ref }) });
  const manual = (inputs, ref) => run({ event_name: 'workflow_dispatch', ...(ref && { ref }) }, inputs);
  const shareAGroup = (a, b) => render(group, a) === render(group, b);
  const cancels = (newcomer, going) => shareAGroup(newcomer, going) && evaluate(String(cancel), newcomer);

  const newcomers = {
    'a push': push('docs: typo'),
    'a manual build': manual({ publish: false }),
    'another release': push('feat: more [release]'),
    'a manual release': manual({ publish: true }),
    'a tag': push('feat: more', 'refs/tags/minime-v9.9.9'),
  };
  const going = {
    'a release': push('feat: new [release]'),
    'a minor release': push('feat: new\n\n[release:minor]'),
    'a major release': push('feat!: new [release:major]'),
    'a manual release': manual({ publish: true }),
    'a release of a tag': push('feat: new', 'refs/tags/v1.2.3'),
  };
  for (const [what, underWay] of Object.entries(going)) {
    test(`nothing that arrives during ${what} cancels it`, () => {
      for (const [name, newcomer] of Object.entries(newcomers)) assert.ok(!cancels(newcomer, underWay), name);
      assert.ok(!cancels(manual({ publish: false }, 'refs/tags/v1.2.3'), underWay), 'a manual build of that tag');
    });
  }

  test('releases of main wait for each other, since each counts on from the last', () => {
    assert.ok(shareAGroup(going['a release'], newcomers['a manual release']));
    assert.ok(shareAGroup(going['a release'], newcomers['another release']));
  });

  test('a push still replaces the ordinary build before it', () => {
    assert.ok(cancels(push('docs: typo'), push('docs: another')));
    assert.ok(!shareAGroup(push('docs: typo'), push('docs: typo', 'refs/heads/other')));
  });
});
