import { expect, test } from '@playwright/test';
import { roomMarks, understoodLine, voiceLines, type DrillPlanReply, type VoiceStatus } from '../src/quest/voice-status';

// The wrist menu's Voice tab (#377): the spoken drill's state, always shown, one line each.

const IDLE: VoiceStatus = { listening: false, words: '', working: false, understood: null, question: null, failed: null, drill: null };

test('with nothing going on, the Voice tab says how to start', () => {
  expect(voiceLines(IDLE)).toEqual(['Hold to speak, then say what catches fire']);
});

test('while the talk button is held it shows the words as they come, then what was heard', () => {
  expect(voiceLines({ ...IDLE, listening: true })).toEqual(['Listening…']);
  expect(voiceLines({ ...IDLE, listening: true, words: 'put the sofa' })).toEqual(['Listening: put the sofa']);
  expect(voiceLines({ ...IDLE, words: 'put the sofa in front of me on fire', working: true }))
    .toEqual(['Heard: put the sofa in front of me on fire', 'Working out what that means…']);
});

test('what was understood, the question, or why it failed stays, with the drill\'s own line after', () => {
  const heard = { ...IDLE, words: 'put the sofa in front of me on fire' };
  expect(voiceLines({ ...heard, understood: 'Sofa', drill: 'Sofa catches fire · picture done, making the video…' }))
    .toEqual([
      'Heard: put the sofa in front of me on fire',
      'Understood: Sofa',
      'Sofa catches fire · picture done, making the video…',
    ]);
  expect(voiceLines({ ...heard, question: 'Which sofa: 2.0 m in front of you, or 3.0 m to your right? Say it again, or tap it' }))
    .toEqual([
      'Heard: put the sofa in front of me on fire',
      'Which sofa: 2.0 m in front of you, or 3.0 m to your right? Say it again, or tap it',
    ]);
  expect(voiceLines({ ...heard, failed: 'The server could not be reached. Try again.' }))
    .toEqual(['Heard: put the sofa in front of me on fire', 'The server could not be reached. Try again.']);
  // Nothing heard yet while still listening: said under Listening.
  expect(voiceLines({ ...IDLE, listening: true, failed: 'Nothing heard yet. Speak up, or move closer.' }))
    .toEqual(['Listening…', 'Nothing heard yet. Speak up, or move closer.']);
  // A drill chosen without speaking shows its line alone.
  expect(voiceLines({ ...IDLE, drill: 'Bed catches fire · running, Stop to end' })).toEqual(['Bed catches fire · running, Stop to end']);
});

// How the words were understood (#378): the plan as the server gives it.
const PLAN: DrillPlanReply = {
  kind: 'room_object', entity: 'layout_sofa_1', label: 'Sofa', description: null, hazard: 'catches fire', near: null,
  candidates: [],
  understood: { kind: 'Sofa', side: 'in front of you', first_pick: 'layout_sofa_2', chosen: 'layout_sofa_1', where: '2.0 m in front of you' },
};
const ROOM = [{ id: 'layout_sofa_1', label: 'Sofa' }, { id: 'layout_sofa_2', label: 'Sofa' }, { id: 'layout_table_1', label: 'Table' }];

test('the Voice tab says the kind, the side heard, and the object chosen, and when the side changed Qwen\'s pick', () => {
  expect(understoodLine(PLAN, ROOM)).toBe('Sofa, in front of you → Sofa 2.0 m in front of you, not Qwen\'s first pick');
  const same: DrillPlanReply = { ...PLAN, understood: { ...PLAN.understood, first_pick: 'layout_sofa_1' } };
  expect(understoodLine(same, ROOM)).toBe('Sofa, in front of you → Sofa 2.0 m in front of you');
  // Without where the commander stands, just the object.
  const plain: DrillPlanReply = { ...PLAN, understood: { kind: 'Sofa', side: null, first_pick: 'layout_sofa_1', chosen: 'layout_sofa_1', where: null } };
  expect(understoodLine(plain, ROOM)).toBe('Sofa');
  // A new object (#233): what it is and what it stands by.
  const made: DrillPlanReply = { ...PLAN, kind: 'new_object', entity: null, label: null, description: 'a small bin', near: 'layout_table_1', understood: {} };
  expect(understoodLine(made, ROOM)).toBe('A small bin, new, by the table');
  expect(understoodLine({ ...made, near: null }, ROOM)).toBe('A small bin, new, in the middle of the room');
  // Asked which: the kind it heard.
  const ask: DrillPlanReply = { ...PLAN, kind: 'ask', entity: null, label: null, understood: { kind: 'Sofa', side: null, first_pick: 'layout_sofa_2', chosen: null, where: null } };
  expect(understoodLine(ask, ROOM)).toBe('Sofa, but which?');
});

test('the room marks the chosen object, or every object the plan asks between, each labelled', () => {
  expect(roomMarks(PLAN)).toEqual([{ id: 'layout_sofa_1', text: 'Sofa · 2.0 m in front of you' }]);
  const ask: DrillPlanReply = {
    ...PLAN, kind: 'ask', entity: null, label: null,
    candidates: [
      { entity: 'layout_sofa_1', label: 'Sofa', where: '2.0 m in front of you' },
      { entity: 'layout_sofa_2', label: 'Sofa', where: null },
    ],
  };
  expect(roomMarks(ask)).toEqual([
    { id: 'layout_sofa_1', text: 'Sofa · 2.0 m in front of you · tap to choose' },
    { id: 'layout_sofa_2', text: 'Sofa 2 · tap to choose' },
  ]);
  // A new object isn't in the room yet: nothing to mark.
  expect(roomMarks({ ...PLAN, kind: 'new_object', entity: null, understood: {} })).toEqual([]);
});

test('asked which, the Voice tab says what was understood before the question (#378)', () => {
  expect(voiceLines({ ...IDLE, words: 'set the sofa on fire', understood: 'Sofa, but which?', question: 'Which sofa? There are 2. Say it again, or tap it' }))
    .toEqual(['Heard: set the sofa on fire', 'Understood: Sofa, but which?', 'Which sofa? There are 2. Say it again, or tap it']);
});
