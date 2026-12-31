// Just enough of a 2D canvas to see what the extension paints: real pixels,
// nearest-neighbour scaling and source-over blending, nothing else.

export class FakeImageData {
  constructor(width, height, data = new Uint8ClampedArray(width * height * 4)) {
    this.width = width;
    this.height = height;
    this.data = data;
  }
}

class FakeContext2D {
  fillStyle = '#000';

  constructor(canvas) { this.canvas = canvas; }

  createImageData(w, h) { return new FakeImageData(w, h); }

  getImageData(x0, y0, w, h) {
    const out = new FakeImageData(w, h);
    const { width, height, pixels } = this.canvas;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x + x0 >= width || y + y0 >= height) continue;
        const from = ((y + y0) * width + x + x0) * 4;
        out.data.set(pixels.subarray(from, from + 4), (y * w + x) * 4);
      }
    }
    return out;
  }

  putImageData(image, x0, y0) {
    const { width, height, pixels } = this.canvas;
    for (let y = 0; y < image.height && y + y0 < height; y++) {
      for (let x = 0; x < image.width && x + x0 < width; x++) {
        const from = (y * image.width + x) * 4;
        pixels.set(image.data.subarray(from, from + 4), ((y + y0) * width + x + x0) * 4);
      }
    }
  }

  fillRect(x0, y0, w, h) {
    if (this.fillStyle !== '#000') throw new Error(`fake canvas cannot fill with ${this.fillStyle}`);
    const { width, height, pixels } = this.canvas;
    for (let y = Math.max(0, y0); y < Math.min(height, y0 + h); y++) {
      for (let x = Math.max(0, x0); x < Math.min(width, x0 + w); x++) {
        pixels.set([0, 0, 0, 255], (y * width + x) * 4);
      }
    }
  }

  drawImage(source, x0, y0, w = source.width, h = source.height) {
    const { width, height, pixels } = this.canvas;
    const sw = source.videoWidth ?? source.width, sh = source.videoHeight ?? source.height;
    const from = source.pixels;
    for (let y = 0; y < h; y++) {
      const ty = y + y0;
      if (ty < 0 || ty >= height) continue;
      const sy = Math.floor((y * sh) / h);
      for (let x = 0; x < w; x++) {
        const tx = x + x0;
        if (tx < 0 || tx >= width) continue;
        const s = (sy * sw + Math.floor((x * sw) / w)) * 4;
        const d = (ty * width + tx) * 4;
        if (from[s + 3] === 0) continue;
        if (from[s + 3] === 255) {
          for (let c = 0; c < 4; c++) pixels[d + c] = from[s + c];
          continue;
        }
        const a = from[s + 3] / 255, under = (pixels[d + 3] / 255) * (1 - a), all = a + under;
        for (let c = 0; c < 3; c++) pixels[d + c] = (from[s + c] * a + pixels[d + c] * under) / all;
        pixels[d + 3] = all * 255;
      }
    }
  }
}

export class FakeCanvas {
  #width; #height; #context = null;

  constructor(width = 300, height = 150) {
    this.#width = width;
    this.#height = height;
    this.#clear();
  }

  #clear() { this.pixels = new Uint8ClampedArray(this.#width * this.#height * 4); }

  get width() { return this.#width; }
  get height() { return this.#height; }
  // Assigning either one blanks a canvas, even to the size it already has.
  set width(v) { this.#width = v; this.#clear(); }
  set height(v) { this.#height = v; this.#clear(); }

  getContext(kind) {
    if (kind !== '2d') return null;
    return (this.#context ??= new FakeContext2D(this));
  }
}
