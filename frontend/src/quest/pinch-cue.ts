/**
 * The banner a mode shows (#298, part of #277), saying how to leave it. The cue at the fingertip
 * that said what a pinch would do went in #388: the menus say what their buttons do.
 */

/** The banner a mode shows (#298): what it is waiting for and how to leave it. */
export function modeBanner(mode: { resizing: string | null; touchingFloor: boolean }): string | null {
  if (mode.resizing) return `Resizing ${mode.resizing} · pinch both hands and pull · let go to finish`;
  if (mode.touchingFloor) return 'Floor · rest a hand flat on the floor · pinch Floor again to stop';
  return null;
}
