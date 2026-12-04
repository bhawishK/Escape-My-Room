import { expect, test } from '@playwright/test';
import {
  DEFAULT_CEILING_METRES, LAYER_SECONDS, LOWEST_METRES, PUFF_SECONDS, ceilingOf, flare, layerBottom, noise, onFloor, seedOf,
  smokeDepth, smokeRoom, smokeSplat, type SmokeRoom, type SmokeSource, type SmokeSplat,
} from '../src/smoke';

// Room smoke from a drill's fires (#331): rising, spreading under the ceiling, a layer coming
// down; unsteady, but the same on every device.

const ROOM: SmokeRoom = { ceiling: 2.55, floor: { x: 0, z: 0, yaw: 0.4, halfWidth: 4, halfDepth: 3 } };
const FIRE: SmokeSource = { id: 'hazard_1', at: [0.5, 0.8, -0.5], seconds: 20 };
const blank = (): SmokeSplat => ({ x: 0, y: 0, z: 0, size: 0, opacity: 0, grey: 0 });

test('every device draws the same smoke for the same fire at the same moment', () => {
  for (let p = 0; p < 40; p++) {
    for (const j of [0, 17, 47]) {
      expect(smokeSplat(FIRE, ROOM, 100, p, j, blank())).toEqual(smokeSplat({ ...FIRE }, { ...ROOM }, 100, p, j, blank()));
    }
  }
});

test('each fire behaves in its own way: another fire\'s smoke goes elsewhere', () => {
  const other = { ...FIRE, id: 'hazard_2' };
  const moved = Array.from({ length: 50 }, (_, p) => {
    const a = smokeSplat(FIRE, ROOM, 100, p, 0, blank());
    const b = smokeSplat(other, ROOM, 100, p, 0, blank());
    return Math.hypot(a.x - b.x, a.z - b.z);
  });
  expect(moved.filter(d => d > 0.3).length).toBeGreaterThan(25);
  expect(seedOf('hazard_1')).not.toBe(seedOf('hazard_2'));
});

test('a fire flares up and dies down, smoothly, within its bounds', () => {
  const seed = seedOf('hazard_1');
  const levels = Array.from({ length: 600 }, (_, k) => flare(seed, k * 0.1));
  expect(Math.min(...levels)).toBeGreaterThanOrEqual(0.55);
  expect(Math.max(...levels)).toBeLessThanOrEqual(1.45);
  expect(Math.max(...levels) - Math.min(...levels)).toBeGreaterThan(0.2);
  for (let k = 1; k < levels.length; k++) expect(Math.abs(levels[k] - levels[k - 1])).toBeLessThan(0.1);
  for (let k = 0; k < 200; k++) expect(Math.abs(noise(seed, 3, k * 0.37))).toBeLessThanOrEqual(1);
});

test('the layer comes down from under the ceiling to its lowest, unevenly, never below it', () => {
  const seed = seedOf('hazard_1');
  const early = layerBottom(seed, 0, 2.55, 0, 0);
  const late = layerBottom(seed, LAYER_SECONDS * 2, 2.55, 0, 0);
  expect(early).toBeGreaterThan(1.9);
  expect(early).toBeLessThanOrEqual(2.55 - 0.35);
  expect(late).toBeGreaterThanOrEqual(LOWEST_METRES);
  expect(late).toBeLessThan(early);
  const across = Array.from({ length: 30 }, (_, k) => layerBottom(seed, LAYER_SECONDS / 2, 2.55, k * 0.4 - 6, k * 0.25 - 3));
  expect(Math.max(...across) - Math.min(...across)).toBeGreaterThan(0.1);
});

test('smoke stays under the ceiling and over the floor, and none is there before its fire', () => {
  for (const seconds of [0.5, 4, 20, 60, 200]) {
    for (let p = 0; p < 100; p += 3) {
      for (const j of [0, 11, 33]) {
        const splat = smokeSplat({ ...FIRE, seconds }, ROOM, 100, p, j, blank());
        if (splat.opacity === 0) continue;
        expect(splat.y).toBeLessThanOrEqual(ROOM.ceiling);
        expect(splat.y).toBeGreaterThan(0.5);
        const [x, z] = onFloor(ROOM, splat.x, splat.z);
        // Within a puff's spread of the floor's edge.
        expect(Math.hypot(x - splat.x, z - splat.z)).toBeLessThan(2);
      }
    }
  }
  // At 0.5 s only the first puffs have left the fire.
  const born = Array.from({ length: 100 }, (_, p) => smokeSplat({ ...FIRE, seconds: 0.5 }, ROOM, 100, p, 0, blank()).opacity > 0);
  expect(born.filter(Boolean).length).toBeLessThanOrEqual(2);
});

test('the smoke goes on for the whole drill: puffs start again at the fire', () => {
  const late = Array.from({ length: 100 }, (_, p) => smokeSplat({ ...FIRE, seconds: PUFF_SECONDS * 5 + 7 }, ROOM, 100, p, 5, blank()));
  expect(late.filter(splat => splat.opacity > 0).length).toBeGreaterThan(80);
});

test('the phone held up in the layer is in smoke; crouched, or before the smoke spreads, it isn\'t', () => {
  const later = { ...FIRE, seconds: LAYER_SECONDS };
  expect(smokeDepth([later], ROOM, 0, 2.3, 0)).toBeGreaterThan(0.5);
  expect(smokeDepth([later], ROOM, 0, 0.8, 0)).toBe(0);
  expect(smokeDepth([{ ...FIRE, seconds: 2 }], ROOM, 0, 2.3, 0)).toBe(0);
  expect(smokeDepth([], ROOM, 0, 2.3, 0)).toBe(0);
});

test('the ceiling is the walls\' height, else a usual one; the floor comes from the room\'s floor', () => {
  expect(ceilingOf([{ height: 2.68 }, { height: 2.6 }])).toBe(2.68);
  expect(ceilingOf(undefined)).toBe(DEFAULT_CEILING_METRES);
  expect(ceilingOf([{ height: 40 }])).toBe(DEFAULT_CEILING_METRES);
  const room = smokeRoom([{ id: 'floor', position: { x: 1, z: 2 }, rotation: { y: 0, w: 1 }, size: { width: 6, depth: 4 } }]);
  expect(room.floor).toEqual({ x: 1, z: 2, yaw: 0, halfWidth: 3, halfDepth: 2 });
  expect(onFloor(room, 10, 2)[0]).toBeCloseTo(1 + 3 - 0.15);
  expect(smokeRoom([]).floor).toBeNull();
});
