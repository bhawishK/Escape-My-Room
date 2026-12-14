import { expect, test } from '@playwright/test';
import type { SessionHazard } from '../src/hazard-playback';
import type { RoomEntity } from '../src/protocol';
import { askLine, drillLine, drillObjects, drillPlaying, fireMarks, fireStep, objectStatus, startDrillOn, progressFraction, ticked, type DrillProgress, type DrillState } from '../src/quest/drill';

// The headset's drill (#234): which objects the Drill menu offers, and what it says.

const entity = (id: string, label: string): RoomEntity => ({
  id, label, asset_url: '/a.glb', node: id, kind: 'static', selectable: false,
  position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
  size: { width: 1, height: 1, depth: 1 },
});

const BED = entity('layout_bed_2', 'Bed');
const DESK = entity('layout_desk_1', 'Desk');
const ROOM = [entity('floor', 'Floor'), BED, entity('wall_left', 'Wall'), DESK];

test('the Drill menu offers the room\'s objects, not its floor or walls, in the room\'s order', () => {
  expect(drillObjects(ROOM).map(object => object.id)).toEqual(['layout_bed_2', 'layout_desk_1']);
});

const HAZARD = { id: 'hazard_3', playing: false } as SessionHazard;
const drill = (state: DrillState['state'], extra: Partial<DrillState> = {}): DrillState => ({
  entity: 'layout_bed_2', hazard: 'catches fire', state, job: null, hazard_id: null, error: null, ...extra,
});

test('the Drill page says what to do, the plan, and how far along it is', () => {
  expect(drillLine(null, ROOM, [], null, null)).toBe('Choose an object, then pinch Prepare');
  expect(drillLine(null, ROOM, [], 'layout_desk_1', null)).toBe('Desk · pinch Prepare');
  expect(drillLine(drill('preparing', { job: 'j1' }), ROOM, [], 'layout_bed_2', { state: 'image_ready' }))
    .toBe('Bed catches fire · picture done, making the video…');
  expect(drillLine(drill('ready', { hazard_id: 'hazard_3' }), ROOM, [HAZARD], 'layout_bed_2', null))
    .toBe('Bed catches fire · ready, pinch Start');
  expect(drillLine(drill('ready', { hazard_id: 'hazard_3' }), ROOM, [{ ...HAZARD, playing: true }], null, null))
    .toBe('Bed catches fire · running, Stop to end');
  expect(drillLine(drill('failed', { error: 'The generator took too long.' }), ROOM, [], null, null))
    .toBe('Couldn\'t prepare: The generator took too long.');
});

test('choosing another object than the drill\'s says Prepare would move the drill to it', () => {
  expect(drillLine(drill('ready', { hazard_id: 'hazard_3' }), ROOM, [HAZARD], 'layout_desk_1', null))
    .toBe('Desk · pinch Prepare');
});

test('the drill is playing only while its own fire plays', () => {
  const ready = drill('ready', { hazard_id: 'hazard_3' });
  expect(drillPlaying(ready, [HAZARD])).toBe(false);
  expect(drillPlaying(ready, [{ ...HAZARD, playing: true }])).toBe(true);
  expect(drillPlaying(ready, [{ ...HAZARD, id: 'hazard_9', playing: true }])).toBe(false);
  expect(drillPlaying(null, [{ ...HAZARD, playing: true }])).toBe(false);
});

test('a new object\'s drill is named by its description, and says when only its shape stands', () => {
  const heater = drill('preparing', { entity: null, description: 'a space heater', job: 'j2' });
  expect(drillLine(heater, ROOM, [], null, { state: 'queued' })).toBe('A space heater catches fire · starting…');
  const shapeOnly = drill('ready', { entity: null, description: 'a space heater', error: 'Only its shape is shown: the 3D animation failed' });
  expect(drillLine(shapeOnly, ROOM, [], null, null)).toBe('A space heater · Only its shape is shown: the 3D animation failed');
  // Choosing a room object while a new object's drill is up offers Prepare for it.
  expect(drillLine(heater, ROOM, [], 'layout_desk_1', null)).toBe('A space heater catches fire · starting…');
});

test('the wrist menu\'s one fire button moves through Prepare, making, Start and Stop (#277)', () => {
  expect(fireStep(null, [], null)).toBe('prepare');
  expect(fireStep(drill('preparing', { job: 'j1' }), [], null)).toBe('making');
  expect(fireStep(drill('ready', { hazard_id: 'hazard_3' }), [HAZARD], null)).toBe('start');
  expect(fireStep(drill('ready', { hazard_id: 'hazard_3' }), [{ ...HAZARD, playing: true }], null)).toBe('stop');
  // A failed one, or a new object with only its shape, is prepared again.
  expect(fireStep(drill('failed'), [], null)).toBe('prepare');
  expect(fireStep(drill('ready'), [], null)).toBe('prepare');
  // Another object chosen prepares that one, even with a fire ready.
  expect(fireStep(drill('ready', { hazard_id: 'hazard_3' }), [HAZARD], 'layout_desk_1')).toBe('prepare');
  expect(fireStep(drill('ready', { hazard_id: 'hazard_3' }), [HAZARD], 'layout_bed_2')).toBe('start');
});

// #335: while a fire is made, the Drill tab says which step it is on, of how many, the videos
// done, how long it has taken, and where it waits in the queue; a bar under it fills step by step.
const making = (extra: Partial<DrillProgress>): DrillProgress => ({
  state: 'image_ready', step: 'videos', step_number: 3, steps: 5, videos_done: 1, videos: 2,
  seconds: 102, ahead: 0, ...extra,
});

test('the Drill tab says the fire\'s step, its videos and its time while it is made (#335)', () => {
  const preparing = drill('preparing', { job: 'j1' });
  expect(drillLine(preparing, ROOM, [], null, making({})))
    .toBe('Bed catches fire · 3/5 making the videos (1/2) · 1:42');
  expect(drillLine(preparing, ROOM, [], null, making({ state: 'queued', step: 'cutting', step_number: 1, seconds: 4 })))
    .toBe('Bed catches fire · 1/5 cutting it out of the room · 0:04');
  expect(drillLine(preparing, ROOM, [], null, making({ state: 'video_ready', step: 'animating', step_number: 4, seconds: 185 })))
    .toBe('Bed catches fire · 4/5 turning the video into 3D · 3:05');
  expect(drillLine(preparing, ROOM, [], null, making({ state: 'queued', step: null, ahead: 2, seconds: 9 })))
    .toBe('Bed catches fire · waiting, 2 fires ahead · 0:09');
  expect(drillLine(preparing, ROOM, [], null, making({ state: 'queued', step: null, ahead: 1, seconds: 9 })))
    .toBe('Bed catches fire · waiting, 1 fire ahead · 0:09');
});

test('the fire\'s clock ticks on between the server\'s answers, and only while it is made (#335)', () => {
  expect(ticked(making({ seconds: 10 }), 1000, 3500).seconds).toBe(12.5);
  expect(ticked(making({ state: 'ready', seconds: 10 }), 1000, 3500).seconds).toBe(10);
});

test('the progress bar fills by steps, and by videos within the filming step (#335)', () => {
  expect(progressFraction(null)).toBeNull();
  expect(progressFraction(making({ state: 'ready' }))).toBeNull();
  expect(progressFraction(making({ step: null }))).toBe(0);
  expect(progressFraction(making({ step: 'cutting', step_number: 1 }))).toBe(0);
  expect(progressFraction(making({}))).toBeCloseTo(2.5 / 5);
  expect(progressFraction(making({ step: 'placing', step_number: 5 }))).toBeCloseTo(4 / 5);
});

test('each room object with a fire already made gets a mark, but none while a fire plays (#339)', () => {
  const ready = new Set(['layout_desk_1', 'layout_bed_2', 'floor', 'gone_chair']);
  // Room objects only, in the room's order: not the floor, nor an object no longer in the room.
  expect(fireMarks(ready, ROOM, [])).toEqual(['layout_bed_2', 'layout_desk_1']);
  expect(fireMarks(new Set(), ROOM, [])).toEqual([]);
  expect(fireMarks(ready, ROOM, [HAZARD])).toEqual(['layout_bed_2', 'layout_desk_1']);
  expect(fireMarks(ready, ROOM, [{ ...HAZARD, playing: true }])).toEqual([]);
});

// Asking back (#375): when the spoken words fit several objects, the commander is asked which.

test('the commander is asked which object, by where each is from them', () => {
  const sofa = (entity: string, where: string | null) => ({ entity, label: 'Sofa', where });
  expect(askLine([sofa('s1', '2.0 m in front of you'), sofa('s3', '3.0 m to your right')]))
    .toBe('Which sofa: 2.0 m in front of you, or 3.0 m to your right? Say it again, or tap it');
  expect(askLine([sofa('s1', '1 m behind you'), sofa('s2', '2 m to your left'), sofa('s3', '3 m in front of you')]))
    .toBe('Which sofa: 1 m behind you, 2 m to your left, or 3 m in front of you? Say it again, or tap it');
  expect(askLine([sofa('s1', '2.0 m in front of you'), { entity: 'c1', label: 'Chair', where: '1.0 m to your left' }]))
    .toBe('Which: the sofa 2.0 m in front of you, or the chair 1.0 m to your left? Say it again, or tap it');
  // Not knowing where the commander is, it can only say how many.
  expect(askLine([sofa('s1', null), sofa('s2', null)])).toBe('Which sofa? There are 2. Say it again, or tap it');
});

// The fire's status above its object (#379).
test('the object being prepared is labelled with how far along it is, then ready, on fire or why not', () => {
  const going = making({ state: 'video_ready', step: 'videos', step_number: 3, videos_done: 1, videos: 2, seconds: 102 });
  expect(objectStatus(drill('preparing', { job: 'j1' }), [], going, ROOM)).toEqual({
    anchor: 'layout_bed_2', at: null, text: 'Bed · 3/5 making the videos (1/2) · 1:42', bar: 0.5,
  });
  // A server that doesn't say its steps: its state in words, no bar.
  expect(objectStatus(drill('preparing'), [], { state: 'image_ready' }, ROOM))
    .toEqual({ anchor: 'layout_bed_2', at: null, text: 'Bed · picture done, making the video…', bar: null });
  expect(objectStatus(drill('ready', { hazard_id: 'hazard_3' }), [HAZARD], null, ROOM))
    .toEqual({ anchor: 'layout_bed_2', at: null, text: 'Bed · ready, pinch Start fire', bar: null });
  expect(objectStatus(drill('ready', { hazard_id: 'hazard_3' }), [{ ...HAZARD, playing: true }], null, ROOM))
    .toEqual({ anchor: 'layout_bed_2', at: null, text: 'Bed · on fire, Stop fire to end', bar: null });
  expect(objectStatus(drill('failed', { error: 'the video service is busy' }), [], null, ROOM))
    .toEqual({ anchor: 'layout_bed_2', at: null, text: 'Bed · couldn\'t prepare: the video service is busy', bar: null });
  expect(objectStatus(null, [], null, ROOM)).toBeNull();
});

test('a new object\'s status stands where it will be, then over it once placed (#233, #379)', () => {
  const bin = drill('preparing', { entity: null, description: 'a small bin', at: [0.5, -1.2] });
  expect(objectStatus(bin, [], { state: 'queued' }, ROOM))
    .toEqual({ anchor: null, at: { x: 0.5, z: -1.2 }, text: 'A small bin · starting…', bar: null });
  const placed = { ...bin, state: 'ready' as const, hazard_id: 'hazard_3', body_entity: 'hzb_bin_1' };
  expect(objectStatus(placed, [HAZARD], null, ROOM))
    .toEqual({ anchor: 'hzb_bin_1', at: null, text: 'A small bin · ready, pinch Start fire', bar: null });
  // Told nowhere to stand: no status.
  expect(objectStatus({ ...bin, at: null }, [], { state: 'queued' }, ROOM)).toBeNull();
});

test('Start drill on a thing starts its ready fire, and says why not otherwise (#383)', () => {
  const ready = drill('ready', { hazard_id: 'hazard_3' });
  expect(startDrillOn(ready, [HAZARD], 'layout_bed_2', 'Bed')).toEqual({ start: 'hazard_3', say: 'Bed is on fire · the drill has started' });
  expect(startDrillOn(ready, [{ ...HAZARD, playing: true }], 'layout_bed_2', 'Bed'))
    .toEqual({ start: null, say: 'Bed is already on fire · Stop fire is on the Drill tab' });
  expect(startDrillOn(drill('preparing'), [], 'layout_bed_2', 'Bed'))
    .toEqual({ start: null, say: 'Bed\'s fire is still being made · a few minutes' });
  expect(startDrillOn(drill('failed', { error: 'the video service is busy' }), [], 'layout_bed_2', 'Bed'))
    .toEqual({ start: null, say: 'Couldn\'t prepare: the video service is busy · pinch Set on fire to try again' });
  // Another thing's drill, or none: it says to set this one on fire first.
  expect(startDrillOn(ready, [HAZARD], 'layout_desk_1', 'Desk'))
    .toEqual({ start: null, say: 'Desk has no fire yet · pinch Set on fire first' });
  expect(startDrillOn(null, [], 'layout_desk_1', 'Desk').start).toBeNull();
  // A new object's fire (#233) is started from the piece it stands as.
  const bin = drill('ready', { entity: null, description: 'a small bin', hazard_id: 'hazard_3', body_entity: 'hzb_bin_1' });
  expect(startDrillOn(bin, [HAZARD], 'hzb_bin_1', 'Small bin').start).toBe('hazard_3');
});
