// A jointed hand that can be posed, turned, moved and photographed, so tests can
// describe what a hand does and get the 21 landmarks MediaPipe would report.
//
// The hand's own frame, in units of wrist → middle knuckle (about 9.5 cm):
//   x  across the palm toward the thumb
//   y  along the palm toward the fingers
//   z  out of the palm
import { seededRandom } from './world.mjs';

const rad = (deg) => (deg * Math.PI) / 180;
const mix = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => a.map((v, i) => mix(v, b[i], t));

const KNUCKLES = { index: [0.26, 0.97, 0], middle: [0, 1, 0], ring: [-0.22, 0.94, 0], pinky: [-0.42, 0.84, 0] };
const BONES = { index: [0.44, 0.26, 0.21], middle: [0.48, 0.29, 0.22], ring: [0.45, 0.28, 0.22], pinky: [0.35, 0.21, 0.2] };
const THUMB_BASE = [0.24, 0.22, 0.08];

/** Joints of one finger, bent toward the palm by the three angles in degrees. */
function finger(name, bend) {
  const joints = [KNUCKLES[name]];
  let angle = 0;
  for (let i = 0; i < 3; i++) {
    angle += rad(bend[i]);
    const [x, y, z] = joints[i];
    joints.push([x, y + BONES[name][i] * Math.cos(angle), z + BONES[name][i] * Math.sin(angle)]);
  }
  return joints;
}

/** Thumb from its base to wherever the tip is, bowed outward a little. */
function thumb(tip) {
  const elbow = [Math.max(THUMB_BASE[0], tip[0]) + 0.2, mix(THUMB_BASE[1], tip[1], 0.45), mix(THUMB_BASE[2], tip[2], 0.5)];
  const at = (t) => mix3(mix3(THUMB_BASE, elbow, t), mix3(elbow, tip, t), t);
  return [THUMB_BASE, at(0.45), at(0.75), tip];
}

const fingertip = (name, bend) => finger(name, bend)[3];
const beside = (p, d) => p.map((v, i) => v + d[i]);

/**
 * Bends are [knuckle, middle joint, end joint] in degrees. Landmarks sit inside
 * the fingertips, so two tips pressed together are still a finger's width
 * (~1.4 cm, 0.15) apart.
 */
const LOADED_MIDDLE = [50, 70, 30];
const PAD = [0.08, -0.11, -0.06];
export const POSES = {
  open:    { index: [5, 8, 5], middle: [5, 8, 5], ring: [5, 8, 5], pinky: [8, 10, 5], thumb: [0.86, 0.78, 0.15] },
  relaxed: { index: [20, 32, 15], middle: [25, 38, 18], ring: [30, 42, 20], pinky: [32, 42, 20], thumb: [0.55, 0.92, 0.35] },
  fist:    { index: [80, 95, 50], middle: [82, 98, 50], ring: [82, 98, 50], pinky: [80, 95, 50], thumb: [0.12, 0.8, 0.55] },
  /** Thumb and middle finger pressed together, about to snap. */
  loaded:  { index: [25, 40, 20], middle: LOADED_MIDDLE, ring: [70, 85, 45], pinky: [75, 85, 45], thumb: beside(fingertip('middle', LOADED_MIDDLE), PAD) },
  /** Just after: the middle finger has slapped the ball of the thumb. */
  snapped: { index: [25, 40, 20], middle: [90, 95, 40], ring: [75, 88, 45], pinky: [78, 88, 45], thumb: [0.3, 1.08, 0.55] },
  /** Thumb, index and middle holding something small: a pen, a cable, a point being made. */
  pinched: { index: [48, 62, 30], middle: LOADED_MIDDLE, ring: [45, 60, 30], pinky: [45, 60, 30], thumb: beside(fingertip('middle', LOADED_MIDDLE), PAD) },
  /** Wrapped around a mug. */
  mug:     { index: [45, 55, 30], middle: [45, 55, 30], ring: [45, 55, 30], pinky: [45, 55, 30], thumb: [0.6, 0.62, 0.75] },
  /** Curved over a keyboard. */
  typing:  { index: [28, 45, 25], middle: [30, 48, 25], ring: [30, 45, 25], pinky: [28, 40, 22], thumb: [0.42, 0.88, 0.42] },
};

const FINGERS = ['index', 'middle', 'ring', 'pinky'];

export function blend(a, b, t) {
  const pose = { thumb: mix3(a.thumb, b.thumb, t) };
  for (const f of FINGERS) pose[f] = mix3(a[f], b[f], t);
  return pose;
}

/** Turns the hand: roll in the picture plane, yaw side to side, pitch toward the lens. */
function turn([x, y, z], { roll = 0, yaw = 0, pitch = 0 }) {
  const [cr, sr, cy, sy, cp, sp] = [roll, yaw, pitch].flatMap((a) => [Math.cos(rad(a)), Math.sin(rad(a))]);
  [x, z] = [x * cy + z * sy, z * cy - x * sy];
  [y, z] = [y * cp - z * sp, z * cp + y * sp];
  return [x * cr - y * sr, y * cr + x * sr, z];
}

/** How far the lens is from the wrist, in hand-lengths (~60 cm). */
const LENS = 6;

/**
 * Photographs a hand.
 *
 * `at` is where the wrist is and `size` how long wrist → knuckle is, both as
 * fractions of the picture's height. MediaPipe reports x as a fraction of the
 * picture's width and y of its height, so in a wide picture the two are not
 * the same length; `aspect` is width / height.
 */
export function landmarks(pose, { at = [0.5, 0.6], size = 0.2, aspect = 1, left = false, ...angles } = {}) {
  const points = [[0, 0, 0], ...thumb(pose.thumb), ...FINGERS.flatMap((f) => finger(f, pose[f]))];
  return points.map((p) => {
    const [x, y, z] = turn(left ? [-p[0], p[1], p[2]] : p, angles);
    const k = (LENS / (LENS - z)) * size;
    return { x: (at[0] * aspect + x * k) / aspect, y: at[1] - y * k, z: (-z * size) / aspect };
  });
}

/** Landmarks are never perfectly still; `amount` is relative to the hand's size. */
export function jitter(amount, seed = 1) {
  const random = seededRandom(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  return (lm, size, aspect = 1) =>
    lm.map((p) => ({ x: p.x + (gauss() * amount * size) / aspect, y: p.y + gauss() * amount * size, z: p.z }));
}

const ease = (t) => t * t * (3 - 2 * t);

/** Pose at time `t` along [[ms, pose], …], easing from each one to the next. */
export function poseAt(keys, t) {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, b] = keys[i];
    if (t < t1) {
      const [t0, a] = keys[i - 1];
      return blend(a, b, ease((t - t0) / (t1 - t0)));
    }
  }
  return keys.at(-1)[1];
}

/** Reach, press for a quarter of a second, flick, let the hand drop. */
export const snapping = ({ flickAt = 450, press = 250, flick = 10 } = {}) => [
  [flickAt - press - 200, POSES.relaxed],
  [flickAt - press, POSES.loaded],
  [flickAt, POSES.loaded],
  [flickAt + flick, POSES.snapped],
  [flickAt + flick + 250, POSES.snapped],
  [flickAt + flick + 600, POSES.relaxed],
];
