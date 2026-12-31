// Runs inside the mock meeting page and plays two parts: a minimal meeting app
// (asks for camera and microphone, sends what it gets) and the other
// participants. They read every frame and every sound straight off the tracks
// being sent, so nothing between the extension and the encoder can hide a
// problem, and one clock (the page's) times everything.
(() => {
  'use strict';
  const COLUMNS = 40, ROWS = 30;   // the comparison grid of scene.mjs

  const streams = [];
  const film = [];                 // every frame sent
  const sound = [];                // the peak of every 10 ms of audio sent
  const sending = { video: null, audio: null };
  let screen = null;               // the frame the others are looking at

  // Room for 30, so that none is lost while the extension keeps the page busy.
  const chunksOf = (track) => new MediaStreamTrackProcessor({ track, maxBufferSize: 30 }).readable;

  async function eachChunk(readable, handle) {
    const reader = readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      handle(value);
      value.close();
    }
  }

  function tiles(pixels, width, height) {
    const sums = new Float32Array(COLUMNS * ROWS * 3), counts = new Float32Array(COLUMNS * ROWS);
    for (let y = 0, p = 0; y < height; y++) {
      const row = Math.floor((y * ROWS) / height) * COLUMNS;
      for (let x = 0; x < width; x++, p += 4) {
        const tile = row + Math.floor((x * COLUMNS) / width);
        counts[tile]++;
        for (let c = 0; c < 3; c++) sums[tile * 3 + c] += pixels[p + c];
      }
    }
    return Array.from(sums, (sum, i) => Math.round((sum / counts[Math.floor(i / 3)]) * 10) / 10);
  }

  function watch(track) {
    let ctx;
    eachChunk(chunksOf(track), (frame) => {
      if (track !== sending.video) return;
      const width = frame.displayWidth, height = frame.displayHeight;
      if (ctx?.canvas.width !== width || ctx?.canvas.height !== height) {
        ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
      }
      ctx.drawImage(frame, 0, 0);
      screen = ctx.canvas;
      const { data } = ctx.getImageData(0, 0, width, height);
      film.push({ at: performance.now(), width, height, tiles: tiles(data, width, height) });
    });
  }

  function listen(track) {
    eachChunk(chunksOf(track), (audio) => {
      if (track !== sending.audio) return;
      const samples = new Float32Array(audio.numberOfFrames);
      audio.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
      sound.push({ at: performance.now(), peak: samples.reduce((peak, v) => Math.max(peak, Math.abs(v)), 0) });
    });
  }

  window.meeting = {
    /** Asks for media the way any meeting app does; the result is the handle used below. */
    async open(constraints) {
      streams.push(await navigator.mediaDevices.getUserMedia(constraints));
      return streams.length - 1;
    },

    /**
     * Asks for media and then keeps no track of it, as a meeting may whose
     * tracks are in use somewhere: in a `<video>`, or in a worker that reads
     * them. What the others get is what comes out there.
     */
    async openAndForget(use, constraints) {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      webcam.tracks.length = 0;
      if (use === 'video') {
        const element = document.body.appendChild(document.createElement('video'));
        element.muted = true;
        element.srcObject = stream;
        await element.play();
        streams.push(element.captureStream());
        this.send(streams.length - 1);
        return;
      }
      const code = `const COLUMNS = ${COLUMNS}, ROWS = ${ROWS}; ${tiles}; ${eachChunk};
        onmessage = ({ data: { kind, readable } }) => eachChunk(readable, (chunk) => {
          if (kind === 'audio') {
            const samples = new Float32Array(chunk.numberOfFrames);
            chunk.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
            postMessage({ peak: samples.reduce((peak, v) => Math.max(peak, Math.abs(v)), 0) });
            return;
          }
          const width = chunk.displayWidth, height = chunk.displayHeight;
          const ctx = new OffscreenCanvas(width, height).getContext('2d');
          ctx.drawImage(chunk, 0, 0);
          postMessage({ width, height, tiles: tiles(ctx.getImageData(0, 0, width, height).data, width, height) });
        });`;
      const policy = trustedTypes.createPolicy('meeting-worker', { createScriptURL: (url) => url });
      const worker = window.reader = new Worker(policy.createScriptURL(URL.createObjectURL(new Blob([code]))));
      worker.onmessage = ({ data }) => (data.tiles ? film : sound).push({ at: performance.now(), ...data });
      sending.video = sending.audio = worker;
      for (const track of stream.getTracks()) {
        const readable = chunksOf(track);
        worker.postMessage({ kind: track.kind, readable }, [readable]);
      }
    },

    /** Sends an opened stream to the others, in place of what was sent before. */
    send(handle) {
      const [video] = streams[handle].getVideoTracks(), [audio] = streams[handle].getAudioTracks();
      if (video) { sending.video = video; watch(video); }
      if (audio) { sending.audio = audio; listen(audio); }
    },

    /** Camera off ('video'), or everything off when leaving. */
    stop(handle, kind) {
      for (const track of streams[handle].getTracks()) if (!kind || track.kind === kind) track.stop();
    },

    /** The app's own mute button. */
    mute(handle) {
      for (const track of streams[handle].getAudioTracks()) track.enabled = false;
    },

    /**
     * Gives the app a mute button that also answers to its key (Cmd/Ctrl+D), and
     * sends the microphone in one of the ways apps mute it. As `app` in the page.
     */
    async useMuteButton(how, { acceptsKeys = true } = {}) {
      const open = async () => (await navigator.mediaDevices.getUserMedia({ audio: true })).getAudioTracks()[0];
      const send = (track) => { sending.audio = track; listen(track); };
      let mic = await open(), gain = null;
      if (how === 'second track') mic = mic.clone();   // the first one goes on listening
      if (how === 'gain') {
        const ctx = new AudioContext(), out = ctx.createMediaStreamDestination();
        gain = ctx.createGain();
        ctx.createMediaStreamSource(new MediaStream([mic])).connect(gain).connect(out);
        send(out.stream.getAudioTracks()[0]);
      } else send(mic);
      for (const stream of streams) for (const track of stream.getAudioTracks()) track.stop();
      const app = (window.app = {
        muted: false,
        async click() {
          app.muted = !app.muted;
          if (gain) gain.gain.value = app.muted ? 0 : 1;
          else if (how !== 'closing') mic.enabled = !app.muted;
          else if (app.muted) { mic.stop(); sending.audio = null; }
          else send(mic = await open());
        },
      });
      document.addEventListener('keydown', (e) => {
        if (acceptsKeys && e.code === 'KeyD' && (e.metaKey || e.ctrlKey)) app.click();
      });
    },

    now: () => performance.now(),
    film: (since) => film.filter((frame) => frame.at > since),
    framesSince: (since) => film.length - film.findLastIndex((frame) => frame.at <= since) - 1,
    lastFrameAt: () => film.at(-1)?.at ?? -1,
    /** The app closed the microphone to mute you, and sends nothing in its place. */
    sendsNoSound: () => sending.audio === null,
    sound: (since) => sound.filter((chunk) => chunk.at > since),

    async screenshot() {
      if (!screen) return null;
      const png = await screen.convertToBlob({ type: 'image/png' });
      return btoa(String.fromCharCode(...new Uint8Array(await png.arrayBuffer())));
    },
  };
})();
