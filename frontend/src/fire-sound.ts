/**
 * The sound of a fire (#329), on the phone and the headset: while a fire plays, a looping sound
 * of furniture burning (roaring flames, crackling, pops) comes from where it burns in the room,
 * louder as you get nearer. The sound is a 12 s loop made with Magnific's sound effects.
 *
 * Browsers start sound only after a tap or a click on the page; the first one (Connect phone,
 * Connect headset, or anything after) lets it play. A fire that starts before then is heard from
 * that tap on.
 */
import * as THREE from 'three';

export const FIRE_SOUND_URL = '/sounds/fire.mp3';
/** Full loudness within this distance, in metres; quieter further away. */
export const SOUND_NEAR_METRES = 1.5;
export const SOUND_VOLUME = 0.9;
/** A fire's sound fades in over this as it starts, and out over the second as it stops. */
export const FADE_IN_SECONDS = 1.5;
export const FADE_OUT_SECONDS = 0.4;

export class FireSound {
  private readonly listener = new THREE.AudioListener();
  private buffer: Promise<AudioBuffer | null> | null = null;
  private readonly sounding = new Map<string, THREE.PositionalAudio>();
  /** When each sound started, on the audio clock. */
  private readonly startedAt = new Map<string, number>();

  /** Heard from `camera`: the phone's view, or the headset's head. */
  constructor(camera: THREE.Object3D, private readonly url = FIRE_SOUND_URL) {
    camera.add(this.listener);
    const allow = (): void => {
      if (this.listener.context.state !== 'running') void this.listener.context.resume().catch(() => undefined);
    };
    for (const type of ['pointerdown', 'touchend', 'click', 'keydown']) {
      window.addEventListener(type, allow, { capture: true, passive: true });
    }
  }

  /** The fires sounding now, by id. */
  get ids(): string[] {
    return [...this.sounding.keys()];
  }

  /** Starts fire `id`'s sound at `at` in `parent`; nothing if it is already sounding. */
  play(id: string, parent: THREE.Object3D, at: THREE.Vector3): void {
    if (this.sounding.has(id)) return;
    const sound = new THREE.PositionalAudio(this.listener);
    sound.name = `fire-sound:${id}`;
    sound.position.copy(at);
    sound.setRefDistance(SOUND_NEAR_METRES);
    sound.setDistanceModel('inverse');
    sound.setRolloffFactor(1);
    sound.panner.panningModel = 'HRTF';
    sound.setLoop(true);
    parent.add(sound);
    this.sounding.set(id, sound);
    void this.load().then(buffer => {
      if (!buffer || this.sounding.get(id) !== sound) return;
      sound.setBuffer(buffer);
      // Two fires don't crackle in step.
      sound.offset = Math.random() * buffer.duration;
      const gain = sound.gain.gain;
      const now = sound.context.currentTime;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(0, now);
      gain.linearRampToValueAtTime(SOUND_VOLUME, now + FADE_IN_SECONDS);
      this.startedAt.set(id, now);
      sound.play();
    });
  }

  /**
   * Fire `id`'s loudness as it flares up and dies down (#331): `strength` 1 is its usual level.
   * It follows gently, after its fade in.
   */
  level(id: string, strength: number): void {
    const sound = this.sounding.get(id);
    if (!sound || !sound.isPlaying) return;
    const started = this.startedAt.get(id) ?? 0;
    const now = sound.context.currentTime;
    if (now - started < FADE_IN_SECONDS) return;
    const target = SOUND_VOLUME * Math.max(0.4, Math.min(1.5, strength));
    sound.gain.gain.setTargetAtTime(target, now, 0.4);
  }

  /** Fades fire `id`'s sound out and takes it away. */
  stop(id: string): void {
    const sound = this.sounding.get(id);
    if (!sound) return;
    this.sounding.delete(id);
    this.startedAt.delete(id);
    const gain = sound.gain.gain;
    const now = sound.context.currentTime;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(0, now + FADE_OUT_SECONDS);
    setTimeout(() => {
      if (sound.isPlaying) sound.stop();
      sound.removeFromParent();
      sound.disconnect();
    }, FADE_OUT_SECONDS * 1000);
  }

  /** The sound, fetched and decoded once; null if it can't be. */
  private load(): Promise<AudioBuffer | null> {
    this.buffer ??= fetch(this.url)
      .then(response => {
        if (!response.ok) throw new Error(`The fire sound couldn't be loaded (HTTP ${response.status}).`);
        return response.arrayBuffer();
      })
      .then(bytes => this.listener.context.decodeAudioData(bytes))
      .catch((error: unknown) => {
        console.warn(error instanceof Error ? error.message : error);
        return null;
      });
    return this.buffer;
  }
}
