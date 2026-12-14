import { expect, test } from '@playwright/test';
import {
  BUTTON_WIDTH, OPEN_FACING, TAB_WIDTH, WATCH_HOLD_MS, WATCH_LET_GO_MS, WatchToggle, wristChoice, wristMenu,
} from '../src/quest/wrist-menu';
import type { Position } from '../src/protocol';

// #204, redesigned in #277: tabs Drill and Room, Voice (#377) and Guidance (#383), with bigger buttons; shown on checking the left wrist like a watch (#337).

function close(actual: Position | undefined, expected: Position): void {
  expect(actual).toBeDefined();
  expect(actual!.x).toBeCloseTo(expected.x, 5);
  expect(actual!.y).toBeCloseTo(expected.y, 5);
  expect(actual!.z).toBeCloseTo(expected.z, 5);
}

const HAND = { x: 0, y: 1, z: -0.4 };

test('the four tabs sit side by side at the top, Drill, Room, Voice and Guidance, with Exit VR small in the corner (#383)', () => {
  const menu = wristMenu(HAND, 0, 'drill');
  close(menu.tabs.drill, { x: -0.15, y: 1.315, z: -0.4 });
  close(menu.tabs.room, { x: -0.05, y: 1.315, z: -0.4 });
  close(menu.tabs.voice, { x: 0.05, y: 1.315, z: -0.4 });
  close(menu.tabs.guidance, { x: 0.15, y: 1.315, z: -0.4 });
  close(menu.buttons.exit, { x: 0.25, y: 1.315, z: -0.4 });
  // None overlaps the next: the last tab ends before Exit VR starts.
  expect(0.15 + TAB_WIDTH / 2).toBeLessThan(0.25 - BUTTON_WIDTH.exit / 2);
  expect(-0.15 + TAB_WIDTH / 2).toBeLessThan(-0.05 - TAB_WIDTH / 2);
  // Exit VR is the tabs' size; every other button is one size, the fire button's (#390).
  expect(BUTTON_WIDTH.exit).toBe(TAB_WIDTH);
  const { exit: _exit, ...others } = BUTTON_WIDTH;
  for (const width of Object.values(others)) expect(width).toBe(0.15);
  // Facing left (-x), the person's right is -z.
  close(wristMenu(HAND, Math.PI / 2, 'drill').tabs.drill, { x: 0, y: 1.315, z: -0.4 + 0.15 });
  expect(wristChoice(menu, { x: -0.03, y: 1.32, z: -0.4 })).toEqual({ kind: 'tab', tab: 'room' });
  expect(wristChoice(menu, { x: 0.17, y: 1.32, z: -0.4 })).toEqual({ kind: 'tab', tab: 'guidance' });
  expect(wristChoice(menu, { x: 0.26, y: 1.315, z: -0.4 })).toEqual({ kind: 'button', button: 'exit' });
});

test('the Voice tab has its status panel, and Hold to speak, the fire button and Mute, all the same size (#377, #383)', () => {
  const voice = wristMenu(HAND, 0, 'voice');
  close(voice.panel ?? undefined, { x: 0, y: 1.225, z: -0.4 });
  close(voice.buttons.speak, { x: -0.16, y: 1.13, z: -0.4 });
  close(voice.buttons.fire, { x: 0, y: 1.13, z: -0.4 });
  close(voice.buttons.mute, { x: 0.16, y: 1.13, z: -0.4 });
  for (const button of ['speak', 'fire', 'mute'] as const) expect(voice.widths[button]).toBe(BUTTON_WIDTH.fire);
  expect(voice.buttons.cancel).toBeUndefined();
  // Their whole width presses them: 15 cm, not the 10 of Hold to speak and Mute elsewhere.
  expect(wristChoice(voice, { x: -0.23, y: 1.13, z: -0.4 })).toEqual({ kind: 'button', button: 'speak' });
  expect(wristChoice(voice, { x: 0.06, y: 1.135, z: -0.4 })).toEqual({ kind: 'button', button: 'fire' });
  expect(wristChoice(voice, { x: 0.23, y: 1.13, z: -0.4 })).toEqual({ kind: 'button', button: 'mute' });
  // The panel is read, not pressed.
  expect(wristChoice(voice, { x: 0, y: 1.225, z: -0.4 })).toBeNull();
  // The other tabs have no panel.
  expect(wristMenu(HAND, 0, 'drill').panel).toBeNull();
});

test('the Drill tab has one row: the big fire button and Call off (#383)', () => {
  const drill = wristMenu(HAND, 0, 'drill', { pieces: 3, guiding: true });
  expect(drill.pieces).toEqual([]);
  close(drill.buttons.fire, { x: -0.08, y: 1.2, z: -0.4 });
  close(drill.buttons.cancel, { x: 0.08, y: 1.2, z: -0.4 });
  expect(Object.keys(drill.buttons).sort()).toEqual(['cancel', 'exit', 'fire']);
  expect(drill.widths.fire).toBe(BUTTON_WIDTH.fire);
});

test('the Guidance tab has Guiding · Stop only while guiding, under its line (#383)', () => {
  const guidance = wristMenu(HAND, 0, 'guidance');
  expect(Object.keys(guidance.buttons)).toEqual(['exit']);
  expect(guidance.panel).toBeNull();
  const guiding = wristMenu(HAND, 0, 'guidance', { guiding: true });
  close(guiding.buttons.guide, { x: 0, y: 1.2, z: -0.4 });
  expect(guiding.widths.guide).toBe(BUTTON_WIDTH.fire);
  expect(wristChoice(guiding, { x: -0.06, y: 1.2, z: -0.4 })).toEqual({ kind: 'button', button: 'guide' });
  expect(Object.keys(guiding.buttons).sort()).toEqual(['exit', 'guide']);
});

test('the safety equipment sits in the Room tab\'s row after the furniture, and a pinch on it takes it (#346)', () => {
  // Three pieces and one fire extinguisher: four slots in one row, 8 cm apart.
  const room = wristMenu(HAND, 0, 'room', { pieces: 3, safety: 1 });
  expect(room.pieces).toHaveLength(3);
  expect(room.safety).toHaveLength(1);
  close(room.pieces[0], { x: -0.12, y: 1.2, z: -0.4 });
  close(room.pieces[2], { x: 0.04, y: 1.2, z: -0.4 });
  close(room.safety[0], { x: 0.12, y: 1.2, z: -0.4 });
  expect(wristChoice(room, { x: 0.125, y: 1.21, z: -0.41 })).toEqual({ kind: 'safety', index: 0 });
  expect(wristChoice(room, { x: 0.045, y: 1.2, z: -0.4 })).toEqual({ kind: 'piece', index: 2 });
  // The Drill tab has no Safety row any more.
  expect(wristMenu(HAND, 0, 'drill', { pieces: 3, safety: 1 }).safety).toEqual([]);
});

test('the Room tab has the catalogue, Hold to speak, Make it and Floor', () => {
  const room = wristMenu(HAND, 0, 'room', { pieces: 3 });
  expect(room.pieces).toHaveLength(3);
  close(room.pieces[0], { x: -0.08, y: 1.2, z: -0.4 });
  // Spaced as the Voice tab's three (#390).
  close(room.buttons.speak, { x: -0.16, y: 1.13, z: -0.4 });
  close(room.buttons.make, { x: 0, y: 1.13, z: -0.4 });
  close(room.buttons.floor, { x: 0.16, y: 1.13, z: -0.4 });
  expect(room.buttons.fire).toBeUndefined();
});

test('a pinch anywhere on a button presses it, and off every button presses nothing', () => {
  const drill = wristMenu(HAND, 0, 'drill');
  // Near the fire button's left end, not its middle: it is 15 cm wide.
  expect(wristChoice(drill, { x: -0.125, y: 1.21, z: -0.4 })).toEqual({ kind: 'button', button: 'fire' });
  expect(wristChoice(drill, { x: 0.12, y: 1.2, z: -0.42 })).toEqual({ kind: 'button', button: 'cancel' });
  // Between the rows, and too far in front, is nothing.
  expect(wristChoice(drill, { x: -0.06, y: 1.161, z: -0.4 })).toBeNull();
  expect(wristChoice(drill, { x: -0.06, y: 1.2, z: -0.5 })).toBeNull();
  const room = wristMenu(HAND, 0, 'room', { pieces: 3 });
  expect(wristChoice(room, { x: 0.075, y: 1.205, z: -0.4 })).toEqual({ kind: 'piece', index: 2 });
  expect(wristChoice(room, { x: 0.3, y: 1.2, z: -0.4 })).toBeNull();
});

test('checking the wrist like a watch, held a moment, opens the menu (#337)', () => {
  const watch = new WatchToggle();
  expect(watch.update(0.9, 0)).toBe(false);
  expect(watch.update(0.9, WATCH_HOLD_MS - 1)).toBe(false);
  expect(watch.update(0.9, WATCH_HOLD_MS)).toBe(true);
  // A wrist only turning past it opens nothing.
  const passing = new WatchToggle();
  passing.update(0.9, 0);
  passing.update(0.1, 100);
  expect(passing.update(0.9, 150)).toBe(false);
  expect(OPEN_FACING).toBeGreaterThan(0.5);
});

test('the menu stays open while the wrist stays roughly turned toward you, and closes once it is turned away a moment (#337)', () => {
  const watch = new WatchToggle();
  watch.update(0.9, 0);
  watch.update(0.9, WATCH_HOLD_MS);
  // Relaxing the wrist a little, as when the other hand pinches a button, keeps it open.
  expect(watch.update(0.45, 400)).toBe(true);
  // Turned away, but only for a moment: still open.
  expect(watch.update(-0.5, 500)).toBe(true);
  expect(watch.update(0.45, 500 + WATCH_LET_GO_MS - 1)).toBe(true);
  // Turned away for longer: it closes.
  expect(watch.update(-0.5, 1000)).toBe(true);
  expect(watch.update(-0.5, 1000 + WATCH_LET_GO_MS)).toBe(false);
});

test('a hand out of sight a moment, as when the other hand passes in front, keeps the menu; gone for longer closes it (#337)', () => {
  const watch = new WatchToggle();
  watch.update(0.9, 0);
  watch.update(0.9, WATCH_HOLD_MS);
  expect(watch.update(null, 300)).toBe(true);
  expect(watch.update(0.9, 400)).toBe(true);
  expect(watch.update(null, 500)).toBe(true);
  expect(watch.update(null, 500 + WATCH_LET_GO_MS)).toBe(false);
});

test('a pinch anywhere in a catalogue piece\'s square takes it, off its centre and its depth too (#277)', () => {
  const room = wristMenu(HAND, 0, 'room', { pieces: 3 });
  // The middle piece is at x 0, 20 cm above the hand.
  expect(wristChoice(room, { x: 0.03, y: 1.235, z: -0.35 })).toEqual({ kind: 'piece', index: 1 });
  expect(wristChoice(room, { x: -0.03, y: 1.165, z: -0.45 })).toEqual({ kind: 'piece', index: 1 });
  // Lower is Make it, below the pieces.
  expect(wristChoice(room, { x: 0, y: 1.14, z: -0.4 })).toEqual({ kind: 'button', button: 'make' });
  expect(wristChoice(room, { x: 0, y: 1.2, z: -0.48 })).toBeNull();
});
