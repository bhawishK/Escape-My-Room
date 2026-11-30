import { expect, test } from '@playwright/test';
import type { SessionHazard } from '../src/hazard-playback';
import type { RoomEntity } from '../src/protocol';
import { drillLine, drillObjects, drillPlaying, fireStep, type DrillState } from '../src/quest/drill';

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
  expect(drillLine(drill('preparing', { job: 'j1' }), ROOM, [], 'layout_bed_2', 'image_ready'))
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
  expect(drillLine(heater, ROOM, [], null, 'queued')).toBe('A space heater catches fire · starting…');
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
