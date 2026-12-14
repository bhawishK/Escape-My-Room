/**
 * Saying a furniture description or a drill instead of typing it (#188, #385). The Quest Browser
 * has no speech recognition, so the microphone is recorded while the button is held, and on
 * letting go the server's Whisper turns the recording into words. Every browser does the same.
 * Where there is no microphone, it is refused, or the server can't hear it, it says so plainly
 * and the words can still be typed.
 */

/** What dictation tells the page. */
export interface DictationEvents {
  /** The words said in this hold. */
  heard: (text: string) => void;
  /** Why dictation can't run or found no words, as the page shows it. */
  failed: (message: string) => void;
  /** The recording is with the server, being turned into words. */
  transcribing?: () => void;
  /** This hold is over, whether words were heard or not. */
  ended: () => void;
}

export const NO_MICROPHONE = 'Speaking isn\'t available in this browser, so type it instead.';
const REFUSED = 'The microphone was refused, so type it instead, or allow the microphone and try again.';
const FAILED = 'Nothing was heard. Hold to speak again, or type it.';
const UNREACHABLE = 'The server couldn\'t be reached to hear it. Try again, or type it.';
const SERVER_FAILED = 'The server couldn\'t hear it. Try again, or type it.';
/** The server takes a description of at most this many characters. */
const LONGEST = 200;

/** `navigator.language` as Whisper's two-letter code: "en-GB" is "en". */
function languageCode(language: string): string | null {
  const code = language.split('-')[0]?.toLowerCase() ?? '';
  return /^[a-z]{2,3}$/.test(code) ? code : null;
}

/** One hold of the talk button: records from `start` until `stop`, then hears it on the server. */
export class Dictation {
  /** From `start` until `ended`: recording, or waiting for the words. */
  private busy = false;
  private letGo = false;
  private recorder: MediaRecorder | null = null;

  constructor(private readonly events: DictationEvents) {}

  get listening(): boolean {
    return this.busy;
  }

  /** Starts recording; false, with the reason given to `failed`, when this browser can't. */
  start(language = navigator.language || 'en-GB'): boolean {
    if (this.busy) return true;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      this.events.failed(NO_MICROPHONE);
      return false;
    }
    this.busy = true;
    this.letGo = false;
    void this.record(languageCode(language));
    return true;
  }

  /** Stops recording; what was said is then heard on the server. */
  stop(): void {
    this.letGo = true;
    if (this.recorder?.state === 'recording') this.recorder.stop();
  }

  private async record(language: string | null): Promise<void> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      const refused = error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
      this.events.failed(refused ? REFUSED : NO_MICROPHONE);
      this.end();
      return;
    }
    const release = (): void => stream.getTracks().forEach(track => track.stop());
    // Let go before the microphone opened: nothing was recorded.
    if (this.letGo) {
      release();
      this.events.failed(FAILED);
      this.end();
      return;
    }
    const recorder = new MediaRecorder(stream);
    const parts: Blob[] = [];
    recorder.ondataavailable = event => {
      if (event.data.size > 0) parts.push(event.data);
    };
    recorder.onstop = () => {
      release();
      this.recorder = null;
      void this.hear(new Blob(parts, { type: recorder.mimeType }), language);
    };
    this.recorder = recorder;
    recorder.start();
  }

  /** Sends the recording to the server and says the words it heard, or why there are none. */
  private async hear(recording: Blob, language: string | null): Promise<void> {
    if (recording.size === 0) {
      this.events.failed(FAILED);
      this.end();
      return;
    }
    this.events.transcribing?.();
    try {
      const response = await fetch('/api/transcribe' + (language ? `?language=${language}` : ''), {
        method: 'POST',
        headers: { 'content-type': recording.type || 'application/octet-stream' },
        body: recording,
      });
      const reply = await response.json().catch(() => ({})) as { text?: unknown; detail?: unknown };
      const words = typeof reply.text === 'string' ? reply.text.replace(/\s+/g, ' ').trim().slice(0, LONGEST) : '';
      if (!response.ok) this.events.failed(typeof reply.detail === 'string' ? reply.detail : SERVER_FAILED);
      else if (words) this.events.heard(words);
      else this.events.failed(FAILED);
    } catch {
      this.events.failed(UNREACHABLE);
    }
    this.end();
  }

  private end(): void {
    this.busy = false;
    this.events.ended();
  }
}
