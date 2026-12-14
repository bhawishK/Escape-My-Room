import { expect, test } from '@playwright/test';
import { POINT_NAMES, POINT_ROWS, pointChoice, pointMenu } from '../src/quest/point-menu';

// #297, part of #277: a tap opens a menu at what it points at.

const HEAD = { x: 0, y: 1.6, z: 0 };

test('a room object offers Set on fire and Start drill, a placed piece Move, Resize, Remove and Start drill, in one row (#383)', () => {
  expect(POINT_ROWS.object).toEqual([['fire', 'start']]);
  expect(POINT_ROWS.furniture).toEqual([['move', 'resize', 'remove', 'start']]);
  expect(POINT_NAMES.start).toBe('Start drill');
  const box = pointMenu('box', 'object', HEAD, { x: 0, y: 0.3, z: -3 });
  expect(Object.keys(box.buttons)).toEqual(['fire', 'start']);
  // Side by side, about the middle, on one level.
  expect(box.buttons.fire!.x).toBeCloseTo(-0.055, 5);
  expect(box.buttons.start!.x).toBeCloseTo(0.055, 5);
  expect(box.buttons.start!.y).toBeCloseTo(box.buttons.fire!.y, 5);
  expect(pointChoice(box, { x: 0.07, y: box.buttons.start!.y, z: -0.45 })).toBe('start');
});

test('the menu stands in line with a far object, near enough to pinch, a little below the eyes', () => {
  const menu = pointMenu('desk', 'furniture', HEAD, { x: 0, y: 0.8, z: -3 });
  const resize = menu.buttons.resize!;
  // Four buttons 11 cm apart about the line to the object: Resize just left of it.
  expect(resize.x).toBeCloseTo(-0.055, 5);
  expect(resize.z).toBeCloseTo(-0.45, 5);
  // An object below the eyes puts the menu lower, but no lower than chest height.
  expect(resize.y).toBeCloseTo(1.33, 5);
  // Facing -z, the buttons run to the right along +x: Move, Resize, Remove, Start drill.
  expect(menu.buttons.move!.x).toBeCloseTo(-0.165, 5);
  expect(menu.buttons.remove!.x).toBeCloseTo(0.055, 5);
  expect(menu.buttons.start!.x).toBeCloseTo(0.165, 5);
  expect(menu.title.y).toBeGreaterThan(resize.y);
  // A near object, as in the dollhouse, keeps the menu just short of it.
  const near = pointMenu('desk', 'furniture', HEAD, { x: 0.3, y: 1.4, z: 0 });
  expect(near.buttons.resize!.x).toBeCloseTo(0.25, 5);
  expect(near.buttons.resize!.y).toBeCloseTo(1.4, 5);
  expect(near.right.x).toBeCloseTo(0, 5);
  expect(near.right.z).toBeCloseTo(1, 5);
});

test('a pinch on a button of the menu chooses it, and off them nothing', () => {
  const menu = pointMenu('desk', 'furniture', HEAD, { x: 0, y: 0.8, z: -3 });
  // Move, Resize, Remove and Start drill, 11 cm apart about the middle.
  expect(pointChoice(menu, { x: 0.07, y: 1.34, z: -0.46 })).toBe('remove');
  expect(pointChoice(menu, { x: 0.18, y: 1.33, z: -0.45 })).toBe('start');
  expect(pointChoice(menu, { x: -0.16, y: 1.33, z: -0.45 })).toBe('move');
  expect(pointChoice(menu, { x: 0, y: 1.45, z: -0.45 })).toBeNull();
  expect(pointChoice(menu, { x: 0, y: 1.33, z: -0.6 })).toBeNull();
});

test('at a fire the occupant reached with the extinguisher, the menu offers Put out and Too big · get out (#348)', () => {
  expect(POINT_ROWS.verdict).toEqual([['put_out', 'too_big']]);
  expect(POINT_NAMES.put_out).toBe('Put out');
  expect(POINT_NAMES.too_big).toBe('Too big · get out');
  // In line between the eyes and the fire, Put out on the left.
  const menu = pointMenu('hazard_1', 'verdict', HEAD, { x: 0, y: 0.8, z: -3 });
  expect(menu.buttons.put_out!.x).toBeCloseTo(-0.055, 5);
  expect(menu.buttons.too_big!.x).toBeCloseTo(0.055, 5);
  expect(pointChoice(menu, { x: 0.06, y: menu.buttons.too_big!.y, z: -0.45 })).toBe('too_big');
  expect(pointChoice(menu, { x: -0.06, y: menu.buttons.put_out!.y, z: -0.45 })).toBe('put_out');
});
