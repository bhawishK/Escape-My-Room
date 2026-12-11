import { expect, test } from '@playwright/test';
import { PINCH_END_METRES, PINCH_START_METRES, pinchedNow } from '../src/quest/joint-pinch';

// The Vision Pro page (/vision/): a pinch read from the hand's joints, since visionOS gives a
// pinch's select events to a gaze pointer, not to the hand.

test('the thumb and index tips coming together starts a pinch, and only parting well apart ends it', () => {
  expect(PINCH_START_METRES).toBeLessThan(PINCH_END_METRES);
  // Apart: no pinch.
  expect(pinchedNow(0.06, false)).toBe(false);
  // Together: a pinch.
  expect(pinchedNow(0.015, false)).toBe(true);
  // Between the two, it keeps what it was, so it doesn't flicker.
  expect(pinchedNow(0.028, true)).toBe(true);
  expect(pinchedNow(0.028, false)).toBe(false);
  // Well apart: ended.
  expect(pinchedNow(0.04, true)).toBe(false);
  // No tips seen this frame: no pinch.
  expect(pinchedNow(null, true)).toBe(false);
});

test('the /vision/ page is the headset page, reading pinches from the joints, and the Quest page is not', async ({ page }) => {
  await page.goto('/vision/');
  await expect(page).toHaveTitle('Escape My Room · Vision Pro');
  await expect(page.locator('body')).toHaveAttribute('data-pinch', 'joints');
  await expect(page.locator('#connect')).toBeVisible();
  await page.goto('/quest/');
  await expect(page.locator('body')).not.toHaveAttribute('data-pinch', 'joints');
});
