import { expect, test } from '@playwright/test';
import { voiceLines, type VoiceStatus } from '../src/quest/voice-status';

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
