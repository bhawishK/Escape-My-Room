import { expect, test } from '@playwright/test';
import { modeBanner } from '../src/quest/pinch-cue';

// #298, part of #277: a mode's banner says how to leave it.

test('Resize and Floor each show a banner saying how to leave them', () => {
  expect(modeBanner({ resizing: 'Chair', touchingFloor: true })).toContain('let go to finish');
  expect(modeBanner({ resizing: null, touchingFloor: true })).toContain('pinch Floor again to stop');
  expect(modeBanner({ resizing: null, touchingFloor: false })).toBeNull();
});
