/**
 * The wrist menu above the left hand (#204, redesigned in #277): two tabs, Drill and Room.
 *
 * - Drill, open first: the drill's line, one big fire button that moves through Prepare, making,
 *   Start and Stop, with Call off beside it; Hold to speak (say what happens); Guiding · Stop, only
 *   while the phone user is guided; and Mute.
 * - Room: the furniture catalogue, Hold to speak and Make it (a new piece), and Floor.
 *
 * Exit VR sits small in the top corner on both. An open left palm shows the menu and a fist hides
 * it. Positions are in the `local` space, laid out across the person's view as the head faces.
 */
import type { Position } from '../protocol';
import type { HandPose } from './gestures';

export const WRIST_TABS = ['drill', 'room'] as const;
export type WristTab = typeof WRIST_TABS[number];
export const TAB_NAMES: Record<WristTab, string> = { drill: 'Drill', room: 'Room' };

export type WristButton = 'fire' | 'cancel' | 'speak' | 'guide' | 'mute' | 'make' | 'floor' | 'move' | 'resize' | 'exit';

/** Each button's width in metres; a button is a third as tall as it is wide. */
export const BUTTON_WIDTH: Record<WristButton, number> = {
  fire: 0.15, cancel: 0.1, speak: 0.1, guide: 0.1, mute: 0.1, make: 0.1, floor: 0.1, move: 0.1, resize: 0.1, exit: 0.07,
};
export const TAB_WIDTH = 0.12;
/** The line of text is this wide. */
export const LINE_WIDTH = 0.3;

/** How far above the hand each row is. */
const TAB_ABOVE = 0.315;
const LINE_ABOVE = 0.26;
const FIRST_ROW = 0.2;
const SECOND_ROW = 0.13;
const THIRD_ROW = 0.075;
/** The catalogue's pieces this far apart; the Drill tab's objects this far apart. */
const SLOT_METRES = 0.08;
const OBJECT_METRES = 0.1;
/** A pinch this near a piece or an object chooses it. */
const REACH = 0.04;
/** A pinch this far past a button's edge, or in front of or behind it, is still on it. */
const EDGE = 0.01;
const DEPTH = 0.05;

/** Where everything on the wrist menu is now. */
export interface WristMenu {
  tab: WristTab;
  /** The person's right, along which the menu's rows run. */
  right: { x: number; z: number };
  /** The two tabs. */
  tabs: Record<WristTab, Position>;
  /** Where the line of text is. */
  line: Position;
  /** The catalogue's pieces, on the Room tab; else none. */
  pieces: Position[];
  /** The room's objects to set on fire, on the Drill tab; else none. */
  objects: Position[];
  /** The tab's buttons by name. */
  buttons: Partial<Record<WristButton, Position>>;
}

/** What a pinch on the menu is on. */
export type WristChoice =
  | { kind: 'tab'; tab: WristTab }
  | { kind: 'piece'; index: number }
  | { kind: 'object'; index: number }
  | { kind: 'button'; button: WristButton }
  | null;

/** What changes the menu's layout besides its tab. */
export interface WristOptions {
  /** How many pieces the catalogue has. */
  pieces?: number;
  /** How many room objects the Drill tab offers to set on fire. */
  objects?: number;
  /** Whether the phone user is being guided: Guiding · Stop shows only then. */
  guiding?: boolean;
  /** Whether a placed piece is chosen: Move and Resize show only then. */
  chosenPiece?: boolean;
}

/** The menu above `hand`, on `tab`. */
export function wristMenu(hand: Position, headYaw: number, tab: WristTab, options: WristOptions = {}): WristMenu {
  // The person's right, as three.js turns +x by the head's yaw.
  const right = { x: Math.cos(headYaw), z: -Math.sin(headYaw) };
  const at = (along: number, above: number): Position => ({
    x: hand.x + right.x * along, y: hand.y + above, z: hand.z + right.z * along,
  });
  const buttons: WristMenu['buttons'] = { exit: at(0.175, TAB_ABOVE) };
  if (tab === 'drill') {
    Object.assign(buttons, { fire: at(-0.06, FIRST_ROW), cancel: at(0.08, FIRST_ROW) });
    Object.assign(buttons, { speak: at(-0.11, SECOND_ROW), mute: at(0.11, SECOND_ROW) });
    if (options.guiding) buttons.guide = at(0, SECOND_ROW);
  } else {
    Object.assign(buttons, { speak: at(-0.11, SECOND_ROW), make: at(0, SECOND_ROW), floor: at(0.11, SECOND_ROW) });
    if (options.chosenPiece) Object.assign(buttons, { move: at(-0.055, THIRD_ROW), resize: at(0.055, THIRD_ROW) });
  }
  const row = (count: number, apart: number, above: number) =>
    Array.from({ length: count }, (_, index) => at((index - (count - 1) / 2) * apart, above));
  return {
    tab, right,
    tabs: { drill: at(-TAB_WIDTH / 2 - 0.005, TAB_ABOVE), room: at(TAB_WIDTH / 2 + 0.005, TAB_ABOVE) },
    line: at(0, LINE_ABOVE),
    pieces: tab === 'room' ? row(options.pieces ?? 0, SLOT_METRES, FIRST_ROW) : [],
    objects: tab === 'drill' ? row(options.objects ?? 0, OBJECT_METRES, THIRD_ROW) : [],
    buttons,
  };
}

/** Whether `point` is on a button `width` wide whose centre is `at`, on a menu running along `right`. */
function onButton(right: { x: number; z: number }, at: Position, width: number, point: Position): number | null {
  const dx = point.x - at.x;
  const dz = point.z - at.z;
  const along = dx * right.x + dz * right.z;
  const depth = dx * -right.z + dz * right.x;
  const up = point.y - at.y;
  if (Math.abs(along) > width / 2 + EDGE || Math.abs(up) > width / 6 + EDGE || Math.abs(depth) > DEPTH) return null;
  return Math.hypot(along, up, depth);
}

/** What a pinch at `point` is on: a tab, a piece, a button, or nothing. The nearest if several. */
export function wristChoice(menu: WristMenu, point: Position): WristChoice {
  let best: WristChoice = null;
  let nearest = Infinity;
  const consider = (choice: WristChoice, away: number | null) => {
    if (away !== null && away < nearest) [best, nearest] = [choice, away];
  };
  for (const tab of WRIST_TABS) consider({ kind: 'tab', tab }, onButton(menu.right, menu.tabs[tab], TAB_WIDTH, point));
  menu.pieces.forEach((piece, index) => {
    const away = Math.hypot(piece.x - point.x, piece.y - point.y, piece.z - point.z);
    consider({ kind: 'piece', index }, away <= REACH ? away : null);
  });
  menu.objects.forEach((object, index) => {
    consider({ kind: 'object', index }, onButton(menu.right, object, OBJECT_METRES - 0.005, point));
  });
  for (const [button, at] of Object.entries(menu.buttons) as [WristButton, Position][]) {
    consider({ kind: 'button', button }, onButton(menu.right, at, BUTTON_WIDTH[button], point));
  }
  return best;
}

/** An open palm or a fist held this long opens or closes the menu, so a hand passing through does nothing. */
export const PALM_HOLD_MS = 150;

/**
 * Whether the wrist menu is open: an open left palm held a moment opens it, a fist held a moment
 * closes it, and a hand out of sight closes it. Anything between keeps it as it is, so a hand
 * relaxing a little doesn't close it.
 */
export class PalmToggle {
  open = false;
  /** While the fist that closed the menu is still held: that fist doesn't also mute (#175). */
  closingFist = false;
  private pose: HandPose | null = null;
  private since = 0;

  /** The hand's pose this frame, null when it isn't seen; whether the menu is open. */
  update(pose: HandPose | null, now: number): boolean {
    if (pose === null) {
      this.open = false;
      this.closingFist = false;
      this.pose = null;
      return false;
    }
    if (pose !== this.pose) {
      this.pose = pose;
      this.since = now;
    }
    if (pose !== 'fist') this.closingFist = false;
    const held = now - this.since >= PALM_HOLD_MS;
    if (held && pose === 'open-palm') this.open = true;
    if (held && pose === 'fist' && this.open) {
      this.open = false;
      this.closingFist = true;
    }
    return this.open;
  }
}
