// Runs before the extension's own script, so it sees the streams Chrome really
// hands out. This is how a test knows that the webcam itself was released, and
// how many frames it delivered, as a control for what the others received.
(() => {
  'use strict';
  const getUserMedia = MediaDevices.prototype.getUserMedia;
  // `slowStart`: how long a webcam opened from now on takes to send its first picture, ms.
  const webcam = (window.webcam = { tracks: [], frames: 0, slowStart: 0 });

  async function count(track) {
    // The buffer is for a page that is too busy to count: frames then wait here
    // instead of going missing, so that a slow extension cannot hide behind it.
    const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 30 }).readable.getReader();
    for (;;) {
      const { value: frame, done } = await reader.read();
      if (done) return;
      frame.close();
      webcam.frames++;
    }
  }

  function startSlowly(stream) {
    const slow = new MediaStreamTrackGenerator({ kind: 'video' });
    const [track] = stream.getVideoTracks();
    setTimeout(() => new MediaStreamTrackProcessor({ track }).readable.pipeTo(slow.writable), webcam.slowStart);
    return new MediaStream([slow, ...stream.getAudioTracks()]);
  }

  MediaDevices.prototype.getUserMedia = async function (constraints) {
    const stream = await getUserMedia.call(this, constraints);
    webcam.tracks.push(...stream.getTracks());
    stream.getVideoTracks().forEach(count);
    return webcam.slowStart && stream.getVideoTracks().length ? startSlowly(stream) : stream;
  };
})();
