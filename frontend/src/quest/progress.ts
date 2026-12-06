/**
 * How far a job the server is making has got (#335, #338): a fire for the drill, or a new
 * furniture piece. The server reports its step of all the steps, the seconds taken and how many
 * jobs wait ahead of it; here that becomes the line the headset shows and its progress bar.
 */

/**
 * A job's progress as the server reports it: its state, its step (none while it waits), the
 * step's number of all of them, a fire's candidate videos done, the seconds taken and how many
 * jobs wait ahead. Only `state` comes from a server older than #335.
 */
export interface JobProgress {
  state: string;
  step?: string | null;
  step_number?: number;
  steps?: number;
  videos_done?: number;
  videos?: number;
  seconds?: number;
  ahead?: number;
}

/** How each step a job reports reads. */
const STEPS: Record<string, string> = {
  // A fire (#335).
  cutting: 'cutting it out of the room',
  drawing: 'drawing it',
  body: 'making its 3D shape',
  videos: 'making the videos',
  choosing: 'choosing the best video',
  animating: 'turning the video into 3D',
  placing: 'placing it in the room',
  // A furniture piece (#338), after drawing it.
  shaping: 'making it 3D',
};

/** The states a job is still being made in. */
const GOING = new Set(['queued', 'image_ready', 'video_ready']);

/** Seconds as minutes and seconds, as 1:42. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/**
 * How far along a job being made is, in words, as `3/5 making the videos (1/2) · 1:42` or
 * `waiting, 1 fire ahead · 0:09`; null from a server that doesn't say, for the caller's old wording.
 */
export function progressWords(progress: JobProgress | null, noun: string): string | null {
  if (!progress || progress.seconds === undefined) return null;
  const time = clock(progress.seconds);
  if (!progress.step) {
    const ahead = progress.ahead ?? 0;
    return ahead > 0 ? `waiting, ${ahead} ${ahead === 1 ? noun : noun + 's'} ahead · ${time}` : `starting · ${time}`;
  }
  let words = `${progress.step_number}/${progress.steps} ${STEPS[progress.step] ?? progress.step}`;
  if (progress.step === 'videos' && progress.videos) words += ` (${progress.videos_done ?? 0}/${progress.videos})`;
  return `${words} · ${time}`;
}

/** `progress` as it stands at `now`, read from the server at `heard` (both in milliseconds): its clock runs on while it is made. */
export function ticked<P extends JobProgress>(progress: P, heard: number, now: number): P {
  if (!GOING.has(progress.state) || progress.seconds === undefined) return progress;
  return { ...progress, seconds: progress.seconds + Math.max(0, now - heard) / 1000 };
}

/** How full the progress bar is, from 0 to 1; null when no job is being made. */
export function progressFraction(progress: JobProgress | null): number | null {
  if (!progress || !GOING.has(progress.state) || !progress.steps) return null;
  if (!progress.step || !progress.step_number) return 0;
  const within = progress.step === 'videos' && progress.videos ? (progress.videos_done ?? 0) / progress.videos : 0;
  return Math.min(1, (progress.step_number - 1 + within) / progress.steps);
}

/**
 * What the Room tab says while a new piece is made (#338): its description, with a capital, and
 * how far along it is; the old wording from a server that doesn't say.
 */
export function pieceLine(description: string, progress: JobProgress): string {
  const words = progressWords(progress, 'piece');
  if (words === null) {
    return progress.state === 'queued'
      ? 'Making a picture of it…'
      : 'Here is the picture. Making it into a 3D piece, which can take a few minutes…';
  }
  const name = description.trim() ? description.trim().charAt(0).toUpperCase() + description.trim().slice(1) : 'The piece';
  return `${name} · ${words}`;
}
