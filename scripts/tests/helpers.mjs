// Runs the shell that CI runs, taken out of the workflow files, in a throwaway
// checkout. Nothing here talks to GitHub: the git remote is a bare repo next door,
// `gh` knows only the releases a test gives it, and other commands that would leave
// the machine are replaced by stubs.

import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));

const directoriesIn = (path) => readdirSync(join(ROOT, path), { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => entry.name);

/** The apps and extensions this repo has now, found the way CI finds them. */
export const APPS = directoriesIn('apps');
export const EXTENSIONS = directoriesIn('extensions');

/** A workflow file as an object. Ruby reads it, because macOS ships one with a
 *  YAML parser and this repo installs nothing. */
export function workflow(file) {
  const yaml = readFileSync(join(ROOT, '.github/workflows', file));
  const parsed = JSON.parse(execFileSync(
    'ruby', ['-EUTF-8', '-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.load(STDIN.read))'], { input: yaml }));
  parsed.on ??= parsed.true; // YAML 1.1 takes a bare `on` for a boolean
  return parsed;
}

export function step(job, name) {
  const found = job.steps.find((s) => s.name === name);
  if (!found) throw new Error(`no step called "${name}"; the workflow has: ${job.steps.map((s) => s.name).join(', ')}`);
  return found;
}

/** The value of a GitHub expression. Its operators are JavaScript's; a missing
 *  property is empty rather than an error, and a context the test forgot to
 *  supply is an error rather than empty. */
export function evaluate(expression, context) {
  const lookUp = (path) => {
    const [head, ...rest] = path.split('.');
    if (!(head in context)) throw new Error(`the workflow uses ${path}, which this test does not set`);
    return rest.reduce((value, key) => value?.[key], context[head]) ?? '';
  };
  const text = (value) => String(value).toLowerCase();
  const functions = {
    lookUp,
    startsWith: (s, prefix) => text(s).startsWith(text(prefix)),
    endsWith: (s, suffix) => text(s).endsWith(text(suffix)),
    contains: (all, part) => text(all).includes(text(part)),
    format: (template, ...values) => template.replace(/\{(\d+)\}/g, (_, i) => values[i]),
    fromJSON: JSON.parse,
  };
  const js = expression
    .replace(/^\s*\$\{\{|\}\}\s*$/g, '')
    .split(/('[^']*')/)
    .map((part, i) => (i % 2 ? part : part.replace(/\b[a-z_]+(\.[\w-]+)+/g, (path) => `lookUp('${path}')`)))
    .join('');
  return new Function(...Object.keys(functions), `return (${js});`)(...Object.values(functions));
}

/** Text with every `${{ expression }}` filled in, as the runner does before bash sees it. */
export const render = (text, context) =>
  text.replace(/\$\{\{.*?\}\}/g, (expression) => evaluate(expression, context));

/** Whether a push of this tag starts the workflow. */
export function startsOnTag(wf, tag) {
  return wf.on.push.tags.some((pattern) =>
    new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?]/g, '\\$&')).join('[^/]*')}$`).test(tag));
}

export const infoPlist = (version) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleShortVersionString</key>
    <string>${version}</string>
    <key>CFBundleVersion</key>
    <string>1</string>
</dict>
</plist>
`;

export const plistValue = (file, key) =>
  execFileSync('plutil', ['-extract', key, 'raw', '-o', '-', file], { encoding: 'utf8' }).trim();

/** A temporary directory holding a checkout, its remote, and a runner's scratch
 *  files. It has its own HOME and git config, so nothing of yours leaks in. */
export class Checkout {
  /** `files` maps paths to contents. `t` is the test, which takes the directory
   *  with it when it ends. */
  constructor(t, files = {}) {
    this.base = realpathSync(mkdtempSync(join(tmpdir(), 'healthbar-tooling-')));
    t.after(() => rmSync(this.base, { recursive: true, force: true }));
    this.dir = join(this.base, 'repo');
    for (const dir of ['repo', 'bin', 'home', 'tmp', 'runner']) mkdirSync(join(this.base, dir));
    for (const [path, contents] of Object.entries(files)) this.write(path, contents);
    this.releases = [];
    this.stub('gh', `
      cd '${this.base}'
      if [[ "$1 $2 $3 $4" == "api --paginate repos/harshagv/healthbar/releases --jq" ]]; then
        [[ -f releases.json ]] || echo '[]' > releases.json
        jq -r "$5" releases.json
      elif [[ "$1 $2 $4 $5 $6 $8" == "release download --repo harshagv/healthbar --pattern -O" ]]; then
        cat "releases/$3/$7" || { echo 'release not found' >&2; exit 1; }
      else
        echo "unexpected: gh $*" >&2; exit 2
      fi`);
  }

  /** Puts files on a release: a map from name to contents. */
  publish(tag, files, { draft = false } = {}) {
    for (const [name, contents] of Object.entries(files)) {
      mkdirSync(join(this.base, 'releases', tag), { recursive: true });
      writeFileSync(join(this.base, 'releases', tag, name), contents);
    }
    let release = this.releases.find(({ tag_name: name }) => name === tag);
    if (!release) this.releases.unshift(release = { tag_name: tag, assets: [] }); // newest first, like GitHub
    release.draft = draft;
    const names = new Set([...release.assets.map(({ name }) => name), ...Object.keys(files)]);
    release.assets = [...names].map((name) => ({ name }));
    writeFileSync(join(this.base, 'releases.json'), JSON.stringify(this.releases));
  }

  path(...parts) { return join(this.dir, ...parts); }
  read(path) { return readFileSync(this.path(path), 'utf8'); }
  write(path, contents) {
    mkdirSync(dirname(this.path(path)), { recursive: true });
    writeFileSync(this.path(path), contents);
  }

  /** Puts a command first in PATH, in place of the real one. */
  stub(name, script) {
    const path = join(this.base, 'bin', name);
    writeFileSync(path, `#!/bin/bash\n${script}\n`);
    chmodSync(path, 0o755);
  }

  get env() {
    return {
      PATH: `${join(this.base, 'bin')}:${process.env.PATH}`,
      HOME: join(this.base, 'home'),
      TMPDIR: join(this.base, 'tmp'),
      LANG: 'en_US.UTF-8',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
      GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
    };
  }

  /** Runs a command and reports how it went; a failure is a result, not an exception. */
  run(command, args, { env = {}, cwd = this.dir } = {}) {
    const { status, stdout, stderr } = spawnSync(command, args, {
      cwd, env: { ...this.env, ...env }, encoding: 'utf8', timeout: 60_000,
    });
    return { status, log: stdout + stderr };
  }

  git(...args) {
    const { status, log } = this.run('git', args);
    if (status !== 0) throw new Error(`git ${args.join(' ')}: ${log}`);
    return log.trim();
  }

  /** Commits everything on main, and tags it. */
  commit(message, tags = []) {
    if (!existsSync(this.path('.git'))) this.git('init', '--quiet', '--initial-branch=main');
    this.git('add', '--all');
    this.git('commit', '--quiet', '--allow-empty', '--message', message);
    for (const tag of tags) this.git('tag', tag);
  }

  /** Pushes main and its tags to a new bare repo, and has main track it. */
  addRemote() {
    const remote = join(this.base, 'origin.git');
    this.git('init', '--quiet', '--bare', '--initial-branch=main', remote);
    this.git('remote', 'add', 'origin', remote);
    this.git('push', '--quiet', '--tags', '--set-upstream', 'origin', 'main');
    return remote;
  }

  /** Runs a workflow step. `context` fills in its expressions; `env` is what the
   *  runner would have set. Returns the exit status, the log, and what the step
   *  wrote to GITHUB_OUTPUT and GITHUB_ENV. */
  runStep({ run, 'working-directory': cwd = '.' }, context, env = {}) {
    const file = (name) => join(this.base, 'runner', name);
    for (const name of ['output', 'env', 'summary']) writeFileSync(file(name), '');
    writeFileSync(file('step.sh'), render(run, context));
    const pairs = (name) => Object.fromEntries(readFileSync(file(name), 'utf8')
      .split('\n').filter(Boolean).map((line) => line.split(/=(.*)/s).slice(0, 2)));

    // `bash -e` is what the runner uses when a step names no shell.
    const result = this.run('bash', ['-e', file('step.sh')], {
      cwd: this.path(render(cwd, context)),
      env: {
        GITHUB_WORKSPACE: this.dir,
        GITHUB_OUTPUT: file('output'), GITHUB_ENV: file('env'), GITHUB_STEP_SUMMARY: file('summary'),
        ...env,
      },
    });
    return { ...result, output: pairs('output'), env: pairs('env') };
  }
}

/** What the runner tells a step about the event that started it. `attempt` is above
 *  one when somebody pressed "Re-run". */
export function eventEnv({ event = 'push', ref = 'refs/heads/main', attempt = 1 } = {}) {
  return {
    GITHUB_REPOSITORY: 'harshagv/healthbar',
    GITHUB_RUN_ATTEMPT: String(attempt),
    GITHUB_EVENT_NAME: event,
    GITHUB_REF: ref,
    GITHUB_REF_TYPE: ref.startsWith('refs/tags/') ? 'tag' : 'branch',
    GITHUB_REF_NAME: ref.replace(/^refs\/(heads|tags)\//, ''),
  };
}

/** A repo with these apps (name: version) and extensions, as the workflows see it. */
export function fixture({ apps = { MiniMe: '0.1.0', Upright: '0.1.2' }, extensions = ['snap-vanish'] } = {}) {
  return Object.fromEntries([
    ...Object.entries(apps).map(([name, version]) => [`apps/${name}/Resources/Info.plist`, infoPlist(version)]),
    ...extensions.map((name) => [`extensions/${name}/manifest.json`, '{}']),
  ]);
}
