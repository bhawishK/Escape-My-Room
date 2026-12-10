import { expect, test } from '@playwright/test';
import {
  DEFAULT_CEILING_METRES, LAYER_SECONDS, LOWEST_METRES, PUFF_SECONDS, ceilingOf, flare, layerBottom, measureFire, noise, onFloor,
  TORCH_HALF_ANGLE, TORCH_REACH_METRES, seedOf, smokeDepth, smokeRoom, smokeSplat, torchAt, torchThinning, type FirePoint, type SmokeRoom, type SmokeSource, type SmokeSplat,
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

// Where a fire's own smoke hands over to the room's (#333), measured from its frames.

/** A made-up fire: flames up to 1.1 m round (0, 0), light grey smoke above, 0.3 m round (0.2, -0.1). */
function madeUpFire(): FirePoint[] {
  const points: FirePoint[] = [];
  for (let k = 0; k < 2000; k++) {
    const f = hashed4(k);
    points.push({ x: (f[0] - 0.5) * 0.8, y: 0.5 + 0.6 * f[1], z: (f[2] - 0.5) * 0.8, r: 0.95, g: 0.5, b: 0.1, opacity: 0.8 });
    const a = 2 * Math.PI * f[3], d = 0.3 * Math.sqrt(2) * Math.sqrt(f[0]);
    points.push({ x: 0.2 + d * Math.cos(a), y: 1.1 + 0.5 * f[2], z: -0.1 + d * Math.sin(a), r: 0.7, g: 0.69, b: 0.68, opacity: 0.4 });
    // Wood and the sofa: neither flame nor smoke. And unseen splats.
    points.push({ x: 0, y: 0.4, z: 0, r: 0.6, g: 0.45, b: 0.3, opacity: 0.9 });
    points.push({ x: 0, y: 2.4, z: 0, r: 0.95, g: 0.5, b: 0.1, opacity: 0.01 });
  }
  return points;
}
function hashed4(k: number): number[] {
  return [1, 2, 3, 4].map(c => {
    const x = Math.sin(k * 12.9898 + c * 78.233) * 43758.5453;
    return x - Math.floor(x);
  });
}

test("a fire's flames, and its own smoke over them, are measured from its splats", () => {
  const fire = measureFire(madeUpFire());
  expect(fire).not.toBeNull();
  expect(fire!.flameTop).toBeGreaterThan(1.05);
  expect(fire!.flameTop).toBeLessThanOrEqual(1.1);
  expect(fire!.centre[0]).toBeCloseTo(0.2, 1);
  expect(fire!.centre[1]).toBeCloseTo(-0.1, 1);
  expect(fire!.width).toBeGreaterThan(0.25);
  expect(fire!.width).toBeLessThan(0.35);
  expect(fire!.grey).toBeCloseTo(0.69, 2);
});

test("a fire with no smoke over its flames still hands over; one with no flames isn't measured", () => {
  const flames = madeUpFire().filter(p => p.r > 0.9);
  const fire = measureFire(flames);
  expect(fire).toMatchObject({ width: 0.15, grey: 0.4 });
  expect(measureFire(madeUpFire().filter(p => p.r < 0.9))).toBeNull();
  expect(measureFire([])).toBeNull();
});

test("the plume carries on from the fire's own smoke: as wide, as grey, and fading in", () => {
  const room = ROOM;
  const source = { ...FIRE, at: [0.2, 1.1, -0.1] as [number, number, number], width: 0.3, grey: 0.68, seconds: 30 };
  const low: SmokeSplat[] = [];
  const mid: SmokeSplat[] = [];
  for (let p = 0; p < 300; p++) {
    for (let j = 0; j < 48; j += 2) {
      const splat = smokeSplat(source, room, 300, p, j, blank());
      if (splat.opacity <= 0) continue;
      if (splat.y < 1.3) low.push({ ...splat });
      else if (splat.y > 1.7 && splat.y < 2.0) mid.push({ ...splat });
    }
  }
  expect(low.length).toBeGreaterThan(10);
  expect(mid.length).toBeGreaterThan(20);
  // As wide as the fire's own smoke where it starts.
  expect(Math.max(...low.map(s => Math.hypot(s.x - 0.2, s.z + 0.1)))).toBeGreaterThan(0.2);
  // As light: much lighter than the smoke without a measured fire (about 0.3).
  expect(low.reduce((sum, s) => sum + s.grey, 0) / low.length).toBeGreaterThan(0.5);
  // Fainter just over the flames, where the fire's own smoke is still there, than higher up.
  const mean = (splats: SmokeSplat[]) => splats.reduce((sum, s) => sum + s.opacity, 0) / splats.length;
  expect(mean(low)).toBeLessThan(mean(mid) * 0.8);
});

test('the torch thins smoke most straight ahead and near, less toward the cone\'s edge and 4 m, and none outside (#349)', () => {
  // Straight ahead and close: thinned the most, but not gone.
  const ahead = torchThinning(0, 0.5);
  expect(ahead).toBeGreaterThan(0.1);
  expect(ahead).toBeLessThan(0.3);
  // Less toward the edge of the cone, and further away.
  expect(torchThinning(TORCH_HALF_ANGLE / 2, 0.5)).toBeGreaterThan(ahead);
  expect(torchThinning(0, 2.5)).toBeGreaterThan(ahead);
  expect(torchThinning(TORCH_HALF_ANGLE / 2, 2.5)).toBeGreaterThan(torchThinning(0, 2.5));
  // At and past the edge, or past its reach, the smoke is as it was.
  expect(torchThinning(TORCH_HALF_ANGLE, 0.5)).toBe(1);
  expect(torchThinning(Math.PI / 2, 0.5)).toBe(1);
  expect(torchThinning(0, TORCH_REACH_METRES)).toBe(1);
  expect(TORCH_HALF_ANGLE).toBeCloseTo(Math.PI / 6, 5);
  expect(TORCH_REACH_METRES).toBe(4);
});

test('a splat\'s thinning comes from where it is against the torch\'s beam (#349)', () => {
  const torch = { origin: { x: 0, y: 1.5, z: 0 }, direction: { x: 0, y: 0, z: -1 } };
  expect(torchAt(torch, 0, 1.5, -1)).toBe(torchThinning(0, 1));
  // 1 m ahead and 0.5 m aside is about 26.6° off the beam, 1.12 m away.
  expect(torchAt(torch, 0.5, 1.5, -1)).toBeCloseTo(torchThinning(Math.atan2(0.5, 1), Math.hypot(0.5, 1)), 6);
  // Behind the phone, nothing; without a torch, nothing.
  expect(torchAt(torch, 0, 1.5, 1)).toBe(1);
  expect(torchAt(null, 0, 1.5, -1)).toBe(1);
});
