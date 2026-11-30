/**
 * What a pinch does now, shown at the fingertip before it is made (#298, part of #277), and the
 * banner a mode shows saying how to leave it. The commander no longer has to guess.
 */

export type PinchCue = 'line-up' | 'take' | 'guide' | 'hold' | 'menu' | 'carry';

export const CUE_TEXT: Record<PinchCue, string> = {
  'line-up': 'Pinch · line up',
  take: 'Pinch · take',
  guide: 'Pinch · guide here',
  hold: 'Hold · take · tap · menu',
  menu: 'Tap · menu',
  carry: 'Pinch · move dollhouse',
};

/** What the hand is over, as the frame found it. */
export interface CueSituation {
  /** Whether the room is lined up: until then a pinch lines it up. */
  aligned: boolean;
  /** Whether the fingertip is on one of the wrist menu's catalogue pieces. */
  onPiece: boolean;
  /** Whether the hand points at an exit offered to guide to. */
  onExit: boolean;
  /** What the hand's ray is on: something it can take hold of, another room object, or nothing. */
  aimed: 'movable' | 'object' | null;
  /** Whether the room is a dollhouse, which a pinch on nothing carries. */
  small: boolean;
}

/** What a pinch would do now, or null when it would do nothing. */
export function pinchCue(at: CueSituation): PinchCue | null {
  if (!at.aligned) return 'line-up';
  if (at.onPiece) return 'take';
  if (at.onExit) return 'guide';
  if (at.aimed === 'movable') return 'hold';
  if (at.aimed === 'object') return 'menu';
  return at.small ? 'carry' : null;
}

/** The banner a mode shows (#298): what it is waiting for and how to leave it. */
export function modeBanner(mode: { resizing: string | null; touchingFloor: boolean }): string | null {
  if (mode.resizing) return `Resizing ${mode.resizing} · pinch both hands and pull · let go to finish`;
  if (mode.touchingFloor) return 'Floor · rest a hand flat on the floor · pinch Floor again to stop';
  return null;
}
