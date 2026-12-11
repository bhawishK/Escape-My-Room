/**
 * Pinches read from a hand's joints, for the Vision Pro page (/vision/). visionOS gives a pinch's
 * select events to a gaze-and-pinch pointer, not to the tracked hand, so the Quest page's way
 * (select events from a hand) sees no pinch there. Here a hand pinches while its thumb and index
 * fingertips are together. The Quest page doesn't use this.
 */

/** The tips this close, in metres, start a pinch (joint centres: touching tips are about 1.5 cm). */
export const PINCH_START_METRES = 0.02;
/** And this far apart end it; between the two it stays as it was, so it doesn't flicker. */
export const PINCH_END_METRES = 0.035;

/** Whether a hand pinches now, from its tips' distance (null if unseen) and whether it did. */
export function pinchedNow(tips: number | null, was: boolean): boolean {
  if (tips === null) return false;
  return was ? tips < PINCH_END_METRES : tips <= PINCH_START_METRES;
}

/** The distance between a hand's thumb and index fingertips this frame; null if either is unseen. */
function tipsApart(frame: XRFrame, hand: XRHand, reference: XRReferenceSpace): number | null {
  const thumb = hand.get('thumb-tip');
  const index = hand.get('index-finger-tip');
  if (!thumb || !index || !frame.getJointPose) return null;
  const a = frame.getJointPose(thumb, reference)?.transform.position;
  const b = frame.getJointPose(index, reference)?.transform.position;
  return a && b ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : null;
}

/** Brings `pinching` up to date for every tracked hand from its joints, once a frame. */
export function updateJointPinches(
  frame: XRFrame, reference: XRReferenceSpace, sources: Iterable<XRInputSource>, pinching: Set<XRInputSource>,
): void {
  const hands = new Set<XRInputSource>();
  for (const source of sources) {
    if (!source.hand) continue;
    hands.add(source);
    if (pinchedNow(tipsApart(frame, source.hand, reference), pinching.has(source))) pinching.add(source);
    else pinching.delete(source);
  }
  // A hand gone from the session no longer pinches.
  for (const source of [...pinching]) if (!hands.has(source)) pinching.delete(source);
}
