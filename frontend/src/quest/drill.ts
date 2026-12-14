/**
 * Preparing and running a drill from the headset (#234, part of #221). The commander chooses a
 * room object from the Drill menu, as on the headset page's Drill card; the server finds or makes
 * a fire for it; then Start and Stop run it. Which objects are offered, and what the menu says,
 * live here.
 */
import type { SessionHazard } from '../hazard-playback';
import type { RoomEntity } from '../protocol';
import { progressFraction, progressWords, ticked, type JobProgress } from './progress';

/** The drill as the headset is told it: on which object, and how far along. */
export interface DrillState {
  /** A room object's id; null for a new object (#233), which has a description instead. */
  entity: string | null;
  description?: string | null;
  hazard: string;
  state: 'preparing' | 'ready' | 'failed';
  job: string | null;
  hazard_id: string | null;
  error: string | null;
  /** Where a new object (#233) will stand, as x and z in the room, then the object it is once placed (#379). */
  at?: [number, number] | null;
  body_entity?: string | null;
}

/** What isn't an object to set on fire: the floor, the walls. */
const SURFACES = /^(floor|wall|ceiling)/;

/** The room objects a drill can be on: all but the floor and the walls, in the room's order. */
export function drillObjects(entities: readonly RoomEntity[]): RoomEntity[] {
  return entities.filter(entity => !SURFACES.test(entity.id));
}

/** How far the drill's fire job is (#335), as the server reports it. */
export type DrillProgress = JobProgress;
export { progressFraction, ticked };

/** How a fire job's steps read, from the job's state, for a server that doesn't say its step. */
const STATES: Record<string, string> = {
  queued: 'starting',
  image_ready: 'picture done, making the video',
  video_ready: 'video done, making it 3D',
};

/** The Drill page's line: what to do next, the plan, or how far along it is. */
export function drillLine(
  drill: DrillState | null,
  entities: readonly RoomEntity[],
  hazards: readonly SessionHazard[],
  chosen: string | null,
  progress: DrillProgress | null,
): string {
  const label = labeller(entities);
  // Another object chosen than the drill's: Prepare would make a drill on it instead.
  if (chosen && drill?.entity !== null && chosen !== drill?.entity) return `${label(chosen)} · pinch Prepare`;
  if (!drill) return 'Choose an object, then pinch Prepare';
  // A new object (#233) is named by its description, with a capital.
  const name = drill.entity ? label(drill.entity) : newObjectName(drill);
  const plan = `${name} ${drill.hazard}`;
  if (drill.state === 'failed') return `Couldn't prepare: ${drill.error ?? 'try again'}`;
  if (drill.state === 'preparing') return `${plan} · ${preparingWords(progress)}`;
  // A new object without its fire: its shape stands alone, and says why.
  if (!drill.hazard_id) return `${name} · ${drill.error ?? 'ready'}`;
  const playing = hazards.find(hazard => hazard.id === drill.hazard_id)?.playing ?? false;
  return playing ? `${plan} · running, Stop to end` : `${plan} · ready, pinch Start`;
}

/**
 * The room objects that get a flame mark in VR (#339): those with a fire already made, so setting
 * them on fire starts at once; none while a fire plays, so the marks never show over a drill.
 */
export function fireMarks(ready: ReadonlySet<string>, entities: readonly RoomEntity[], hazards: readonly SessionHazard[]): string[] {
  if (hazards.some(hazard => hazard.playing)) return [];
  return drillObjects(entities).filter(entity => ready.has(entity.id)).map(entity => entity.id);
}

/** Whether the drill's fire is playing now. */
export function drillPlaying(drill: DrillState | null, hazards: readonly SessionHazard[]): boolean {
  return !!drill?.hazard_id && (hazards.find(hazard => hazard.id === drill.hazard_id)?.playing ?? false);
}

/** What the wrist menu's one fire button does now (#277): prepare a fire, wait for it, start it or stop it. */
export type FireStep = 'prepare' | 'making' | 'start' | 'stop';

export function fireStep(drill: DrillState | null, hazards: readonly SessionHazard[], chosen: string | null): FireStep {
  // Another object chosen than the drill's: the button prepares that one instead.
  if (chosen && drill?.entity !== null && chosen !== drill?.entity) return 'prepare';
  if (!drill || drill.state === 'failed') return 'prepare';
  if (drill.state === 'preparing') return 'making';
  if (!drill.hazard_id) return 'prepare';
  return drillPlaying(drill, hazards) ? 'stop' : 'start';
}

/** One of the objects a spoken drill may mean (#375), and where it is from the commander, if known. */
export interface DrillCandidate {
  entity: string;
  label: string;
  where: string | null;
}

/** "a, b, or c". */
function either(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')}, or ${parts[parts.length - 1]}`;
}

/** The question when the spoken words fit several objects (#375): which one, by where each is. */
export function askLine(candidates: readonly DrillCandidate[]): string {
  const names = candidates.map(candidate => candidate.label.toLowerCase());
  const alike = names.every(name => name === names[0]);
  const after = ' Say it again, or tap it';
  if (alike && candidates.every(candidate => candidate.where === null)) {
    return `Which ${names[0]}? There are ${candidates.length}.${after}`;
  }
  if (alike) return `Which ${names[0]}: ${either(candidates.map(candidate => candidate.where ?? 'another'))}?${after}`;
  const each = candidates.map((candidate, i) => `the ${names[i]}${candidate.where ? ' ' + candidate.where : ''}`);
  return `Which: ${either(each)}?${after}`;
}

/** An object's label by its id, or its id in words. */
function labeller(entities: readonly RoomEntity[]): (id: string) => string {
  return id => entities.find(entity => entity.id === id)?.label ?? id.replace(/_/g, ' ');
}

/** A new object (#233) is named by its description, with a capital. */
function newObjectName(drill: DrillState): string {
  const said = drill.description ?? 'a new object';
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** How far a fire being prepared is, in words: its step, or its job's state for a server that doesn't say its step. */
function preparingWords(progress: DrillProgress | null): string {
  return progressWords(progress, 'fire') ?? `${STATES[progress?.state ?? 'queued'] ?? 'making it'}…`;
}

/** The status shown over the object a fire is made for (#379): where, what it says, and its bar from 0 to 1. */
export interface ObjectStatus {
  /** The room object it stands above: the drill's own, or a new object's once placed (#233). */
  anchor: string | null;
  /** Otherwise the floor spot a new object will stand on, in the room. */
  at: { x: number; z: number } | null;
  text: string;
  bar: number | null;
}

/**
 * The status over the drill's object (#379): how far along its fire is, then ready, on fire or
 * why not. A new object's stands where it will be, then over it once placed. Null with no drill,
 * or with nowhere to stand.
 */
export function objectStatus(
  drill: DrillState | null,
  hazards: readonly SessionHazard[],
  progress: DrillProgress | null,
  entities: readonly RoomEntity[],
): ObjectStatus | null {
  if (!drill) return null;
  const anchor = drill.entity ?? drill.body_entity ?? null;
  const at = anchor || !drill.at ? null : { x: drill.at[0], z: drill.at[1] };
  if (!anchor && !at) return null;
  const name = drill.entity ? labeller(entities)(drill.entity) : newObjectName(drill);
  const status = (text: string, bar: number | null = null): ObjectStatus => ({ anchor, at, text: `${name} · ${text}`, bar });
  if (drill.state === 'failed') return status(`couldn't prepare: ${drill.error ?? 'try again'}`);
  if (drill.state === 'preparing') return status(preparingWords(progress), progressFraction(progress));
  if (!drill.hazard_id) return status(drill.error ?? 'ready');
  return status(drillPlaying(drill, hazards) ? 'on fire, Stop fire to end' : 'ready, pinch Start fire');
}

/**
 * What Start drill on the point menu does for thing `id`, called `label` (#383): the hazard to
 * start when this thing's fire is ready and not yet running, and what to tell the commander. A
 * new object's fire (#233) belongs to the piece it stands as.
 */
export function startDrillOn(
  drill: DrillState | null, hazards: readonly SessionHazard[], id: string, label: string,
): { start: string | null; say: string } {
  const mine = drill !== null && (drill.entity === id || drill.body_entity === id);
  if (!drill || !mine) return { start: null, say: `${label} has no fire yet · pinch Set on fire first` };
  if (drill.state === 'preparing') return { start: null, say: `${label}'s fire is still being made · a few minutes` };
  if (!drill.hazard_id) {
    return { start: null, say: `Couldn't prepare: ${drill.error ?? 'no fire was made'} · pinch Set on fire to try again` };
  }
  if (drillPlaying(drill, hazards)) return { start: null, say: `${label} is already on fire · Stop fire is on the Drill tab` };
  return { start: drill.hazard_id, say: `${label} is on fire · the drill has started` };
}
