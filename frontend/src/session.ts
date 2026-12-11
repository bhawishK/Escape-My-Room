import type { CalibrationInput } from './alignment';
import type { PoseInput, Position, PresenceInput, Role, Rotation, SelectionResult, ServerEvent, SessionState, VoiceSignal, VoiceSignalInput } from './protocol';

interface SessionEvents {
  state: (state: SessionState) => void;
  connection: (connected: boolean) => void;
  selection: (result: SelectionResult) => void;
  error: (message: string) => void;
  /** A voice call set-up message from the other person (#13). */
  voice?: (signal: VoiceSignal) => void;
  /** The phone: the designer's hand in the dollhouse, or null when it has gone (#185). */
  designerHand?: (position: Position | null, length: number | null) => void;
  poseSent?: (sequence: number) => void;
  poseReplaced?: () => void;
}

/** Unsent bytes above which the connection counts as congested, and how often to look again. */
const CONGESTED_BYTES = 16384;
const DRAIN_CHECK_MS = 30;

export class SessionClient {
  private socket: WebSocket | null = null;
  private sequence = 0;
  private presenceSequence = 0;
  private handSequence = 0;
  private gripSequence = 0;
  /** The newest pose not yet sent because the connection was congested. */
  private waitingPose: PoseInput | null = null;
  private drainTimer: number | null = null;

  constructor(private readonly events: SessionEvents) {}

  async join(role: Role): Promise<void> {
    this.leave();
    const url = new URL('/api/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('role', role);
    const socket = new WebSocket(url);
    this.socket = socket;
    this.sequence = 0;
    this.presenceSequence = 0;
    this.handSequence = 0;
    this.gripSequence = 0;
    this.stopWaitingPose();
    try {
      await new Promise<void>((resolve, reject) => {
        let welcomed = false;
        const timeout = window.setTimeout(() => {
          socket.close();
          reject(new Error('Connection timed out. Check the HTTPS link and try connecting again.'));
        }, 8000);
        socket.addEventListener('message', event => {
          if (this.socket !== socket) return;
          try {
            const message = JSON.parse(String(event.data)) as ServerEvent;
            if (message.type === 'welcome') {
              welcomed = true;
              clearTimeout(timeout);
              this.events.state(message.state);
              this.events.connection(true);
              resolve();
            } else if (message.type === 'state') {
              this.events.state(message.state);
            } else if (message.type === 'selection') {
              this.events.selection({ id: message.id, rejected: message.rejected });
            } else if (message.type === 'designer_hand') {
              this.events.designerHand?.(message.position, message.length);
            } else if (message.type === 'voice_signal') {
              this.events.voice?.(message);
            } else if (message.type === 'error') {
              // A set-up message that crossed with the other person stopping voice; the shared
              // state already shows the call is over.
              if (message.code.startsWith('voice_')) return;
              this.events.error(message.message);
            }
          } catch {
            this.events.error('The server sent an unreadable message. Disconnect and connect again.');
          }
        });
        socket.addEventListener('close', event => {
          clearTimeout(timeout);
          if (this.socket === socket) {
            this.socket = null;
            this.events.connection(false);
            if (welcomed && event.reason) this.events.error(event.reason);
          }
          if (!welcomed) reject(new Error('Connection failed. Check the HTTPS link and try connecting again.'));
        });
        socket.addEventListener('error', () => {
          if (this.socket === socket) this.events.error('Network error. Check that this device can reach the shared URL.');
        });
      });
    } catch (error) {
      socket.close();
      if (this.socket === socket) {
        this.socket = null;
        this.events.connection(false);
      }
      throw error;
    }
  }

  /**
   * Sends the phone's pose. While the connection is congested only the newest pose waits, and it
   * goes as soon as the connection drains, so a long hold never builds a queue of old movement.
   */
  sendPose(pose: PoseInput): void {
    if (this.waitingPose) this.events.poseReplaced?.();
    this.waitingPose = pose;
    this.flushPose();
  }

  private stopWaitingPose(): void {
    this.waitingPose = null;
    if (this.drainTimer !== null) clearTimeout(this.drainTimer);
    this.drainTimer = null;
  }

  private flushPose(force = false): void {
    const pose = this.waitingPose;
    if (!pose || this.socket?.readyState !== WebSocket.OPEN) return;
    if (!force && this.socket.bufferedAmount > CONGESTED_BYTES) {
      this.drainTimer ??= window.setTimeout(() => {
        this.drainTimer = null;
        this.flushPose();
      }, DRAIN_CHECK_MS);
      return;
    }
    this.waitingPose = null;
    this.socket.send(JSON.stringify({ type: 'pose', sequence: ++this.sequence, ...pose }));
    this.events.poseSent?.(this.sequence);
  }

  /** At most one presence update in flight beyond the 16 KiB socket buffer. Returns whether it sent. */

  sendPresence(presence: PresenceInput): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 16384) return false;
    const sequence = ++this.presenceSequence;
    this.socket.send(JSON.stringify({ type: 'presence', sequence, ...presence }));
    return true;
  }

  sendCalibration(input: CalibrationInput): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'calibrate', ...input }));
  }

  /** The saved alignment described an old reference space, so both screens forget it. */
  sendClearAlignment(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'clear_alignment' }));
  }

  /** Asks Python to select a room object for this phone, or to deselect with null. */
  sendSelection(roomVersion: number, id: string | null): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'select', room_version: roomVersion, id }));
  }

  /** The commander's verdict on the fire offered (#348). */
  sendSafetyVerdict(roomVersion: number, hazard: string, choice: 'put_out' | 'too_big'): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'safety_verdict', room_version: roomVersion, hazard, choice }));
  }

  /** Place a catalogue piece (#181) at a room-frame position, turned `yaw` radians to the left. */
  sendAddFurniture(roomVersion: number, item: string, position: Position, yaw: number): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'add_furniture', room_version: roomVersion, item, position, yaw }));
  }

  /** Take a placed piece away (#183), unless the other person is holding it. */
  /** Resizes a placed piece to `scale` times its catalogue size (#202); `final` ends the resize. */
  sendResizeFurniture(roomVersion: number, id: string, scale: number, final: boolean): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'resize_furniture', room_version: roomVersion, id, scale, final }));
  }

  /**
   * Prepares a drill (#234): headset only. On a room object, by its id; or on a new object (#233),
   * by a short description, standing by a room object if one is named.
   */
  sendPrepareDrill(
    roomVersion: number,
    target: { entity: string } | { description: string; near?: string | null },
    hazard = 'catches fire',
  ): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'prepare_drill', room_version: roomVersion, ...target, hazard }));
  }

  /** Calls the drill off (#234). */
  sendCancelDrill(roomVersion: number): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'cancel_drill', room_version: roomVersion }));
  }

  /** Starts, stops or takes away a hazard in the room (#229): headset only. */
  sendHazardControl(action: 'start_hazard' | 'stop_hazard' | 'remove_hazard', roomVersion: number, id: string): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: action, room_version: roomVersion, id }));
  }

  sendRemoveFurniture(roomVersion: number, id: string): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'remove_furniture', room_version: roomVersion, id }));
  }

  /**
   * Asks Python to start a hold. The phone names its selection. The headset also sends the grip
   * pose in room meters, and Python keeps the object where it already is relative to that grip.
   */
  sendAcquire(roomVersion: number, id: string, grip?: { position: Position; orientation: Rotation }): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({
      type: 'acquire', room_version: roomVersion, id, ...(grip ?? {}),
    }));
  }

  /** The headset's grip while it holds an object. Dropped when the socket is backed up. */
  sendGrip(manipulationId: number, grip: { position: Position; orientation: Rotation }): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > CONGESTED_BYTES) return false;
    this.socket.send(JSON.stringify({
      type: 'grip', manipulation_id: manipulationId, sequence: ++this.gripSequence, ...grip,
    }));
    return true;
  }

  /** Let go. The headset may say how fast the object was moving, which throws it (#162). */
  sendRelease(manipulationId: number, velocity?: Position): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    // The last aim goes first even on a congested connection, so the release commits it.
    this.flushPose(true);
    this.socket.send(JSON.stringify({
      type: 'release', manipulation_id: manipulationId, ...(velocity ? { velocity } : {}),
    }));
  }

  /** Says this device has its microphone open for the voice call, or has stopped (#13). */
  sendVoiceReady(ready: boolean): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'voice_ready', ready }));
  }

  /** Says this device's microphone is muted or not; the call stays up (#171). */
  sendVoiceMuted(muted: boolean): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'voice_mute', muted }));
  }

  /** One step of setting up the voice call, which Python passes to the other person. */
  sendVoiceSignal(signal: VoiceSignalInput): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    if (signal.kind !== 'candidate') {
      this.socket.send(JSON.stringify({ type: 'voice_signal', kind: signal.kind, sdp: signal.sdp }));
      return;
    }
    const from = signal.candidate;
    // Only the fields Python accepts; browsers add others.
    const candidate = from && from.candidate ? {
      candidate: from.candidate,
      sdpMid: from.sdpMid ?? null,
      sdpMLineIndex: from.sdpMLineIndex ?? null,
      usernameFragment: from.usernameFragment ?? null,
    } : null;
    this.socket.send(JSON.stringify({ type: 'voice_signal', kind: 'candidate', candidate }));
  }

  /**
   * The headset's hand inside the dollhouse in room metres, and how long it is drawn in the room,
   * or nulls as it leaves (#185).
   */
  sendDesignerHand(position: Position | null, length: number | null): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 16384) return false;
    const sequence = ++this.handSequence;
    this.socket.send(JSON.stringify({ type: 'designer_hand', sequence, position, length }));
    return true;
  }

  /** Guide the occupant to one of the room's exits, or stop guiding with null (#281): headset only. */
  sendGuideExit(roomVersion: number, exit: string | null): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ type: 'guide_exit', room_version: roomVersion, exit }));
    return true;
  }

  sendRoomLoaded(roomVersion: number): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'room_loaded', room_version: roomVersion }));
  }

  leave(): void {
    this.socket?.close();
    this.socket = null;
    this.stopWaitingPose();
    this.events.connection(false);
  }
}
