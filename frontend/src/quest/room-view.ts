import type { SplatMesh } from '@sparkjsdev/spark';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STANDING_EYE_HEIGHT } from '../alignment';
import { ServerClock } from '../hazard-playback';
import type { AlignmentState, CatalogueItem, Position, PresenceState, RoomEntity, RoomExit, SessionState } from '../protocol';
import { RAY_REACH_METERS } from '../grab';
import { LateEntities, ModelCopies, applyPlacement, placeEntities, roomOwn } from '../room';
import {
  LIFE_SIZE, residentFigure, scaleLabel, type DollhouseView,
} from './dollhouse';
import { FireSound } from '../fire-sound';
import { SMOKE_SPLATS } from '../smoke';
import { HazardFrames, type HazardRoom } from '../hazard-frames';
import { exitLook } from './exits';
import { cutAway, wallBox, wallOutline, type WallSegment } from './walls';
import type { FireStep, ObjectStatus } from './drill';
import { POINT_BUTTON_METRES, POINT_NAMES, type PointAction, type PointMenu } from './point-menu';
import { LABEL_ASPECT, labelAbove } from './label-place';
import type { RoomMark } from './voice-status';
import { BUTTON_WIDTH, LINE_WIDTH, PANEL_HEIGHT, TAB_NAMES, TAB_WIDTH, WRIST_TABS, type WristButton, type WristMenu } from './wrist-menu';

/** A ray drawn from a controller, a hand or a fingertip, in the `local` reference space. */
export interface DrawnRay {
  origin: Position;
  direction: Position;
  /** The colour says what it is on: cyan nothing, orange a movable object, red one the phone holds. */
  look: 'miss' | 'target' | 'blocked';
}

const RAY_COLOURS = { miss: 0x30b0c7, target: 0xff9500, blocked: 0xff3b30 } as const;
const REACH_METRES = RAY_REACH_METERS;
/** The card of a piece being made: its size, and how far above the hand it is held. */
const CARD_METRES = 0.14;
const CARD_ABOVE_HAND = 0.1;
/** Palette previews fit a cube this size; the held piece's label is this wide, this far above it. */
const PREVIEW_METRES = 0.065;
const LABEL_WIDTH = 0.18;
const LABEL_ABOVE = 0.03;
/** The label of a piece being resized (#202): this wide, this far above its top. */
const RESIZE_LABEL_WIDTH = 0.24;
const RESIZE_LABEL_ABOVE = 0.06;
/** The pinch cue (#298) is this wide, this far above the fingertip. */
const CUE_METRES = 0.12;
const CUE_ABOVE = 0.045;
const ROOM_BACKGROUND = new THREE.Color('#f5f5f7');

/**
 * The live room in the headset's IWSDK scene: the prepared room's objects and its splat, the
 * phone user's marker, and the rays. Like the phone page's `DiagnosticScene`, but drawing into
 * IWSDK's scene and renderer, and only what the headset needs.
 */
export class QuestRoom {
  /** Holds the room in room metres; turned and moved by the headset's alignment. */
  readonly anchor = new THREE.Group();
  /** Draws the aligned room smaller, turned and moved as the dollhouse (#180); life size by default. */
  private readonly dollhouse = new THREE.Group();
  private readonly loader = new GLTFLoader();
  /** Every catalogue model, loaded once for the room and the palette alike. */
  private readonly models = new ModelCopies(this.loader);
  private readonly late = new LateEntities(this.models);
  private readonly phone: THREE.Group;
  private readonly highlight = new THREE.BoxHelper(new THREE.Object3D(), 0xffcc00);
  /** The commander's pointed spot on the room's floor, in room metres (#248). */
  /** The room's walls (#269), in room metres: see-through panels only while the room is a dollhouse. */
  private readonly wallGroup = new THREE.Group();
  /** The walls' outlines: floor line, top line and corners, drawn at every scale over the splat. */
  private readonly wallOutlines = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: WALL_OUTLINE_COLOUR, transparent: true, opacity: WALL_OUTLINE_OPACITY, depthTest: false }),
  );
  /** The room's exits (#282): an outline round each opening and a ring on the floor inside it. */
  private readonly exitGroup = new THREE.Group();
  private exitsDrawn = '';
  /** The phone user's route to the chosen exit (#284), as Python sends it. */
  private readonly routeLine = routeLine();
  private routeDrawn = '';
  private readonly offerLabel = buttonSprite('Exit · guide here', '#2f8f5f', 'exit-offer', OFFER_LABEL_METRES);
  private walls: WallSegment[] = [];
  private wallsDrawn = '';
  private wallsCut = '';
  private readonly control = new THREE.BoxHelper(new THREE.Object3D(), 0xff9500);
  private readonly rays: THREE.Mesh[] = [];
  /** The picture of a piece being made (#186), held in the hand. */
  private readonly card = new THREE.Mesh(
    new THREE.PlaneGeometry(CARD_METRES, CARD_METRES),
    new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }),
  );
  private cardUrl: string | null = null;
  /** The wrist menu above the left hand (#204), its catalogue previews, and the piece taken from it (#184). */
  private readonly palette = new THREE.Group();
  private readonly previews = new Map<string, THREE.Object3D>();
  /** The tabs (#277, #377), each drawn chosen or not. */
  private readonly tabs = WRIST_TABS.map(tab => ({
    on: buttonSprite(TAB_NAMES[tab], '#2f6fc6', `wrist:tab:${tab}`, TAB_WIDTH),
    off: buttonSprite(TAB_NAMES[tab], '#5b6472', `wrist:tab:${tab}:off`, TAB_WIDTH),
  }));
  /** The fire button's four faces (#277): Prepare, making, Start and Stop. */
  private readonly fireFaces: Record<FireStep, THREE.Sprite> = {
    prepare: buttonSprite('Prepare fire', '#2f6fc6', 'wrist:fire:prepare', BUTTON_WIDTH.fire),
    making: buttonSprite('Making…', '#5b6472', 'wrist:fire:making', BUTTON_WIDTH.fire),
    start: buttonSprite('Start fire', '#2f8f5f', 'wrist:fire:start', BUTTON_WIDTH.fire),
    stop: buttonSprite('Stop fire', '#c62f2f', 'wrist:fire:stop', BUTTON_WIDTH.fire),
  };
  /** Each other button, and the other face some have: Listening while speaking, Stop while making. */
  private readonly wristButtons: Record<Exclude<WristButton, 'fire'>, { idle: THREE.Sprite; busy: THREE.Sprite | null }> = {
    speak: {
      idle: buttonSprite('Hold to speak', '#2f8f5f', 'wrist:speak', BUTTON_WIDTH.speak),
      busy: buttonSprite('Listening…', '#c62f2f', 'wrist:speak:busy', BUTTON_WIDTH.speak),
    },
    make: {
      idle: buttonSprite('Make it', '#2f6fc6', 'wrist:make', BUTTON_WIDTH.make),
      busy: buttonSprite('Stop', '#c62f2f', 'wrist:make:busy', BUTTON_WIDTH.make),
    },
    cancel: { idle: buttonSprite('Call off', '#5b6472', 'wrist:cancel', BUTTON_WIDTH.cancel), busy: null },
    floor: {
      idle: buttonSprite('Floor', '#5b6472', 'wrist:floor', BUTTON_WIDTH.floor),
      busy: buttonSprite('Touch floor…', '#c68a2f', 'wrist:floor:busy', BUTTON_WIDTH.floor),
    },
    exit: { idle: buttonSprite('Exit VR', '#c62f2f', 'wrist:exit', BUTTON_WIDTH.exit), busy: null },
    // Shown only while guiding (#277): it stops guiding.
    guide: { idle: buttonSprite('Guiding · Stop', '#c68a2f', 'wrist:guide', BUTTON_WIDTH.guide), busy: null },
    mute: {
      idle: buttonSprite('Mute', '#5b6472', 'wrist:mute', BUTTON_WIDTH.mute),
      busy: buttonSprite('Unmute', '#c62f2f', 'wrist:mute:busy', BUTTON_WIDTH.mute),
    },
  };
  private readonly wristLine = textSprite('');
  private wristText = '';
  /** The Voice tab's panel of lines (#377), and what it last drew. */
  private readonly wristPanel = panelSprite();
  private panelText = '';
  /** The menu a tap opens at what it points at (#297): its buttons and the object's name. */
  private readonly pointGroup = new THREE.Group();
  private readonly pointButtons: Record<PointAction, THREE.Sprite> = {
    fire: buttonSprite(POINT_NAMES.fire, '#c6532f', 'point:fire', POINT_BUTTON_METRES),
    move: buttonSprite(POINT_NAMES.move, '#2f6fc6', 'point:move', POINT_BUTTON_METRES),
    resize: buttonSprite(POINT_NAMES.resize, '#2f8f5f', 'point:resize', POINT_BUTTON_METRES),
    remove: buttonSprite(POINT_NAMES.remove, '#5b6472', 'point:remove', POINT_BUTTON_METRES),
    start: buttonSprite(POINT_NAMES.start, '#2f8f5f', 'point:start', POINT_BUTTON_METRES),
    put_out: buttonSprite(POINT_NAMES.put_out, '#2f8f5f', 'point:put_out', POINT_BUTTON_METRES),
    too_big: buttonSprite(POINT_NAMES.too_big, '#c6532f', 'point:too_big', POINT_BUTTON_METRES),
  };
  private readonly pointTitle = textSprite('');
  private pointText = '';
  /** What a pinch does now, at the fingertip (#298). */
  private readonly cue = textSprite('');
  private cueText = '';
  /** The piece being resized, drawn at its new scale until Python says so, and its size label. */
  private resizing: { id: string; scale: number } | null = null;
  private readonly resizeLabel = textSprite('');
  private resizeText = '';
  private held: { id: string; root: THREE.Group; label: THREE.Sprite; height: number } | null = null;
  /** The phone user's latest presence, and the dollhouse view the figure is drawn in (#182). */
  private presence: PresenceState | undefined = undefined;
  private view: DollhouseView = LIFE_SIZE;
  private roomGroup: THREE.Group | null = null;
  private splat: SplatMesh | null = null;
  private sparkReady: Promise<typeof import('@sparkjsdev/spark')> | null = null;
  private entityRoots = new Map<string, THREE.Object3D>();
  /** A flame over each room object with a fire already made (#339), by the object's id. */
  private readonly fireMarks = new Map<string, THREE.Sprite>();
  /** The spoken drill's objects (#378): each outlined, with its label above, by id. */
  private readonly spokenMarks = new Map<string, { box: THREE.Box3Helper; label: THREE.Sprite; text: string }>();
  /** The drill's status over its object (#379), and what it was last drawn saying. */
  private readonly statusLabel = textSprite('');
  private statusDrawn = '';
  /** A box measured again each frame for the spoken marks, so none is made per frame. */
  private readonly measured = new THREE.Box3();
  private loadedVersion: number | null = null;
  private loadingVersion: number | null = null;
  private loadToken = 0;
  private presenting = false;
  /** Whether the VR reference space's y = 0 is the real floor (#207). */
  private onFloor = false;
  /** Where the real floor is in that space, as touched (#218). */
  private floorHeight = 0;
  private alignment: AlignmentState = { status: 'not_aligned', yaw: 0, origin: { x: 0, y: 0, z: 0 } };
  private predicted: { id: string; position: THREE.Vector3 } | null = null;
  /** An object the phone holds glides to each placement Python sends, over about this long. */
  private readonly glideMs = 120;
  private gliding: { id: string; target: THREE.Vector3 } | null = null;
  /** Hazards in the room (#230), played on the server's clock, which each state sets this one by. */
  private readonly hazards: HazardFrames;
  private readonly clock = new ServerClock();
  private hazardRoom: HazardRoom | null = null;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly container: HTMLElement,
    /** The head, which hears the fires (#329). */
    head: THREE.Object3D,
  ) {
    // Its fires are heard from the head (#329) and fill the room, and the dollhouse, with smoke (#331).
    this.hazards = new HazardFrames(() => this.loadSpark(), container, 1, false, new FireSound(head), SMOKE_SPLATS.headset);
    this.anchor.name = 'room-anchor';
    this.wallGroup.name = 'walls';
    this.wallGroup.visible = false;
    this.anchor.add(this.wallGroup);
    this.wallOutlines.name = 'wall-outlines';
    // Over the splat, which writes no depth the lines could hide behind reliably.
    this.wallOutlines.renderOrder = 2;
    this.wallOutlines.frustumCulled = false;
    this.anchor.add(this.wallOutlines);
    this.exitGroup.name = 'exits';
    this.anchor.add(this.exitGroup);
    this.anchor.add(this.routeLine);
    this.offerLabel.visible = false;
    scene.add(this.offerLabel);
    this.dollhouse.name = 'dollhouse';
    this.dollhouse.add(this.anchor);
    scene.add(this.dollhouse);
    scene.background = ROOM_BACKGROUND;
    scene.add(new THREE.HemisphereLight(0xdff7ff, 0x344156, 2));
    const light = new THREE.DirectionalLight(0xffffff, 2);
    light.position.set(2, 4, 1);
    scene.add(light);
    this.phone = person(0x30b0c7);
    // In the scene, not the anchor: `residentFigure` places the marker, also in a dollhouse (#182).
    scene.add(this.phone);
    this.highlight.visible = false;
    this.control.visible = false;
    scene.add(this.highlight, this.control);
    this.card.name = 'piece-card';
    this.card.visible = false;
    scene.add(this.card);
    this.palette.name = 'palette';
    this.palette.visible = false;
    for (const tab of this.tabs) this.palette.add(tab.on, tab.off);
    this.palette.add(...Object.values(this.fireFaces));
    for (const { idle, busy } of Object.values(this.wristButtons)) this.palette.add(idle, ...(busy ? [busy] : []));
    this.wristLine.name = 'wrist:line';
    this.wristLine.scale.set(LINE_WIDTH, LINE_WIDTH / 6, 1);
    this.palette.add(this.wristLine);
    this.wristPanel.name = 'wrist:panel';
    this.wristPanel.scale.set(LINE_WIDTH, PANEL_HEIGHT, 1);
    this.palette.add(this.wristPanel);
    scene.add(this.palette);
    this.pointGroup.name = 'point-menu';
    this.pointGroup.visible = false;
    this.pointTitle.scale.set(0.24, 0.04, 1);
    this.pointGroup.add(this.pointTitle, ...Object.values(this.pointButtons));
    scene.add(this.pointGroup);
    this.cue.name = 'pinch-cue';
    this.cue.visible = false;
    this.cue.scale.set(CUE_METRES, CUE_METRES / 6, 1);
    scene.add(this.cue);
    this.statusLabel.name = 'object-status';
    this.statusLabel.visible = false;
    scene.add(this.statusLabel);
    this.resizeLabel.name = 'resize-label';
    this.resizeLabel.visible = false;
    this.resizeLabel.scale.set(RESIZE_LABEL_WIDTH, RESIZE_LABEL_WIDTH / 6, 1);
    scene.add(this.resizeLabel);
    this.container.dataset.scale = scaleLabel(this.view.scale);
    this.align(this.alignment);
  }

  /** Draws the phone user where Python last placed them; faded while their tracking is stale. */
  /**
   * The room's exits (#282): each outlined at its door, faintly in the dollhouse and steadily at
   * life size; the one a ray offers in yellow with "Exit · guide here" over it; the one guided to in green.
   */
  showExits(exits: readonly RoomExit[], offered: string | null, chosen: string | null): void {
    const key = JSON.stringify(exits);
    if (key !== this.exitsDrawn) {
      this.exitsDrawn = key;
      for (const child of [...this.exitGroup.children]) {
        this.exitGroup.remove(child);
        child.traverse(part => {
          const mesh = part as THREE.Mesh;
          mesh.geometry?.dispose();
          (mesh.material as THREE.Material | undefined)?.dispose();
        });
      }
      for (const exit of exits) this.exitGroup.add(exitMarker(exit));
    }
    const small = this.view.scale < LIFE_SIZE_SCALE;
    for (const marker of this.exitGroup.children) {
      const { look, visible, opacity } = exitLook(marker.name, offered, chosen, small);
      marker.visible = visible;
      marker.traverse(part => {
        const material = (part as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
        if (!material) return;
        material.color.set(EXIT_COLOURS[look]);
        material.opacity = opacity;
      });
    }
    const exit = exits.find(candidate => candidate.id === offered);
    this.offerLabel.visible = exit !== undefined;
    if (exit) {
      const top = new THREE.Vector3(exit.centre[0], exit.centre[1] + exit.height / 2, exit.centre[2]);
      this.anchor.localToWorld(top);
      // Readable in a hand-sized room and across a real one.
      const width = small ? OFFER_LABEL_METRES * 0.5 : OFFER_LABEL_METRES;
      this.offerLabel.scale.set(width, width / 3, 1);
      this.offerLabel.position.set(top.x, top.y + width / 3, top.z);
    }
    this.container.dataset.exitOffered = offered ?? '';
    this.container.dataset.exitChosen = chosen ?? '';
  }

  /** The phone user's way out (#284): a green line on the floor, in the dollhouse or the room. */
  showRoute(route: readonly [number, number][] | null): void {
    const key = JSON.stringify(route);
    if (key === this.routeDrawn) return;
    this.routeDrawn = key;
    this.routeLine.visible = route !== null && route.length > 1;
    this.container.dataset.route = route ? String(route.length) : '';
    if (!route || route.length < 2) return;
    this.routeLine.geometry.dispose();
    this.routeLine.geometry = new THREE.BufferGeometry().setFromPoints(
      route.map(([x, z]) => new THREE.Vector3(x, ROUTE_LIFT, z)));
  }

  showPhone(presence: PresenceState | undefined): void {
    this.presence = presence;
    this.drawPhone();
  }

  /** Puts the phone user's marker where their phone is, in the room or the dollhouse (#182). */
  private drawPhone(): void {
    const anchor = { yaw: this.anchor.rotation.y, offset: this.anchor.position };
    const figure = residentFigure(this.presence, this.view, anchor);
    this.phone.visible = figure !== null;
    this.container.dataset.phoneShown = String(figure !== null);
    if (!figure) return;
    this.phone.position.set(figure.position.x, figure.position.y, figure.position.z);
    this.phone.rotation.y = figure.heading;
    this.phone.scale.setScalar(figure.scale);
    this.container.dataset.phoneScale = figure.scale.toFixed(3);
    this.phone.traverse(child => {
      const material = (child as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!material) return;
      material.transparent = true;
      // The view cone stays faint, so the figure shows through it (#248).
      material.opacity = child.name === VIEW_CONE ? VIEW_CONE_OPACITY * figure.opacity : figure.opacity;
    });
    this.container.dataset.phoneFacing = figure.heading.toFixed(2);
  }

  /**
   * Puts the room where the headset's alignment says it is; before alignment, the floor under the
   * eyes: on the real floor when the reference space has one (`onFloor`, #207), else standing eye
   * height below them.
   */
  setPresenting(active: boolean, onFloor = false): void {
    this.presenting = active;
    this.onFloor = onFloor;
    this.align(this.alignment);
  }

  /**
   * Where the real floor is in the `local-floor` space, as touched (#218); null for its own y = 0.
   * Lined up, the alignment carries it; before that, the room stands on it.
   */
  setFloor(height: number | null): void {
    this.floorHeight = height ?? 0;
    this.align(this.alignment);
  }

  align(alignment: AlignmentState): void {
    this.alignment = alignment;
    if (this.presenting && alignment.status === 'aligned') {
      const { yaw, origin: { x, y, z } } = alignment;
      const cosine = Math.cos(yaw);
      const sine = Math.sin(yaw);
      // The inverse of `roomPoint`: room metres back into the `local` reference space.
      this.anchor.rotation.y = -yaw;
      this.anchor.position.set(-cosine * x + sine * z, -y, -sine * x - cosine * z);
    } else {
      this.anchor.rotation.y = 0;
      // The `local` space starts at the eyes, so in VR the room's floor is standing eye height
      // below; `local-floor` has the real floor at y = 0 (#207). On the page the preview camera
      // stands on the room's own floor.
      this.anchor.position.set(0, this.presenting && !this.onFloor ? -STANDING_EYE_HEIGHT : this.presenting ? this.floorHeight : 0, 0);
    }
    this.container.dataset.view = alignment.status === 'aligned' ? 'calibrated' : 'overview';
    this.drawPhone();
  }

  /**
   * The picture a new piece is being made from (#186), as a card in the hand while its 3D piece
   * is made; null takes it away.
   */
  showCard(url: string | null): void {
    if (url === this.cardUrl) return;
    this.cardUrl = url;
    const material = this.card.material as THREE.MeshBasicMaterial;
    material.map?.dispose();
    material.map = null;
    material.needsUpdate = true;
    this.card.visible = false;
    this.container.dataset.card = url ? 'shown' : '';
    if (!url) return;
    new THREE.TextureLoader().load(url, texture => {
      if (this.cardUrl !== url) {
        texture.dispose();
        return;
      }
      texture.colorSpace = THREE.SRGBColorSpace;
      material.map = texture;
      material.needsUpdate = true;
    });
  }

  /** Holds the card just above `hand`, facing `head`, in the `local` space; hidden without either. */
  placeCard(hand: Position | null, head: Position | null): void {
    this.card.visible = this.cardUrl !== null && hand !== null && head !== null;
    if (!this.card.visible || !hand || !head) return;
    this.card.position.set(hand.x, hand.y + CARD_ABOVE_HAND, hand.z);
    this.card.lookAt(head.x, head.y, head.z);
  }

  /**
   * The wrist menu (#204, #277), or null to hide it: its tabs with one chosen, the line of text,
   * and the tab's catalogue pieces (#184), each fitting a 6.5 cm cube, or its buttons. `busy` turns
   * Hold to speak into Listening and Make it into Stop; `fire` is the fire button's face; `progress`,
   * from 0 to 1, fills a bar under the line while a fire is made (#335). `safety` are the Room tab's
   * safety equipment (#346), drawn as the pieces are. `panel` are the Voice tab's lines (#377),
   * shown on its panel in place of the line.
   */
  showWristMenu(
    items: readonly CatalogueItem[],
    menu: WristMenu | null,
    line = '',
    busy: { speaking: boolean; making: boolean; fire?: FireStep; flooring?: boolean; muted?: boolean; progress?: number | null } = { speaking: false, making: false },
    safety: readonly CatalogueItem[] = [],
    panel: readonly string[] = [],
  ): void {
    this.palette.visible = menu !== null;
    this.container.dataset.palette = menu ? menu.tab : '';
    if (!menu) return;
    WRIST_TABS.forEach((tab, index) => {
      const { on, off } = this.tabs[index];
      const at = menu.tabs[tab];
      on.position.set(at.x, at.y, at.z);
      off.position.set(at.x, at.y, at.z);
      on.visible = tab === menu.tab;
      off.visible = tab !== menu.tab;
    });
    const fireAt = menu.buttons.fire;
    const fire = busy.fire ?? 'prepare';
    for (const [step, face] of Object.entries(this.fireFaces) as [FireStep, THREE.Sprite][]) {
      face.visible = fireAt !== undefined && step === fire;
      if (fireAt) face.position.set(fireAt.x, fireAt.y, fireAt.z);
    }
    this.container.dataset.fire = fireAt ? fire : '';
    // The bar moves in hundredths, so the line is drawn again only when it shows a change.
    const bar = busy.progress === null || busy.progress === undefined ? null : Math.round(busy.progress * 100) / 100;
    const drawn = `${line}|${bar ?? ''}`;
    if (drawn !== this.wristText) {
      this.wristText = drawn;
      drawText(this.wristLine, line, bar);
    }
    this.container.dataset.drillProgress = bar === null ? '' : String(bar);
    this.wristLine.visible = line !== '' && menu.panel === null;
    this.wristLine.position.set(menu.line.x, menu.line.y, menu.line.z);
    this.wristPanel.visible = menu.panel !== null;
    this.container.dataset.voicePanel = menu.panel ? panel.join(' | ') : '';
    if (menu.panel) {
      this.wristPanel.position.set(menu.panel.x, menu.panel.y, menu.panel.z);
      const text = `${panel.join('\n')}|${bar ?? ''}`;
      if (text !== this.panelText) {
        this.panelText = text;
        drawPanel(this.wristPanel, panel, bar);
      }
    }
    for (const [name, { idle, busy: other }] of Object.entries(this.wristButtons) as [WristButton, { idle: THREE.Sprite; busy: THREE.Sprite | null }][]) {
      const at = menu.buttons[name];
      const busyFor: Partial<Record<WristButton, boolean | undefined>> = {
        speak: busy.speaking, make: busy.making, floor: busy.flooring, mute: busy.muted,
      };
      const showBusy = other !== null && !!busyFor[name];
      idle.visible = at !== undefined && !showBusy;
      if (other) other.visible = at !== undefined && showBusy;
      if (at) {
        // As wide as this tab makes it: Hold to speak matches the fire button on the Voice tab (#383).
        const width = menu.widths[name] ?? BUTTON_WIDTH[name];
        for (const face of other ? [idle, other] : [idle]) {
          face.position.set(at.x, at.y, at.z);
          face.scale.set(width, width / 3, 1);
        }
      }
    }
    // Each piece and safety item with its slot, if its tab shows it.
    const shown: [CatalogueItem, Position | undefined][] = [
      ...items.map((item, index): [CatalogueItem, Position | undefined] => [item, menu.pieces[index]]),
      ...safety.map((item, index): [CatalogueItem, Position | undefined] => [item, menu.safety[index]]),
    ];
    // A piece no longer in the catalogue leaves the palette.
    const listed = new Set(shown.map(([item]) => item.id));
    for (const [id, preview] of this.previews) {
      if (listed.has(id)) continue;
      preview.removeFromParent();
      this.previews.delete(id);
    }
    for (const [item, slot] of shown) {
      let preview = this.previews.get(item.id);
      if (!preview) {
        const holder = new THREE.Group();
        holder.name = `palette:${item.id}`;
        this.palette.add(holder);
        this.previews.set(item.id, holder);
        preview = holder;
        const { width, height, depth } = item.size;
        const fit = PREVIEW_METRES / Math.max(width, height, depth);
        void this.models.copy(item.model_url, item.node).then(model => {
          if (!model) return;
          model.scale.setScalar(fit);
          // The model's origin is its bottom face; the preview is centred on its slot.
          model.position.y = -height * fit / 2;
          holder.add(model);
        });
      }
      preview.visible = slot !== undefined;
      if (slot) preview.position.set(slot.x, slot.y, slot.z);
    }
  }

  /** What a pinch does now, `text`, just above the fingertip `at` (#298); null hides it. */
  showCue(text: string | null, at: Position | null = null): void {
    this.cue.visible = text !== null && at !== null;
    this.container.dataset.cue = this.cue.visible ? text ?? '' : '';
    if (!text || !at) return;
    if (text !== this.cueText) {
      this.cueText = text;
      drawText(this.cue, text);
    }
    this.cue.position.set(at.x, at.y + CUE_ABOVE, at.z);
  }

  /** The menu a tap opened at an object (#297), with the object's name above it; null hides it. */
  showPointMenu(menu: PointMenu | null, title = ''): void {
    this.pointGroup.visible = menu !== null;
    this.container.dataset.pointMenu = menu ? `${menu.id}:${Object.keys(menu.buttons).join(',')}` : '';
    if (!menu) return;
    if (title !== this.pointText) {
      this.pointText = title;
      drawText(this.pointTitle, title);
    }
    this.pointTitle.position.set(menu.title.x, menu.title.y, menu.title.z);
    for (const [action, sprite] of Object.entries(this.pointButtons) as [PointAction, THREE.Sprite][]) {
      const at = menu.buttons[action];
      sprite.visible = at !== undefined;
      if (at) sprite.position.set(at.x, at.y, at.z);
    }
  }

  /**
   * The piece taken from the palette, at the dollhouse's `scale`, at a fingertip and turned with
   * the hand, with its true size above it (#184); null puts it away.
   */
  showHeld(item: CatalogueItem | null, at: { position: Position; yaw: number } | null, scale: number): void {
    if (!item || !at) {
      this.dropHeld();
      this.held = null;
      this.container.dataset.held = '';
      return;
    }
    if (this.held?.id !== item.id) {
      this.dropHeld();
      const root = new THREE.Group();
      root.name = `held:${item.id}`;
      const { width, depth, height } = item.size;
      const label = textSprite(`${item.name} · ${width} × ${depth} × ${height} m`);
      root.add(label);
      void this.models.copy(item.model_url, item.node).then(model => {
        if (model && this.held?.root === root) root.add(model);
      });
      this.scene.add(root);
      this.held = { id: item.id, root, label, height };
      this.container.dataset.held = item.id;
    }
    const { root, label, height } = this.held!;
    root.position.set(at.position.x, at.position.y, at.position.z);
    root.rotation.y = at.yaw;
    root.scale.setScalar(scale);
    // The label keeps its size, just above the piece.
    label.scale.set(LABEL_WIDTH / scale, LABEL_WIDTH / 6 / scale, 1);
    label.position.set(0, height + LABEL_ABOVE / scale, 0);
  }

  /** A point of the room (room metres) where the scene draws it, as the room is lined up now. */
  inScene(point: Position): Position {
    const at = this.anchor.localToWorld(new THREE.Vector3(point.x, point.y, point.z));
    return { x: at.x, y: at.y, z: at.z };
  }

  /** The top centre of a drawn piece, in the `local` space, or null if it isn't drawn. */
  pieceTop(id: string): Position | null {
    const root = this.entityRoots.get(id);
    if (!root) return null;
    const box = this.unmarked(root, () => new THREE.Box3().setFromObject(root));
    if (box.isEmpty()) return null;
    const centre = box.getCenter(new THREE.Vector3());
    return { x: centre.x, y: box.max.y, z: centre.z };
  }

  /**
   * Draws the piece being resized at `scale` with its true size, `text`, above it (#202), whatever
   * Python last said, until it is called with a null id.
   */
  showResize(id: string | null, scale = 1, text = ''): void {
    this.container.dataset.resizing = id ?? '';
    this.resizeLabel.visible = id !== null;
    if (!id) {
      this.resizing = null;
      return;
    }
    if (text !== this.resizeText) {
      this.resizeText = text;
      drawText(this.resizeLabel, text);
    }
    this.resizing = { id, scale };
    this.applyResize();
  }

  /** The piece being resized at its new scale, its label above it. */
  private applyResize(): void {
    if (!this.resizing) return;
    const root = this.entityRoots.get(this.resizing.id);
    if (!root) return;
    root.scale.setScalar(this.resizing.scale);
    const top = this.pieceTop(this.resizing.id);
    this.resizeLabel.visible = top !== null;
    if (top) this.resizeLabel.position.set(top.x, top.y + RESIZE_LABEL_ABOVE, top.z);
  }

  /** Takes the held piece out of the scene and frees its label's texture. */
  private dropHeld(): void {
    if (!this.held) return;
    this.held.root.removeFromParent();
    const material = this.held.label.material;
    material.map?.dispose();
    material.dispose();
  }

  /** Draws the aligned room as the dollhouse `view` says: life size, or smaller in front of the person. */
  setDollhouse(view: DollhouseView): void {
    // Called every frame: nothing to do for the view already drawn.
    const now = this.view;
    if (view.scale === now.scale && view.yaw === now.yaw &&
      view.offset.x === now.offset.x && view.offset.y === now.offset.y && view.offset.z === now.offset.z) return;
    this.dollhouse.position.set(view.offset.x, view.offset.y, view.offset.z);
    this.dollhouse.rotation.y = view.yaw;
    this.dollhouse.scale.setScalar(view.scale);
    // Outlines are measured from world matrices now, not at the next render.
    this.dollhouse.updateMatrixWorld(true);
    this.container.dataset.scale = scaleLabel(view.scale);
    this.view = view;
    this.drawPhone();
    // Walls only in the dollhouse: at life size the splat shows the real ones.
    this.wallGroup.visible = view.scale < LIFE_SIZE_SCALE;
  }

  /** The room's walls from its layout (#269): see-through panels, made again when they change. */
  showWalls(walls: readonly WallSegment[]): void {
    const key = JSON.stringify(walls);
    if (key === this.wallsDrawn) return;
    this.wallsDrawn = key;
    this.walls = [...walls];
    for (const child of [...this.wallGroup.children]) {
      child.removeFromParent();
      const mesh = child as THREE.Mesh;
      mesh.geometry?.dispose();
      (mesh.material as THREE.Material | undefined)?.dispose();
    }
    for (const wall of walls) {
      const box = wallBox(wall);
      const panel = new THREE.Mesh(
        new THREE.BoxGeometry(box.length, wall.height, wall.thickness),
        new THREE.MeshBasicMaterial({ color: 0xe8e4dc, transparent: true, opacity: WALL_OPACITY, depthWrite: false }),
      );
      panel.name = 'wall';
      panel.position.set(box.x, wall.height / 2, box.z);
      panel.rotation.y = box.yaw;
      this.wallGroup.add(panel);
    }
    this.wallOutlines.geometry.dispose();
    this.wallOutlines.geometry = new THREE.BufferGeometry().setAttribute(
      'position',
      new THREE.Float32BufferAttribute(walls.flatMap(wallOutline), 3),
    );
    this.wallsCut = '';
    this.container.dataset.walls = String(walls.length);
  }

  /**
   * The cut-away (#269): walls between the viewer (x, z in room metres) and the room's middle are
   * hidden, so the dollhouse's inside always shows; null shows them all.
   */
  cutWalls(viewer: [number, number] | null): void {
    const cut = viewer ? cutAway(this.walls, viewer) : this.walls.map(() => false);
    const key = cut.join(',');
    if (key === this.wallsCut) return;
    this.wallsCut = key;
    this.wallGroup.children.forEach((panel, index) => { panel.visible = !cut[index]; });
    this.container.dataset.wallsShown = String(cut.filter(hidden => !hidden).length);
  }

  /** Each ray, in the `local` reference space. */
  showRays(rays: readonly DrawnRay[]): void {
    while (this.rays.length < rays.length) {
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 1, 6), new THREE.MeshBasicMaterial());
      beam.frustumCulled = false;
      this.scene.add(beam);
      this.rays.push(beam);
    }
    const up = new THREE.Vector3(0, 1, 0);
    this.rays.forEach((beam, index) => {
      const ray = rays[index];
      const direction = ray && new THREE.Vector3(ray.direction.x, ray.direction.y, ray.direction.z);
      beam.visible = Boolean(ray && direction && direction.lengthSq() > 1e-8);
      if (!ray || !direction || !beam.visible) return;
      direction.normalize();
      beam.scale.set(1, REACH_METRES, 1);
      beam.position.set(
        ray.origin.x + direction.x * REACH_METRES / 2,
        ray.origin.y + direction.y * REACH_METRES / 2,
        ray.origin.z + direction.z * REACH_METRES / 2,
      );
      beam.quaternion.setFromUnitVectors(up, direction);
      (beam.material as THREE.MeshBasicMaterial).color.setHex(RAY_COLOURS[ray.look]);
    });
  }

  /** Outlines an object: what a ray, a point or the gaze is on; none for null. */
  showHighlight(id: string | null): void {
    this.container.dataset.highlighted = this.outline(this.highlight, id) ? id! : '';
  }

  /** Outlines the object someone holds, or none for null. */
  showControl(id: string | null): void {
    this.outline(this.control, id);
  }

  /**
   * A small flame over each of `ids`, the room objects with a fire already made (#339); the rest
   * lose theirs. Each is a child of its object, just above its top, so it moves with it and
   * shrinks with the dollhouse. An object not drawn yet gets its flame on a later call.
   */
  showFireMarks(ids: readonly string[]): void {
    const wanted = new Set(ids);
    for (const [id, mark] of this.fireMarks) {
      if (wanted.has(id) && this.entityRoots.get(id) === mark.parent) continue;
      mark.removeFromParent();
      this.fireMarks.delete(id);
    }
    for (const id of wanted) {
      const root = this.entityRoots.get(id);
      if (!root || this.fireMarks.has(id)) continue;
      const box = new THREE.Box3().setFromObject(root);
      if (box.isEmpty()) continue;
      const top = new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2);
      root.updateWorldMatrix(true, false);
      const local = root.worldToLocal(top);
      const mark = flameSprite();
      mark.name = `fire-mark:${id}`;
      const scale = root.scale.y || 1;
      mark.position.set(local.x, local.y + (FIRE_MARK_ABOVE + FIRE_MARK_METRES / 2) / scale, local.z);
      mark.scale.setScalar(FIRE_MARK_METRES / scale);
      root.add(mark);
      this.fireMarks.set(id, mark);
    }
    this.container.dataset.fireMarks = [...this.fireMarks.keys()].sort().join(',');
  }

  /**
   * Outlines each of `marks`, the objects a spoken drill chose or asks between (#378), with its
   * label above its top, facing the commander at `eye`. The label keeps the same size to the eye
   * however far, at life size and in the dollhouse. The rest lose theirs. An object a splat room
   * draws no shape for is outlined by its box in `boxes`, in the room's space.
   */
  showSpokenMarks(
    marks: readonly RoomMark[], eye: Position | null,
    boxes: readonly ObjectBox[] = [],
  ): void {
    const wanted = new Map(marks.map(mark => [mark.id, mark.text]));
    for (const [id, mark] of this.spokenMarks) {
      if (wanted.get(id) === mark.text) continue;
      mark.box.removeFromParent();
      mark.box.geometry.dispose();
      (mark.box.material as THREE.Material).dispose();
      mark.label.removeFromParent();
      mark.label.material.map?.dispose();
      mark.label.material.dispose();
      this.spokenMarks.delete(id);
    }
    const shownIds: string[] = [];
    for (const [id, text] of wanted) {
      let mark = this.spokenMarks.get(id);
      if (!mark) {
        const box = new THREE.Box3Helper(new THREE.Box3(), SPOKEN_MARK_COLOUR);
        box.name = `spoken-mark:${id}`;
        const label = textSprite(text);
        label.name = `spoken-label:${id}`;
        mark = { box, label, text };
        this.scene.add(box, label);
        this.spokenMarks.set(id, mark);
      }
      const box = this.objectBox(id, boxes);
      mark.box.visible = box !== null;
      mark.label.visible = box !== null;
      if (!box) continue;
      shownIds.push(id);
      // Its own copy: the helper reads its box as it is drawn.
      mark.box.box.copy(box);
      placeLabel(mark.label, labelAbove(topOf(box), eye));
    }
    this.container.dataset.spokenMarks = shownIds.sort().join(',');
  }

  /**
   * Shows the drill's `status` over its object (#379), facing the commander at `eye`: what is
   * being made and how far, with its bar, then ready, on fire or why not. It stands above the
   * spoken drill's label when that object has one; for a new object not yet placed, over its spot
   * on the floor, as if a small thing stood there. Hidden with no status, or nowhere to stand.
   */
  showObjectStatus(
    status: ObjectStatus | null, eye: Position | null,
    boxes: readonly ObjectBox[] = [],
  ): void {
    const box = !status ? null
      : status.anchor ? this.objectBox(status.anchor, boxes)
      : status.at ? this.boxInScene({ position: { x: status.at.x, y: 0, z: status.at.z }, size: NEW_OBJECT_SIZE })
      : null;
    const label = this.statusLabel;
    label.visible = status !== null && box !== null;
    this.container.dataset.objectStatus = label.visible && status ? `${status.anchor ?? 'new'}: ${status.text}` : '';
    if (!label.visible || !status || !box) return;
    // Its bar to the hundredth, so a running clock redraws it only as its text changes.
    const bar = status.bar === null ? null : Math.round(status.bar * 100) / 100;
    const drawn = `${status.text}|${bar}`;
    if (drawn !== this.statusDrawn) {
      drawText(label, status.text, bar);
      this.statusDrawn = drawn;
    }
    const spoken = status.anchor && this.spokenMarks.get(status.anchor)?.label.visible ? 1 : 0;
    placeLabel(label, labelAbove(topOf(box), eye, spoken));
  }

  /**
   * Object `id`'s box in the scene, measured once a frame with its flame mark (#339) left out; for
   * an object a splat room draws no shape for, its box in `boxes`. Null when it isn't here.
   */
  private objectBox(
    id: string, boxes: readonly ObjectBox[],
  ): THREE.Box3 | null {
    const root = this.entityRoots.get(id);
    let box = root ? this.unmarked(root, () => this.measured.setFromObject(root)) : null;
    if (!box || box.isEmpty()) box = this.boxInScene(boxes.find(entity => entity.id === id));
    return box && !box.isEmpty() ? box : null;
  }

  /** An object's box in the room's space, standing on its position, as the scene draws it; null for none. */
  private boxInScene(entity: { position: Position; size: { width: number; depth: number; height: number } } | undefined): THREE.Box3 | null {
    if (!entity) return null;
    const { position: at, size } = entity;
    this.measured.makeEmpty();
    for (const x of [at.x - size.width / 2, at.x + size.width / 2]) {
      for (const z of [at.z - size.depth / 2, at.z + size.depth / 2]) {
        for (const y of [at.y, at.y + size.height]) this.measured.expandByPoint(this.anchor.localToWorld(new THREE.Vector3(x, y, z)));
      }
    }
    return this.measured;
  }

  /** Puts `box` around an object, or hides it; whether the object is here to outline. */
  private outline(box: THREE.BoxHelper, id: string | null): boolean {
    const root = id ? this.entityRoots.get(id) : undefined;
    if (root) this.unmarked(root, () => box.setFromObject(root));
    box.visible = root !== undefined;
    return box.visible;
  }

  /** `measure`'s answer with the object's flame mark (#339) taken off meanwhile, so it measures the object alone. */
  private unmarked<T>(root: THREE.Object3D, measure: () => T): T {
    const marks = root.children.filter(child => child.name.startsWith('fire-mark:'));
    for (const mark of marks) root.remove(mark);
    try {
      return measure();
    } finally {
      if (marks.length) root.add(...marks);
    }
  }

  /** Draws a held object where the headset's grip puts it, ahead of Python's answer; null stops. */
  predict(id: string | null, position: Position | null = null): void {
    this.predicted = id && position ? { id, position: new THREE.Vector3(position.x, position.y, position.z) } : null;
    if (this.predicted) this.entityRoots.get(this.predicted.id)?.position.copy(this.predicted.position);
  }

  /** Glides the object the phone holds toward its placements; null ends the glide. */
  glide(id: string | null): void {
    if ((this.gliding?.id ?? null) === id) return;
    const root = id ? this.entityRoots.get(id) : undefined;
    this.gliding = id && root ? { id, target: root.position.clone() } : null;
  }

  /** Moves the glide on by `ms` milliseconds. */
  tick(ms: number): void {
    this.hazards.tick(this.clock.now(Date.now()));
    const root = this.gliding ? this.entityRoots.get(this.gliding.id) : undefined;
    if (!this.gliding || !root) return;
    root.position.lerp(this.gliding.target, 1 - Math.exp(-ms / this.glideMs));
  }

  /**
   * Loads a new room version, or places the objects of the one loaded. Resolves with the version
   * and whether it was just loaded, so the page tells Python once.
   */
  async sync(state: SessionState): Promise<{ version: number; loaded: boolean } | null> {
    if (state.server_time_ms !== undefined) this.clock.sample(state.server_time_ms, Date.now());
    this.showWalls(state.room.available ? state.room.walls ?? [] : []);
    const result = await this.syncRoom(state);
    if (this.hazardRoom) {
      this.hazardRoom.entities = state.room.entities;
      this.hazardRoom.walls = state.room.walls;
    }
    this.hazards.sync(state.room.hazards ?? [], this.hazardRoom);
    return result;
  }

  private async syncRoom(state: SessionState): Promise<{ version: number; loaded: boolean } | null> {
    const room = state.room;
    if (!room.available || room.room_version === null) {
      this.clear();
      if (room.error) throw new Error(room.error);
      return null;
    }
    if (this.loadedVersion === room.room_version) {
      const glidingFrom = this.gliding ? this.entityRoots.get(this.gliding.id)?.position.clone() : undefined;
      this.drawLate(room.entities);
      applyPlacement(this.entityRoots, room.entities);
      // A piece being resized stays at the hands' scale, not the last one Python was sent.
      this.applyResize();
      const root = this.gliding ? this.entityRoots.get(this.gliding.id) : undefined;
      if (this.gliding && root && glidingFrom) {
        this.gliding.target.copy(root.position);
        root.position.copy(glidingFrom);
      }
      if (this.predicted) this.entityRoots.get(this.predicted.id)?.position.copy(this.predicted.position);
      return { version: room.room_version, loaded: false };
    }
    if (this.loadingVersion === room.room_version) return null;
    const token = ++this.loadToken;
    const version = room.room_version;
    this.loadingVersion = version;
    try {
      // Every asset loads before any shows, so a failure never leaves half a room. Placed
      // furniture is drawn by `late` once the room shows: several pieces can share one model.
      // The orange prop box every splat room is built with is not drawn in the headset.
      const own = roomOwn(room.entities).filter(entity => entity.id !== PROP_BOX);
      const urls = [...new Set(own.map(entity => entity.asset_url))];
      const [scenes, splat] = await Promise.all([
        Promise.all(urls.map(url => this.loader.loadAsync(url).then(
          gltf => [url, gltf.scene] as const,
          () => { throw new Error(`The prepared room asset ${fileName(url)} could not be loaded.`); },
        ))),
        room.splat_url ? this.loadSplat(room.splat_url) : null,
      ]);
      if (token !== this.loadToken) {
        splat?.dispose();
        return null;
      }
      const roots = placeEntities(new Map(scenes), own);
      if (splat && room.splat_placement) {
        const { position, rotation, scale } = room.splat_placement;
        splat.position.set(position.x, position.y, position.z);
        splat.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
        splat.scale.setScalar(scale);
      }
      this.attach(roots, splat, room);
      this.drawLate(room.entities);
      this.loadedVersion = version;
      return { version, loaded: true };
    } catch (error) {
      if (token === this.loadToken) this.clear();
      throw error;
    } finally {
      if (token === this.loadToken) this.loadingVersion = null;
    }
  }

  /** Draws furniture placed since the room loaded (#181), and takes away what is gone. */
  private drawLate(entities: readonly RoomEntity[]): void {
    if (!this.roomGroup) return;
    // The prop box is skipped here too: anything missing from the room's roots is drawn late.
    this.late.sync(entities.filter(entity => entity.id !== PROP_BOX), this.entityRoots, this.roomGroup, furniture => {
      this.container.dataset.furniture = String(furniture);
      this.container.dataset.drawn = [...this.entityRoots.keys()].sort().join(',');
    });
  }

  private attach(roots: Map<string, THREE.Object3D>, splat: SplatMesh | null, room: SessionState['room']): void {
    this.roomGroup?.removeFromParent();
    this.splat?.dispose();
    const group = new THREE.Group();
    group.name = 'prepared-room';
    group.add(...roots.values());
    if (splat) {
      // The splat is the room's look. Static objects stay, unseen, so rays still stop at them.
      group.add(splat);
      for (const entity of room.entities) {
        const root = roots.get(entity.id);
        if (root && entity.kind === 'static') root.visible = false;
      }
    }
    this.anchor.add(group);
    this.roomGroup = group;
    this.splat = splat;
    this.entityRoots = roots;
    this.hazardRoom = { group, splat, entities: room.entities, roots };
    this.container.dataset.roomVersion = String(room.room_version);
    this.container.dataset.drawn = [...roots.keys()].sort().join(',');
    // Shown only once the splat is really in this scene: a second copy of three.js would refuse it.
    this.container.dataset.splat = splat && splat.parent === group ? 'shown' : '';
  }

  private clear(): void {
    this.loadToken += 1;
    this.loadedVersion = null;
    this.loadingVersion = null;
    this.hazards.clear();
    this.hazardRoom = null;
    this.roomGroup?.removeFromParent();
    this.roomGroup = null;
    this.splat?.dispose();
    this.splat = null;
    this.entityRoots = new Map();
    this.predicted = null;
    this.gliding = null;
    this.showHighlight(null);
    this.showControl(null);
    this.container.dataset.roomVersion = '';
    this.container.dataset.splat = '';
  }

  /** Spark, loaded the first time it is needed, with its renderer added to the scene. */
  private loadSpark(): Promise<typeof import('@sparkjsdev/spark')> {
    this.sparkReady ??= import('@sparkjsdev/spark').then(spark => {
      this.scene.add(new spark.SparkRenderer({ renderer: this.renderer }));
      return spark;
    });
    return this.sparkReady;
  }

  /** Downloads a room splat, loading Spark the first time one is needed. */
  private async loadSplat(url: string): Promise<SplatMesh> {
    const failed = new Error(`The prepared room splat ${fileName(url)} could not be loaded.`);
    try {
      const [spark, response] = await Promise.all([this.loadSpark(), fetch(url)]);
      if (!response.ok) throw failed;
      const mesh = new spark.SplatMesh({
        fileBytes: await response.arrayBuffer(),
        fileName: fileName(url),
        // Rays stop at the room's objects, not at hundreds of thousands of splats.
        raycastable: false,
      });
      await mesh.initialized;
      return mesh;
    } catch {
      throw failed;
    }
  }
}

const fileName = (url: string) => url.split('/').pop() ?? url;

/** The room's walls in the dollhouse (#269): drawn below this scale, this see-through. */
const LIFE_SIZE_SCALE = 0.999;
const WALL_OPACITY = 0.2;
/** The walls' outlines, at every scale: light enough to read over the splat without hiding it. */
const WALL_OUTLINE_COLOUR = 0xfff4d6;
const WALL_OUTLINE_OPACITY = 0.85;

/** The phone user's view cone (#248): how far it reaches, how wide, and how faint. */
const VIEW_CONE = 'phone-view-cone';
const VIEW_CONE_METRES = 1.6;
const VIEW_CONE_HALF_ANGLE = Math.PI / 6;
const VIEW_CONE_OPACITY = 0.25;

/** The route's line sits this far above the floor (#284). */
const ROUTE_LIFT = 0.03;

function routeLine(): THREE.Line {
  const line = new THREE.Line(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: 0x30d080, transparent: true, opacity: 0.95, depthTest: false }),
  );
  line.name = 'exit-route';
  line.renderOrder = 6;
  line.visible = false;
  line.frustumCulled = false;
  return line;
}

/** The movable box splat rooms are built with (assets/splat-room/build_room.py). */
const PROP_BOX = 'box';

/** The offer's label over an exit at life size, in metres; half that in the dollhouse (#282). */
const OFFER_LABEL_METRES = 0.5;
const EXIT_COLOURS = { idle: 0xffffff, offered: 0xffc020, chosen: 0x30d080 } as const;

/** An exit's outline round its opening and a ring on the floor at its anchor, in room metres. */
function exitMarker(exit: RoomExit): THREE.Group {
  const group = new THREE.Group();
  group.name = exit.id;
  const [cx, cy, cz] = exit.centre;
  const [nx, nz] = exit.outward;
  // Along the wall, then up: the opening's four corners.
  const tx = -nz;
  const tz = nx;
  const w = exit.width / 2;
  const h = exit.height / 2;
  const corners = [[-w, -h], [w, -h], [w, h], [-w, h]].map(
    ([a, b]) => new THREE.Vector3(cx + tx * a, cy + b, cz + tz * a));
  const line = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(corners),
    new THREE.LineBasicMaterial({ transparent: true, depthTest: false }),
  );
  line.renderOrder = 6;
  const ringGeometry = new THREE.RingGeometry(0.18, 0.26, 32);
  ringGeometry.rotateX(-Math.PI / 2);
  const ring = new THREE.Mesh(ringGeometry, new THREE.MeshBasicMaterial({ transparent: true, depthTest: false }));
  ring.position.set(exit.anchor[0], 0.02, exit.anchor[1]);
  ring.renderOrder = 6;
  group.add(line, ring);
  return group;
}

/**
 * The phone user as the headset sees them, facing -z: a head at the phone and an arrow the way
 * they face, as the phone page draws the headset user. No body: only the phone is tracked, and a
 * body of a guessed height stood above or sank into the floor.
 */
function person(colour: number): THREE.Group {
  const group = new THREE.Group();
  group.name = 'presence-phone';
  const material = new THREE.MeshStandardMaterial({ color: colour, emissive: colour, emissiveIntensity: 0.25 });
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.08, 24, 16), material);
  const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.2, 12), material.clone());
  arrow.rotation.x = -Math.PI / 2;
  arrow.position.z = -0.18;
  // Which way the phone faces (#248): a faint cone from the head, opening the way they look. A
  // remote guide needs to see where the other person is and which way they face.
  const coneGeometry = new THREE.ConeGeometry(VIEW_CONE_METRES * Math.tan(VIEW_CONE_HALF_ANGLE), VIEW_CONE_METRES, 24, 1, true);
  coneGeometry.rotateX(Math.PI / 2);
  coneGeometry.translate(0, 0, -VIEW_CONE_METRES / 2);
  const cone = new THREE.Mesh(coneGeometry, new THREE.MeshBasicMaterial({
    color: colour, transparent: true, opacity: VIEW_CONE_OPACITY, side: THREE.DoubleSide, depthWrite: false,
  }));
  cone.name = VIEW_CONE;
  group.add(head, arrow, cone);
  group.visible = false;
  return group;
}

/** A button in the headset: white `text` on a rounded `colour`, `width` metres wide (#200, #202). */
function buttonSprite(text: string, colour: string, name: string, width: number): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = colour;
    context.beginPath();
    context.roundRect(4, 4, canvas.width - 8, canvas.height - 8, 56);
    context.fill();
    context.fillStyle = '#ffffff';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    // Longer words, as Hold to speak, are drawn smaller to fit the button (#204).
    let size = 64;
    context.font = `700 ${size}px sans-serif`;
    while (size > 32 && context.measureText(text).width > canvas.width - 48) {
      size -= 2;
      context.font = `700 ${size}px sans-serif`;
    }
    context.fillText(text, canvas.width / 2, canvas.height / 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
  sprite.name = name;
  sprite.scale.set(width, width / 3, 1);
  sprite.renderOrder = 10;
  return sprite;
}

/** A sprite drawn on its own canvas 768 wide and `height` tall, over the room's other things. */
function canvasSprite(height: number): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 768;
  canvas.height = height;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
  sprite.renderOrder = 10;
  return sprite;
}

/** A line of text as a sprite, one unit wide and a sixth tall before scaling. */
function textSprite(text: string): THREE.Sprite {
  const sprite = canvasSprite(128);
  drawText(sprite, text);
  return sprite;
}

/** The Voice tab's panel (#377): several lines of text, three times as wide as it is tall. */
function panelSprite(): THREE.Sprite {
  return canvasSprite(256);
}

/** A progress bar `bar` full, from 0 to 1, along the canvas's foot (#335). */
function drawBar(context: CanvasRenderingContext2D, canvas: HTMLCanvasElement, bar: number): void {
  context.fillStyle = '#ffffff33';
  context.fillRect(20, canvas.height - 22, canvas.width - 40, 10);
  context.fillStyle = '#e8792f';
  context.fillRect(20, canvas.height - 22, (canvas.width - 40) * Math.min(1, Math.max(0, bar)), 10);
}

/**
 * Draws `lines` on the panel, each wrapped to its width, the first ones dropped if they don't all
 * fit so the latest is always shown, with a progress bar along its foot when `bar` is given.
 */
function drawPanel(sprite: THREE.Sprite, lines: readonly string[], bar: number | null): void {
  const texture = sprite.material.map as THREE.CanvasTexture | null;
  const canvas = texture?.image as HTMLCanvasElement | undefined;
  const context = canvas?.getContext('2d');
  if (!texture || !canvas || !context) return;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#08111ee8';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const size = 34;
  const lineHeight = 42;
  context.font = `700 ${size}px sans-serif`;
  context.textAlign = 'left';
  context.textBaseline = 'top';
  const width = canvas.width - 40;
  const rows: string[] = [];
  for (const line of lines) {
    let row = '';
    for (const word of line.split(' ')) {
      const next = row ? `${row} ${word}` : word;
      if (row && context.measureText(next).width > width) {
        rows.push(row);
        row = word;
      } else {
        row = next;
      }
    }
    if (row) rows.push(row);
  }
  const rowsThatFit = Math.floor((canvas.height - 24 - (bar === null ? 0 : 20)) / lineHeight);
  rows.slice(-rowsThatFit).forEach((row, index) => {
    // The top row is dimmed when earlier ones were dropped.
    context.fillStyle = index === 0 && rows.length > rowsThatFit ? '#ffffffaa' : '#ffffff';
    context.fillText(row, 20, 14 + index * lineHeight);
  });
  if (bar !== null) drawBar(context, canvas, bar);
  texture.needsUpdate = true;
}

/** The spoken drill's outlines (#378): blue, apart from the pointed-at yellow and the held orange. */
const SPOKEN_MARK_COLOUR = 0x3fa9ff;

/** The box a new object's status stands over before it is placed (#379), in metres in the room. */
const NEW_OBJECT_SIZE = { width: 0.5, depth: 0.5, height: 0.6 };

/** An object's id, where it stands and its size: its box in the room's space. */
type ObjectBox = { id: string; position: Position; size: { width: number; depth: number; height: number } };

/** A box's top centre. */
function topOf(box: THREE.Box3): Position {
  return { x: (box.min.x + box.max.x) / 2, y: box.max.y, z: (box.min.z + box.max.z) / 2 };
}

/** Puts a label where `labelAbove` says, at its width. */
function placeLabel(label: THREE.Sprite, place: { position: Position; width: number }): void {
  label.scale.set(place.width, place.width / LABEL_ASPECT, 1);
  label.position.set(place.position.x, place.position.y, place.position.z);
}

/** A flame mark's height, and its gap above its object's top, in metres at life size (#339). */
const FIRE_MARK_METRES = 0.14;
const FIRE_MARK_ABOVE = 0.06;

/** A small flame, orange into yellow, drawn on its own canvas (#339). */
function flameSprite(): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  if (context) {
    const flame = (scale: number, colours: [string, string]) => {
      const gradient = context.createLinearGradient(0, 120, 0, 120 - 112 * scale);
      gradient.addColorStop(0, colours[0]);
      gradient.addColorStop(1, colours[1]);
      context.fillStyle = gradient;
      context.beginPath();
      // A teardrop: round at the foot, pointed at the top, its tip leaning a little.
      context.moveTo(64 + 6 * scale, 120 - 112 * scale);
      context.bezierCurveTo(64 + 52 * scale, 120 - 64 * scale, 64 + 44 * scale, 120, 64, 120);
      context.bezierCurveTo(64 - 44 * scale, 120, 64 - 50 * scale, 120 - 58 * scale, 64 + 6 * scale, 120 - 112 * scale);
      context.fill();
    };
    flame(1, ['#e8452f', '#f5a623']);
    flame(0.55, ['#f5a623', '#fff3b0']);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
  sprite.renderOrder = 9;
  return sprite;
}

/** Draws `text` on a text sprite's own canvas, in place of what it said, with a progress bar along its foot when `bar` is given (#335). */
function drawText(sprite: THREE.Sprite, text: string, bar: number | null = null): void {
  const texture = sprite.material.map as THREE.CanvasTexture | null;
  const canvas = texture?.image as HTMLCanvasElement | undefined;
  const context = canvas?.getContext('2d');
  if (texture && canvas && context) {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#08111ee8';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#ffffff';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    let size = 52;
    context.font = `700 ${size}px sans-serif`;
    while (size > 22 && context.measureText(text).width > canvas.width - 40) {
      size -= 2;
      context.font = `700 ${size}px sans-serif`;
    }
    context.fillText(text, canvas.width / 2, bar === null ? canvas.height / 2 : canvas.height / 2 - 8);
    if (bar !== null) drawBar(context, canvas, bar);
    texture.needsUpdate = true;
  }
}
