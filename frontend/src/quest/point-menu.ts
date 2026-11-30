/**
 * The menu a tap opens at what it points at (#297, part of #277). A quick pinch on a room object
 * offers Set on fire; on a placed piece, Move, Resize and Remove. The menu stands in line between
 * the eyes and the object, near enough to pinch with a fingertip, and stays where it opened.
 * Positions are in the `local` space.
 */
import type { Position } from '../protocol';
import { onButton } from './wrist-menu';

export type PointAction = 'fire' | 'move' | 'resize' | 'remove';
export type PointKind = 'object' | 'furniture';

/** What each kind of thing offers, left to right. */
export const POINT_ACTIONS: Record<PointKind, readonly PointAction[]> = {
  object: ['fire'],
  furniture: ['move', 'resize', 'remove'],
};
export const POINT_NAMES: Record<PointAction, string> = {
  fire: 'Set on fire', move: 'Move', resize: 'Resize', remove: 'Remove',
};

/** A button is this wide, a third as tall, and this far from the next. */
export const POINT_BUTTON_METRES = 0.1;
const APART_METRES = 0.11;
/** The menu stands at most this far from the eyes, so a fingertip reaches it, and a little below them. */
const NEAR_METRES = 0.45;
const BELOW_EYES = 0.12;
const LOWER_METRES = 0.15;
/** The object's name is this far above the buttons. */
const TITLE_ABOVE = 0.05;

export interface PointMenu {
  /** The object the menu is for, and what it is. */
  id: string;
  kind: PointKind;
  /** The person's right as the menu faces, along which the buttons run. */
  right: { x: number; z: number };
  title: Position;
  buttons: Partial<Record<PointAction, Position>>;
}

/** The menu for `id`, seen from `head`, toward `target` (the object's top). */
export function pointMenu(id: string, kind: PointKind, head: Position, target: Position): PointMenu {
  const dx = target.x - head.x;
  const dz = target.z - head.z;
  const flat = Math.hypot(dx, dz);
  // Straight down at it, the menu faces the way the room's -z does.
  const ahead = flat < 1e-6 ? { x: 0, z: -1 } : { x: dx / flat, z: dz / flat };
  const right = { x: -ahead.z, z: ahead.x };
  const away = Math.min(NEAR_METRES, Math.max(flat - 0.05, 0.2));
  // A little below the eyes; lower for an object below them, but no lower than chest height.
  const centre = {
    x: head.x + ahead.x * away,
    y: Math.min(head.y - BELOW_EYES, Math.max(target.y, head.y - BELOW_EYES - LOWER_METRES)),
    z: head.z + ahead.z * away,
  };
  const actions = POINT_ACTIONS[kind];
  const buttons: PointMenu['buttons'] = {};
  actions.forEach((action, index) => {
    const along = (index - (actions.length - 1) / 2) * APART_METRES;
    buttons[action] = { x: centre.x + right.x * along, y: centre.y, z: centre.z + right.z * along };
  });
  return { id, kind, right, title: { ...centre, y: centre.y + TITLE_ABOVE }, buttons };
}

/** The action a pinch at `point` is on, or null. */
export function pointChoice(menu: PointMenu, point: Position): PointAction | null {
  let best: PointAction | null = null;
  let nearest = Infinity;
  for (const [action, at] of Object.entries(menu.buttons) as [PointAction, Position][]) {
    const away = onButton(menu.right, at, POINT_BUTTON_METRES, point);
    if (away !== null && away < nearest) [best, nearest] = [action, away];
  }
  return best;
}
