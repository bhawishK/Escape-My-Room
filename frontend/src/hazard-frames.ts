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
 * burns (#329).
 */
import type { SplatMesh } from '@sparkjsdev/spark';
import * as THREE from 'three';
import type { FireSound } from './fire-sound';
import {
  FRAME_TIMEOUT_MS, FRAME_TRIES, FRAMES_AT_ONCE, fillGaps, frameAt, frameUrl, hazardsLabel, hideBox, inBatches, withRetries,
  type SessionHazard,
} from './hazard-playback';
import type { RoomEntity } from './protocol';

type Spark = typeof import('@sparkjsdev/spark');

/** The room the hazards are drawn in: its group in room metres, its splat, and its objects. */
export interface HazardRoom {
  group: THREE.Group;
  splat: SplatMesh | null;
  entities: readonly RoomEntity[];
  roots: ReadonlyMap<string, THREE.Object3D>;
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
}

export class HazardFrames {
  private readonly drawn = new Map<string, Drawn>();
  private room: HazardRoom | null = null;
  private label = '';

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
      this.hear(drawn);
      // The loaded frame at or before this moment's: with a stride of 2, frame 7 shows frame 6.
      const frame = Math.min(Math.floor(frameAt(drawn.hazard, serverMs) / this.stride), drawn.meshes.length - 1);
      if (frame === drawn.frame) continue;
      drawn.meshes[drawn.frame].visible = false;
      drawn.meshes[frame].visible = true;
      drawn.frame = frame;
      changed = true;
    }
    this.showLabel();
    return changed;
  }

  /** How many hazards are in the room, loaded or not. */
  get count(): number {
    return this.drawn.size;
  }

  /** Takes every hazard away, as when the room changes. */
  clear(): void {
    for (const [id, drawn] of this.drawn) this.remove(id, drawn);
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
      drawn.ready = true;
      if (this.onlyWhilePlaying) this.reveal(drawn, hazard.playing);
    } catch (error) {
      console.warn(error instanceof Error ? error.message : error);
    }
    this.showLabel();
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
  private hear(drawn: Drawn): void {
    if (!this.sound || !this.room) return;
    const id = drawn.hazard.id;
    if (!drawn.hazard.playing || !drawn.group.visible) {
      this.sound.stop(id);
      return;
    }
    const box = hideBox(this.room.entities, drawn.hazard.hide);
    const at = box ? new THREE.Vector3(box.centre.x, box.centre.y, box.centre.z) : drawn.group.position.clone();
    this.sound.play(id, this.room.group, at);
  }

  /** Shows or hides a hazard and its hiding of the real object; true if that changed. */
  private reveal(drawn: Drawn, shown: boolean): boolean {
    if (drawn.group.visible === shown) return false;
    drawn.group.visible = shown;
    const hiding = drawn.hiding;
    if (hiding && 'edit' in hiding) hiding.edit.visible = shown;
    else if (hiding) hiding.root.visible = !shown;
    return true;
  }

  private remove(id: string, drawn: Drawn): void {
    drawn.gone = true;
    this.sound?.stop(id);
    drawn.group.removeFromParent();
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
    const { hazardHidden = '', hazardSound = '' } = this.container.dataset;
    if (label === this.label && hidden === hazardHidden && heard === hazardSound) return;
    this.label = label;
    this.container.dataset.hazards = label;
    this.container.dataset.hazardHidden = hidden;
    this.container.dataset.hazardSound = heard;
  }
}
