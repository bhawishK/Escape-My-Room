/**
 * Preparing and running a drill from the headset (#234, part of #221). The commander chooses a
 * room object from the Drill menu, as on the headset page's Drill card; the server finds or makes
 * a fire for it; then Start and Stop run it. Which objects are offered, and what the menu says,
 * live here.
 */
import type { SessionHazard } from '../hazard-playback';
import type { RoomEntity } from '../protocol';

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
}

/** What isn't an object to set on fire: the floor, the walls. */
const SURFACES = /^(floor|wall|ceiling)/;

/** The room objects a drill can be on: all but the floor and the walls, in the room's order. */
export function drillObjects(entities: readonly RoomEntity[]): RoomEntity[] {
  return entities.filter(entity => !SURFACES.test(entity.id));
}

/**
 * How far the drill's fire job is (#335), as the server reports it: its state, its step of all
 * the steps (none while it waits), the candidate videos done, the seconds taken and how many
 * fires wait ahead of it. Only `state` comes from a server older than #335.
 */
export interface DrillProgress {
  state: string;
  step?: string | null;
  step_number?: number;
  steps?: number;
  videos_done?: number;
  videos?: number;
  seconds?: number;
  ahead?: number;
}

/** How a fire job's steps read, from the job's state, for a server that doesn't say its step. */
const STATES: Record<string, string> = {
  queued: 'starting',
  image_ready: 'picture done, making the video',
  video_ready: 'video done, making it 3D',
};

/** How each step a fire job reports reads (#335). */
const STEPS: Record<string, string> = {
  cutting: 'cutting it out of the room',
  drawing: 'drawing it',
  body: 'making its 3D shape',
  videos: 'making the videos',
  choosing: 'choosing the best video',
  animating: 'turning the video into 3D',
  placing: 'placing it in the room',
};

/** The states a fire job is still being made in. */
const GOING = new Set(['queued', 'image_ready', 'video_ready']);

/** Seconds as minutes and seconds, as 1:42. */
function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** How far along a fire being made is, in words (#335); the old wording for an older server. */
function progressWords(progress: DrillProgress | null): string {
  if (!progress || progress.seconds === undefined) return `${STATES[progress?.state ?? 'queued'] ?? 'making it'}…`;
  const time = clock(progress.seconds);
  if (!progress.step) {
    const ahead = progress.ahead ?? 0;
    return ahead > 0 ? `waiting, ${ahead} ${ahead === 1 ? 'fire' : 'fires'} ahead · ${time}` : `starting · ${time}`;
  }
  let words = `${progress.step_number}/${progress.steps} ${STEPS[progress.step] ?? progress.step}`;
  if (progress.step === 'videos' && progress.videos) words += ` (${progress.videos_done ?? 0}/${progress.videos})`;
  return `${words} · ${time}`;
}

/** `progress` as it stands at `now`, read from the server at `heard` (both in milliseconds): its clock runs on while it is made. */
export function ticked<P extends DrillProgress>(progress: P, heard: number, now: number): P {
  if (!GOING.has(progress.state) || progress.seconds === undefined) return progress;
  return { ...progress, seconds: progress.seconds + Math.max(0, now - heard) / 1000 };
}

/** How full the progress bar under the line is, from 0 to 1 (#335); null when no fire is being made. */
export function progressFraction(progress: DrillProgress | null): number | null {
  if (!progress || !GOING.has(progress.state) || !progress.steps) return null;
  if (!progress.step || !progress.step_number) return 0;
  const within = progress.step === 'videos' && progress.videos ? (progress.videos_done ?? 0) / progress.videos : 0;
  return Math.min(1, (progress.step_number - 1 + within) / progress.steps);
}

/** The Drill page's line: what to do next, the plan, or how far along it is. */
export function drillLine(
  drill: DrillState | null,
  entities: readonly RoomEntity[],
  hazards: readonly SessionHazard[],
  chosen: string | null,
  progress: DrillProgress | null,
): string {
  const label = (id: string) => entities.find(entity => entity.id === id)?.label ?? id.replace(/_/g, ' ');
  // Another object chosen than the drill's: Prepare would make a drill on it instead.
  if (chosen && drill?.entity !== null && chosen !== drill?.entity) return `${label(chosen)} · pinch Prepare`;
  if (!drill) return 'Choose an object, then pinch Prepare';
  // A new object (#233) is named by its description, with a capital.
  const said = drill.description ?? 'A new object';
  const name = drill.entity ? label(drill.entity) : said.charAt(0).toUpperCase() + said.slice(1);
  const plan = `${name} ${drill.hazard}`;
  if (drill.state === 'failed') return `Couldn't prepare: ${drill.error ?? 'try again'}`;
  if (drill.state === 'preparing') return `${plan} · ${progressWords(progress)}`;
  // A new object without its fire: its shape stands alone, and says why.
  if (!drill.hazard_id) return `${name} · ${drill.error ?? 'ready'}`;
  const playing = hazards.find(hazard => hazard.id === drill.hazard_id)?.playing ?? false;
  return playing ? `${plan} · running, Stop to end` : `${plan} · ready, pinch Start`;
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
