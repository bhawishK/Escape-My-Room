import { expect, test } from '@playwright/test';
import { looksToTake } from '../src/quest/dollhouse';
import { BUTTON_WIDTH, PALM_HOLD_MS, PalmToggle, wristChoice, wristMenu } from '../src/quest/wrist-menu';
import type { Position } from '../src/protocol';

// #204, redesigned in #277: two tabs, Drill and Room, with bigger buttons, shown on an open left palm.

function close(actual: Position | undefined, expected: Position): void {
  expect(actual).toBeDefined();
  expect(actual!.x).toBeCloseTo(expected.x, 5);
  expect(actual!.y).toBeCloseTo(expected.y, 5);
  expect(actual!.z).toBeCloseTo(expected.z, 5);
}

const HAND = { x: 0, y: 1, z: -0.4 };

test('the two tabs sit side by side at the top, Drill on the left, with Exit VR small in the corner', () => {
  const menu = wristMenu(HAND, 0, 'drill');
  close(menu.tabs.drill, { x: -0.065, y: 1.315, z: -0.4 });
  close(menu.tabs.room, { x: 0.065, y: 1.315, z: -0.4 });
  close(menu.buttons.exit, { x: 0.175, y: 1.315, z: -0.4 });
  expect(BUTTON_WIDTH.exit).toBeLessThan(BUTTON_WIDTH.cancel);
  // Facing left (-x), the person's right is -z.
  close(wristMenu(HAND, Math.PI / 2, 'drill').tabs.drill, { x: 0, y: 1.315, z: -0.4 + 0.065 });
  expect(wristChoice(menu, { x: 0.09, y: 1.32, z: -0.4 })).toEqual({ kind: 'tab', tab: 'room' });
});

test('the Drill tab has the big fire button and Call off, Hold to speak and Mute, and Guiding only while guiding', () => {
  const drill = wristMenu(HAND, 0, 'drill', { pieces: 3, objects: 2 });
  expect(drill.pieces).toEqual([]);
  close(drill.buttons.fire, { x: -0.06, y: 1.2, z: -0.4 });
  close(drill.buttons.cancel, { x: 0.08, y: 1.2, z: -0.4 });
  close(drill.buttons.speak, { x: -0.11, y: 1.13, z: -0.4 });
  close(drill.buttons.mute, { x: 0.11, y: 1.13, z: -0.4 });
  expect(drill.buttons.guide).toBeUndefined();
  expect(drill.buttons.make).toBeUndefined();
  // The fire button is the biggest, and every button about twice the old 7 cm.
  expect(Math.max(...Object.values(BUTTON_WIDTH))).toBe(BUTTON_WIDTH.fire);
  expect(BUTTON_WIDTH.speak).toBeGreaterThanOrEqual(0.1);
  close(wristMenu(HAND, 0, 'drill', { guiding: true }).buttons.guide, { x: 0, y: 1.13, z: -0.4 });
  // The room's objects in a row below.
  expect(drill.objects).toHaveLength(2);
  close(drill.objects[0], { x: -0.05, y: 1.075, z: -0.4 });
});

test('the Room tab has the catalogue, Hold to speak, Make it and Floor, and Move and Resize for a chosen piece', () => {
  const room = wristMenu(HAND, 0, 'room', { pieces: 3, objects: 2 });
  expect(room.objects).toEqual([]);
  expect(room.pieces).toHaveLength(3);
  close(room.pieces[0], { x: -0.08, y: 1.2, z: -0.4 });
  close(room.buttons.speak, { x: -0.11, y: 1.13, z: -0.4 });
  close(room.buttons.make, { x: 0, y: 1.13, z: -0.4 });
  close(room.buttons.floor, { x: 0.11, y: 1.13, z: -0.4 });
  expect(room.buttons.fire).toBeUndefined();
  expect(room.buttons.move).toBeUndefined();
  const chosen = wristMenu(HAND, 0, 'room', { chosenPiece: true });
  close(chosen.buttons.move, { x: -0.055, y: 1.075, z: -0.4 });
  close(chosen.buttons.resize, { x: 0.055, y: 1.075, z: -0.4 });
});

test('a pinch anywhere on a button presses it, and off every button presses nothing', () => {
  const drill = wristMenu(HAND, 0, 'drill', { objects: 2 });
  // Near the fire button's left end, not its middle: it is 15 cm wide.
  expect(wristChoice(drill, { x: -0.125, y: 1.21, z: -0.4 })).toEqual({ kind: 'button', button: 'fire' });
  expect(wristChoice(drill, { x: 0.12, y: 1.2, z: -0.42 })).toEqual({ kind: 'button', button: 'cancel' });
  expect(wristChoice(drill, { x: 0.04, y: 1.08, z: -0.4 })).toEqual({ kind: 'object', index: 1 });
  // Between the rows, and too far in front, is nothing.
  expect(wristChoice(drill, { x: -0.06, y: 1.161, z: -0.4 })).toBeNull();
  expect(wristChoice(drill, { x: -0.06, y: 1.2, z: -0.5 })).toBeNull();
  const room = wristMenu(HAND, 0, 'room', { pieces: 3 });
  expect(wristChoice(room, { x: 0.075, y: 1.205, z: -0.4 })).toEqual({ kind: 'piece', index: 2 });
  expect(wristChoice(room, { x: 0.3, y: 1.2, z: -0.4 })).toBeNull();
});

test('an open palm held a moment opens the menu, and a fist held a moment closes it', () => {
  const palm = new PalmToggle();
  expect(palm.update('open-palm', 0)).toBe(false);
  expect(palm.update('open-palm', PALM_HOLD_MS)).toBe(true);
  // Relaxing the hand a little keeps it open; a fist only passing by does too.
  expect(palm.update('none', 300)).toBe(true);
  expect(palm.update('fist', 400)).toBe(true);
  expect(palm.update('fist', 400 + PALM_HOLD_MS)).toBe(false);
  expect(palm.closingFist).toBe(true);
  expect(palm.update('none', 700)).toBe(false);
  expect(palm.closingFist).toBe(false);
});

test('a fist with the menu already closed is free to mute, and a hand out of sight closes it', () => {
  const palm = new PalmToggle();
  palm.update('fist', 0);
  palm.update('fist', 500);
  expect(palm.closingFist).toBe(false);
  palm.update('open-palm', 600);
  expect(palm.update('open-palm', 800)).toBe(true);
  expect(palm.update(null, 900)).toBe(false);
});

test('looking at a piece and pinching takes it only in the small dollhouse, not at life size', () => {
  expect(looksToTake(1)).toBe(false);
  expect(looksToTake(0.1)).toBe(true);
});
