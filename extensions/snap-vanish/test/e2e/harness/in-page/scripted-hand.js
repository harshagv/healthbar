// Appended to the vendored MediaPipe bundle, in place of its hand model only.
//
// A drawing cannot fool the real hand model, so in these tests the person holds
// up a coloured card instead and this reports the hand the card stands for.
// Everything around it is the shipped code: the worker, the gesture detector,
// the click confirmation and the vanish itself.
export const HandLandmarker = {
  async createFromOptions() {
    const hand = (thumbTip, middleTip) => {
      const points = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.8 }));
      points[0] = { x: 0.5, y: 0.9 };   // wrist
      points[9] = { x: 0.5, y: 0.7 };   // middle knuckle
      points[4] = thumbTip;
      points[12] = middleTip;
      return { landmarks: [points] };
    };
    const pressed = hand({ x: 0.55, y: 0.55 }, { x: 0.56, y: 0.55 });
    const flicked = hand({ x: 0.55, y: 0.55 }, { x: 0.5, y: 0.78 });

    const ctx = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    return {
      detectForVideo(picture) {
        ctx.drawImage(picture, 160, 208, 1, 1, 0, 0, 1, 1);   // the middle of the card, see scene.mjs
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        if (r > 180 && g < 90 && b < 90) return pressed;
        if (g > 180 && r < 90 && b < 90) return flicked;
        return { landmarks: [] };
      },
    };
  },
};
