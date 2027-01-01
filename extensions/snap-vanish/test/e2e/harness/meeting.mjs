// A real Chrome with the extension installed, a webcam the test can repaint,
// and a mock meeting page that reports what the other participants get.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromeIsMissing, launchChrome } from './chrome.mjs';
import { modelsAreMissing, stageExtension } from './extension.mjs';
import { createCamera, difference, emptyRoom, FPS, personAt, tilesOf } from './scene.mjs';
import { removeFolder } from './temporary.mjs';

export const MEET = 'https://meet.google.com/abc-defg-hij';

/**
 * What the README says Meet enforces: scripts may come from blob: URLs, but no
 * script sink accepts a plain string. Taken from there and from the comments
 * in content.js, not recorded from the live site.
 */
const MEET_POLICY = [
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: https:",
  "object-src 'none'",
  "require-trusted-types-for 'script'",
].join('; ');

const inPage = (name) => readFileSync(new URL(`in-page/${name}`, import.meta.url), 'utf8');
const MEETING_PAGE = `<!doctype html><title>Mock meeting</title><link rel="icon" href="data:,"><body>
<script>${inPage('meeting-page.js')}</script>`;
const WEBCAM_SPY = inPage('webcam-spy.js');

/** Scaling and colour conversion alone put the worst tile up to 7 levels off. */
export const SAME_PICTURE = 10;

/** E2E_PICTURES=<folder> keeps a picture of what the others saw when a test fails. */
const PICTURES = process.env.E2E_PICTURES;

/** For the `skip` option of a suite: false, or the reason it cannot run here. */
export const cannotRun = ({ models }) => chromeIsMissing || (models && modelsAreMissing);

/** Polls until `probe` returns something truthy, and returns that. */
export async function until(what, probe, within = 25_000) {
  const deadline = Date.now() + within;
  for (;;) {
    const result = await probe();
    if (result) return result;
    if (Date.now() > deadline) assert.fail(`gave up waiting until ${what}`);
    await sleep(30);
  }
}

/** models: 'shipped', or one of the stand-ins of extension.mjs. */
export async function openBrowser({ models = 'shipped', installed = true } = {}) {
  const camera = createCamera();
  const folder = stageExtension(models);
  const chrome = await launchChrome({ cameraFile: camera.file });
  let extension = null;   // { origin, worker } once installed

  // ---------------------------------------------------------- pages in general

  async function attach(targetId) {
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
    const errors = [];
    const trouble = [];   // pictures the extension could not process, and sent on as they were
    const contexts = [];
    chrome.on(({ sessionId: from, method, params }) => {
      if (from !== sessionId) return;
      if (method === 'Runtime.executionContextCreated') contexts.push(params.context);
      if (method === 'Runtime.consoleAPICalled' && params.type === 'warning') {
        const text = params.args.map((arg) => arg.description ?? arg.value).join(' ');
        if (/\] (a picture|a camera) could not/.test(text)) trouble.push(text);
      }
      if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
      if (method === 'Runtime.consoleAPICalled' && params.type === 'error') errors.push(params.args.map((arg) => arg.description ?? arg.value).join(' '));
    });
    const send = (method, params) => chrome.send(method, params, sessionId);
    await send('Runtime.enable');   // also reports what went wrong before we attached

    async function run(contextId, fn, args) {
      const { result, exceptionDetails } = await send('Runtime.evaluate', {
        expression: `(${fn})(...${JSON.stringify(args)})`,
        contextId, awaitPromise: true, returnByValue: true, userGesture: true,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    }

    return {
      targetId, sessionId, send, errors, trouble,
      /** Runs a function in the page, with the page's own globals. */
      evaluate: (fn, ...args) => run(undefined, fn, args),
      /** The same in the extension's isolated world, next to its content script. */
      evaluateInExtension: (fn, ...args) =>
        run(contexts.findLast((context) => context.origin === extension.origin).id, fn, args),
      /** Presses the extension's keyboard shortcut for real, with this tab in front. */
      async pressShortcut() {
        const mac = process.platform === 'darwin';
        const key = { key: 'Y', code: 'KeyY', windowsVirtualKeyCode: 89, nativeVirtualKeyCode: mac ? 16 : 89, modifiers: (mac ? 4 : 2) | 8 };
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
      },
    };
  }

  const findTarget = (what, matches) => until(what, async () =>
    (await chrome.send('Target.getTargets', { filter: [{}] })).targetInfos.find(matches));

  /** Opens a tab in front of the others, and closes it when the test is over. */
  async function openTab(t, beforeClosing = () => {}) {
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
    const tab = await attach(targetId);
    t?.after(async () => {
      await beforeClosing(tab);
      await chrome.send('Target.closeTarget', { targetId });
      // The extension survives such a picture. That must not hide it from a test.
      assert.deepEqual(tab.trouble, [], 'pictures could not be processed');
    });
    return tab;
  }

  // --------------------------------------------------------------- extension

  /** "Load unpacked". Doing it again reloads the extension, as an update would. */
  async function install() {
    const { id } = await chrome.send('Extensions.loadUnpacked', { path: folder });
    const origin = `chrome-extension://${id}`;
    const previous = extension?.worker.targetId;
    const { targetId } = await findTarget('the service worker starts', (target) =>
      target.type === 'service_worker' && target.url.startsWith(origin) && target.targetId !== previous);
    extension = { origin, worker: await attach(targetId) };   // staying attached also keeps it awake
    await until('the service worker can use chrome.*', () => inWorker(() => !!globalThis.chrome?.tabs && !!chrome.storage));
  }

  const inWorker = (fn, ...args) => extension.worker.evaluate(fn, ...args);

  async function openPopup(t) {
    await inWorker(() => chrome.action.openPopup());
    const { targetId } = await findTarget('the popup opens', (target) =>
      target.type === 'page' && target.url === `${extension.origin}/src/popup/popup.html`);
    const popup = await attach(targetId);
    const close = async () => {
      await chrome.send('Target.closeTarget', { targetId }).catch(() => {});
      await until('the popup closes', async () =>
        !(await chrome.send('Target.getTargets')).targetInfos.some((target) => target.targetId === targetId));
    };
    t.after(close);

    const read = (property, selector) => popup.evaluate((p, s) => document.querySelector(s)[p], property, selector);
    // Until its first status arrives the popup shows whatever the bare HTML
    // says, with every button enabled, and then everything moves down a bit.
    await until('the popup has asked for the status', async () => !/^Checking/.test(await read('textContent', '#status')));

    const mouse = (type, x, y) => popup.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 });
    /** The middle of an element on screen. Throws if a mouse could not reach it there. */
    const middleOf = (selector) => popup.evaluate((s) => {
      const element = document.querySelector(s);
      element.scrollIntoView({ block: 'nearest' });
      const box = element.getBoundingClientRect();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      if (!element.contains(document.elementFromPoint(x, y))) throw new Error(`${s} is hidden or covered`);
      return { x, y, width: box.width };
    }, selector);

    return {
      ...popup,
      close,
      read,
      middleOf,
      mouse,
      async click(selector) {
        const { x, y } = await middleOf(selector);
        await mouse('mousePressed', x, y);
        await mouse('mouseReleased', x, y);
      },
      /** The popup refreshes itself every 1.5 s; this waits for it to say so. */
      async says(pattern) {
        let text;
        await until(`the popup says ${pattern}`, async () => pattern.test(text = await read('textContent', '#status')), 5000)
          .catch(() => assert.match(text, pattern));
        return text;
      },
    };
  }

  // ----------------------------------------------------------------- meeting

  /** Every https page is the mock meeting, answered right here: nothing goes to the network. */
  async function serveMeetingPages(page) {
    chrome.on(({ sessionId, method, params }) => {
      if (sessionId !== page.sessionId || method !== 'Fetch.requestPaused') return;
      page.send('Fetch.fulfillRequest', {
        requestId: params.requestId,
        responseCode: 200,
        responseHeaders: [
          { name: 'content-type', value: 'text/html; charset=utf-8' },
          { name: 'content-security-policy', value: MEET_POLICY },
        ],
        body: Buffer.from(MEETING_PAGE).toString('base64'),
      }).catch(() => {});   // the tab may be gone by now
    });
    await page.send('Page.enable');
    await page.send('Fetch.enable', { patterns: [{ urlPattern: 'https://*/*' }] });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: WEBCAM_SPY });
  }

  /** The last line of defence, should a future Chrome ignore one of the safety flags. */
  async function refuseRealDevices(page) {
    const names = await page.evaluate(async () =>
      (await navigator.mediaDevices.enumerateDevices()).map((device) => device.label));
    if (names.includes(camera.file) && names.every((name) => name === camera.file || /^Fake /.test(name))) return;
    throw new Error(`Refusing to go on: Chrome offers real devices (${JSON.stringify(names)})`);
  }

  /** Opens a tab in front, with you in your seat and the camera still off. */
  async function openMeeting(t, { url = MEET, settings = {} } = {}) {
    camera.show(personAt());
    if (extension) {
      // Every test starts from the defaults, but with the shortest dust the popup offers.
      await inWorker(async (values) => {
        await chrome.storage.sync.clear();
        await chrome.storage.local.clear();
        await chrome.storage.local.set(values);
      }, { dustDurationMs: 400, ...settings });
    }
    const page = await openTab(t, (tab) => PICTURES && !t.passed && savePicture(tab, t.name));
    await serveMeetingPages(page);
    await page.send('Page.navigate', { url });
    await until('the meeting page loads', () => page.evaluate(() => !!window.meeting));
    await refuseRealDevices(page);
    const tabId = extension && await inWorker(async () =>
      (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id);
    return meetingIn(page, tabId, (message) => inWorker((id, m) => chrome.tabs.sendMessage(id, m).catch(() => null), tabId, message));
  }

  /** A meeting you have joined, with your empty room already captured. */
  async function joinCall(t, options) {
    const meeting = await openMeeting(t, options);
    const stream = await meeting.join();
    await meeting.ready();
    await meeting.captureEmptyRoom();
    return { meeting, stream };
  }

  function meetingIn(page, tabId, tellExtension) {
    const { evaluate } = page;
    /** What the popup asks for. Used to know when to go on, never as the result of a test. */
    const status = () => tellExtension({ type: 'sv:status' });

    const meeting = {
      ...page,
      status,
      ready: () => until('the extension is ready', async () => (await status())?.ready),
      async modelsReady() {
        const { mlError } = await until('the models are loaded or given up on', async () => {
          const s = await status();
          return (s?.mlReady || s?.mlError) && s;
        });
        assert.equal(mlError, null, 'the models did not start');
      },

      // ---- the meeting app

      /** Asks for media. Nothing is sent to the others yet. */
      async open(constraints) {
        const handle = await evaluate((c) => window.meeting.open(c), constraints);
        return {
          send: () => evaluate((h) => window.meeting.send(h), handle),
          mute: () => evaluate((h) => window.meeting.mute(h), handle),
          turnCameraOff: () => evaluate((h) => window.meeting.stop(h, 'video'), handle),
          leave: () => evaluate((h) => window.meeting.stop(h), handle),
        };
      },

      /** Joins with camera and microphone on. */
      async join(constraints = { video: true, audio: true }) {
        const stream = await meeting.open(constraints);
        await stream.send();
        return stream;
      },

      /** The webcam and microphone tracks Chrome handed out, before the extension got hold of them. */
      webcam: () => evaluate(() => ({
        frames: window.webcam.frames,
        live: window.webcam.tracks.filter((track) => track.readyState === 'live').map((track) => track.kind),
      })),

      /** What the toolbar button says while this tab is in front. */
      badge: () => inWorker((id) => chrome.action.getBadgeText({ tabId: id }), tabId),

      // ---- you

      /**
       * Reloads the page, and waits until it is there. `joining` with these
       * constraints, it asks for camera and microphone as early as it can.
       */
      async reload({ joining, crashed = false } = {}) {
        const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
          window.reloaded = true;
          addEventListener('DOMContentLoaded', async () => {
            const wanted = ${JSON.stringify(joining ?? null)};
            if (wanted) { meeting.send(await meeting.open(wanted)); window.joined = true; }
          });` });
        if (crashed) {
          page.send('Page.crash').catch(() => {});   // never answered
          await sleep(500);
        } else {
          await evaluate(() => { window.reloaded = false; });
        }
        await page.send('Page.reload');
        await until('the page is back', () => evaluate((join) => window.reloaded && !!window.meeting && (!join || !!window.joined), !!joining).catch(() => false));
        await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
      },

      snap: () => page.pressShortcut(),

      /**
       * Snap, and wait until the last speck of dust is gone. A speck lives for
       * up to 76 frames, and its last ones are too faint to be seen from here,
       * so an empty room in the picture does not mean that it is over yet.
       */
      async vanish() {
        const since = await meeting.now();
        await meeting.snap();
        const { dustDurationMs } = await inWorker(() => chrome.storage.local.get('dustDurationMs'));
        const frames = 80 + Math.ceil((dustDurationMs / 1000) * FPS);
        await until('the dust has settled', () => evaluate((s, n) => window.meeting.framesSince(s) > n, since, frames));
        await meeting.othersSee(emptyRoom);
      },

      /** "Capture empty room" counts down from 5 s, which most tests have no use for. */
      skipCountdown: () => page.evaluateInExtension(() => { SV.CAPTURE_COUNTDOWN_MS = 0; }),

      /** Out of the picture, "Capture empty room", back to your seat. */
      async captureEmptyRoom() {
        await meeting.skipCountdown();
        camera.show(emptyRoom);
        await meeting.othersSee(emptyRoom);
        assert.deepEqual(await tellExtension({ type: 'sv:capture-plate' }), { ok: true });
        camera.show(personAt());
        await meeting.othersSee(personAt());
      },

      /**
       * From now on, records every address contacted by the page, its workers
       * (that is where the models run) and the extension's service worker.
       */
      async watchNetwork() {
        const contacted = [];
        const sessions = new Set([page.sessionId, extension.worker.sessionId]);
        const watch = (sessionId) => { sessions.add(sessionId); return chrome.send('Network.enable', {}, sessionId); };
        chrome.on(({ sessionId, method, params }) => {
          if (!sessions.has(sessionId)) return;
          if (method === 'Network.requestWillBeSent') contacted.push(params.request.url);
          if (method === 'Network.webSocketCreated') contacted.push(params.url);
          if (method === 'Target.attachedToTarget') {
            watch(params.sessionId).then(() => chrome.send('Runtime.runIfWaitingForDebugger', {}, params.sessionId)).catch(() => {});
          }
        });
        await page.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
        await Promise.all([...sessions].map(watch));
        return () => contacted.filter((url) => !/^(chrome-extension|blob|data):/.test(url));
      },

      // ---- the other participants

      openAndForget: (use, constraints = { video: true, audio: true }) =>
        evaluate((...args) => window.meeting.openAndForget(...args), use, constraints),
      async collectGarbage() {
        for (let i = 0; i < 4; i++) {
          await page.send('HeapProfiler.collectGarbage');
          await sleep(300);
        }
      },
      useMuteButton: (how, options = {}) => evaluate((...args) => window.meeting.useMuteButton(...args), how, options),
      now: () => evaluate(() => window.meeting.now()),
      film: (since) => evaluate((s) => window.meeting.film(s), since),

      /**
       * Frames the others got for every frame the webcam delivered. A busy
       * machine drops a few now and then; an extension that is too slow, or
       * asleep, drops them all the time. So the best second counts: out of
       * `tries` at most, and no more of them once there is `enough`.
       */
      async shareOfFramesReceived({ enough, tries }) {
        let best = 0;
        for (let i = 0; i < tries && best <= enough; i++) {
          const since = await meeting.now();
          const { frames: before } = await meeting.webcam();
          await sleep(1000);
          const delivered = (await meeting.webcam()).frames - before;
          assert.ok(delivered > 5, 'control: the webcam itself kept delivering');
          best = Math.max(best, (await meeting.film(since)).length / delivered);
        }
        return best;
      },

      lastFrame: async () => (await meeting.film(await evaluate(() => window.meeting.lastFrameAt()) - 1)).at(-1),

      /**
       * Waits until the others get this picture, `forFrames` in a row. Patience
       * is counted in frames, so a busy machine makes a test slow, not wrong.
       */
      async othersSee(picture, { tolerance = SAME_PICTURE, forFrames = 1, withinFrames = 150 } = {}) {
        const wanted = tilesOf(picture);
        let since = await evaluate(() => window.meeting.lastFrameAt()) - 1;
        let last = null, matching = 0, seen = 0, frozenFrom = Date.now();
        while (seen < withinFrames && Date.now() - frozenFrom < 4000) {
          for (const frame of await meeting.film(since)) {
            matching = difference(frame.tiles, wanted) <= tolerance ? matching + 1 : 0;
            if (matching === forFrames) return frame;
            last = frame;
            since = frame.at;
            seen++;
            frozenFrom = Date.now();
          }
          await sleep(30);
        }
        const standstill = seen < withinFrames ? ' and no new frame for 4 s' : '';
        return assert.fail(`the others should see ${picture.name}, but they got ${describe(last, wanted)}${standstill}`);
      },

      /** The loudest thing they hear in the next while; the fake microphone beeps twice a second. */
      async othersHear() {
        const since = await meeting.now();
        const { peak } = await until('1.2 s of sound was sent', () => evaluate((from) => {
          if (window.meeting.sendsNoSound()) return performance.now() - from > 1200 && { peak: 0 };
          const heard = window.meeting.sound(from);
          return heard.length >= 120 && { peak: Math.max(...heard.map((chunk) => chunk.peak)) };
        }, since));
        return peak;
      },
    };
    return meeting;
  }

  if (installed) await install();
  return {
    camera,
    install,
    inWorker,
    openPopup,
    openMeeting,
    joinCall,
    /** Another tab in front, as when you look something up during a call. */
    openAnotherTab: (t) => openTab(t),
    async close() {
      await chrome.close();
      camera.close();
      removeFolder(folder);
    },
  };
}

const BLACK = tilesOf(emptyRoom).fill(0);

/** Says in words what a frame shows, for the message of a failed test. */
function describe(frame, wanted) {
  if (!frame) return 'nothing at all';
  const looksLike = (tiles) => difference(frame.tiles, tiles) <= SAME_PICTURE;
  if (looksLike(BLACK)) return 'a black picture';
  if (looksLike(tilesOf(personAt()))) return 'you, sitting in your seat';
  if (looksLike(tilesOf(emptyRoom))) return 'the empty room';
  return `something that is up to ${Math.round(difference(frame.tiles, wanted))} of 255 levels off`;
}

async function savePicture(page, testName) {
  const png = await page.evaluate(() => window.meeting.screenshot());
  if (!png) return;
  mkdirSync(PICTURES, { recursive: true });
  writeFileSync(join(PICTURES, `${testName.replace(/[^a-z0-9]+/gi, '-').slice(0, 100)}.png`), Buffer.from(png, 'base64'));
}
