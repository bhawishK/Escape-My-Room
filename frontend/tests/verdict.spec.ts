import { expect, test } from '@playwright/test';
import { verdictLine } from '../src/verdict';

// #348: the commander's verdict at a fire the occupant reached with the extinguisher or blanket.

test('the phone says the fire is out, or that it is too big to fight and to get out, and nothing without a verdict', () => {
  expect(verdictLine({ hazard: 'hazard_1', item: 'fire_extinguisher', choice: 'put_out' })).toBe('Fire out');
  expect(verdictLine({ hazard: 'hazard_1', item: 'fire_blanket', choice: 'too_big' })).toBe('Too big to fight · get out');
  expect(verdictLine(null)).toBeNull();
});
