// Drives the installed Chrome through the DevTools protocol over a pipe:
// no dependency to install, and no debugging port that anything else could use.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { removeFolder, temporaryFolder } from './temporary.mjs';

// CHROME_PATH is taken at its word: a typo must not quietly test another Chrome.
const { CHROME_PATH } = process.env;
const CHROME = (CHROME_PATH ? [CHROME_PATH] : [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
]).find((path) => existsSync(path));

/**
 * The person running this is probably on a laptop with a real webcam, with
 * their own Chrome open. So launchChrome() takes a camera picture and nothing
 * else: there is no parameter through which a test could add, drop or override
 * a flag.
 */
const SAFETY = [
  '--headless=new',                         // no window, no Dock icon
  '--use-fake-device-for-media-stream',     // never the real camera or microphone
  '--use-fake-ui-for-media-stream',         // ...and no permission prompt for them
  '--mute-audio',
  '--use-mock-keychain',                    // no keychain prompt
  '--host-resolver-rules=MAP * ~NOTFOUND',  // no network: no name resolves
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--no-first-run',
  '--no-default-browser-check',
];

const ANSWER_WITHIN = 20_000;

export const chromeIsMissing = !CHROME && (CHROME_PATH
  ? `there is no Chrome at CHROME_PATH (${CHROME_PATH})`
  : 'Google Chrome is not installed (set CHROME_PATH if it lives somewhere unusual)');

export async function launchChrome({ cameraFile }) {
  const profile = temporaryFolder('profile');
  const child = spawn(CHROME, [
    ...SAFETY,
    `--user-data-dir=${profile}`,           // never the owner's profile
    `--use-file-for-fake-video-capture=${cameraFile}`,
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',  // allows Extensions.loadUnpacked
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const [, , , toChrome, fromChrome] = child.stdio;

  const waiting = new Map();
  const listeners = new Set();
  let lastId = 0;
  let exited = false;

  const finished = new Promise((resolve) => child.once('exit', () => {
    exited = true;
    for (const { reject } of waiting.values()) reject(new Error('Chrome exited'));
    waiting.clear();
    resolve();
  }));
  toChrome.on('error', () => {});   // a write that races the exit; `finished` reports it

  let buffered = '';
  fromChrome.setEncoding('utf8');
  fromChrome.on('data', (text) => {
    const messages = (buffered + text).split('\0');
    buffered = messages.pop();
    for (const message of messages.map((m) => JSON.parse(m))) {
      const call = waiting.get(message.id);
      if (!call) { for (const listener of listeners) listener(message); continue; }
      waiting.delete(message.id);
      if (message.error) call.reject(new Error(`${call.method}: ${message.error.message}`));
      else call.resolve(message.result);
    }
  });

  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      if (exited) { reject(new Error('Chrome exited')); return; }
      const id = ++lastId;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`Chrome did not answer ${method} within ${ANSWER_WITHIN / 1000} s`));
      }, ANSWER_WITHIN);
      const settle = (how) => (value) => { clearTimeout(timer); how(value); };
      waiting.set(id, { method, resolve: settle(resolve), reject: settle(reject) });
      toChrome.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }

  // If the test process ends early, take our own Chrome down with it. This is
  // the child we spawned; no other process is ever looked up or signalled.
  const killChrome = () => child.kill('SIGKILL');
  process.prependOnceListener('exit', killChrome);   // before its profile is removed

  async function close() {
    if (!exited) send('Browser.close').catch(() => {});
    const giveUp = setTimeout(killChrome, 3000);
    await finished;
    clearTimeout(giveUp);
    toChrome.destroy();
    fromChrome.destroy();
    process.removeListener('exit', killChrome);
    removeFolder(profile);
  }

  return {
    send,
    close,
    /** Calls `listener` with every event; returns a function that stops it. */
    on(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
