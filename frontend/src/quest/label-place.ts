/**
 * Where a label stands over an object's top (#378, #379), facing the commander: its width grows
 * with the distance from the eye, so it reads the same size near and far, at life size and in the
 * dollhouse, and a second label (`row` 1) stands clear above the first.
 */
import type { Position } from '../protocol';

/** Labels' width per metre from the eye, within these. */
const WIDTH_PER_METRE = 0.3;
const LEAST_WIDTH = 0.12;
const MOST_WIDTH = 1.2;
/** The gap between an object's top and its label, at most this. */
const ABOVE = 0.04;
/** How far the eye is taken to be when it isn't known. */
const UNKNOWN_AWAY = 2;

/** A label is six times as wide as it is tall. */
export const LABEL_ASPECT = 6;

/** The label's centre and width over `top`, an object's top centre, for an eye at `eye`; `row` 1 stacks above row 0. */
export function labelAbove(top: Position, eye: Position | null, row = 0): { position: Position; width: number } {
  const away = eye ? Math.hypot(eye.x - top.x, eye.y - top.y, eye.z - top.z) : UNKNOWN_AWAY;
  const width = Math.min(MOST_WIDTH, Math.max(LEAST_WIDTH, away * WIDTH_PER_METRE));
  const height = width / LABEL_ASPECT;
  const y = top.y + height / 2 + ABOVE * Math.min(1, away) + row * height * 1.25;
  return { position: { x: top.x, y, z: top.z }, width };
}
