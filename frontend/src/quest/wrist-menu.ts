/**
 * The wrist menu above the left hand (#204, redesigned in #277): four tabs, Drill, Room, Voice
 * and Guidance (#383).
 *
 * - Drill, open first: the drill's line, and one row: the big fire button that moves through
 *   Prepare, making, Start and Stop, with Call off beside it.
 * - Room: the furniture catalogue, then the safety equipment to place (#346) in the same row, as
 *   the room's other objects; Hold to speak and Make it (a new piece), and Floor.
 * - Voice (#377): where a spoken drill stands, always shown on a panel of lines, with Hold to
 *   speak, the fire button and Mute (the voice call), all the same size.
 * - Guidance (#383): where the phone user is guided, with Guiding · Stop while they are.
 *
 * Exit VR is a small button right under every tab's buttons (#397, #399). Checking the left wrist like a watch shows the menu
 * (#337). Positions are in the `local` space, laid out across the person's view as the head faces.
 */
import type { Position } from '../protocol';

export const WRIST_TABS = ['drill', 'room', 'voice', 'guidance'] as const;
export type WristTab = typeof WRIST_TABS[number];
export const TAB_NAMES: Record<WristTab, string> = { drill: 'Drill', room: 'Room', voice: 'Voice', guidance: 'Guidance' };

export type WristButton = 'fire' | 'cancel' | 'speak' | 'guide' | 'mute' | 'make' | 'floor' | 'exit';

/**
 * The menu at three quarters of its first size, and this far further from the eyes than the hand
 * that holds it up, so it isn't right in the face while the wrist is checked (#395). Sizes and
 * spacing are scaled; how far off a button a pinch may land is not, as hand tracking's error
 * doesn't shrink with the menu.
 */
export const MENU_SCALE = 0.75;
export const MENU_AWAY = 0.15;
/**
 * The whole menu this much higher, so Exit VR, its lowest row, clears the holding hand's fingers
 * (#397), and a little more, with the distance, for a tidier demo view (#399).
 */
export const MENU_LIFT = 0.08;
const S = MENU_SCALE;

/** The tabs' width in metres. */
export const TAB_WIDTH = 0.09 * S;
/** Every button is one size (#390), this wide, and Exit VR the tabs' size (#399); a third as tall as it is wide. */
const BUTTON = 0.15 * S;
export const BUTTON_WIDTH: Record<WristButton, number> = {
  fire: BUTTON, cancel: BUTTON, speak: BUTTON, guide: BUTTON, mute: BUTTON, make: BUTTON, floor: BUTTON, exit: TAB_WIDTH,
};
/** A row of buttons: their middles this far apart, a centimetre between them. */
const BUTTON_APART = BUTTON + 0.01 * S;
/** The tabs' middles are this far apart, leaving a centimetre between them. */
const TAB_APART = TAB_WIDTH + 0.01 * S;
/** The line of text is this wide. */
export const LINE_WIDTH = 0.3 * S;
/** The Voice tab's panel of lines (#377): as wide as the line, this tall. */
export const PANEL_HEIGHT = 0.1 * S;

/** How far above the hand each row is. */
const TAB_ABOVE = 0.315 * S;
const LINE_ABOVE = 0.26 * S;
const PANEL_ABOVE = 0.225 * S;
const FIRST_ROW = 0.2 * S;
const SECOND_ROW = 0.13 * S;
/**
 * Exit VR's own row, this far under the tab's lowest row of buttons (#397, #399): the same gap
 * between them as between buttons in a row.
 */
const EXIT_BELOW = BUTTON / 6 + TAB_WIDTH / 6 + 0.01 * S;
/** The catalogue's pieces this far apart. */
export const SLOT_METRES = 0.08 * S;
/**
 * A pinch anywhere in a piece's square takes it (#277): as wide as its slot, this tall, and this
 * far in front or behind. Hand tracking and judging depth in VR are each a few centimetres out.
 */
const PIECE_HALF_HEIGHT = 0.035 * S;
const PIECE_DEPTH = 0.06;
/** A pinch this far past a button's edge, or in front of or behind it, is still on it. */
const EDGE = 0.01;
const DEPTH = 0.05;

/** Where everything on the wrist menu is now. */
export interface WristMenu {
  tab: WristTab;
  /** The person's right, along which the menu's rows run. */
  right: { x: number; z: number };
  /** The tabs. */
  tabs: Record<WristTab, Position>;
  /** Where the line of text is. */
  line: Position;
  /** The Voice tab's panel of lines (#377); null on the other tabs. */
  panel: Position | null;
  /** The catalogue's pieces, on the Room tab; else none. */
  pieces: Position[];
  /** The safety equipment (#346), on the Room tab after the pieces; else none. */
  safety: Position[];
  /** The tab's buttons by name. */
  buttons: Partial<Record<WristButton, Position>>;
  /** Each shown button's width on this tab, as `BUTTON_WIDTH`. */
  widths: Partial<Record<WristButton, number>>;
}

/** What a pinch on the menu is on. */
export type WristChoice =
  | { kind: 'tab'; tab: WristTab }
  | { kind: 'piece'; index: number }
  | { kind: 'safety'; index: number }
  | { kind: 'button'; button: WristButton }
  | null;

/** What changes the menu's layout besides its tab. */
export interface WristOptions {
  /** How many pieces the catalogue has. */
  pieces?: number;
  /** How many safety items there are to place (#346). */
  safety?: number;
  /** Whether the phone user is being guided: Guiding · Stop shows on the Guidance tab only then. */
  guiding?: boolean;
}

/** The menu above `hand`, on `tab`. */
export function wristMenu(hand: Position, headYaw: number, tab: WristTab, options: WristOptions = {}): WristMenu {
  // The person's right and forward, as three.js turns +x and -z by the head's yaw.
  const right = { x: Math.cos(headYaw), z: -Math.sin(headYaw) };
  const away = { x: -Math.sin(headYaw) * MENU_AWAY, z: -Math.cos(headYaw) * MENU_AWAY };
  const at = (along: number, above: number): Position => ({
    x: hand.x + away.x + right.x * along, y: hand.y + MENU_LIFT + above, z: hand.z + away.z + right.z * along,
  });
  const buttons: WristMenu['buttons'] = {};
  // Each tab's buttons in a row, centred, in this order.
  const place = (names: WristButton[], above: number) => names.forEach((name, index) => {
    buttons[name] = at((index - (names.length - 1) / 2) * BUTTON_APART, above);
  });
  // Each tab's lowest row; Exit VR goes right under it, so no empty row is left above it.
  const lowest = tab === 'voice' || tab === 'room' ? SECOND_ROW : FIRST_ROW;
  if (tab === 'voice') place(['speak', 'fire', 'mute'], SECOND_ROW);
  else if (tab === 'drill') place(['fire', 'cancel'], FIRST_ROW);
  else if (tab === 'guidance') place(options.guiding ? ['guide'] : [], FIRST_ROW);
  else place(['speak', 'make', 'floor'], SECOND_ROW);
  buttons.exit = at(0, lowest - EXIT_BELOW);
  const row = (count: number, apart: number, above: number) =>
    Array.from({ length: count }, (_, index) => at((index - (count - 1) / 2) * apart, above));
  // The Room tab's row: the catalogue's pieces, then the safety equipment, as one set of objects.
  const pieceCount = tab === 'room' ? options.pieces ?? 0 : 0;
  const slots = tab === 'room' ? row(pieceCount + (options.safety ?? 0), SLOT_METRES, FIRST_ROW) : [];
  const widths: WristMenu['widths'] = {};
  for (const button of Object.keys(buttons) as WristButton[]) widths[button] = BUTTON_WIDTH[button];
  const tabs = Object.fromEntries(WRIST_TABS.map((name, index) => [name, at((index - (WRIST_TABS.length - 1) / 2) * TAB_APART, TAB_ABOVE)]));
  return {
    tab, right,
    tabs: tabs as Record<WristTab, Position>,
    line: at(0, LINE_ABOVE),
    panel: tab === 'voice' ? at(0, PANEL_ABOVE) : null,
    pieces: slots.slice(0, pieceCount),
    safety: slots.slice(pieceCount),
    buttons,
    widths,
  };
}

/**
 * How far `point` is from the middle of a button `width` wide (a third as tall) at `at`, on a menu
 * running along `right`; null when it is off the button.
 */
export function onButton(
  right: { x: number; z: number }, at: Position, width: number, point: Position,
  halfHeight = width / 6, depth = DEPTH,
): number | null {
  const dx = point.x - at.x;
  const dz = point.z - at.z;
  const along = dx * right.x + dz * right.z;
  const up = point.y - at.y;
  const across = dx * -right.z + dz * right.x;
  if (Math.abs(along) > width / 2 + EDGE || Math.abs(up) > halfHeight + EDGE || Math.abs(across) > depth) return null;
  return Math.hypot(along, up, across);
}

/** What a pinch at `point` is on: a tab, a piece, a safety item, a button, or nothing. The nearest if several. */
export function wristChoice(menu: WristMenu, point: Position): WristChoice {
  let best: WristChoice = null;
  let nearest = Infinity;
  const consider = (choice: WristChoice, away: number | null) => {
    if (away !== null && away < nearest) [best, nearest] = [choice, away];
  };
  for (const tab of WRIST_TABS) consider({ kind: 'tab', tab }, onButton(menu.right, menu.tabs[tab], TAB_WIDTH, point));
  menu.pieces.forEach((piece, index) => {
    consider({ kind: 'piece', index }, onButton(menu.right, piece, SLOT_METRES - 2 * EDGE, point, PIECE_HALF_HEIGHT, PIECE_DEPTH));
  });
  menu.safety.forEach((item, index) => {
    consider({ kind: 'safety', index }, onButton(menu.right, item, SLOT_METRES - 2 * EDGE, point, PIECE_HALF_HEIGHT, PIECE_DEPTH));
  });
  for (const [button, at] of Object.entries(menu.buttons) as [WristButton, Position][]) {
    consider({ kind: 'button', button }, onButton(menu.right, at, menu.widths[button] ?? BUTTON_WIDTH[button], point));
  }
  return best;
}

/** The back of the left wrist turned at least this squarely toward the eyes (about 53°) opens the menu (#337). */
export const OPEN_FACING = 0.6;
/** Once open, it stays open while the wrist is turned at least this much toward the eyes (about 70°). */
export const KEEP_FACING = 0.35;
/** The wrist is held toward the eyes this long to open the menu, so a wrist turning past does nothing. */
export const WATCH_HOLD_MS = 200;
/** The wrist turned away, or the hand out of sight, this long closes it; for less, it stays. */
export const WATCH_LET_GO_MS = 400;

/**
 * Whether the wrist menu is open (#337): opened by checking the left wrist like a watch, its back
 * turned toward the eyes and held a moment; kept open while the wrist stays roughly turned toward
 * them, as when the other hand pinches its buttons; closed once it has been turned away or out of
 * sight for a moment.
 */
export class WatchToggle {
  open = false;
  private facingSince: number | null = null;
  private awaySince: number | null = null;

  /** How squarely the wrist faces the eyes this frame (`watchFacing`), null when unseen; whether the menu is open. */
  update(facing: number | null, now: number): boolean {
    if (!this.open) {
      if (facing !== null && facing >= OPEN_FACING) {
        this.facingSince ??= now;
        if (now - this.facingSince >= WATCH_HOLD_MS) {
          this.open = true;
          this.awaySince = null;
        }
      } else {
        this.facingSince = null;
      }
      return this.open;
    }
    if (facing !== null && facing >= KEEP_FACING) {
      this.awaySince = null;
    } else {
      this.awaySince ??= now;
      if (now - this.awaySince >= WATCH_LET_GO_MS) {
        this.open = false;
        this.facingSince = null;
      }
    }
    return this.open;
  }
}
