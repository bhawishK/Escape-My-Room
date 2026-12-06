/**
 * Hand and head gestures on the headset page (#156). Immersive Web SDK gives the hand joints and
 * pinches; the poses and head motions the visiting interactions need are read here, from joint
 * positions in metres.
 */
import { rayForward } from '../grab';
import type { Position, Rotation } from '../protocol';

/** WebXR hand joints by name, where the frame gave a pose for them. */
export type HandJoints = Partial<Record<XRHandJoint, Position>>;

export type HandPose = 'pinch' | 'point' | 'open-palm' | 'fist' | 'none';

const FINGERS = ['index-finger', 'middle-finger', 'ring-finger', 'pinky-finger'] as const;
/**
 * A finger is extended when its tip is this many times farther from the wrist than its knuckle:
 * about 1.9 straight, about 1 curled under the palm.
 */
const EXTENDED_RATIO = 1.4;

const distance = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Whether the finger is straight, curled, or not seen this frame (null). */
function extended(joints: HandJoints, finger: typeof FINGERS[number]): boolean | null {
  const wrist = joints.wrist;
  const knuckle = joints[`${finger}-phalanx-proximal`];
  const tip = joints[`${finger}-tip`];
  if (!wrist || !knuckle || !tip) return null;
  return distance(wrist, tip) > EXTENDED_RATIO * distance(wrist, knuckle);
}

/** The thumb and index tips touch when closer than this, in metres. */
const PINCH_METRES = 0.02;

/** The pose the hand makes now. A pinch wins over what the other fingers do. */
export function handPose(joints: HandJoints): HandPose {
  const thumb = joints['thumb-tip'];
  const indexTip = joints['index-finger-tip'];
  if (thumb && indexTip && distance(thumb, indexTip) < PINCH_METRES) return 'pinch';
  const straight = FINGERS.map(finger => extended(joints, finger));
  if (straight.every(finger => finger === true)) return 'open-palm';
  const [index, ...others] = straight;
  if (index === true && others.every(finger => finger === false)) return 'point';
  // All four curled. A finger the frame did not see is not counted as curled.
  if (straight.every(finger => finger === false)) return 'fist';
  return 'none';
}

/** Where a hand pinches: between its thumb tip and index tip, or null when either is unseen. */
export function pinchPoint(joints: HandJoints): Position | null {
  const thumb = joints['thumb-tip'];
  const index = joints['index-finger-tip'];
  if (!thumb || !index) return null;
  return { x: (thumb.x + index.x) / 2, y: (thumb.y + index.y) / 2, z: (thumb.z + index.z) / 2 };
}

/**
 * A hand counts as held up when its wrist is no more than this far below the head, in metres:
 * about chest height. A relaxed hand at the side is curled like a fist, and is well below it.
 */
export const RAISED_BELOW_HEAD_METRES = 0.45;

/**
 * Whether the hand is held up, from its wrist and the head in the same space, with +y up. Not
 * known, and so not raised, when either was not seen this frame.
 */
export function raised(wrist: Position | undefined, head: Position | null): boolean {
  return Boolean(wrist && head && wrist.y >= head.y - RAISED_BELOW_HEAD_METRES);
}

/**
 * Which way the back of a hand faces (#337), as a unit vector, from its wrist and the knuckles of
 * its index and little fingers; null when any of them was not seen. A left hand's index is on its
 * thumb's side, the right as a right hand's is, so the two hands' sums turn opposite ways.
 */
export function backOfHand(joints: HandJoints, handedness: XRHandedness): Position | null {
  const wrist = joints.wrist;
  const index = joints['index-finger-phalanx-proximal'];
  const pinky = joints['pinky-finger-phalanx-proximal'];
  if (!wrist || !index || !pinky) return null;
  const a = { x: index.x - wrist.x, y: index.y - wrist.y, z: index.z - wrist.z };
  const b = { x: pinky.x - wrist.x, y: pinky.y - wrist.y, z: pinky.z - wrist.z };
  const sign = handedness === 'right' ? -1 : 1;
  const back = {
    x: sign * (a.y * b.z - a.z * b.y),
    y: sign * (a.z * b.x - a.x * b.z),
    z: sign * (a.x * b.y - a.y * b.x),
  };
  const length = Math.hypot(back.x, back.y, back.z);
  return length > 1e-9 ? { x: back.x / length, y: back.y / length, z: back.z / length } : null;
}

/** A wrist checked like a watch is within this reach of the eyes, in metres. */
export const WATCH_REACH_METRES = 0.75;

/**
 * How squarely the back of a wrist faces the eyes (#337), as checking a watch: 1 straight at
 * them, 0 side on, -1 away. A wrist not raised in front, within reach, counts as away (-1);
 * null when the wrist, its back or the head was not seen.
 */
export function watchFacing(wrist: Position | null, back: Position | null, head: Position | null): number | null {
  if (!wrist || !back || !head) return null;
  const toEyes = { x: head.x - wrist.x, y: head.y - wrist.y, z: head.z - wrist.z };
  const reach = Math.hypot(toEyes.x, toEyes.y, toEyes.z);
  if (!raised(wrist, head) || reach > WATCH_REACH_METRES || reach < 1e-9) return -1;
  return (back.x * toEyes.x + back.y * toEyes.y + back.z * toEyes.z) / reach;
}

/** A fist mutes once held this long, and again only this long after it last did, in milliseconds. */
export const FIST_HOLD_MS = 800;
export const FIST_COOLDOWN_MS = 1500;

/** What the mute gesture needs to know about one hand this frame. */
export interface FistHand {
  pose: HandPose;
  wrist: Position | null;
  /** Pinching, or carrying an object: a busy hand is not asking to mute. */
  busy: boolean;
}

/**
 * Whether a hand is making the mute gesture this frame (#177): a fist, held up, by a hand that
 * is not pinching or carrying anything. Holding it for `FIST_HOLD_MS` is what mutes.
 */
export function fistHeldUp(hands: readonly FistHand[], head: Position | null): boolean {
  return hands.some(hand => hand.pose === 'fist' && !hand.busy && raised(hand.wrist ?? undefined, head));
}

/** How to unmute from inside VR, for the line in the headset: by hand, or on a controller. */
export function unmuteHint(mode: 'hands' | 'controllers' | 'none'): string {
  return mode === 'controllers' ? 'press B or Y' : 'pinch Unmute on the wrist menu\'s Drill tab';
}

/**
 * Lets a pose through once it has been held `holdMs`, so a hand passing through it does nothing.
 * It then fires again only after it is let go and `cooldownMs` has passed since it fired.
 */
export class GestureGate<T extends string> {
  private pose: T | null = null;
  private since = 0;
  private fired = false;
  private firedAt = -Infinity;

  constructor(private readonly options: { holdMs: number; cooldownMs: number }) {}

  /** This frame's pose, `'none'` for none, at `now` milliseconds: the pose when it fires, else null. */
  update(pose: T | 'none', now: number): T | null {
    if (pose === 'none') {
      this.pose = null;
      return null;
    }
    if (pose !== this.pose) {
      this.pose = pose;
      this.since = now;
      this.fired = false;
    }
    if (this.fired || now - this.since < this.options.holdMs || now - this.firedAt < this.options.cooldownMs) return null;
    this.fired = true;
    this.firedAt = now;
    return pose;
  }
}

/** A head turn back the other way counts once the head has come back this far, in degrees. */
const SWING_DEGREES = 8;
/** Two turns back within this long are a nod or a shake. */
const NOD_WINDOW_MS = 1200;
/**
 * A nod's or a shake's swings are quick and keep coming back to the same place: a turn back counts
 * only within this long of the one before, and only if it ends this near where the one before last
 * did. Looking around turns the head back too, but slowly, or somewhere new each time (seen as
 * false "No (shake)" in the Quest test run of 2026-11-23).
 */
const SWING_MS = 450;
const RETURN_DEGREES = 10;

/** Turns of one angle back the other way: a nod is two of them in the head's tilt. */
class Swings {
  /** The angle last seen, and the same angle counted on past ±180° so a turn never wraps. */
  private last: number | null = null;
  private angle = 0;
  /** The farthest point of the current move, and its way: 1 up or left, -1 down or right, 0 none yet. */
  private extreme = 0;
  private direction = 0;
  /** When each counted turn back happened, and where it turned. */
  private turns: number[] = [];
  /** When the move under way began, and where each turn of this series turned. */
  private movedAt = 0;
  private turnedAt: number[] = [];

  /** The angle now, in degrees: how many times it turned back within the window. */
  update(degrees: number, now: number): number {
    this.turns = this.turns.filter(at => now - at <= NOD_WINDOW_MS);
    if (this.last === null) {
      this.last = degrees;
      this.angle = this.extreme = degrees;
      return this.turns.length;
    }
    // The shortest way from the last angle, so 179° to -179° is 2°, not -358°.
    this.angle += ((degrees - this.last + 540) % 360) - 180;
    this.last = degrees;
    const moved = this.angle - this.extreme;
    if (Math.sign(moved) === this.direction) {
      // Still going the same way: the far point follows the head.
      this.extreme = this.angle;
    } else if (Math.abs(moved) >= SWING_DEGREES) {
      // Back the other way far enough; the first move only sets the way. A slow turn back, or
      // one that doesn't come back to where the one before last turned, starts a new series.
      if (this.direction !== 0) {
        const quick = now - this.movedAt <= SWING_MS;
        const before = this.turnedAt.length >= 2 ? this.turnedAt[this.turnedAt.length - 2] : null;
        const returns = before === null || Math.abs(this.extreme - before) <= RETURN_DEGREES;
        if (quick && returns) {
          this.turns.push(now);
          this.turnedAt.push(this.extreme);
        } else {
          this.turns = [];
          this.turnedAt = [this.extreme];
        }
      } else {
        this.turnedAt = [this.extreme];
      }
      this.direction = Math.sign(moved);
      this.extreme = this.angle;
      this.movedAt = now;
    }
    return this.turns.length;
  }

  clear(): void {
    this.last = null;
    this.direction = 0;
    this.turns = [];
    this.turnedAt = [];
  }
}

/**
 * Yes and no from the head: nodding down and up twice, or shaking side to side three times; each
 * quick, around the same place.
 */
export class HeadNods {
  private readonly tilt = new Swings();
  private readonly turn = new Swings();

  /** The head's orientation at `now` milliseconds: yes or no when one is made, else null. */
  update(orientation: Rotation, now: number): 'yes' | 'no' | null {
    const forward = rayForward(orientation);
    const pitch = Math.asin(Math.max(-1, Math.min(1, forward.y))) * 180 / Math.PI;
    const yaw = Math.atan2(-forward.x, -forward.z) * 180 / Math.PI;
    const nodded = this.tilt.update(pitch, now) >= 2;
    const shook = this.turn.update(yaw, now) >= 3;
    if (!nodded && !shook) return null;
    this.tilt.clear();
    this.turn.clear();
    return nodded ? 'yes' : 'no';
  }
}

/** How long the gaze has rested on one object, and whether it has just rested long enough. */
export class Dwell {
  private target: string | null = null;
  private since = 0;
  private started = false;

  constructor(private readonly ms: number) {}

  /** What the gaze is on at `now` milliseconds, or null for nothing. */
  update(target: string | null, now: number): { target: string | null; progress: number; started: boolean } {
    if (target !== this.target) {
      this.target = target;
      this.since = now;
      this.started = false;
    }
    if (target === null) return { target, progress: 0, started: false };
    const progress = Math.min(1, (now - this.since) / this.ms);
    const starts = progress >= 1 && !this.started;
    if (starts) this.started = true;
    return { target, progress, started: starts };
  }
}
