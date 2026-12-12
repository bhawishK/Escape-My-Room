/**
 * The wrist menu's Voice tab (#377): where a spoken drill stands, always shown, one line each.
 * From holding the talk button to the fire running: what is being heard, what was heard, Qwen
 * working it out, what it understood or asks, why it failed, and the drill's own line. The last
 * command's lines stay until the next one starts.
 */

/** What the headset knows of the spoken drill now. */
export interface VoiceStatus {
  /** The talk button is held. */
  listening: boolean;
  /** The words heard so far while listening, or those of the last command after. */
  words: string;
  /** Qwen is working out what the words mean. */
  working: boolean;
  /** What Qwen understood the words to mean. */
  understood: string | null;
  /** The question when the words fit several objects (#375). */
  question: string | null;
  /** Why the last command couldn't be made a drill, or nothing was heard, saying what to do. */
  failed: string | null;
  /** The drill's own line once there is one, as the Drill tab says it. */
  drill: string | null;
}

/** What the Voice tab says with nothing going on. */
export const VOICE_HINT = 'Hold to speak, then say what catches fire';

/** The Voice tab's lines for `status`. */
export function voiceLines(status: VoiceStatus): string[] {
  const lines: string[] = [];
  if (status.listening) lines.push(status.words ? `Listening: ${status.words}` : 'Listening…');
  else if (status.words) lines.push(`Heard: ${status.words}`);
  if (status.working) lines.push('Working out what that means…');
  // The reason says what went wrong and what to do, in its own words.
  else if (status.failed) lines.push(status.failed);
  else if (status.question) lines.push(status.question);
  else if (status.understood) lines.push(`Understood: ${status.understood}`);
  if (status.drill) lines.push(status.drill);
  if (lines.length === 0) lines.push(VOICE_HINT);
  return lines;
}
