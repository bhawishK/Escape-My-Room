import { expect, test } from '@playwright/test';
import { labelAbove } from '../src/quest/label-place';

// Where a label stands over an object's top (#378, #379): sized by how far the eye is, and a
// second label stacked above the first.

const TOP = { x: 0, y: 1, z: 0 };

test('a label over an object reads the same size near and far, within its limits', () => {
  // 2 m away: 0.6 m wide, 0.1 m tall, its foot 4 cm over the top.
  const two = labelAbove(TOP, { x: 0, y: 1, z: 2 });
  expect(two.width).toBeCloseTo(0.6);
  expect(two.position.y).toBeCloseTo(1.09);
  expect(two.position.x).toBe(0);
  expect(two.position.z).toBe(0);
  // Far off it stops growing; close by it stops shrinking, and sits closer to the top.
  expect(labelAbove(TOP, { x: 0, y: 1, z: 10 }).width).toBeCloseTo(1.2);
  const near = labelAbove(TOP, { x: 0, y: 1, z: 0.2 });
  expect(near.width).toBeCloseTo(0.12);
  expect(near.position.y).toBeCloseTo(1.018);
  // With no eye, as if 2 m away.
  expect(labelAbove(TOP, null)).toEqual(two);
});

test('a second label stands clear above the first', () => {
  // A row up: the first's height and a gap of a quarter of it.
  expect(labelAbove(TOP, { x: 0, y: 1, z: 2 }, 1).position.y).toBeCloseTo(1.215);
});
