import { expect, test } from '@playwright/test';
import { CUE_TEXT, modeBanner, pinchCue, type CueSituation } from '../src/quest/pinch-cue';

// #298, part of #277: what a pinch does, said at the fingertip before it is made.

const NOTHING: CueSituation = { aligned: true, onPiece: false, onExit: false, aimed: null, small: false };

test('the fingertip says what a pinch does: line up, take, guide, hold or tap, or move the dollhouse', () => {
  expect(pinchCue({ ...NOTHING, aligned: false, aimed: 'movable' })).toBe('line-up');
  expect(pinchCue({ ...NOTHING, onPiece: true, aimed: 'movable' })).toBe('take');
  expect(pinchCue({ ...NOTHING, onExit: true, aimed: 'object' })).toBe('guide');
  expect(pinchCue({ ...NOTHING, aimed: 'movable' })).toBe('hold');
  expect(pinchCue({ ...NOTHING, aimed: 'object', small: true })).toBe('menu');
  expect(pinchCue({ ...NOTHING, small: true })).toBe('carry');
  // At life size a pinch on nothing does nothing, so nothing is said.
  expect(pinchCue(NOTHING)).toBeNull();
  expect(CUE_TEXT.carry).toBe('Pinch · move dollhouse');
});

test('Resize and Floor each show a banner saying how to leave them', () => {
  expect(modeBanner({ resizing: 'Chair', touchingFloor: true })).toContain('let go to finish');
  expect(modeBanner({ resizing: null, touchingFloor: true })).toContain('pinch Floor again to stop');
  expect(modeBanner({ resizing: null, touchingFloor: false })).toBeNull();
});
