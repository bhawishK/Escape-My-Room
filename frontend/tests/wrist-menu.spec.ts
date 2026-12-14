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

test('the menu sits 15 cm further from the eyes than the hand and 8 cm higher, three quarters its old size, for a tidier view (#395, #399)', () => {
  // Facing -z: further away is further along -z. The tabs were 31.5 cm above the hand and 10 cm
  // apart; now 23.6 cm (31.6 with the 8 cm lift, #397, #399) and 7.5 cm.
  const menu = wristMenu(HAND, 0, 'drill');
  close(menu.tabs.room, { x: -0.0375, y: 1.31625, z: -0.55 });
  close(menu.tabs.voice, { x: 0.0375, y: 1.31625, z: -0.55 });
  expect(TAB_WIDTH).toBeCloseTo(0.0675, 5);
  expect(BUTTON_WIDTH.fire).toBeCloseTo(0.1125, 5);
  // Facing +x, further away is along +x.
  close(wristMenu(HAND, -Math.PI / 2, 'drill').line, { x: 0.15, y: 1.275, z: -0.4 });
});

test('the four tabs sit side by side at the top, Drill, Room, Voice and Guidance, and nothing else (#383, #397)', () => {
  const menu = wristMenu(HAND, 0, 'drill');
  close(menu.tabs.drill, { x: -0.1125, y: 1.31625, z: -0.55 });
  close(menu.tabs.room, { x: -0.0375, y: 1.31625, z: -0.55 });
  close(menu.tabs.voice, { x: 0.0375, y: 1.31625, z: -0.55 });
  close(menu.tabs.guidance, { x: 0.1125, y: 1.31625, z: -0.55 });
  expect(-0.1125 + TAB_WIDTH / 2).toBeLessThan(-0.0375 - TAB_WIDTH / 2);
  // Every button is one size, the fire button's (#390); Exit VR is the tabs' size (#399).
  const { exit, ...others } = BUTTON_WIDTH;
  for (const width of Object.values(others)) expect(width).toBeCloseTo(0.1125, 5);
  expect(exit).toBe(TAB_WIDTH);
  // Facing left (-x), the person's right is -z, and the menu is 15 cm further along -x.
  close(wristMenu(HAND, Math.PI / 2, 'drill').tabs.drill, { x: -0.15, y: 1.31625, z: -0.4 + 0.1125 });
  expect(wristChoice(menu, { x: -0.0225, y: 1.32, z: -0.55 })).toEqual({ kind: 'tab', tab: 'room' });
  expect(wristChoice(menu, { x: 0.1275, y: 1.32, z: -0.55 })).toEqual({ kind: 'tab', tab: 'guidance' });
  // Right of Guidance, where Exit VR was, is nothing now.
  expect(wristChoice(menu, { x: 0.195, y: 1.31625, z: -0.55 })).toBeNull();
});

test('Exit VR sits right under each tab\'s lowest row of buttons, centred, with no empty row between (#397, #399)', () => {
  // The rows: buttons at 23 or 17.75 cm above the hand (with the 8 cm lift); Exit VR 3.75 cm under
  // the lowest, which leaves the same 0.75 cm between them as between buttons in a row.
  const under: Record<'drill' | 'room' | 'voice' | 'guidance', number> = { drill: 1.1925, guidance: 1.1925, room: 1.14, voice: 1.14 };
  for (const [tab, y] of Object.entries(under) as ['drill' | 'room' | 'voice' | 'guidance', number][]) {
    const menu = wristMenu(HAND, 0, tab, { pieces: 3, safety: 1, guiding: true });
    close(menu.buttons.exit, { x: 0, y, z: -0.55 });
    expect(menu.widths.exit).toBe(TAB_WIDTH);
    expect(wristChoice(menu, { x: 0.03, y: y + 0.005, z: -0.55 })).toEqual({ kind: 'button', button: 'exit' });
    // Small: 5 cm from its middle is off it.
    expect(wristChoice(menu, { x: 0.05, y, z: -0.55 })).toBeNull();
  }
  // Guidance while not guiding has no buttons: Exit VR sits where Guiding · Stop's row would end.
  close(wristMenu(HAND, 0, 'guidance').buttons.exit, { x: 0, y: 1.1925, z: -0.55 });
  // On Voice, its lowest row's middle button is still itself, just above Exit VR.
  expect(wristChoice(wristMenu(HAND, 0, 'voice'), { x: 0, y: 1.17, z: -0.55 })).toEqual({ kind: 'button', button: 'fire' });
  // On Drill, Call off is still itself, just above Exit VR.
  expect(wristChoice(wristMenu(HAND, 0, 'drill'), { x: 0.06, y: 1.215, z: -0.55 })).toEqual({ kind: 'button', button: 'cancel' });
});

test('the Voice tab has its status panel, and Hold to speak, the fire button and Mute, all the same size (#377, #383)', () => {
  const voice = wristMenu(HAND, 0, 'voice');
  close(voice.panel ?? undefined, { x: 0, y: 1.24875, z: -0.55 });
  close(voice.buttons.speak, { x: -0.12, y: 1.1775, z: -0.55 });
  close(voice.buttons.fire, { x: 0, y: 1.1775, z: -0.55 });
  close(voice.buttons.mute, { x: 0.12, y: 1.1775, z: -0.55 });
  for (const button of ['speak', 'fire', 'mute'] as const) expect(voice.widths[button]).toBe(BUTTON_WIDTH.fire);
  expect(voice.buttons.cancel).toBeUndefined();
  // Their whole width presses them.
  expect(wristChoice(voice, { x: -0.1725, y: 1.1775, z: -0.55 })).toEqual({ kind: 'button', button: 'speak' });
  expect(wristChoice(voice, { x: 0.045, y: 1.18125, z: -0.55 })).toEqual({ kind: 'button', button: 'fire' });
  expect(wristChoice(voice, { x: 0.1725, y: 1.1775, z: -0.55 })).toEqual({ kind: 'button', button: 'mute' });
  // The panel is read, not pressed.
  expect(wristChoice(voice, { x: 0, y: 1.24875, z: -0.55 })).toBeNull();
  // The other tabs have no panel.
  expect(wristMenu(HAND, 0, 'drill').panel).toBeNull();
});

test('the Drill tab has one row: the big fire button and Call off (#383)', () => {
  const drill = wristMenu(HAND, 0, 'drill', { pieces: 3, guiding: true });
  expect(drill.pieces).toEqual([]);
  close(drill.buttons.fire, { x: -0.06, y: 1.23, z: -0.55 });
  close(drill.buttons.cancel, { x: 0.06, y: 1.23, z: -0.55 });
  expect(Object.keys(drill.buttons).sort()).toEqual(['cancel', 'exit', 'fire']);
  expect(drill.widths.fire).toBe(BUTTON_WIDTH.fire);
});

test('the Guidance tab has Guiding · Stop only while guiding, under its line (#383)', () => {
  const guidance = wristMenu(HAND, 0, 'guidance');
  expect(Object.keys(guidance.buttons)).toEqual(['exit']);
  expect(guidance.panel).toBeNull();
  const guiding = wristMenu(HAND, 0, 'guidance', { guiding: true });
  close(guiding.buttons.guide, { x: 0, y: 1.23, z: -0.55 });
  expect(guiding.widths.guide).toBe(BUTTON_WIDTH.fire);
  expect(wristChoice(guiding, { x: -0.045, y: 1.23, z: -0.55 })).toEqual({ kind: 'button', button: 'guide' });
  expect(Object.keys(guiding.buttons).sort()).toEqual(['exit', 'guide']);
});

test('the safety equipment sits in the Room tab\'s row after the furniture, and a pinch on it takes it (#346)', () => {
  // Three pieces and one fire extinguisher: four slots in one row, 6 cm apart.
  const room = wristMenu(HAND, 0, 'room', { pieces: 3, safety: 1 });
  expect(room.pieces).toHaveLength(3);
  expect(room.safety).toHaveLength(1);
  close(room.pieces[0], { x: -0.09, y: 1.23, z: -0.55 });
  close(room.pieces[2], { x: 0.03, y: 1.23, z: -0.55 });
  close(room.safety[0], { x: 0.09, y: 1.23, z: -0.55 });
  expect(wristChoice(room, { x: 0.09375, y: 1.2375, z: -0.56 })).toEqual({ kind: 'safety', index: 0 });
  expect(wristChoice(room, { x: 0.03375, y: 1.23, z: -0.55 })).toEqual({ kind: 'piece', index: 2 });
  // The Drill tab has no Safety row any more.
  expect(wristMenu(HAND, 0, 'drill', { pieces: 3, safety: 1 }).safety).toEqual([]);
});

test('the Room tab has the catalogue, Hold to speak, Make it and Floor', () => {
  const room = wristMenu(HAND, 0, 'room', { pieces: 3 });
  expect(room.pieces).toHaveLength(3);
  close(room.pieces[0], { x: -0.06, y: 1.23, z: -0.55 });
  // Spaced as the Voice tab's three (#390).
  close(room.buttons.speak, { x: -0.12, y: 1.1775, z: -0.55 });
  close(room.buttons.make, { x: 0, y: 1.1775, z: -0.55 });
  close(room.buttons.floor, { x: 0.12, y: 1.1775, z: -0.55 });
  expect(room.buttons.fire).toBeUndefined();
});

test('a pinch anywhere on a button presses it, and off every button presses nothing', () => {
  const drill = wristMenu(HAND, 0, 'drill');
  // Near the fire button's left end, not its middle: it is 11.25 cm wide.
  expect(wristChoice(drill, { x: -0.09375, y: 1.2375, z: -0.55 })).toEqual({ kind: 'button', button: 'fire' });
  expect(wristChoice(drill, { x: 0.09, y: 1.23, z: -0.57 })).toEqual({ kind: 'button', button: 'cancel' });
  // Between the rows, and too far in front, is nothing.
  expect(wristChoice(drill, { x: -0.045, y: 1.20075, z: -0.55 })).toBeNull();
  expect(wristChoice(drill, { x: -0.045, y: 1.23, z: -0.65 })).toBeNull();
  const room = wristMenu(HAND, 0, 'room', { pieces: 3 });
  expect(wristChoice(room, { x: 0.05625, y: 1.23375, z: -0.55 })).toEqual({ kind: 'piece', index: 2 });
  expect(wristChoice(room, { x: 0.225, y: 1.23, z: -0.55 })).toBeNull();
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
  // The middle piece is at x 0, 23 cm above the hand.
  expect(wristChoice(room, { x: 0.0225, y: 1.25625, z: -0.5 })).toEqual({ kind: 'piece', index: 1 });
  expect(wristChoice(room, { x: -0.0225, y: 1.20375, z: -0.6 })).toEqual({ kind: 'piece', index: 1 });
  // Lower is Make it, below the pieces.
  expect(wristChoice(room, { x: 0, y: 1.185, z: -0.55 })).toEqual({ kind: 'button', button: 'make' });
  expect(wristChoice(room, { x: 0, y: 1.23, z: -0.63 })).toBeNull();
});
