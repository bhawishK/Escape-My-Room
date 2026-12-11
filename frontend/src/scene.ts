import type { SplatMesh } from '@sparkjsdev/spark';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STANDING_EYE_HEIGHT } from './alignment';
import {
  LOOK_AHEAD_METRES, chevronsAlong, edgeArrow, guidanceLine, pointAlong, routeFrom, routeLength, type Point,
} from './exit-route';
import { FireSound } from './fire-sound';
import { SMOKE_SPLATS } from './smoke';
import { HazardFrames, type HazardRoom } from './hazard-frames';
import { ServerClock, lowEndDevice } from './hazard-playback';
import type { RoomPose } from './phone-view';
import type { SplatDrawn } from './tracking-stats';
import type {
  AlignmentState, Position, PresenceState, Role, RoomEntity, RoomGuidance, SessionState,
} from './protocol';
import { LateEntities, ModelCopies, applyPlacement, placeEntities, roomOwn } from './room';

const emptyRoom = (): SessionState['room'] => ({
  available: false, room_version: null, units: null, frame: null, quaternion_order: null, error: null,
  entities: [], splat_url: null, splat_phone_url: null, splat_placement: null, landmarks: [], map: null, loaded_by: { mobile_master: null, vr_solver: null },
});

const OVERVIEW_FOV = 60;
const PHONE_VIEW_FOV = 70;

export class DiagnosticScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(OVERVIEW_FOV, 1, 0.01, 100);
  private torchOn = false;
  private readonly marker: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
  private readonly people = new Map<Role, THREE.Group>();
  private localRole: Role | null = null;
  private readonly grid: THREE.GridHelper;
  private readonly loader = new GLTFLoader();
  private readonly late = new LateEntities(new ModelCopies(this.loader));
  /** The designer's giant hand reaching into the room from above (#185). */
  private readonly giantHand = giantHand();
  /** The way out to the exit the commander chose (#283): chevrons on the floor and a ring there. */
  private readonly routeMarks = routeMarks();
  private guidance: RoomGuidance | null = null;
  private routeDrawn = '';
  private readonly routeLine = document.createElement('p');
  private readonly edgeArrow = document.createElement('div');
  private readonly container: HTMLElement;
  private readonly roomAnchor = new THREE.Group();
  private roomGroup: THREE.Group | null = null;
  /** The room's splat, when it has one; Spark is loaded only for such rooms. */
  private splat: SplatMesh | null = null;
  /** The splat file drawn and how many splats it holds, for the diagnostic report. */
  splatDrawn: SplatDrawn | null = null;
  /**
   * When something drawn last changed other than the camera: state, a glide, a selection, a
   * loaded room. The phone draws on demand (#109), so it draws fully for a moment after this.
   */
  changedAt = -Infinity;
  /** What `apply` and the room's placements last drew, to tell a change from a repeat. */
  private drawnState = '';
  private drawnPlacement = '';
  private resize: () => void = () => undefined;
  private sparkReady: Promise<typeof import('@sparkjsdev/spark')> | null = null;
  private presenting = false;
  /** The pose this phone's full-screen room view looks from. */
  private following: RoomPose | null = null;
  private alignment: AlignmentState = { status: 'not_aligned', yaw: 0, origin: { x: 0, y: 0, z: 0 } };
  private entityRoots = new Map<string, THREE.Object3D>();
  private loadedVersion: number | null = null;
  private loadingVersion: number | null = null;
  private loadToken = 0;
  private readonly statusCanvas = document.createElement('canvas');
  private readonly statusTexture: THREE.CanvasTexture;
  private readonly statusLabel: THREE.Sprite;
  private statusText = '';
  /** Hazards in the room (#231), played on the server's clock, which each state sets this one by. */
  private readonly hazards: HazardFrames;
  private readonly clock = new ServerClock();
  private hazardRoom: HazardRoom | null = null;
  /** Says plainly, while a hazard is in the room, that it is a drill and not a real fire. */
  private readonly drillBadge = document.createElement('p');
  /** The smoke's haze over the view, and its warning, when the phone is held up in it (#331). */
  private readonly smokeHaze = document.createElement('div');
  private readonly smokeWarning = document.createElement('p');
  private smokeShown = -1;
  /** A message in front of the headset, instead of Press A or Aligned, until cleared. */
  private notice: string | null = null;
  private readonly raycaster = new THREE.Raycaster();
  /** Outlines the object the phone's gaze cursor is over. */
  private readonly highlight = new THREE.BoxHelper(new THREE.Object3D(), 0xffcc00);
  private highlighted: string | null = null;
  /** Outlines the object this phone has selected, in a colour apart from the gaze outline. */
  private readonly selection = new THREE.BoxHelper(new THREE.Object3D(), 0xff2d55);
  /** A halo around the selected object: only its far faces are drawn, so the object keeps its colour. */
  private readonly selectionShell = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({
      color: 0xff2d55, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.BackSide,
    }),
  );
  private selected: string | null = null;
  /** Outlines the object someone is holding, on both devices. */
  private readonly control = new THREE.BoxHelper(new THREE.Object3D(), 0xff9500);
  /** Beams from the headset controllers. Cyan misses; orange is on a movable object. */
  private readonly aimBeams: THREE.Mesh[] = [];
  private controlled: string | null = null;
  private predicted: { id: string; position: THREE.Vector3 } | null = null;
  /**
   * An object another device holds glides toward each accepted placement over about this many
   * milliseconds, rather than stepping at each network update; 0 draws each placement at once.
   * Only the drawing is smoothed: Python's placement is unchanged.
   */
  smoothingMs = 120;
  private smoothed: { id: string; target: THREE.Vector3 } | null = null;
  /** Where an object was drawn when its hold ended, to measure the jump to Python's final placement. */
  private settling: { id: string; from: THREE.Vector3 } | null = null;
  /** Called with how far an object jumped, in meters, to reach its final placement after a hold. */
  onCorrection: ((meters: number) => void) | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
    // The phone shows a hazard only once it plays: before that, the occupant only knows a drill is coming (#234).
    // Its fires are heard from the phone's view (#329).
    // Its fires are heard from the phone's view (#329), and fill the room with smoke (#331).
    const lowEnd = lowEndDevice();
    this.hazards = new HazardFrames(
      () => this.loadSpark(), container, lowEnd ? 2 : 1, true, new FireSound(this.camera),
      lowEnd ? SMOKE_SPLATS.lowEnd : SMOKE_SPLATS.phone,
    );
    this.smokeHaze.className = 'smoke-haze';
    this.smokeHaze.dataset.testid = 'smoke-haze';
    this.smokeHaze.setAttribute('aria-hidden', 'true');
    this.smokeWarning.className = 'smoke-warning';
    this.smokeWarning.dataset.testid = 'smoke-warning';
    this.smokeWarning.setAttribute('role', 'status');
    this.smokeWarning.textContent = 'Smoke above you · stay low';
    this.smokeWarning.hidden = true;
    container.append(this.smokeHaze, this.smokeWarning);
    this.drillBadge.className = 'drill-badge';
    this.drillBadge.setAttribute('role', 'status');
    this.drillBadge.dataset.testid = 'drill-badge';
    this.drillBadge.textContent = 'DRILL · practice only, not a real fire';
    this.drillBadge.hidden = true;
    container.append(this.drillBadge);
    this.routeLine.className = 'exit-line';
    this.routeLine.setAttribute('role', 'status');
    this.routeLine.dataset.testid = 'exit-line';
    this.routeLine.hidden = true;
    this.edgeArrow.className = 'exit-arrow';
    this.edgeArrow.dataset.testid = 'exit-arrow';
    this.edgeArrow.setAttribute('aria-hidden', 'true');
    this.edgeArrow.hidden = true;
    container.append(this.routeLine, this.edgeArrow);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.xr.enabled = true;
    this.camera.position.set(0, 1.6, 2.4);
    this.camera.lookAt(0, 0.6, -1.2);
    this.scene.background = new THREE.Color('#f5f5f7');
    this.scene.add(new THREE.HemisphereLight(0xdff7ff, 0x344156, 2));
    const light = new THREE.DirectionalLight(0xffffff, 2);
    light.position.set(2, 4, 1);
    this.scene.add(light);
    this.grid = new THREE.GridHelper(10, 20, 0xaeaeb2, 0xd8d8dc);
    this.scene.add(this.grid);
    this.roomAnchor.name = 'room-anchor';
    this.scene.add(this.roomAnchor);
    // The phone's accepted position, in room meters like the furniture.
    this.marker = new THREE.Mesh(
      new THREE.SphereGeometry(0.08, 24, 16),
      new THREE.MeshStandardMaterial({ color: 0x30b0c7, emissive: 0x0b3a42 }),
    );
    this.marker.name = 'phone-marker';
    this.marker.visible = false;
    this.roomAnchor.add(this.marker);
    this.roomAnchor.add(this.giantHand);
    this.roomAnchor.add(this.routeMarks.group);
    this.people.set('mobile_master', this.person(0x30b0c7, 'presence-phone'));
    this.people.set('vr_solver', this.person(0xff9500, 'presence-headset'));
    this.statusCanvas.width = 512;
    this.statusCanvas.height = 160;
    this.statusTexture = new THREE.CanvasTexture(this.statusCanvas);
    this.statusTexture.colorSpace = THREE.SRGBColorSpace;
    this.statusLabel = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.statusTexture, transparent: true, depthTest: false,
    }));
    this.statusLabel.scale.set(1.4, 0.44, 1);
    this.statusLabel.position.set(0, 1.45, -0.8);
    this.statusLabel.visible = false;
    this.roomAnchor.add(this.statusLabel);
    this.highlight.visible = false;
    this.scene.add(this.highlight);
    this.selection.visible = false;
    this.selectionShell.visible = false;
    this.scene.add(this.selection, this.selectionShell);
    this.control.visible = false;
    this.scene.add(this.control);
    container.append(this.renderer.domElement);
    container.dataset.view = 'overview';
    this.resize = () => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      this.renderer.setSize(width, height);
      this.camera.aspect = width / Math.max(height, 1);
      this.camera.updateProjectionMatrix();
    };
    new ResizeObserver(this.resize).observe(container);
    this.resize();
  }

  /** This page's role, so its own presence marker stays hidden. */
  setLocalRole(role: Role | null): void {
    // Called with every state: resizing redraws nothing until the next frame, and the
    // headset may not resize while presenting, so only a new role changes anything.
    if (role === this.localRole) return;
    this.localRole = role;
    // The phone draws one pixel per screen pixel: up to four times fewer than at two, which
    // leaves 8th Wall the time to track (#109). Its splat is small on a phone's screen anyway.
    this.renderer.setPixelRatio(role === 'mobile_master' ? 1 : Math.min(devicePixelRatio, 2));
    this.resize();
  }

  apply(state: SessionState): void {
    // Every state message comes here, the phone's own presence included: only what this view
    // draws, the marker and the other person, counts as a change.
    const drawn = JSON.stringify([
      state.marker.position,
      (['mobile_master', 'vr_solver'] as const).filter(who => who !== this.localRole).map(who => state.participants?.[who] ?? null),
    ]);
    if (drawn !== this.drawnState) {
      this.drawnState = drawn;
      this.changedAt = performance.now();
    }
    const position = state.marker.position;
    const phone = state.participants?.mobile_master;
    const phoneShown = phone?.tracking_status === 'tracked' || phone?.tracking_status === 'stale';
    // A phone looking out from its own view does not draw itself. A live presence marker replaces it.
    this.marker.visible = position !== null && this.following === null && !phoneShown;
    if (position) this.marker.position.set(position.x, position.y, position.z);
    for (const who of ['mobile_master', 'vr_solver'] as const) {
      this.showPerson(who, state.participants?.[who]);
    }
    this.guidance = state.room?.guidance ?? null;
    this.drawRoute();
  }

  private person(color: number, name: string): THREE.Group {
    const group = new THREE.Group();
    group.name = name;
    group.visible = false;
    const material = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.25 });
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.08, 24, 16), material);
    const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.2, 12), material.clone());
    arrow.rotation.x = Math.PI / 2;
    arrow.position.z = -0.18;
    group.add(head, arrow);
    this.roomAnchor.add(group);
    return group;
  }

  private showPerson(role: Role, presence: PresenceState | undefined): void {
    const group = this.people.get(role);
    if (!group) return;
    const visible = role !== this.localRole &&
      (presence?.tracking_status === 'tracked' || presence?.tracking_status === 'stale') &&
      presence.position !== null && presence.heading !== null;
    group.visible = visible;
    if (!presence?.position || presence.heading === null) return;
    group.position.set(presence.position.x, presence.position.y, presence.position.z);
    group.rotation.y = presence.heading;
    const stale = presence.tracking_status === 'stale';
    group.traverse(child => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      const material = mesh.material as THREE.MeshStandardMaterial;
      material.transparent = true;
      material.opacity = stale ? 0.35 : 1;
    });
  }

  /** Moves this device's view to the phone's room pose, or back to the default view with null. */
  follow(pose: RoomPose | null): void {
    this.following = pose;
    // The phone's view spans about what its camera sees along the screen's long side.
    const fov = pose ? PHONE_VIEW_FOV : OVERVIEW_FOV;
    if (this.camera.fov !== fov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    if (pose) {
      this.marker.visible = false;
      this.camera.position.set(pose.position.x, pose.position.y, pose.position.z);
      this.camera.quaternion.set(pose.orientation.x, pose.orientation.y, pose.orientation.z, pose.orientation.w);
      this.container.dataset.view = 'phone';
    } else {
      this.applyView(this.alignment);
    }
  }

  /** The room entity drawn at a point on the view, 0–1 across and down, or null where there is none. */
  entityAt(point: { x: number; y: number }): string | null {
    if (!this.roomGroup) return null;
    this.raycaster.setFromCamera(new THREE.Vector2(point.x * 2 - 1, 1 - point.y * 2), this.camera);
    // The nearest surface wins, so furniture in front hides what is behind it.
    const hit = this.raycaster.intersectObject(this.roomGroup, true)[0];
    for (let object: THREE.Object3D | null = hit?.object ?? null; object; object = object.parent) {
      for (const [id, root] of this.entityRoots) if (root === object) return id;
    }
    return null;
  }

  /**
   * The room entity at a point on the view, outlined until another is pointed at; null, and no
   * outline, where there is none or for a null point.
   */
  pointAt(point: { x: number; y: number } | null): string | null {
    const found = point ? this.entityAt(point) : null;
    if (found !== this.highlighted) {
      this.highlighted = found;
      const root = found ? this.entityRoots.get(found) : undefined;
      if (root) this.highlight.setFromObject(root);
      this.highlight.visible = root !== undefined;
    }
    return found;
  }

  /** Outlines the entity Python accepted as this phone's selection, or none for null. */
  select(id: string | null): void {
    if (id !== this.selected) this.changedAt = performance.now();
    this.selected = id;
    this.outlineSelection();
  }

  /**
   * Draws an entity where this device expects Python to put it, ahead of Python's answer; null
   * returns it to Python's placement at the next state.
   */
  predict(id: string | null, position: Position | null = null): void {
    if (!(id && position) && this.predicted) this.settling = { id: this.predicted.id, from: this.predicted.position.clone() };
    this.predicted = id && position ? { id, position: new THREE.Vector3(position.x, position.y, position.z) } : null;
    if (!this.predicted) return;
    this.entityRoots.get(this.predicted.id)?.position.copy(this.predicted.position);
    this.outlineSelection();
  }

  /** Whether the occupant holds the torch (#349): its beam thins the smoke ahead of the phone. */
  setTorch(on: boolean): void {
    this.torchOn = on;
  }

  /**
   * Glides an object another device holds toward its accepted placements; null ends the glide,
   * and the next placement, the final one, is drawn exactly.
   */
  smooth(id: string | null): void {
    if ((this.smoothed?.id ?? null) === id) return;
    const ending = this.smoothed;
    this.smoothed = null;
    const endingRoot = ending ? this.entityRoots.get(ending.id) : undefined;
    if (ending && endingRoot) this.settling = { id: ending.id, from: endingRoot.position.clone() };
    const root = id ? this.entityRoots.get(id) : undefined;
    if (id && root) this.smoothed = { id, target: root.position.clone() };
  }

  /** Moves any glide on by `ms` milliseconds of drawing, and hazards on to this moment. */
  tick(ms: number): void {
    // The torch's beam follows the phone each frame (#349).
    this.hazards.shineTorch(this.torchOn ? this.camera : null);
    if (this.hazards.tick(this.clock.now(Date.now()))) this.changedAt = performance.now();
    this.hazeOver();
    this.drawRoute();
    const root = this.smoothed ? this.entityRoots.get(this.smoothed.id) : undefined;
    if (!this.smoothed || !root) return;
    this.changedAt = performance.now();
    const blend = this.smoothingMs <= 0 ? 1 : 1 - Math.exp(-ms / this.smoothingMs);
    root.position.lerp(this.smoothed.target, blend);
    this.outlineSelection();
  }

  /**
   * Draws each controller's pointing ray in the local reference space. `targetId` is the movable
   * object one of them is on, outlined until the ray leaves it.
   */
  showAim(
    rays: readonly { origin: Position; direction: Position; onTarget: boolean; blocked?: boolean }[],
    targetId: string | null,
  ): void {
    while (this.aimBeams.length < rays.length) {
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.006, 0.006, 1, 6),
        new THREE.MeshBasicMaterial({ color: 0x30b0c7 }),
      );
      beam.frustumCulled = false;
      beam.visible = false;
      this.scene.add(beam);
      this.aimBeams.push(beam);
    }
    const up = new THREE.Vector3(0, 1, 0);
    this.aimBeams.forEach((beam, index) => {
      const ray = this.presenting ? rays[index] : undefined;
      if (!ray) {
        beam.visible = false;
        return;
      }
      const dir = new THREE.Vector3(ray.direction.x, ray.direction.y, ray.direction.z);
      if (dir.lengthSq() < 1e-8) {
        beam.visible = false;
        return;
      }
      dir.normalize();
      const reach = 4;
      beam.visible = true;
      beam.scale.set(1, reach, 1);
      beam.position.set(
        ray.origin.x + dir.x * reach / 2,
        ray.origin.y + dir.y * reach / 2,
        ray.origin.z + dir.z * reach / 2,
      );
      beam.quaternion.setFromUnitVectors(up, dir);
      const material = beam.material;
      if (material instanceof THREE.MeshBasicMaterial) {
        material.color.setHex(ray.blocked ? 0xff3b30 : ray.onTarget ? 0xff9500 : 0x30b0c7);
      }
    });
    const root = targetId ? this.entityRoots.get(targetId) : undefined;
    if (root) this.highlight.setFromObject(root);
    this.highlight.visible = root !== undefined;
    this.highlighted = targetId;
  }

  /** Outlines the object being held, or none for null. */
  showControl(id: string | null): void {
    // Called with every state message: only a new hold is a change.
    if (id !== this.controlled) this.changedAt = performance.now();
    this.controlled = id;
    this.outlineSelection();
  }

  private outlineSelection(): void {
    const held = this.controlled ? this.entityRoots.get(this.controlled) : undefined;
    if (held) this.control.setFromObject(held);
    this.control.visible = held !== undefined;
    const root = this.selected ? this.entityRoots.get(this.selected) : undefined;
    if (root) {
      this.selection.setFromObject(root);
      const bounds = new THREE.Box3().setFromObject(root);
      bounds.getCenter(this.selectionShell.position);
      bounds.getSize(this.selectionShell.scale).multiplyScalar(1.2);
    }
    this.selection.visible = root !== undefined;
    this.selectionShell.visible = root !== undefined;
    this.container.dataset.selected = root ? this.selected! : '';
  }

  async syncRoom(state: SessionState): Promise<{ version: number; acknowledge: boolean } | null> {
    if (state.server_time_ms !== undefined) this.clock.sample(state.server_time_ms, Date.now());
    const result = await this.syncRoomOnly(state);
    const hazards = state.room?.hazards ?? [];
    if (this.hazardRoom) {
      this.hazardRoom.entities = state.room.entities;
      this.hazardRoom.walls = state.room.walls;
    }
    this.hazards.sync(hazards, this.hazardRoom);
    const drill = state.drill ?? null;
    const playing = hazards.some(hazard => hazard.playing);
    this.drillBadge.hidden = hazards.length === 0 && drill === null;
    this.drillBadge.textContent = playing || !drill || drill.state !== 'preparing'
      ? 'DRILL · practice only, not a real fire'
      : 'DRILL · a drill is being prepared';
    return result;
  }

  private async syncRoomOnly(state: SessionState): Promise<{ version: number; acknowledge: boolean } | null> {
    const room = state.room ?? emptyRoom();
    if (!room.available || room.room_version === null) {
      this.clearRoom();
      if (room.error) throw new Error(room.error);
      return null;
    }
    if (this.loadedVersion !== room.room_version) {
      if (this.loadingVersion === room.room_version) return null;
      const token = ++this.loadToken;
      const version = room.room_version;
      this.loadingVersion = version;
      // Load every asset before showing any, so a failure never leaves a partial room. Placed
      // furniture is drawn by `late` once the room shows: several pieces can share one model.
      const own = roomOwn(room.entities);
      const urls = [...new Set(own.map(entity => entity.asset_url))];
      // A phone draws the lighter copy when the room has one.
      const splatUrl = this.localRole === 'mobile_master' && room.splat_phone_url ? room.splat_phone_url : room.splat_url;
      let roots: Map<string, THREE.Object3D>;
      let splat: SplatMesh | null;
      try {
        const loading = Promise.all(urls.map(url => this.loader.loadAsync(url).then(
          gltf => [url, gltf.scene] as const,
          () => { throw new Error(`The prepared room asset ${url.split('/').pop()} could not be loaded.`); },
        )));
        const [scenes, loadedSplat] = await Promise.all([
          loading,
          splatUrl ? this.loadSplat(splatUrl) : null,
        ]);
        splat = loadedSplat;
        if (token !== this.loadToken) {
          splat?.dispose();
          return null;
        }
        roots = placeEntities(new Map(scenes), own);
      } catch (error) {
        if (token !== this.loadToken) return null;
        this.clearRoom();
        throw error;
      }
      if (splat && room.splat_placement) {
        const { position, rotation, scale } = room.splat_placement;
        splat.position.set(position.x, position.y, position.z);
        splat.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
        splat.scale.setScalar(scale);
      }
      this.attach(roots, splat, own);
      this.drawLate(room.entities);
      this.splatDrawn = splat && splatUrl ? { file: splatUrl.split('/').pop() ?? splatUrl, splats: splat.packedSplats?.numSplats ?? 0 } : null;
      this.changedAt = performance.now();
      this.loadedVersion = version;
      this.loadingVersion = null;
      return { version, acknowledge: true };
    }
    const gliding = this.smoothed ? this.entityRoots.get(this.smoothed.id)?.position.clone() : undefined;
    this.drawLate(room.entities);
    applyPlacement(this.entityRoots, room.entities);
    // Applied with every state message: only a moved object counts as a change.
    const placed = JSON.stringify(room.entities.map(entity => [entity.position, entity.rotation]));
    if (placed !== this.drawnPlacement) {
      this.drawnPlacement = placed;
      this.changedAt = performance.now();
    }
    if (this.smoothed && gliding) {
      // The new placement becomes where the glide heads, from where it is drawn now.
      const root = this.entityRoots.get(this.smoothed.id);
      if (root) {
        this.smoothed.target.copy(root.position);
        root.position.copy(gliding);
      }
    }
    if (this.settling) {
      // The hold has ended and this is Python's final placement, drawn exactly.
      const root = this.entityRoots.get(this.settling.id);
      if (root) this.onCorrection?.(root.position.distanceTo(this.settling.from));
      this.settling = null;
    }
    // Python's answer is a moment old; the phone's own aim stays in charge of what it draws.
    if (this.predicted) this.entityRoots.get(this.predicted.id)?.position.copy(this.predicted.position);
    this.outlineSelection();
    return { version: room.room_version, acknowledge: false };
  }

  /** Draws furniture placed since the room loaded (#181), and takes away what is gone. */
  private drawLate(entities: readonly RoomEntity[]): void {
    if (!this.roomGroup) return;
    this.late.sync(entities, this.entityRoots, this.roomGroup, furniture => {
      this.changedAt = performance.now();
      this.container.dataset.furniture = String(furniture);
    });
  }

  /**
   * Draws the designer's giant hand with its fingertips at `position`, in room metres, its arm
   * reaching down from above; null hides it (#185).
   */
  showDesignerHand(position: Position | null, length: number | null = null): void {
    this.giantHand.visible = position !== null;
    this.container.dataset.designerHand = position ? 'shown' : '';
    if (!position) return;
    this.giantHand.position.set(position.x, position.y, position.z);
    // As long as the designer's hand is in the room, kept between 0.3 m and 2 m to be seen.
    const drawn = Math.min(2, Math.max(0.3, length ?? GIANT_HAND_METRES));
    this.giantHand.scale.setScalar(drawn / GIANT_HAND_METRES);
    this.container.dataset.designerHandLength = drawn.toFixed(2);
  }

  /**
   * The way out (#283): chevrons along the route to the exit the commander chose, from where this
   * phone stands, and a ring at the exit; the distance left and an arrow at the screen's edge
   * when the way on is out of sight. Called with each state and each frame, as the phone moves.
   */
  private drawRoute(): void {
    const guidance = this.guidance;
    const at = this.following?.position ?? null;
    const here: Point | null = at ? [at.x, at.z] : null;
    const route = guidance?.status === 'routing' && guidance.route ? routeFrom(guidance.route, here) : [];
    const left = route.length > 1 ? routeLength(route) : null;
    const key = JSON.stringify([guidance?.status ?? null, guidance?.route ?? null, here?.map(v => v.toFixed(1))]);
    if (key !== this.routeDrawn) {
      this.routeDrawn = key;
      this.changedAt = performance.now();
      const { group, chevrons, ring } = this.routeMarks;
      group.visible = route.length > 1;
      const placed = chevronsAlong(route).slice(0, MAX_CHEVRONS);
      const matrix = new THREE.Matrix4();
      const turn = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      const one = new THREE.Vector3(1, 1, 1);
      placed.forEach((chevron, index) => {
        turn.setFromAxisAngle(up, chevron.yaw);
        matrix.compose(new THREE.Vector3(chevron.x, ROUTE_LIFT, chevron.z), turn, one);
        chevrons.setMatrixAt(index, matrix);
      });
      chevrons.count = placed.length;
      chevrons.instanceMatrix.needsUpdate = true;
      const end = route[route.length - 1];
      if (end) ring.position.set(end[0], ROUTE_LIFT, end[1]);
      this.container.dataset.route = guidance?.status ?? '';
      this.container.dataset.chevrons = String(placed.length);
      this.container.dataset.routeLeft = left === null ? '' : left.toFixed(2);
      const line = guidanceLine(guidance, left);
      this.routeLine.hidden = line === null;
      this.routeLine.textContent = line ?? '';
      this.routeLine.dataset.status = guidance?.status ?? '';
    }
    this.pointEdgeArrow(route);
  }

  /**
   * Puts the exit line in `host`, before `before`: in the room view's messages, so it stacks with
   * them rather than covering them, and goes when the room view closes (#291).
   */
  placeExitLine(host: HTMLElement, before: Element | null): void {
    host.insertBefore(this.routeLine, before);
  }

  /** The arrow at the screen's edge, toward the way on, when that is out of sight (#283). */
  private pointEdgeArrow(route: readonly Point[]): void {
    const ahead = this.following && route.length > 1 ? pointAlong(route, LOOK_AHEAD_METRES) : null;
    let arrow: ReturnType<typeof edgeArrow> = null;
    if (ahead) {
      const point = this.roomAnchor.localToWorld(new THREE.Vector3(ahead[0], ROUTE_LIFT, ahead[1]));
      this.camera.updateMatrixWorld();
      const behind = point.clone().applyMatrix4(this.camera.matrixWorldInverse).z > 0;
      const ndc = point.project(this.camera);
      arrow = edgeArrow(ndc, behind);
    }
    this.edgeArrow.hidden = arrow === null;
    this.container.dataset.edgeArrow = arrow ? 'shown' : '';
    if (arrow) {
      this.edgeArrow.style.left = `${(arrow.left * 100).toFixed(1)}%`;
      this.edgeArrow.style.top = `${(arrow.top * 100).toFixed(1)}%`;
      this.edgeArrow.style.transform = `translate(-50%, -50%) rotate(${arrow.angle.toFixed(3)}rad)`;
    }
  }

  clearRoom(): void {
    this.showDesignerHand(null);
    this.guidance = null;
    this.drawRoute();
    this.loadToken += 1;
    this.loadedVersion = null;
    this.loadingVersion = null;
    this.hazards.clear();
    this.hazardRoom = null;
    this.drillBadge.hidden = true;
    this.roomGroup?.removeFromParent();
    this.roomGroup = null;
    this.splat?.dispose();
    this.splat = null;
    this.container.dataset.splat = '';
    this.entityRoots = new Map();
    this.pointAt(null);
    this.predicted = null;
    this.smoothed = null;
    this.settling = null;
    this.select(null);
    this.showControl(null);
    this.grid.visible = true;
  }

  setPresenting(active: boolean): void {
    this.presenting = active;
    this.applyView(this.alignment);
  }

  applyView(alignment: AlignmentState): void {
    this.alignment = alignment;
    const aligned = alignment.status === 'aligned';
    if (this.presenting && aligned) {
      const yaw = alignment.yaw;
      const cosine = Math.cos(yaw);
      const sine = Math.sin(yaw);
      const { x, y, z } = alignment.origin;
      this.roomAnchor.rotation.y = -yaw;
      this.roomAnchor.position.set(-cosine * x + sine * z, -y, -sine * x - cosine * z);
    } else {
      this.roomAnchor.rotation.y = 0;
      // Before alignment the headset's head starts near the `local` origin; stand it on the floor.
      this.roomAnchor.position.set(0, this.presenting ? -STANDING_EYE_HEIGHT : 0, 0);
    }
    // A tracked pose already places this device's view in the room.
    if (!this.presenting && !this.following && aligned) {
      this.camera.position.set(0, STANDING_EYE_HEIGHT, 0);
      this.camera.lookAt(0, STANDING_EYE_HEIGHT, -1.2);
    } else if (!this.presenting && !this.following && this.splat) {
      // A splat room looks right only near where it was filmed: its origin, facing the way the
      // video mostly faced. From the stand-in room's corner view it is mostly gaps and smears.
      this.camera.position.set(0, STANDING_EYE_HEIGHT, 0);
      this.camera.lookAt(0, STANDING_EYE_HEIGHT - 0.4, -1.2);
    } else if (!this.presenting && !this.following) {
      this.camera.position.set(0, 1.6, 2.4);
      this.camera.lookAt(0, 0.6, -1.2);
    }
    this.container.dataset.view = this.following ? 'phone' : aligned ? 'calibrated' : 'overview';
    this.refreshStatus();
  }

  /** Shows `text` on the headset sign. Null returns to Press A or Aligned. */
  showNotice(text: string | null): void {
    this.notice = text;
    this.refreshStatus();
  }

  private refreshStatus(): void {
    const aligned = this.alignment.status === 'aligned';
    this.paintStatus(this.notice ?? (aligned ? 'Aligned' : 'Press A'));
    this.statusLabel.visible = this.presenting;
  }

  private paintStatus(text: string): void {
    if (this.statusText === text) return;
    this.statusText = text;
    const context = this.statusCanvas.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, this.statusCanvas.width, this.statusCanvas.height);
    context.fillStyle = '#08111ee8';
    context.fillRect(0, 0, this.statusCanvas.width, this.statusCanvas.height);
    context.fillStyle = text === 'Aligned' ? '#81ded1' : '#ffd399';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const maxWidth = this.statusCanvas.width - 40;
    let size = 64;
    context.font = `700 ${size}px sans-serif`;
    while (size > 28 && context.measureText(text).width > maxWidth) {
      size -= 4;
      context.font = `700 ${size}px sans-serif`;
    }
    context.fillText(text, this.statusCanvas.width / 2, this.statusCanvas.height / 2);
    this.statusTexture.needsUpdate = true;
  }

  /** Downloads and prepares a room splat, loading Spark the first time one is needed. */
  private loadSpark(): Promise<typeof import('@sparkjsdev/spark')> {
    this.sparkReady ??= import('@sparkjsdev/spark').then(spark => {
      this.scene.add(new spark.SparkRenderer({ renderer: this.renderer }));
      return spark;
    });
    return this.sparkReady;
  }

  private async loadSplat(url: string): Promise<SplatMesh> {
    const failed = new Error(`The prepared room splat ${url.split('/').pop()} could not be loaded.`);
    try {
      const [spark, response] = await Promise.all([this.loadSpark(), fetch(url)]);
      if (!response.ok) throw failed;
      const mesh = new spark.SplatMesh({
        fileBytes: await response.arrayBuffer(),
        fileName: url.split('/').pop(),
        // Aiming hits the entities, not hundreds of thousands of splats.
        raycastable: false,
      });
      await mesh.initialized;
      return mesh;
    } catch {
      throw failed;
    }
  }

  /** How deep the phone is in the smoke (#331), shown as haze and, well inside, a warning. */
  private hazeOver(): void {
    let depth = 0;
    if (this.roomGroup) {
      const at = this.roomGroup.worldToLocal(this.camera.getWorldPosition(new THREE.Vector3()));
      depth = this.hazards.smokeDepth(at);
    }
    const shown = Math.round(depth * 20) / 20;
    if (shown === this.smokeShown) return;
    this.smokeShown = shown;
    this.smokeHaze.style.opacity = String(shown * 0.85);
    this.smokeWarning.hidden = shown < 0.35;
    this.container.dataset.smokeDepth = shown.toFixed(2);
  }

  private attach(
    roots: Map<string, THREE.Object3D>,
    splat: SplatMesh | null = null,
    entities: readonly RoomEntity[] = [],
  ): void {
    this.roomGroup?.removeFromParent();
    this.splat?.dispose();
    const group = new THREE.Group();
    group.name = 'prepared-room';
    group.add(...roots.values());
    if (splat) {
      // The splat shows the room. Static entities stay, unseen, so aiming still stops at
      // furniture and walking still keeps to the floor; movable ones are drawn over it.
      group.add(splat);
      for (const entity of entities) {
        const root = roots.get(entity.id);
        if (root && entity.kind === 'static') root.visible = false;
      }
    }
    this.splat = splat;
    this.container.dataset.splat = splat ? 'shown' : '';
    this.roomGroup = group;
    this.entityRoots = roots;
    this.hazardRoom = { group, splat, entities, roots };
    this.roomAnchor.add(group);
    this.grid.visible = false;
    // A splat room changes where the overview looks from.
    this.applyView(this.alignment);
  }
}

/** The path and ring sit this far above the floor, so the floor doesn't hide them. */
/** The route's marks sit this far above the floor, so the floor doesn't hide them. */
const ROUTE_LIFT = 0.02;
const MAX_CHEVRONS = 80;

/**
 * The way out (#283): green chevrons lying on the floor, each pointing along -z before it is
 * turned, and a ring at the exit.
 */
function routeMarks(): { group: THREE.Group; chevrons: THREE.InstancedMesh; ring: THREE.Mesh } {
  const group = new THREE.Group();
  group.name = 'exit-route';
  const material = new THREE.MeshBasicMaterial({ color: 0x30d080, transparent: true, opacity: 0.9, depthTest: false, side: THREE.DoubleSide });
  const shape = new THREE.Shape([
    new THREE.Vector2(0, 0.12), new THREE.Vector2(0.16, -0.04), new THREE.Vector2(0.16, -0.12),
    new THREE.Vector2(0, 0.04), new THREE.Vector2(-0.16, -0.12), new THREE.Vector2(-0.16, -0.04),
  ]);
  const geometry = new THREE.ShapeGeometry(shape);
  // Lying on the floor: the shape's +y, its point, becomes -z.
  geometry.rotateX(-Math.PI / 2);
  const chevrons = new THREE.InstancedMesh(geometry, material, MAX_CHEVRONS);
  chevrons.name = 'exit-chevrons';
  chevrons.count = 0;
  chevrons.renderOrder = 5;
  chevrons.frustumCulled = false;
  const ringGeometry = new THREE.RingGeometry(0.22, 0.32, 40);
  ringGeometry.rotateX(-Math.PI / 2);
  const ring = new THREE.Mesh(ringGeometry, material);
  ring.name = 'exit-ring';
  ring.renderOrder = 5;
  group.add(chevrons, ring);
  group.visible = false;
  return { group, chevrons, ring };
}

/**
 * A giant see-through hand, fingertips at its origin, reaching down from an arm above it (#185).
 * Amber, as the headset's presence marker is.
 */
/** The giant hand's model, wrist to fingertip, before scaling. */
const GIANT_HAND_METRES = 0.85;

function giantHand(): THREE.Group {
  const material = new THREE.MeshStandardMaterial({ color: 0xff9f0a, transparent: true, opacity: 0.45, depthWrite: false });
  const group = new THREE.Group();
  group.name = 'designer-hand';
  const palm = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.45, 0.14), material);
  palm.position.y = 0.6;
  const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 3, 16), material);
  arm.position.y = 0.6 + 0.225 + 1.5;
  group.add(palm, arm);
  // Four fingers hanging down to the fingertips, and a thumb to the side.
  for (const x of [-0.18, -0.06, 0.06, 0.18]) {
    const finger = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.3, 4, 8), material);
    finger.position.set(x, 0.2, 0);
    group.add(finger);
  }
  const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.22, 4, 8), material);
  thumb.position.set(0.3, 0.45, 0.02);
  thumb.rotation.z = Math.PI / 4;
  group.add(thumb);
  group.visible = false;
  return group;
}
