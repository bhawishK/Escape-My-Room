/**
 * Room smoke from a drill's fires (#331), drawn as splats among the room's own, on the phone and
 * the headset. Smoke from a real room fire rises to the ceiling, spreads out under it to the
 * walls, and builds a layer that comes down over time, leaving the air near the floor clearest:
 * hence "stay low". This draws that, made in the browser rather than generated.
 *
 * Each splat is a function of the time since its fire started and of numbers drawn from the
 * fire's id, so every device draws the same smoke at the same moment with nothing sent between
 * them, while each fire behaves in its own unsteady way: it flares up and dies down, its plume
 * sways, its smoke spreads further one way and drifts as in a draught, and its layer hangs lower
 * in some places than in others.
 */
import * as THREE from 'three';

type Spark = typeof import('@sparkjsdev/spark');

/** Under the ceiling: the walls' height when the room's layout has walls, else this. */
export const DEFAULT_CEILING_METRES = 2.5;
/** How fast smoke rises in the plume, and spreads under the ceiling, in metres a second. */
export const RISE_METRES_PER_SECOND = 1.1;
export const SPREAD_METRES_PER_SECOND = 0.3;
/** The layer's lowest edge comes down from just under the ceiling to LOWEST over this long. */
export const LAYER_SECONDS = 90;
export const LOWEST_METRES = 1.2;
/** The smoke is thin at first, full after this long. */
export const THICKEN_SECONDS = 45;
/** Each puff lives this long, then starts again at the fire, so the smoke goes on. */
export const PUFF_SECONDS = 45;
export const SPLATS_PER_PUFF = 48;
/** How many smoke splats a device draws, shared between its fires. */
export const SMOKE_SPLATS = { headset: 20_000, phone: 12_000, lowEnd: 5_000 };
/** The smoke is worked out again at most this often. */
export const SMOKE_UPDATE_MS = 66;

/** The fire's own smoke fades out over this height above its flames, as the room's fades in. */
export const FIRE_FADE_METRES = 0.4;

/** A splat of a fire's frames, in room metres, with its colour (0 to 1) and opacity. */
export interface FirePoint {
  x: number;
  y: number;
  z: number;
  r: number;
  g: number;
  b: number;
  opacity: number;
}

/** Where a generated fire's own smoke hands over to the room's, measured from its frames. */
export interface FireSmoke {
  /** How high its flames reach, in room metres: its own smoke fades out from here. */
  flameTop: number;
  /** The middle (x, z) of its smoke just above the flames. */
  centre: [number, number];
  /** How wide that smoke is (radius, metres). */
  width: number;
  /** Its grey, 0 black to 1 white. */
  grey: number;
}

// Bright, and orange to yellow: a tan or wooden object is neither.
const isFlame = (p: FirePoint) => p.r > 0.7 && p.r >= p.g && p.r - p.b > 0.35;
const isSmoke = (p: FirePoint) => Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b) < 0.08;

/**
 * A generated fire's flames and own smoke, from its splats: the flames' top (all but their
 * highest 3%), then the smoke in the half metre above it, its middle, width and grey. Null when
 * it has no flames to speak of.
 */
export function measureFire(points: readonly FirePoint[]): FireSmoke | null {
  const seen = points.filter(p => p.opacity >= 0.05);
  const flames = seen.filter(isFlame).map(p => p.y).sort((a, b) => a - b);
  if (flames.length < 20) return null;
  const flameTop = flames[Math.floor(0.97 * (flames.length - 1))];
  const smoke = seen.filter(p => !isFlame(p) && isSmoke(p) && p.y >= flameTop && p.y <= flameTop + 0.5);
  const around = smoke.length >= 20 ? smoke : seen.filter(isFlame);
  const cx = around.reduce((sum, p) => sum + p.x, 0) / around.length;
  const cz = around.reduce((sum, p) => sum + p.z, 0) / around.length;
  if (smoke.length < 20) return { flameTop, centre: [cx, cz], width: 0.15, grey: 0.4 };
  const spread = Math.sqrt(smoke.reduce((sum, p) => sum + (p.x - cx) ** 2 + (p.z - cz) ** 2, 0) / smoke.length);
  const grey = smoke.reduce((sum, p) => sum + (p.r + p.g + p.b) / 3, 0) / smoke.length;
  return {
    flameTop,
    centre: [cx, cz],
    width: Math.max(0.1, Math.min(0.6, spread)),
    grey: Math.max(0.3, Math.min(0.8, grey)),
  };
}

/** A burning fire the smoke comes from. */
export interface SmokeSource {
  id: string;
  /**
   * Where the room's smoke takes over from the fire's own (its generated smoke fades out here),
   * in room metres.
   */
  at: [number, number, number];
  /** How wide the fire's own smoke is there (radius, metres), so the plume carries on from it. */
  width?: number;
  /** The fire's own smoke's grey (0 black to 1 white), which the plume starts at. */
  grey?: number;
  /** Since the fire started. */
  seconds: number;
}

/** The room the smoke fills: its ceiling, and its floor as a turned rectangle. */
export interface SmokeRoom {
  ceiling: number;
  floor: { x: number; z: number; yaw: number; halfWidth: number; halfDepth: number } | null;
}

/** The ceiling from the walls' height when there are walls. */
export function ceilingOf(walls: readonly { height: number }[] | undefined): number {
  const heights = (walls ?? []).map(wall => wall.height).filter(height => height > 1.8 && height < 6);
  return heights.length ? Math.max(...heights) : DEFAULT_CEILING_METRES;
}

/** The room's floor and ceiling for the smoke, from its entities and walls. */
export function smokeRoom(
  entities: readonly { id: string; position: { x: number; z: number }; rotation: { y: number; w: number }; size: { width: number; depth: number } }[],
  walls?: readonly { height: number }[],
): SmokeRoom {
  const floor = entities.find(entity => entity.id === 'floor');
  return {
    ceiling: ceilingOf(walls),
    floor: floor ? {
      x: floor.position.x,
      z: floor.position.z,
      yaw: 2 * Math.atan2(floor.rotation.y, floor.rotation.w),
      halfWidth: floor.size.width / 2,
      halfDepth: floor.size.depth / 2,
    } : null,
  };
}

/** A number from 0 to 1 for (a, b), the same on every device. */
export function hashed(a: number, b: number): number {
  let x = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 1, 0xc2b2ae35);
  x ^= x >>> 15;
  x = Math.imul(x, 0x2c1b3c6d);
  x ^= x >>> 12;
  x = Math.imul(x, 0x297a2d39);
  x ^= x >>> 15;
  return (x >>> 0) / 4294967296;
}

/** A fire's seed: its id, as a number. */
export function seedOf(id: string): number {
  let seed = 2166136261;
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 16777619);
  return seed | 0;
}

/** Smooth noise from -1 to 1 along `t`, its own for each (seed, channel). */
export function noise(seed: number, channel: number, t: number): number {
  const i = Math.floor(t);
  const f = t - i;
  const smooth = f * f * (3 - 2 * f);
  const at = (n: number) => hashed(seed + Math.imul(channel, 7919), n) * 2 - 1;
  return at(i) + (at(i + 1) - at(i)) * smooth;
}

/** Smooth noise from -1 to 1 over the floor (x, z in metres), its own for each seed. */
export function floorNoise(seed: number, x: number, z: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const at = (a: number, b: number) => hashed(seed ^ Math.imul(a, 73856093), Math.imul(b, 19349663)) * 2 - 1;
  const top = at(ix, iz) + (at(ix + 1, iz) - at(ix, iz)) * sx;
  const bottom = at(ix, iz + 1) + (at(ix + 1, iz + 1) - at(ix, iz + 1)) * sx;
  return top + (bottom - top) * sz;
}

/** How hard the fire burns at `seconds`, from 0.55 to 1.45: it flares up and dies down. */
export function flare(seed: number, seconds: number): number {
  return 1 + 0.3 * noise(seed, 1, seconds * 0.35) + 0.15 * noise(seed, 2, seconds * 1.3);
}

/** How thick the smoke is, from a quarter at the start to all of it. */
export function thickness(seconds: number): number {
  return Math.min(1, 0.25 + (0.75 * Math.max(0, seconds)) / THICKEN_SECONDS);
}

/**
 * The smoke layer's lowest edge at (x, z), `seconds` after the fire started: it comes down from
 * just under the ceiling to LOWEST over LAYER_SECONDS, lower in some places than in others.
 */
export function layerBottom(seed: number, seconds: number, ceiling: number, x: number, z: number): number {
  const top = ceiling - 0.35;
  const lowest = Math.min(LOWEST_METRES, top - 0.2);
  const down = (top - lowest) * Math.min(1, Math.max(0, seconds) / LAYER_SECONDS);
  const uneven = 0.25 * floorNoise(seed, x * 0.6 + seconds * 0.02, z * 0.6);
  return Math.max(lowest, Math.min(top, top - down + uneven));
}

/** Keeps (x, z) on the room's floor, a little in from its edges. */
export function onFloor(room: SmokeRoom, x: number, z: number): [number, number] {
  const floor = room.floor;
  if (!floor) return [x, z];
  const c = Math.cos(floor.yaw), s = Math.sin(floor.yaw);
  // Into the floor's own frame (three.js turns +x towards -z by a positive yaw), clamp, and back.
  const dx = x - floor.x, dz = z - floor.z;
  const lx = Math.max(-floor.halfWidth + 0.15, Math.min(floor.halfWidth - 0.15, dx * c - dz * s));
  const lz = Math.max(-floor.halfDepth + 0.15, Math.min(floor.halfDepth - 0.15, dx * s + dz * c));
  return [floor.x + lx * c + lz * s, floor.z - lx * s + lz * c];
}

/** One smoke splat: where it is, how big, how opaque and how grey. Opacity 0 is unseen. */
export interface SmokeSplat {
  x: number;
  y: number;
  z: number;
  size: number;
  opacity: number;
  grey: number;
}

/**
 * Splat `j` of puff `p` (of `puffs`) from fire `source`: born at the fire at its time in the
 * cycle, it rises in the swaying plume, spreads under the ceiling and settles in the layer.
 */
export function smokeSplat(source: SmokeSource, room: SmokeRoom, puffs: number, p: number, j: number, out: SmokeSplat): SmokeSplat {
  const seed = seedOf(source.id);
  const [sx, sy, sz] = source.at;
  const tau = source.seconds;
  const born = (p / puffs) * PUFF_SECONDS;
  out.opacity = 0;
  if (tau <= born) return out;
  const age = (tau - born) % PUFF_SECONDS;
  const birth = tau - age;
  const u = (k: number) => hashed(seed ^ Math.imul(p + 1, 2654435761), k);
  const v = (k: number) => hashed(seed ^ Math.imul(p * SPLATS_PER_PUFF + j + 1, 40503), k + 100);
  const strength = flare(seed, birth);
  const H = room.ceiling;
  const riseTime = Math.max(0.3, (H - 0.15 - sy) / RISE_METRES_PER_SECOND);
  // Roughly Gaussian: the splat's place within its puff.
  const gx = (v(1) + v(2) + v(3) - 1.5) / 0.75;
  const gy = (v(4) + v(5) + v(6) - 1.5) / 0.75;
  const gz = (v(7) + v(8) + v(9) - 1.5) / 0.75;
  let x: number, y: number, z: number, puff: number, size: number, opacity: number, shade: number;
  // Lightest where it leaves the fire, darker as it rises and gathers under the ceiling.
  const base = source.grey ?? 0.4;
  if (age < riseTime) {
    const h = sy + RISE_METRES_PER_SECOND * age;
    const climb = h - sy;
    // One column, not a string of balls: a puff's splats fill the column's width and 30 cm of
    // its height, and it widens as it rises.
    const r = ((source.width ?? 0.05) + 0.18 * climb * strength) * Math.sqrt(v(13));
    const a = 2 * Math.PI * v(14);
    // The plume sways, more the higher it is.
    x = sx + r * Math.cos(a) + 0.25 * climb * noise(seed, 3, tau * 0.4);
    z = sz + r * Math.sin(a) + 0.25 * climb * noise(seed, 4, tau * 0.4);
    y = h + 0.3 * (v(15) - 0.5);
    puff = 0.03 + 0.06 * climb;
    size = 0.07 + 0.06 * climb;
    // Fading in as the fire's own smoke fades out, over the plume's first 40 cm.
    opacity = 0.12 * v(10) * strength * Math.min(1, 0.15 + climb / 0.4);
    shade = base * (1 - 0.3 * Math.min(1, climb / Math.max(0.3, H - sy)));
  } else {
    const along = age - riseTime;
    // Each fire's smoke goes further one way than the others.
    const favoured = 2 * Math.PI * hashed(seed, 3);
    const a = 2 * Math.PI * u(4);
    const reach = (1.2 + 6 * u(3)) * (0.55 + 0.45 * (1 + Math.cos(a - favoured)) / 2);
    const d = reach * (1 - Math.exp((-along * SPREAD_METRES_PER_SECOND) / reach));
    // A slow draught moves the spreading smoke.
    const settle = Math.min(1, along / 4);
    const driftX = 0.8 * settle * noise(seed, 5, tau * 0.03);
    const driftZ = 0.8 * settle * noise(seed, 6, tau * 0.03);
    [x, z] = onFloor(room, sx + d * Math.cos(a) + driftX + 0.18 * noise(seed + p, 7, tau * 0.45), sz + d * Math.sin(a) + driftZ + 0.18 * noise(seed + p, 8, tau * 0.35));
    const bottom = layerBottom(seed, tau, H, x, z);
    y = H - 0.15 - settle * u(5) * Math.max(0, H - 0.15 - bottom - 0.2);
    puff = Math.min(0.55, 0.25 + 0.04 * along);
    size = 0.07 + 0.08 * v(11);
    opacity = (0.06 + 0.12 * v(10)) * thickness(tau) * (0.7 + 0.3 * strength);
    shade = base * 0.7;
  }
  x += gx * puff;
  y = Math.min(H - 0.05, y + gy * puff * 0.5);
  z += gz * puff;
  // In as it leaves the fire, out at the end of its life.
  opacity *= Math.min(1, age / 0.8) * Math.min(1, (PUFF_SECONDS - age) / 4);
  const edge = Math.min(1, Math.hypot(gx, gy, gz) / 2.5);
  out.x = x;
  out.y = y;
  out.z = z;
  out.size = size;
  out.opacity = Math.max(0, Math.min(1, opacity));
  out.grey = Math.max(0.12, shade * (0.75 + 0.4 * u(10)) + 0.1 * edge - 0.08 * (strength - 1));
  return out;
}

/**
 * How deep a point is in the smoke, from 0 (clear) to 1 (well inside the layer): the most of any
 * fire's. The phone's view hazes by it, so holding the phone up into the smoke is seen.
 */
export function smokeDepth(sources: readonly SmokeSource[], room: SmokeRoom, x: number, y: number, z: number): number {
  let deepest = 0;
  for (const source of sources) {
    const seed = seedOf(source.id);
    // Smoke reaches the ceiling and spreads before there is a layer to be in.
    const spread = Math.min(1, Math.max(0, source.seconds - 3) / 8);
    const bottom = layerBottom(seed, source.seconds, room.ceiling, x, z);
    const into = Math.min(1, Math.max(0, (y - bottom) / 0.5));
    deepest = Math.max(deepest, into * spread * thickness(source.seconds));
  }
  return deepest;
}

/**
 * The torch (#349): carried on the phone, it thins the smoke in a cone ahead of the camera, so the
 * route and the exits stay in sight. Out to this far, within this angle of where the phone looks.
 */
export const TORCH_HALF_ANGLE = Math.PI / 6;
export const TORCH_REACH_METRES = 4;
/** Straight ahead and close, the smoke keeps this much less than all of its opacity. */
const TORCH_STRENGTH = 0.8;

const smoothstep = (t: number) => t * t * (3 - 2 * t);

/**
 * What a splat's opacity is multiplied by, `angle` radians off the torch's beam and `distance`
 * metres from it: least straight ahead and near, rising to 1 at the cone's edge and its reach.
 */
export function torchThinning(angle: number, distance: number): number {
  if (angle >= TORCH_HALF_ANGLE || distance >= TORCH_REACH_METRES) return 1;
  const across = smoothstep(Math.max(0, angle) / TORCH_HALF_ANGLE);
  const along = smoothstep(Math.max(0, distance) / TORCH_REACH_METRES);
  return 1 - TORCH_STRENGTH * (1 - across) * (1 - along);
}

/** Where the torch is and the way it points, in the smoke's own (room) frame. */
export interface TorchBeam {
  origin: { x: number; y: number; z: number };
  direction: { x: number; y: number; z: number };
}

/** The thinning of a splat at (x, y, z) by `torch`; 1 without one. */
export function torchAt(torch: TorchBeam | null, x: number, y: number, z: number): number {
  if (!torch) return 1;
  const dx = x - torch.origin.x;
  const dy = y - torch.origin.y;
  const dz = z - torch.origin.z;
  const distance = Math.hypot(dx, dy, dz);
  const { direction: d } = torch;
  const length = Math.hypot(d.x, d.y, d.z);
  if (distance === 0 || length === 0) return torchThinning(0, 0);
  const cosine = (dx * d.x + dy * d.y + dz * d.z) / (distance * length);
  return torchThinning(Math.acos(Math.max(-1, Math.min(1, cosine))), distance);
}

/** The splats that draw the smoke, a fixed number, shared between the fires burning. */
export class RoomSmoke {
  private readonly packed: InstanceType<Spark['PackedSplats']>;
  readonly mesh: InstanceType<Spark['SplatMesh']>;
  private readonly splat: SmokeSplat = { x: 0, y: 0, z: 0, size: 0, opacity: 0, grey: 0 };
  private readonly centre = new THREE.Vector3();
  private readonly scales = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly colour = new THREE.Color();

  constructor(spark: Spark, readonly count: number) {
    this.packed = new spark.PackedSplats({ maxSplats: count });
    this.scales.setScalar(0.001);
    for (let i = 0; i < count; i++) this.packed.pushSplat(this.centre.set(0, -50, 0), this.scales, this.turn, 0, this.colour.setRGB(0, 0, 0));
    this.mesh = new spark.SplatMesh({ packedSplats: this.packed, raycastable: false });
    this.mesh.name = 'room-smoke';
  }

  /**
   * Every splat placed for this moment: each fire gets an equal share, in puffs. With a `torch`
   * (#349), the splats in its beam are drawn thinner; no splats are added.
   */
  update(sources: readonly SmokeSource[], room: SmokeRoom, torch: TorchBeam | null = null): void {
    const share = sources.length ? Math.floor(this.count / sources.length / SPLATS_PER_PUFF) * SPLATS_PER_PUFF : 0;
    const puffs = share / SPLATS_PER_PUFF;
    for (let i = 0; i < this.count; i++) {
      const which = share ? Math.floor(i / share) : sources.length;
      const source = sources[which];
      let opacity = 0;
      if (source) {
        const k = i - which * share;
        const splat = smokeSplat(source, room, puffs, Math.floor(k / SPLATS_PER_PUFF), k % SPLATS_PER_PUFF, this.splat);
        opacity = splat.opacity * torchAt(torch, splat.x, splat.y, splat.z);
        if (opacity > 0) {
          const g = splat.grey;
          this.packed.setSplat(i, this.centre.set(splat.x, splat.y, splat.z), this.scales.setScalar(splat.size), this.turn, opacity, this.colour.setRGB(g, g * 0.97, g * 0.94));
          continue;
        }
      }
      this.packed.setSplat(i, this.centre.set(0, -50, 0), this.scales.setScalar(0.001), this.turn, 0, this.colour.setRGB(0, 0, 0));
    }
    this.packed.needsUpdate = true;
    this.mesh.updateVersion();
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
  }
}
