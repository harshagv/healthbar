// What the meeting gets when it asks for the camera, and what becomes of the
// real camera and microphone behind it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { read, settle } from './support/world.mjs';
import { Call, difference } from './support/call.mjs';

/** The devices the browser opened because the meeting asked. */
const realTracks = (call, kind) =>
  call.page.opened.filter((o) => o.by === 'page').flatMap((o) => o.tracks).filter((t) => t.kind === kind);

const outgoing = (stream) => stream.getVideoTracks()[0].source;

describe('the stream the meeting gets', () => {
  test('has our picture in the size and speed of the camera, and the real microphone', async () => {
    const call = new Call({ camera: { width: 96, height: 54, frameRate: 24 } });
    const stream = await call.openCamera();
    assert.equal(stream.getTracks().length, 2);
    assert.notEqual(stream.getVideoTracks()[0], realTracks(call, 'video')[0]);
    assert.deepEqual([outgoing(stream).width, outgoing(stream).height], [96, 54]);
    assert.equal(stream.getVideoTracks()[0].getSettings().frameRate, 24);
    assert.equal(stream.getAudioTracks()[0], realTracks(call, 'audio')[0]);
  });

  test('has no sound when none was asked for', async () => {
    const stream = await new Call().openCamera({ video: true });
    assert.deepEqual(stream.getTracks().map((t) => t.kind), ['video']);
  });

  test('is the real one when only the microphone was asked for', async () => {
    const call = new Call();
    assert.equal(await call.openCamera({ audio: true }), call.page.opened[0].stream);
  });

  test('is ours too when the meeting goes through the prototype', async () => {
    const call = new Call();
    const { MediaDevices, navigator } = call.page.main.self;
    const stream = await MediaDevices.prototype.getUserMedia.call(navigator.mediaDevices, { video: true });
    assert.notEqual(stream.getVideoTracks()[0], realTracks(call, 'video')[0]);
  });

  test('comes from a getUserMedia that still looks like the browser\'s own', () => {
    const { self } = new Call().page.main;
    assert.match(String(self.navigator.mediaDevices.getUserMedia), /openDevices/);
  });

  test('is wrapped once even if the script runs twice in a page', async () => {
    const call = new Call();
    const before = call.page.main.self.navigator.mediaDevices.getUserMedia;
    call.page.main.self.eval(read('src/page/shim.js'));
    assert.equal(call.page.main.self.navigator.mediaDevices.getUserMedia, before);
  });
});

/** From now on no canvas can be drawn on. Returns how to put that right again. */
function breakCanvases(call) {
  const { document } = call.page.main.self;
  const { createElement } = document;
  document.createElement = (tag) => { const el = createElement(tag); if (tag === 'canvas') el.getContext = () => null; return el; };
  return () => { document.createElement = createElement; };
}

describe('when something of ours goes wrong', () => {
  test('while you are gone, the meeting is refused the camera rather than shown you', async () => {
    const call = await Call.joinAndCapture();
    assert.equal((await call.toggle()).ok, true);
    await call.runUntilStill();
    breakCanvases(call);
    await assert.rejects(call.page.getUserMedia(), (e) => e.name === 'NotReadableError');
    assert.equal(realTracks(call, 'video').at(-1).readyState, 'ended');
  });

  test('a meeting that got the real camera keeps you from vanishing, and you are told why', async () => {
    const call = await Call.joinAndCapture();
    const repair = breakCanvases(call);
    const plain = await call.page.getUserMedia({ video: true });
    repair();
    assert.match((await call.toggle()).reason, /without Snap Vanish/);
    plain.getTracks().forEach((track) => track.stop());
    await call.run(100);
    assert.equal((await call.toggle()).ok, true);
  });

  test('a refused camera is refused to the meeting in the same words', async () => {
    const call = new Call();
    const refusal = new DOMException('Permission denied', 'NotAllowedError');
    call.page.openDevices = () => Promise.reject(refusal);
    await assert.rejects(call.openCamera(), (e) => e === refusal);
  });

  for (const [what, breakIt] of Object.entries({
    'a canvas that cannot be captured': (canvas) => { canvas.captureStream = () => { throw new Error('no capture'); }; },
    'a canvas that cannot be drawn on': (canvas) => { canvas.getContext = () => null; },
  })) {
    test(`${what} leaves the meeting with the real camera`, async () => {
      const call = new Call();
      const { document } = call.page.main.self;
      const { createElement } = document;
      document.createElement = (tag) => { const el = createElement(tag); if (tag === 'canvas') breakIt(el); return el; };
      const stream = await call.openCamera();
      assert.equal(stream.getVideoTracks()[0], realTracks(call, 'video')[0]);
      assert.equal(stream.getAudioTracks()[0], realTracks(call, 'audio')[0]);
    });
  }

  test('the meeting is not kept waiting by a camera that is slow to send its first picture', async () => {
    // Chrome does not settle play() until a picture arrives.
    const call = new Call();
    const { document } = call.page.main.self;
    const { createElement } = document;
    document.createElement = (tag) => { const el = createElement(tag); if (tag === 'video') el.play = () => new Promise(() => {}); return el; };
    let answered = false;
    call.openCamera().then(() => { answered = true; });
    await call.run(3000);
    assert.equal(answered, true, 'getUserMedia has not answered after 3 s');
  });
});

describe('the old getUserMedia, with callbacks', () => {
  const old = (call) => new Promise((resolve, reject) => {
    call.page.main.self.navigator.webkitGetUserMedia({ video: true, audio: true }, resolve, reject);
  });

  test('hands out our picture too', async () => {
    const call = new Call();
    call.stream = await old(call);
    assert.notEqual(call.stream.getVideoTracks()[0], realTracks(call, 'video')[0]);
    await call.run(500);
    assert.equal(difference(call.picture, call.camera.picture()), 0);
  });

  test('neither shows you nor lets you be heard while you are gone', async () => {
    const call = await Call.joinAndCapture();
    assert.equal((await call.toggle()).ok, true);
    await call.runUntilStill();
    call.stream = await old(call);
    await call.run(500);
    assert.equal(call.showsYou, false);
    assert.equal(call.hears(), false);
  });

  test('passes a refusal on', async () => {
    const call = new Call();
    const refusal = new DOMException('Permission denied', 'NotAllowedError');
    call.page.openDevices = () => Promise.reject(refusal);
    await assert.rejects(old(call), (e) => e === refusal);
  });
});

for (const [what, helperFrame] of [['a frame of the page that opens', true], ['a page that is reloaded', false]]) describe(`${what} while you are gone`, () => {
  /** Asks for camera and microphone at once; `after` ms later it is told that you are gone. */
  const open = (after) => {
    const call = new Call({ helperFrame });
    call.extension.hello = () => new Promise((resolve) => call.clock.setTimeout(() => resolve({ visible: false }), after));
    const opened = call.openCamera().then(() => { call.openedAt = call.clock.now; });
    return Object.assign(call, { opened, askedAt: call.clock.now });
  };

  test('gets nothing before it knows, and then neither shows you nor lets you be heard', async () => {
    const call = open(400);
    await call.run(300);
    assert.equal(call.openedAt, undefined);
    await call.run(200);
    await call.opened;
    for (let i = 0; i < 5; i++) {
      assert.equal(call.showsYou, false);
      assert.equal(call.hears(), false);
      await call.run(200);
    }
  });

  test('does not wait longer than three seconds for an answer', async () => {
    const call = open(60_000);
    await call.run(3100);
    assert.ok(call.openedAt - call.askedAt <= 3000, `${call.openedAt - call.askedAt} ms`);
    await call.run(200);
    assert.equal(call.showsYou, true, 'the call must not wait for an answer that never comes');
    assert.equal(call.hears(), true);
  });

  test('hides you as soon as an answer comes that took even longer', async () => {
    const call = open(4000);
    await call.run(4200);
    assert.equal(call.showsYou, false);
    assert.equal(call.hears(), false);
  });
});

describe('the real camera', () => {
  test('leaves nothing of ours behind when it is off', async () => {
    const call = await Call.join();
    const [video] = call.page.elements.filter((el) => 'srcObject' in el);
    assert.deepEqual(video.srcObject.getTracks().map((track) => track.kind), ['video'], 'holds on to the microphone');
    call.stream.getTracks().forEach((track) => track.stop());
    assert.equal(video.srcObject, null);
    assert.deepEqual(call.page.elements, []);
    // Chrome keeps its own stream for a long time, and everything that hangs on it.
    assert.deepEqual(call.page.opened[0].stream.getTracks(), []);
  });

  test('goes on until the last copy the meeting made of its picture is stopped', async () => {
    const call = await Call.join();
    const [track] = call.stream.getVideoTracks();
    const copy = track.clone();
    track.stop();
    call.camera.person = { x: 0.2 };
    await call.run(500);
    assert.equal(difference(copy.source.pixels, call.camera.picture()), 0);
    copy.stop();
    assert.equal(realTracks(call, 'video')[0].readyState, 'ended');
  });

  test('is switched off, light and all, when the meeting stops its video', async () => {
    const call = await Call.join();
    call.stream.getVideoTracks()[0].stop();
    assert.equal(realTracks(call, 'video')[0].readyState, 'ended');
    assert.equal(call.stream.getVideoTracks()[0].readyState, 'ended');
    assert.ok(call.hears(), 'only the video was stopped');
  });

  test('takes the meeting\'s video with it when it is unplugged, so the meeting can say so', async () => {
    const call = await Call.join();
    realTracks(call, 'video')[0].unplug();
    await call.run(500);
    assert.equal(call.stream.getVideoTracks()[0].readyState, 'ended', 'the meeting still thinks the camera is running');
  });

  test('stays in the call when a second one, opened for a preview, is closed again', async () => {
    const call = await Call.join();
    const preview = await call.page.getUserMedia({ video: true });
    await call.run(500);
    preview.getTracks().forEach((t) => t.stop());
    call.camera.person = { x: 0.2 };
    await call.run(500);
    assert.equal(call.stream.getVideoTracks()[0].readyState, 'live');
    assert.equal(difference(call.picture, call.camera.picture()), 0, 'the picture in the call has stopped moving');
  });
});

describe('the microphone, while you are gone', () => {
  const vanish = async (call) => { assert.equal((await call.toggle()).ok, true); await call.runUntilStill(); };

  test('is silent, and live again when you are back', async () => {
    const call = await Call.joinAndCapture();
    await vanish(call);
    assert.equal(call.hears(), false);
    await vanish(call);
    assert.equal(call.hears(), true);
  });

  test('is silent on every stream the meeting opened', async () => {
    const call = await Call.joinAndCapture();
    const second = await call.page.getUserMedia({ audio: true });
    await vanish(call);
    assert.equal(call.hears([...call.stream.getAudioTracks(), ...second.getAudioTracks()]), false);
  });

  test('is silent on the copies the meeting made of it', async () => {
    const call = await Call.joinAndCapture();
    const copies = [call.stream.getAudioTracks()[0].clone(), ...call.stream.clone().getAudioTracks()];
    await vanish(call);
    assert.equal(call.hears(copies), false, 'a cloned track is still sending your voice');
  });

  test('is silent on one the meeting opens only then', async () => {
    const call = await Call.joinAndCapture();
    await vanish(call);
    const late = await call.page.getUserMedia({ audio: true });
    await settle();
    assert.equal(call.hears(late.getAudioTracks()), false, 'switching microphones while gone puts you back on air');
  });

  test('stays muted when you come back, if you had muted it in the meeting before', async () => {
    const call = await Call.joinAndCapture();
    call.stream.getAudioTracks()[0].enabled = false;
    await vanish(call);
    await vanish(call);
    assert.equal(call.hears(), false, 'coming back switched on a microphone you had muted yourself');
  });

  test('stays silent whatever the meeting, or a frame embedded in it, does', async () => {
    const call = await Call.joinAndCapture();
    await vanish(call);
    const [track] = call.stream.getAudioTracks();
    track.enabled = false;
    track.enabled = true;
    assert.equal(track.enabled, true, 'the meeting does not get back what it set');
    assert.equal(call.hears(), false);
    call.page.post({ channel: '__snapvanish', dir: 'ext->page', type: 'state', payload: { gone: false, muted: false } }, {});
    await call.run(100);
    assert.equal(call.hears(), false, 'an embedded frame put you on air');
  });

  test('stays muted when you come back, if you muted it in the meeting while you were gone', async () => {
    const call = await Call.joinAndCapture();
    await vanish(call);
    call.stream.getAudioTracks()[0].enabled = false;
    await vanish(call);
    assert.equal(call.hears(), false);
  });

  test('reads as the meeting left it, also after the meeting stopped it', async () => {
    const call = await Call.joinAndCapture();
    await vanish(call);
    const [track] = call.stream.getAudioTracks();
    assert.equal(track.enabled, true);
    track.stop();
    await call.run(100);
    assert.equal(track.enabled, true, 'the next microphone would be opened muted');
  });
});
