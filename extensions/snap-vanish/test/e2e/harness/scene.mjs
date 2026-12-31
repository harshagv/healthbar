// What the webcam points at: a painted room with someone sitting in it, and the
// arithmetic for telling pictures apart.
//
// The figure is crude, but MediaPipe's real segmenter takes it for a person:
// over 99% of it, and under 1% of the room. So one scene serves the tests that
// run the models and those that run without them.
import { closeSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { removeFolder, temporaryFolder } from './temporary.mjs';

export const WIDTH = 320;
export const HEIGHT = 240;
export const FPS = 30;
const SEAT = 160;   // where the person sits: the x of the middle of their head

// ------------------------------------------------------------ the pictures

const box = (left, top, width, height, colour) =>
  ({ colour, covers: (x, y) => x >= left && x < left + width && y >= top && y < top + height });
const oval = (cx, cy, rx, ry, colour) =>
  ({ colour, covers: (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1 });

function paint(name, shapes) {
  const rgb = new Uint8Array(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      rgb.set(shapes.findLast((shape) => shape.covers(x, y)).colour, (y * WIDTH + x) * 3);
    }
  }
  return { name, width: WIDTH, height: HEIGHT, rgb };
}

const BOOKS = [[140, 60, 50], [60, 100, 80], [180, 150, 80], [70, 80, 130], [150, 150, 145]];
const ROOM = [
  box(0, 0, WIDTH, HEIGHT, [188, 182, 168]),      // wall
  box(0, 208, WIDTH, 32, [120, 88, 62]),          // floor
  box(16, 24, 80, 96, [235, 235, 230]),           // window
  box(24, 32, 64, 80, [150, 190, 220]),
  box(224, 32, 88, 160, [96, 66, 44]),            // bookshelf
  ...[40, 92, 144].flatMap((shelf) => BOOKS.map((colour, i) => box(232 + i * 16, shelf, 12, 44, colour))),
  box(136, 64, 48, 56, [92, 122, 96]),            // behind the seat: a poster
  box(120, 152, 80, 56, [150, 112, 78]),          // and a sideboard
];

function person(x) {
  const skin = [224, 172, 138], shade = [196, 142, 110], hair = [58, 38, 28];
  return [
    oval(x, 244, 72, 92, [38, 62, 120]),          // shirt
    box(x - 16, 124, 33, 44, shade),              // neck
    oval(x, 90, 35, 47, hair),
    oval(x - 31, 102, 5, 9, shade),
    oval(x + 31, 102, 5, 9, shade),
    oval(x, 102, 28, 40, skin),                   // face
    oval(x, 64, 30, 15, hair),
    ...[x - 12, x + 12].flatMap((eye) => [
      box(eye - 6, 88, 13, 3, hair),
      oval(eye, 97, 6, 3, [240, 240, 240]),
      oval(eye, 97, 2, 3, [30, 24, 22]),
    ]),
    box(x - 1, 100, 3, 12, shade),
    oval(x, 122, 9, 3, [170, 88, 80]),
  ];
}

// The cards that in-page/scripted-hand.js reads as a hand.
const card = (colour) => box(SEAT - 8, 200, 16, 16, colour);

export const emptyRoom = paint('the empty room', ROOM);
export const fingersPressed = paint('you, fingers pressed', [...ROOM, ...person(SEAT), card([230, 40, 40])]);
export const fingersFlicked = paint('you, fingers flicked', [...ROOM, ...person(SEAT), card([40, 220, 40])]);

const people = new Map();
export function personAt(x = SEAT) {
  if (!people.has(x)) people.set(x, paint(x === SEAT ? 'you in your seat' : `you at ${x}`, [...ROOM, ...person(x)]));
  return people.get(x);
}

/** What the same webcam delivers when it is asked for a wider picture: the middle rows. */
export function widescreen(picture, height) {
  const from = ((picture.height - height) / 2) * picture.width * 3;
  return {
    name: `${picture.name}, in widescreen`,
    width: picture.width,
    height,
    rgb: picture.rgb.slice(from, from + height * picture.width * 3),
  };
}

// ----------------------------------------------------- telling them apart

/** Pictures of any size are compared on the same grid of averaged tiles. */
const COLUMNS = 40;
const ROWS = 30;

export function tilesOf({ width, height, rgb }) {
  const sums = new Float64Array(COLUMNS * ROWS * 3);
  const counts = new Float64Array(COLUMNS * ROWS);
  for (let y = 0; y < height; y++) {
    const row = Math.floor((y * ROWS) / height) * COLUMNS;
    for (let x = 0; x < width; x++) {
      const tile = row + Math.floor((x * COLUMNS) / width);
      counts[tile]++;
      for (let c = 0; c < 3; c++) sums[tile * 3 + c] += rgb[(y * width + x) * 3 + c];
    }
  }
  return sums.map((sum, i) => sum / counts[Math.floor(i / 3)]);
}

const errors = (a, b) => Array.from({ length: COLUMNS * ROWS }, (_, tile) =>
  Math.max(...[0, 1, 2].map((c) => Math.abs(a[tile * 3 + c] - b[tile * 3 + c]))));

/** How far apart two pictures are at their worst tile: 0 is identical, 255 black against white. */
export const difference = (a, b) => Math.max(...errors(a, b));

const EMPTY = tilesOf(emptyRoom);
const silhouette = errors(tilesOf(personAt()), EMPTY).map((error) => error > 40);
const average = (list) => list.reduce((sum, value) => sum + value, 0) / list.length;

/**
 * How strongly someone who sat in the seat still shows in what should be an
 * empty room: the average error inside their silhouette beyond the average
 * error everywhere else. Around 0 for a clean room, about 95 for the person.
 */
export function traceOfYou(tiles) {
  const error = errors(tiles, EMPTY);
  return average(error.filter((_, i) => silhouette[i])) - average(error.filter((_, i) => !silhouette[i]));
}

/** How much dust there is on each side of the body (tiles beyond colour noise, weighted by strength). */
export function dustBeside(tiles, noise) {
  const sides = { left: 0, right: 0 };
  errors(tiles, EMPTY).forEach((error, i) => {
    if (silhouette[i] || error <= noise) return;
    sides[i % COLUMNS < COLUMNS / 2 ? 'left' : 'right'] += error;
  });
  return sides;
}

/** One tile in the middle of the chest, the last part of you to dissolve. */
export const chestIsGone = (tiles) => {
  const chest = 25 * COLUMNS + 20;
  return errors(tiles, tilesOf(personAt()))[chest] > 40;
};

// --------------------------------------------------------------- the webcam

/** RGB to the 4:2:0 planes of a webcam frame (BT.601, limited range). */
function toYuv({ width, height, rgb }) {
  const luma = width * height;
  const out = Buffer.alloc(luma * 1.5);
  for (let i = 0; i < luma; i++) {
    const [r, g, b] = rgb.subarray(i * 3, i * 3 + 3);
    out[i] = Math.round(16 + 0.257 * r + 0.504 * g + 0.098 * b);
  }
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const [r, g, b] = [0, 1, 2].map((c) => average([0, 1, width, width + 1].map((next) => rgb[(y * width + x + next) * 3 + c])));
      const i = luma + (y / 2) * (width / 2) + x / 2;
      out[i] = Math.round(128 - 0.148 * r - 0.291 * g + 0.439 * b);
      out[i + luma / 4] = Math.round(128 + 0.439 * r - 0.368 * g - 0.071 * b);
    }
  }
  return out;
}

/**
 * The fake webcam: a Y4M file with a single frame. Chrome reads it again for
 * every frame it captures, so repainting the file changes what the camera sees
 * during a call, through Chrome's genuine capture path.
 */
export function createCamera() {
  const folder = temporaryFolder('camera');
  const file = join(folder, 'camera.y4m');
  const header = Buffer.from(`YUV4MPEG2 W${WIDTH} H${HEIGHT} F${FPS}:1 Ip A1:1 C420\nFRAME\n`);
  const fd = openSync(file, 'w');
  const frames = new Map();
  const show = (picture) => {
    if (!frames.has(picture)) frames.set(picture, toYuv(picture));
    writeSync(fd, frames.get(picture), 0, frames.get(picture).length, header.length);
  };
  writeSync(fd, header, 0, header.length, 0);
  show(emptyRoom);
  return {
    file,
    show,
    close() { closeSync(fd); removeFolder(folder); },
  };
}
