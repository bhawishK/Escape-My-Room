import { expect, test } from '@playwright/test';
import { clock, pieceLine, progressFraction, type JobProgress } from '../src/quest/progress';

// #338: while a new furniture piece is made, the Room tab says its step of all the steps, how
// long it has taken and where it waits, as the Drill tab does for a fire (#335).

const piece = (extra: Partial<JobProgress>): JobProgress => ({
  state: 'queued', step: 'drawing', step_number: 1, steps: 2, seconds: 3, ahead: 0, ...extra,
});

test('the Room tab says the piece, its step and its time while it is made (#338)', () => {
  expect(pieceLine('a green sofa', piece({}))).toBe('A green sofa · 1/2 drawing it · 0:03');
  expect(pieceLine('a green sofa', piece({ state: 'image_ready', step: 'shaping', step_number: 2, seconds: 75 })))
    .toBe('A green sofa · 2/2 making it 3D · 1:15');
  expect(pieceLine('a green sofa', piece({ step: null, ahead: 2 }))).toBe('A green sofa · waiting, 2 pieces ahead · 0:03');
  // From a photo with no words, it is just the piece.
  expect(pieceLine('', piece({ state: 'image_ready', step: 'shaping', step_number: 1, steps: 1 })))
    .toBe('The piece · 1/1 making it 3D · 0:03');
});

test('a server that does not say its step gets the old wording (#338)', () => {
  expect(pieceLine('a green sofa', { state: 'queued' })).toBe('Making a picture of it…');
  expect(pieceLine('a green sofa', { state: 'image_ready' })).toContain('Here is the picture');
});

test('the Room tab\'s bar is half full once the picture is drawn (#338)', () => {
  expect(progressFraction(piece({}))).toBe(0);
  expect(progressFraction(piece({ state: 'image_ready', step: 'shaping', step_number: 2 }))).toBe(0.5);
  expect(progressFraction(piece({ state: 'ready' }))).toBeNull();
  expect(clock(3599)).toBe('59:59');
});
