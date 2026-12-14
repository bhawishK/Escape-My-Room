/**
 * Hazards drawn in a room view (#230 headset, #231 phone; part of #221): each hazard's 4D frames,
 * a Spark splat per frame, shown one at a time like a flip-book, and the real object they replace
 * hidden.
 *
 * The frames go in the room group, in room metres, so the headset's dollhouse (#180) shows them
 * too, small, on the same frame as at life size. A low-end phone loads every other frame and
 * shows the nearest one loaded. The real object is hidden with Spark's splat editing: a box
 * of the room splat's splats made invisible, edited live, with no room rewritten. A room without a
 * splat hides the object's model instead. While a fire plays, its sound comes from where it
 * burns (#329), and its smoke rises, spreads under the ceiling and comes down as a layer (#331).
 */
import type { SplatMesh } from '@sparkjsdev/spark';
import * as THREE from 'three';
import type { FireSound } from './fire-sound';
import {
  FRAME_TIMEOUT_MS, FRAME_TRIES, FRAMES_AT_ONCE, fillGaps, frameAt, frameUrl, hazardsLabel, hideBox, inBatches, withRetries,
  type SessionHazard,
} from './hazard-playback';
import type { RoomEntity } from './protocol';
import {
  FIRE_FADE_METRES, RoomSmoke, SMOKE_UPDATE_MS, flare, measureFire, seedOf, smokeDepth, smokeRoom,
  type FirePoint, type FireSmoke, type SmokeSource, type TorchBeam,
} from './smoke';

type Spark = typeof import('@sparkjsdev/spark');

/** The room the hazards are drawn in: its group in room metres, its splat, and its objects. */
export interface HazardRoom {
  group: THREE.Group;
  splat: SplatMesh | null;
  entities: readonly RoomEntity[];
  roots: ReadonlyMap<string, THREE.Object3D>;
  /** The walls from the room's layout (#269), whose height is the ceiling the smoke fills. */
  walls?: readonly { height: number }[];
}

interface Drawn {
  hazard: SessionHazard;
  /** The frames, placed: scaled, turned and moved as the hazard's placement says. */
  group: THREE.Group;
  meshes: SplatMesh[];
  ready: boolean;
  frame: number;
  /** What hides the real object: a splat edit and its box, or a model made invisible. */
  hiding: { edit: THREE.Object3D; box: THREE.Object3D } | { root: THREE.Object3D } | null;
  /** Set when the hazard is taken away while its frames are still loading. */
  gone: boolean;
  /**
   * Its flames and own smoke, measured from its frames, and the plane above the flames that
   * fades its own smoke out where the room's takes over (#333).
   */
  fire?: FireSmoke | null;
  fade?: THREE.Object3D | null;
}

export class HazardFrames {
  private readonly drawn = new Map<string, Drawn>();
  private room: HazardRoom | null = null;
  private label = '';
  /** The room's smoke (#331): made the first time a fire burns, then kept for the room. */
  private smoke: RoomSmoke | null = null;
  private makingSmoke = false;
  private smokeAt = -Infinity;
  private sources: SmokeSource[] = [];
  /** Whether the room's smoke is drawn (#401): the headset page turns it off for both devices. */
  private smokeShown = true;
  /** The phone's torch (#349), in the room's frame, or null; it thins the smoke in its beam. */
  private torch: TorchBeam | null = null;

  constructor(
    /** Spark, loaded the first time it is needed, with its renderer in the scene. */
    private readonly spark: () => Promise<Spark>,
    private readonly container: HTMLElement,
    /** Every how-many frames are loaded: 1 for all, 2 for every other one on a low-end phone. */
    private readonly stride = 1,
    /**
     * Whether a hazard shows only while it plays (the phone, #234): loaded ahead, but the real
     * object stays and the fire stays unseen until it starts, so the occupant isn't told what
     * the drill will be. The headset shows a hazard as soon as it's in the room.
     */
    private readonly onlyWhilePlaying = false,
    /** The fires' sound (#329), heard from this page's camera; none, silent. */
    private readonly sound: FireSound | null = null,
    /** How many splats draw the room's smoke (#331); 0, none. */
    private readonly smokeSplats = 0,
  ) {}

  /** The hazards in the session now: new ones start loading, gone ones are taken away. */
  sync(hazards: readonly SessionHazard[], room: HazardRoom | null): void {
    if (room !== this.room) {
      this.clear();
      this.room = room;
    }
    if (!room) return;
    const wanted = new Map(hazards.map(hazard => [hazard.id, hazard]));
    for (const [id, drawn] of this.drawn) {
      if (!wanted.has(id)) this.remove(id, drawn);
    }
    for (const hazard of hazards) {
      const drawn = this.drawn.get(hazard.id);
      if (drawn) drawn.hazard = hazard;
      else if (hazard.placement && hazard.frames > 0) this.add(hazard, room);
    }
    this.showLabel();
  }

  /** Shows each hazard's frame for this moment on the server's clock; true if any changed. */
  tick(serverMs: number): boolean {
    let changed = false;
    for (const drawn of this.drawn.values()) {
      if (!drawn.ready) continue;
      if (this.onlyWhilePlaying && this.reveal(drawn, drawn.hazard.playing)) changed = true;
      this.hear(drawn, serverMs);
      // The loaded frame at or before this moment's: with a stride of 2, frame 7 shows frame 6.
      const frame = Math.min(Math.floor(frameAt(drawn.hazard, serverMs) / this.stride), drawn.meshes.length - 1);
      if (frame === drawn.frame) continue;
      drawn.meshes[drawn.frame].visible = false;
      drawn.meshes[frame].visible = true;
      drawn.frame = frame;
      changed = true;
    }
    if (this.breathe(serverMs)) changed = true;
    this.showLabel();
    return changed;
  }

  /**
   * Shine the torch from `camera` (#349), or put it away with null. The beam is the camera's view
   * in the room's frame, taken again each time it is called, so it follows the phone.
   */
  shineTorch(camera: THREE.Camera | null): void {
    const group = this.room?.group;
    if (!camera || !group) {
      this.torch = null;
      return;
    }
    const at = camera.getWorldPosition(new THREE.Vector3());
    const ahead = at.clone().add(camera.getWorldDirection(new THREE.Vector3()));
    const origin = group.worldToLocal(at);
    const direction = group.worldToLocal(ahead).sub(origin);
    this.torch = { origin: { x: origin.x, y: origin.y, z: origin.z }, direction: { x: direction.x, y: direction.y, z: direction.z } };
  }

  /** How deep a point of the room (room metres) is in the smoke now: 0 clear to 1 (#331). */
  smokeDepth(point: THREE.Vector3): number {
    if (!this.room || !this.sources.length) return 0;
    return smokeDepth(this.sources, smokeRoom(this.room.entities, this.room.walls), point.x, point.y, point.z);
  }

  /** Shows or hides the room's smoke (#401); the fires burn on either way. */
  showSmoke(on: boolean): void {
    this.smokeShown = on;
  }

  /** The smoke for this moment, from the fires burning; true if it was redrawn. */
  private breathe(serverMs: number): boolean {
    const room = this.room;
    if (!room || this.smokeSplats <= 0) return false;
    const sources: SmokeSource[] = [];
    // With smoke hidden, no fire smokes: the layer goes, and so does the haze it puts the phone in.
    for (const drawn of this.smokeShown ? this.drawn.values() : []) {
      const { hazard } = drawn;
      if (!drawn.ready || !hazard.playing || hazard.started_at === null || !drawn.group.visible) continue;
      const seconds = (serverMs - hazard.started_at) / 1000;
      if (seconds < 0) continue;
      sources.push({ id: hazard.id, at: this.top(drawn), width: drawn.fire?.width, grey: drawn.fire?.grey, seconds });
    }
    const was = this.sources.length;
    this.sources = sources;
    if (!sources.length) {
      if (this.smoke?.mesh.visible) {
        this.smoke.mesh.visible = false;
        return true;
      }
      return was > 0;
    }
    if (!this.smoke) {
      this.makeSmoke(room);
      return false;
    }
    const now = performance.now();
    if (now - this.smokeAt < SMOKE_UPDATE_MS) return false;
    this.smokeAt = now;
    if (this.smoke.mesh.parent !== room.group) room.group.add(this.smoke.mesh);
    this.smoke.mesh.visible = true;
    this.smoke.update(sources, smokeRoom(room.entities, room.walls), this.torch);
    return true;
  }

  private makeSmoke(room: HazardRoom): void {
    if (this.makingSmoke) return;
    this.makingSmoke = true;
    void this.spark().then(spark => {
      if (this.room !== room) return;
      this.smoke = new RoomSmoke(spark, this.smokeSplats);
      room.group.add(this.smoke.mesh);
    }).catch((error: unknown) => {
      console.warn(error instanceof Error ? error.message : error);
    }).finally(() => {
      this.makingSmoke = false;
    });
  }

  /**
   * Where the room's smoke takes over from the fire's own: over its flames, measured (#333);
   * else the top of its object, in room metres.
   */
  private top(drawn: Drawn): [number, number, number] {
    if (drawn.fire) return [drawn.fire.centre[0], drawn.fire.flameTop, drawn.fire.centre[1]];
    const box = this.room ? hideBox(this.room.entities, drawn.hazard.hide) : null;
    if (box) return [box.centre.x, box.centre.y + box.half.y / 1.1, box.centre.z];
    const { x, y, z } = drawn.group.position;
    return [x, y + 0.6, z];
  }

  /** How many hazards are in the room, loaded or not. */
  get count(): number {
    return this.drawn.size;
  }

  /** Takes every hazard away, as when the room changes. */
  clear(): void {
    for (const [id, drawn] of this.drawn) this.remove(id, drawn);
    this.smoke?.dispose();
    this.smoke = null;
    this.sources = [];
    this.room = null;
    this.showLabel();
  }

  private add(hazard: SessionHazard, room: HazardRoom): void {
    const placement = hazard.placement!;
    const group = new THREE.Group();
    group.name = `hazard:${hazard.id}`;
    group.position.set(...placement.position);
    group.rotation.y = placement.turn;
    group.scale.setScalar(placement.scale);
    const drawn: Drawn = { hazard, group, meshes: [], ready: false, frame: 0, hiding: null, gone: false };
    this.drawn.set(hazard.id, drawn);
    void this.load(drawn, room);
  }

  /** Every frame loads before the hazard shows; then its first frame replaces the real object. */
  private async load(drawn: Drawn, room: HazardRoom): Promise<void> {
    const { hazard } = drawn;
    try {
      const spark = await this.spark();
      const loaded = Math.ceil(hazard.frames / this.stride);
      // A few at a time, each given a time limit and tried again: in Safari, Spark's worker
      // sometimes never answers for a frame, and waiting for it kept the fire from ever showing
      // (#323). A frame that still fails shows its nearest loaded neighbour instead.
      const tried = await inBatches(loaded, FRAMES_AT_ONCE, async index => {
        const n = index * this.stride;
        const response = await fetch(frameUrl(hazard, n));
        if (!response.ok) return null;
        const bytes = await response.arrayBuffer();
        return withRetries<SplatMesh>(FRAME_TRIES, FRAME_TIMEOUT_MS, () => {
          // Spark takes the bytes it is given, so each try gets its own copy.
          const mesh = new spark.SplatMesh({ fileBytes: bytes.slice(0), fileName: `${n}.spz`, raycastable: false });
          return { ready: mesh.initialized.then(() => mesh), discard: () => mesh.dispose() };
        });
      });
      const meshes = fillGaps(tried);
      if (!meshes) throw new Error(`No frame of hazard ${hazard.id} could be loaded.`);
      if (tried.includes(null)) console.warn(`Hazard ${hazard.id}: ${tried.filter(mesh => !mesh).length} of ${loaded} frames could not be loaded.`);
      if (drawn.gone || this.room !== room) {
        for (const mesh of new Set(meshes)) mesh.dispose();
        return;
      }
      for (const mesh of meshes) {
        mesh.visible = false;
        drawn.group.add(mesh);
      }
      drawn.meshes = meshes;
      meshes[0].visible = true;
      room.group.add(drawn.group);
      drawn.hiding = this.hide(spark, room, hazard.hide);
      drawn.fire = this.measure(drawn, hazard.frames);
      if (drawn.fire) drawn.fade = this.fade(spark, room, drawn.meshes, drawn.fire);
      drawn.ready = true;
      if (this.onlyWhilePlaying) this.reveal(drawn, hazard.playing);
    } catch (error) {
      console.warn(error instanceof Error ? error.message : error);
    }
    this.showLabel();
  }

  /**
   * The fire's flames and own smoke, from every fourth of its frames (frames both a phone and the
   * headset load, so both measure the same), in room metres.
   */
  private measure(drawn: Drawn, frames: number): FireSmoke | null {
    try {
      const points: FirePoint[] = [];
      const at = new THREE.Vector3();
      const place = new THREE.Matrix4();
      drawn.group.updateMatrix();
      for (let n = 0; n < frames; n += 4) {
        const mesh = drawn.meshes[Math.floor(n / this.stride)];
        if (!mesh || n % this.stride) continue;
        mesh.updateMatrix();
        place.multiplyMatrices(drawn.group.matrix, mesh.matrix);
        mesh.forEachSplat((index, centre, _scales, _turn, opacity, colour) => {
          if (index % 3) return;
          at.copy(centre).applyMatrix4(place);
          points.push({ x: at.x, y: at.y, z: at.z, r: colour.r, g: colour.g, b: colour.b, opacity });
        });
      }
      return measureFire(points);
    } catch (error) {
      console.warn(error instanceof Error ? error.message : error);
      return null;
    }
  }

  /**
   * Fades the fire's own smoke out above its flames, over FIRE_FADE_METRES, so it carries on as
   * the room's smoke instead of ending at its box's top (#333). A plane in room metres, its inside
   * upward, edited into the fire's frames only.
   */
  private fade(spark: Spark, room: HazardRoom, meshes: SplatMesh[], fire: FireSmoke): THREE.Object3D {
    const plane = new spark.SplatEditSdf({ type: spark.SplatEditSdfType.PLANE, opacity: 0 });
    plane.position.set(0, fire.flameTop + FIRE_FADE_METRES / 2, 0);
    plane.rotation.x = Math.PI / 2;
    room.group.add(plane);
    for (const mesh of new Set(meshes)) {
      mesh.add(new spark.SplatEdit({ rgbaBlendMode: spark.SplatEditRgbaBlendMode.MULTIPLY, sdfs: [plane], softEdge: FIRE_FADE_METRES }));
    }
    return plane;
  }

  /** Hides the real object: its splats made invisible by a box edit, or its model if no splat. */
  private hide(spark: Spark, room: HazardRoom, id: string | null): Drawn['hiding'] {
    const box = hideBox(room.entities, id);
    if (!box || !id) return null;
    if (!room.splat) {
      const root = room.roots.get(id);
      if (!root) return null;
      root.visible = false;
      return { root };
    }
    // The box is in the room group, in room metres, so it shrinks and turns with the dollhouse.
    // Spark sizes a box by its scale: half its width, height and depth.
    const sdf = new spark.SplatEditSdf({ type: spark.SplatEditSdfType.BOX, opacity: 0 });
    sdf.position.set(box.centre.x, box.centre.y, box.centre.z);
    sdf.rotation.y = box.yaw;
    sdf.scale.set(box.half.x, box.half.y, box.half.z);
    room.group.add(sdf);
    // A child of the room's splat, so it edits that splat only, not the hazard's frames.
    const edit = new spark.SplatEdit({ rgbaBlendMode: spark.SplatEditRgbaBlendMode.MULTIPLY, sdfs: [sdf], softEdge: 0.02 });
    room.splat.add(edit);
    return { edit, box: sdf };
  }

  /** A fire is heard while it plays and shows, from its object's middle, else its frames' place. */
  private hear(drawn: Drawn, serverMs: number): void {
    if (!this.sound || !this.room) return;
    const { id, started_at: started } = drawn.hazard;
    if (!drawn.hazard.playing || !drawn.group.visible) {
      this.sound.stop(id);
      return;
    }
    const box = hideBox(this.room.entities, drawn.hazard.hide);
    const at = box ? new THREE.Vector3(box.centre.x, box.centre.y, box.centre.z) : drawn.group.position.clone();
    this.sound.play(id, this.room.group, at);
    // It roars louder as it flares up, and dies down with it (#331).
    if (started !== null) this.sound.level(id, flare(seedOf(id), (serverMs - started) / 1000));
  }

  /** Shows or hides a hazard and its hiding of the real object; true if that changed. */
  private reveal(drawn: Drawn, shown: boolean): boolean {
    // A fire put out (#348) leaves its object hidden, burnt, after its flames go.
    const hidden = shown || drawn.hazard.out === true;
    const hiding = drawn.hiding;
    const wasHidden = hiding ? ('edit' in hiding ? hiding.edit.visible : !hiding.root.visible) : hidden;
    if (drawn.group.visible === shown && wasHidden === hidden) return false;
    drawn.group.visible = shown;
    if (hiding && 'edit' in hiding) hiding.edit.visible = hidden;
    else if (hiding) hiding.root.visible = !hidden;
    return true;
  }

  private remove(id: string, drawn: Drawn): void {
    drawn.gone = true;
    this.sound?.stop(id);
    drawn.group.removeFromParent();
    drawn.fade?.removeFromParent();
    // A frame that couldn't load shares its neighbour's mesh, so each is disposed once.
    for (const mesh of new Set(drawn.meshes)) mesh.dispose();
    const hiding = drawn.hiding;
    if (hiding && 'edit' in hiding) {
      hiding.edit.removeFromParent();
      hiding.box.removeFromParent();
    } else if (hiding) {
      hiding.root.visible = true;
    }
    this.drawn.delete(id);
  }

  private showLabel(): void {
    const label = hazardsLabel([...this.drawn.values()].map(drawn => ({ id: drawn.hazard.id, ready: drawn.ready, frame: drawn.frame })));
    const hidden = [...this.drawn.values()].filter(drawn => drawn.hiding && drawn.group.visible).map(drawn => drawn.hazard.hide).join(',');
    const heard = this.sound ? this.sound.ids.join(',') : '';
    const smoking = this.smoke?.mesh.visible ? this.sources.map(source => source.id).join(',') : '';
    const { hazardHidden = '', hazardSound = '', hazardSmoke = '' } = this.container.dataset;
    if (label === this.label && hidden === hazardHidden && heard === hazardSound && smoking === hazardSmoke) return;
    this.container.dataset.hazardSmoke = smoking;
    this.label = label;
    this.container.dataset.hazards = label;
    this.container.dataset.hazardHidden = hidden;
    this.container.dataset.hazardSound = heard;
  }
}
