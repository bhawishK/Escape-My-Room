/**
 * The wrist menu's Voice tab (#377): where a spoken drill stands, always shown, one line each.
 * From holding the talk button to the fire running: what is being heard, what was heard, Qwen
 * working it out, what it understood or asks, why it failed, and the drill's own line. The last
 * command's lines stay until the next one starts.
 */
import type { DrillCandidate } from './drill';

/** What the headset knows of the spoken drill now. */
export interface VoiceStatus {
  /** The talk button is held. */
  listening: boolean;
  /** Let go, and the server is turning the recording into words (#385). */
  transcribing?: boolean;
  /** The words of the last command. */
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
  if (status.listening) lines.push('Listening…');
  else if (status.transcribing) lines.push('Working out what you said…');
  else if (status.words) lines.push(`Heard: ${status.words}`);
  if (status.working) lines.push('Working out what that means…');
  // The reason says what went wrong and what to do, in its own words.
  else if (status.failed) lines.push(status.failed);
  // Asked which (#375): what was understood (#378), then the question.
  else if (status.question) lines.push(...(status.understood ? [`Understood: ${status.understood}`] : []), status.question);
  else if (status.understood) lines.push(`Understood: ${status.understood}`);
  if (status.drill) lines.push(status.drill);
  if (lines.length === 0) lines.push(VOICE_HINT);
  return lines;
}

/** How the server understood the words (#378); all empty for a new object. */
export interface DrillUnderstood {
  /** The kind of object Qwen took the words to mean. */
  kind?: string | null;
  /** The side read from the words, as "in front of you". */
  side?: string | null;
  /** The object Qwen picked itself, before the side was worked out here. */
  first_pick?: string | null;
  /** The object chosen in the end, if one was. */
  chosen?: string | null;
  /** Where the chosen object is from the commander, as "2.0 m in front of you". */
  where?: string | null;
}

/** What /api/drill/plan answers: a room object, a new one, or the objects to ask between. */
export interface DrillPlanReply {
  /** A room object to set on fire, a new one to make (#233), or several to ask between (#375). */
  kind: 'room_object' | 'new_object' | 'ask';
  /** The room object's id, for a room object. */
  entity: string | null;
  /** The room object's name, for a room object. */
  label: string | null;
  /** What the new object is, for a new one. */
  description: string | null;
  /** The hazard's words, as "catches fire". */
  hazard: string;
  /** The room object a new one stands by, if one was named. */
  near: string | null;
  /** The objects to ask between, when asking. */
  candidates?: DrillCandidate[];
  /** How the words were understood (#378). */
  understood?: DrillUnderstood;
}

/** The Voice tab's line for how the words were understood (#378). */
export function understoodLine(plan: DrillPlanReply, entities: readonly { id: string; label: string }[]): string {
  const seen = plan.understood ?? {};
  if (plan.kind === 'new_object' && plan.description) {
    const by = entities.find(entity => entity.id === plan.near)?.label;
    const what = plan.description.charAt(0).toUpperCase() + plan.description.slice(1);
    return `${what}, new, ${by ? `by the ${by.toLowerCase()}` : 'in the middle of the room'}`;
  }
  const kind = seen.kind ?? plan.label ?? plan.entity ?? 'An object';
  const heard = seen.side ? `${kind}, ${seen.side}` : kind;
  if (plan.kind === 'ask') return `${heard}, but which?`;
  if (!seen.where) return heard;
  const changed = seen.first_pick && seen.chosen && seen.first_pick !== seen.chosen ? ', not Qwen\'s first pick' : '';
  return `${heard} → ${plan.label ?? kind} ${seen.where}${changed}`;
}

/** An object to outline in the room (#378), with its label. */
export interface RoomMark {
  /** The object's id. */
  id: string;
  /** Its label, as "Sofa · 2.0 m in front of you". */
  text: string;
}

/** The objects to outline and label in the room for `plan` (#378): the one chosen, or each asked between. */
export function roomMarks(plan: DrillPlanReply): RoomMark[] {
  if (plan.kind === 'ask') {
    return (plan.candidates ?? []).map((candidate, index) => ({
      id: candidate.entity,
      text: `${candidate.where ? `${candidate.label} · ${candidate.where}` : `${candidate.label} ${index + 1}`} · tap to choose`,
    }));
  }
  if (plan.kind !== 'room_object' || !plan.entity) return [];
  const where = plan.understood?.where;
  const label = plan.label ?? plan.entity;
  return [{ id: plan.entity, text: where ? `${label} · ${where}` : label }];
}
