/**
 * Measured phone tracking from the 8th Wall engine: its back camera and motion sensors together
 * give where the phone is in metres and which way it faces. The camera image is never drawn.
 */
import * as THREE from 'three';
import type { PhoneTracking } from './phone-tracking';
import { PhoneLook, START_EYE, START_VIEW, pitchOf, type RoomPose } from './phone-view';
import {
  FixFusion, FrameGrabber, yawOf, type CameraFrame, type EngineReality, type GpuFrameStart, type TextureRenderers,
} from './positioning';
import type { Position, RoomLandmark, Rotation, TrackingStatus } from './protocol';

/** One frame of the engine's world tracking. */
interface Reality extends EngineReality {
  /** `NORMAL` or `LIMITED`. */
  trackingStatus?: string;
  /** Why tracking is limited, such as `INITIALIZING`. */
  trackingReason?: string;
}

interface PipelineModule {
  name: string;
  onCameraStatusChange?: (args: { status: string }) => void;
  onException?: (error: unknown) => void;
  onStart?: (args: { canvas: HTMLCanvasElement }) => void;
  onProcessGpu?: (args: { frameStartResult: GpuFrameStart }) => void;
  onUpdate?: (args: { processCpuResult: { reality?: Reality } }) => void;
}

/** Where camera frames for visual positioning (#133) go, and when one is wanted. */
export interface FrameSink {
  due(now: number, tracked: boolean): boolean;
  take(frame: CameraFrame): void;
}

/** The parts of the engine's `XR8` global this page uses. */
export interface Engine {
  addCameraPipelineModules(modules: PipelineModule[]): void;
  clearCameraPipelineModules(): void;
  run(options: { canvas: HTMLCanvasElement }): void;
  stop(): void;
  XrController: {
    configure(options: { scale: 'absolute' | 'responsive' }): void;
    updateCameraProjectionMatrix(options: { origin: Position; facing: Rotation }): void;
    recenter(): void;
    pipelineModule(): PipelineModule;
  };
  XrDevice: {
    isDeviceBrowserCompatible(options: { allowedDevices: unknown }): boolean;
    incompatibleReasons(options: { allowedDevices: unknown }): unknown[];
  };
  XrConfig: { device(): { MOBILE: unknown } };
  /** Draws a camera texture into another; copying frames for positioning needs it. */
  GlTextureRenderer?: TextureRenderers;
}

/** The engine, when it has loaded and can track on this device and browser; otherwise null. */
export function trackingEngine(): Engine | null {
  return engineUnavailable() === null ? (window as unknown as { XR8: Engine }).XR8 : null;
}

/**
 * Why the engine cannot track here, or null when it can. `?tracking=steps` in the link turns it
 * off, to compare step counting with measured tracking on the same phone.
 */
export function engineUnavailable(): string | null {
  if (new URLSearchParams(location.search).get('tracking') === 'steps') return 'step counting chosen in the link';
  const engine = (window as unknown as { XR8?: Engine }).XR8;
  if (!engine) return 'engine not loaded';
  try {
    const allowedDevices = engine.XrConfig.device().MOBILE;
    if (engine.XrDevice.isDeviceBrowserCompatible({ allowedDevices })) return null;
    return `device or browser not supported (reasons ${engine.XrDevice.incompatibleReasons({ allowedDevices }).join(', ')})`;
  } catch (error) {
    // A partly loaded engine must not stop the phone from counting steps instead.
    return `engine check failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

// Its starting direction: level, toward the desk. The phone's real tilt comes from the engine.
const TOWARD_DESK = { w: 1, x: 0, y: 0, z: 0 };

interface EngineEvents {
  /** The engine has measured a new pose. */
  moved: (pose: RoomPose) => void;
  /** Opening the camera: `requesting`, `hasStream`, `hasVideo` or `failed`. */
  camera: (status: string) => void;
  /** The engine's own tracking status and reason changed. */
  tracking: (status: string, reason: string) => void;
  /** This source's status changed; `hint` says what to do about it, empty when tracked. */
  status: (status: TrackingStatus, hint: string) => void;
  /** After a loss, the room was lined up again with where the phone was; `detail` says by how much. */
  realigned: (detail: string) => void;
  /**
   * After a loss, 8th Wall started a new world: placing and calibrating on the map are void.
   * `placedByFix` when it was lined up with a positioning fix taken while lost, so the person need
   * not place themselves.
   */
  restarted: (placedByFix: boolean) => void;
  /** The person placed the phone on the room's map, at `spot`, facing `heading` (null: unchanged). */
  placed: (spot: { x: number; z: number }, heading: number | null) => void;
  /** Two taps on the map calibrated 8th Wall; null when a restart or recentring undid it. */
  calibrated: (calibration: Calibration | null) => void;
  /** The scale was measured: `factor` times 8th Wall's distances is the room's. */
  scaled: (scale: EngineScale) => void;
  /**
   * A positioning fix was used or not (#133); `placed` when it put the phone in the room after a
   * start, restart or loss.
   */
  positioned: (detail: string, placed: boolean) => void;
  error: (message: string) => void;
}

const STARTING_HINT = 'Starting tracking · move the phone gently';
const UP = new THREE.Vector3(0, 1, 0);
// How near the start, and how close to facing the desk, a recovery must be to count as a restart.
const RESTART_NEAR = 0.5;
const RESTART_FACING = 30 * Math.PI / 180;

// Every loss on the iPhone came with the phone pointing this far down or more, at the plain floor.
const STEEP_DOWN = -50 * Math.PI / 180;

/** How 8th Wall's distances were corrected: its height for the phone against the real one. */
export interface EngineScale {
  factor: number;
  engine_height_m: number;
  real_height_m: number;
  /** The measured factor was out of range, so the nearest believable one is used. */
  clamped: boolean;
}

/** Calibrating by standing at two objects: their distance by 8th Wall and in the room. */
export interface Calibration {
  from: string;
  to: string;
  engine_distance_m: number;
  room_distance_m: number;
  scale: number;
  turn_deg: number;
}

/** Why a tap while calibrating was not taken; its message says what to do. */
export class CalibrationRefused extends Error {}

// Two taps on the room's map closer than this give too short a line to measure a scale on.
const CALIBRATE_APART = 2;
// Less walked between the taps than this by 8th Wall is no walk at all.
const CALIBRATE_WALKED = 0.3;
// The first of two taps on the room's map (#124).
const MAP_SPOT = 'map';

/**
 * The phone's real height when the link gives none: the camera height splat rooms are scaled
 * for. On the iPhone 8th Wall put the phone 0.72 m and then 1.16 m up, against a real 1.3-1.4 m
 * (27 October 2026), so it walked the person 50-85% of the way.
 */
export const HELD_AT = 1.4;
// The height is the median over this much normal tracking, after each start and restart.
const SCALE_SAMPLE_MS = 1500;
const SCALE_SAMPLES = 5;
// A factor beyond these is a wrong height, not a scale error.
const MIN_FACTOR = 0.5;
const MAX_FACTOR = 2;

/**
 * 8th Wall's scale error, from the height it reports against the phone's real height, and its
 * positions corrected by it (#112). Positions are scaled about an anchor: the engine's start, and
 * then wherever the phone was when the scale was measured, so a new factor never moves the view.
 */
class ScaleMeter {
  /** 8th Wall's distances times this are the room's; 1 until the first measurement. */
  private factor = 1;

  /** The factor in force now. */
  get current(): number { return this.factor; }
  private known = false;
  /** Heights 8th Wall reported in unbroken tracking, while the scale is being measured. */
  private heights: number[] = [];
  private since: number | null = null;
  /** The first measurement after a start also sets the phone to its real height. */
  private setsHeight = true;
  private anchorEngine: Position = { x: START_EYE.x, y: 0, z: START_EYE.z };
  private anchorRoom: Position = { x: START_EYE.x, y: 0, z: START_EYE.z };

  constructor(private readonly heldAt: number) {}

  /**
   * The engine starts a new world: positions are scaled from its start, and its scale measured
   * again. After a start (`fresh`) the factor is unknown; after a restart the last one stands
   * until it is measured, and the line-up keeps the height.
   */
  restart(fresh: boolean): void {
    if (fresh) this.factor = 1;
    this.setsHeight = fresh;
    this.known = false;
    this.interrupted();
    this.anchorEngine = { x: START_EYE.x, y: 0, z: START_EYE.z };
    this.anchorRoom = { x: START_EYE.x, y: 0, z: START_EYE.z };
  }

  /** Tracking was lost: heights from before it no longer count, if the scale is still unknown. */
  interrupted(): void {
    if (this.known) return;
    this.heights = [];
    this.since = null;
  }

  /** An 8th Wall position in the room's metres. */
  toRoom(p: Position): Position {
    const { anchorEngine: e, anchorRoom: r, factor: f } = this;
    return { x: r.x + f * (p.x - e.x), y: r.y + f * (p.y - e.y), z: r.z + f * (p.z - e.z) };
  }

  /**
   * A scale found by calibrating: it stands until the engine starts a new world. Positions are
   * scaled about `at`, 8th Wall's position now, so the view does not move.
   */
  calibrate(factor: number, at: Position): void {
    this.factor = factor;
    this.known = true;
    this.anchorEngine = { ...at };
    this.anchorRoom = { ...at };
  }

  /** Takes 8th Wall's height at `p`; returns the scale once there is enough to measure it. */
  sample(p: Position, now: number): EngineScale | null {
    if (this.known) return null;
    this.since ??= now;
    this.heights.push(p.y);
    if (now - this.since < SCALE_SAMPLE_MS || this.heights.length < SCALE_SAMPLES) return null;
    const sorted = [...this.heights].sort((a, b) => a - b);
    const reported = sorted[Math.floor(sorted.length / 2)];
    const measured = reported > 0 ? this.heldAt / reported : MAX_FACTOR;
    // Anchored where the phone is now, so the view does not move; only the height may rise.
    const here = this.toRoom(p);
    this.anchorEngine = { ...p };
    this.anchorRoom = { x: here.x, y: this.setsHeight ? this.heldAt : here.y, z: here.z };
    this.factor = Math.min(MAX_FACTOR, Math.max(MIN_FACTOR, measured));
    this.known = true;
    return {
      factor: Number(this.factor.toFixed(3)), engine_height_m: Number(reported.toFixed(3)),
      real_height_m: this.heldAt, clamped: this.factor !== measured,
    };
  }
}

export class EngineTracking implements PhoneTracking {
  private running = false;
  /** Counts starts and stops, so a start that finishes after a stop does not run the engine. */
  private attempts = 0;
  private latest: RoomPose | null = null;
  /** The engine's last status and reason, to report each change once. */
  private engineStatus = '';
  /** Whether the engine is tracking normally now, and whether it has since it started. */
  private normal = false;
  private everNormal = false;
  private reported: TrackingStatus = 'inactive';
  /** Stopped so another feature can use a camera, until `resume`. */
  private pausedForCamera = false;
  /** A start is waiting on its permission prompt. */
  private starting = false;
  /**
   * Turns (about the vertical) and then shifts the engine's poses into the room. After a loss the
   * engine restarts at the starting viewpoint, wherever the phone really is, so this lines it up
   * again with the last good pose.
   */
  private yaw = 0;
  private readonly turn = new THREE.Quaternion();
  private readonly shift = new THREE.Vector3();
  private readonly scratch = new THREE.Vector3();
  private readonly scratchTurn = new THREE.Quaternion();
  private readonly scratchRaw = new THREE.Quaternion();
  /** The last good pose when tracking was lost, and the turn sensor's heading then. */
  private lostFrom: RoomPose | null = null;
  private turnAtLoss: number | null = null;
  /** The last good pose came from a positioning fix taken while lost (#133). */
  private lostAtFix = false;
  /** The orientation sensor, which keeps measuring turns while the engine is lost. */
  private readonly look = new PhoneLook();

  /** Corrects 8th Wall's distances by its scale error (#112). */
  private readonly scale: ScaleMeter;
  /** 8th Wall's own pose at the last normal frame, before scaling. */
  private engineAt: RoomPose | null = null;
  /** The first tap on the map while calibrating, and where 8th Wall had the phone then. */
  private standingAt: { mark: RoomLandmark; at: Position } | null = null;
  private calibration: Calibration | null = null;
  /** Lines 8th Wall's world up with the room from positioning fixes (#133), once there are some. */
  private readonly fusion = new FixFusion();
  /** Copies camera frames for positioning, when the engine can and a sink takes them. */
  private grabber: FrameGrabber | null = null;
  /** Counts 8th Wall's worlds, so a fix for a frame from an earlier one is not used. */
  private world = 0;
  /** The world each grabbed frame came from. */
  private readonly frameWorlds = new WeakMap<CameraFrame, number>();

  constructor(
    private readonly engine: Engine,
    private readonly canvas: HTMLCanvasElement,
    private readonly events: EngineEvents,
    /** How high the phone is really held, in metres. */
    private readonly heldAt = HELD_AT,
    /** Where camera frames go to be located (#133); none sends no frames. */
    private readonly frames: FrameSink | null = null,
  ) {
    this.scale = new ScaleMeter(heldAt);
  }

  /**
   * Shows the phone at `pose`, always at the held height above the room's floor (y = 0): the
   * height the room was scaled for, so the floor in the view meets the real floor. 8th Wall's
   * height and the positioning fixes drift; only x, z and the orientation are theirs.
   */
  private report(pose: RoomPose): void {
    this.latest = this.atHeld(pose);
    this.events.moved(this.latest);
  }

  /** `pose` at the held height above the room's floor. */
  private atHeld(pose: RoomPose): RoomPose {
    return { position: { ...pose.position, y: this.heldAt }, orientation: pose.orientation };
  }

  get active(): boolean { return this.running; }

  /** Stopped for another camera, until `resume`; the phone runs one camera at a time. */
  get paused(): boolean { return this.pausedForCamera; }

  /**
   * `inactive` until the engine first tracks normally, since its poses mean nothing while it works
   * out scale; then `tracked`, or `lost` while it is limited or paused, with the view held.
   */
  get status(): TrackingStatus {
    if (this.pausedForCamera) return 'lost';
    if (!this.running || !this.everNormal) return 'inactive';
    return this.normal ? 'tracked' : 'lost';
  }

  /**
   * Stops the engine so another feature can use a camera, including a start still waiting on its
   * permission prompt. The phone counts as lost, holding the view where it was, until `resume`;
   * `hint` says why.
   */
  pause(hint: string): void {
    if (this.pausedForCamera || (!this.running && !this.starting)) return;
    // A start still waiting on its prompt sees this and does not run the engine.
    this.attempts++;
    if (this.running) this.engine.stop();
    this.starting = false;
    // Still this phone's tracking, only stopped for now, so `stop` ends it.
    this.running = true;
    this.pausedForCamera = true;
    this.reported = 'lost';
    this.events.status('lost', hint);
  }

  /**
   * Starts the engine again after a pause. It restarts at the starting viewpoint, so the room is
   * recentred there.
   */
  async resume(): Promise<void> {
    if (!this.pausedForCamera) return;
    this.pausedForCamera = false;
    this.running = false;
    await this.start();
  }

  /**
   * Starts the engine. Call from a tap: iPhone grants motion permission only during the tap that
   * asks, so it is asked here before the engine starts.
   */
  async start(): Promise<void> {
    if (this.running) return;
    const attempt = ++this.attempts;
    this.starting = true;
    const motion = (DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> }).requestPermission;
    await Promise.all([
      // Without turn readings, a loss is lined up again as if the phone had not turned.
      this.look.active ? undefined : this.look.start().catch(error => {
        this.events.error(`orientation sensor unavailable, so turns while lost are not measured: ${error instanceof Error ? error.message : String(error)}`);
      }),
      typeof motion === 'function' ? motion.call(DeviceMotionEvent).catch(() => 'denied') : 'granted',
    ]);
    // Stopped, or started again, while the person answered the permission prompt.
    if (attempt !== this.attempts) {
      // The turn sensor may have started after the stop; a later start starts it again.
      if (!this.running) this.look.stop();
      return;
    }
    this.starting = false;
    this.latest = null;
    this.scale.restart(true);
    this.uncalibrate();
    this.newWorld();
    this.engineStatus = '';
    this.normal = false;
    this.everNormal = false;
    this.straighten();
    const { engine } = this;
    engine.XrController.configure({ scale: 'absolute' });
    this.grabber?.stop();
    const sink = this.frames;
    this.grabber = sink && engine.GlTextureRenderer ? new FrameGrabber(engine.GlTextureRenderer, frame => {
      this.frameWorlds.set(frame, this.world);
      sink.take(frame);
    }) : null;
    engine.clearCameraPipelineModules();
    engine.addCameraPipelineModules([
      engine.XrController.pipelineModule(),
      {
        name: 'escape-room-tracking',
        onCameraStatusChange: ({ status }) => this.events.camera(status),
        onException: error => this.events.error(error instanceof Error ? error.message : String(error)),
        // In metres, x, z and facing start here once scale is known; the engine replaces this y
        // with the phone's measured height above the floor.
        onStart: () => engine.XrController.updateCameraProjectionMatrix({ origin: START_EYE, facing: TOWARD_DESK }),
        onProcessGpu: ({ frameStartResult }) => this.grabber?.gpu(frameStartResult),
        onUpdate: ({ processCpuResult }) => {
          const reality = processCpuResult.reality;
          if (!reality) return;
          this.grabFrames(reality);
          const { position: p, rotation: r } = reality;
          const engineStatus = `${reality.trackingStatus ?? 'unknown'} ${reality.trackingReason ?? 'unknown'}`;
          if (engineStatus !== this.engineStatus) {
            this.engineStatus = engineStatus;
            this.events.tracking(reality.trackingStatus ?? 'unknown', reality.trackingReason ?? 'unknown');
          }
          // Limited poses are guesses, metres or tens of metres off on the iPhone; hold the last good one.
          const wasNormal = this.normal;
          this.normal = reality.trackingStatus !== 'LIMITED';
          if (wasNormal && !this.normal) this.scale.interrupted();
          if (wasNormal && !this.normal && this.latest) {
            this.lostFrom = this.latest;
            this.lostAtFix = false;
            this.turnAtLoss = this.turnYaw();
          }
          if (this.normal) {
            this.everNormal = true;
            const engine = { position: { x: p.x, y: p.y, z: p.z }, orientation: { x: r.x, y: r.y, z: r.z, w: r.w } };
            this.engineAt = engine;
            if (this.lostFrom) this.recover(engine, this.lostFrom);
            const measured = this.scale.sample(engine.position, performance.now());
            if (measured) this.events.scaled(measured);
            // Pinned now, not only when reported: the status below may send it to Python first.
            this.latest = this.atHeld(this.fusion.toRoom(engine) ??
              this.intoRoom({ position: this.scale.toRoom(engine.position), orientation: engine.orientation }));
          }
          this.reportStatus();
          if (this.normal) this.report(this.latest!);
        },
      },
    ]);
    // Running and starting before the engine runs, so a frame it delivers at once finds them set.
    this.running = true;
    this.reported = 'inactive';
    this.events.status('inactive', STARTING_HINT);
    engine.run({ canvas: this.canvas });
  }

  /** Hands 8th Wall's result to the frame grabber, and asks it for a frame when one is due. */
  private grabFrames(reality: Reality): void {
    const { grabber, frames } = this;
    if (!grabber || !frames) return;
    grabber.cpu(reality);
    if (!grabber.busy && frames.due(performance.now(), reality.trackingStatus !== 'LIMITED')) grabber.request();
  }

  /**
   * A positioning fix for `frame`: where Python put its camera in the room (#133). While 8th
   * Wall tracks, it lines 8th Wall's world up with the room; while it is lost, the phone is placed
   * there, and a restart is lined up with it. Returns what was done, for the log.
   */
  fix(frame: CameraFrame, room: RoomPose): string {
    if (!this.running || this.pausedForCamera) return 'not used: tracking is stopped';
    if (this.frameWorlds.get(frame) !== this.world) return 'not used: 8th Wall started a new world since the frame';
    if (!frame.tracked || !this.normal) {
      if (this.normal || !this.everNormal) return 'not used: 8th Wall was still starting when the frame was taken';
      // Lost: a restart is lined up with this place, turned as far as the phone turns from now.
      this.lostFrom = room;
      this.lostAtFix = true;
      this.turnAtLoss = this.turnYaw();
      this.latest = room;
      this.report(room);
      const detail = `placed while lost at ${describe(room.position)}`;
      this.events.positioned(detail, true);
      return detail;
    }
    const first = this.fusion.lineUp === null;
    const verdict = this.fusion.add(frame.engine, room, this.scale.current);
    if (!verdict.accepted) {
      this.events.positioned(`rejected: ${verdict.reason}`, false);
      return `rejected: ${verdict.reason}`;
    }
    this.lostFrom = null;
    this.turnAtLoss = null;
    // The view moves now, not at 8th Wall's next frame.
    const here = this.engineAt ? this.fusion.toRoom(this.engineAt) : null;
    if (here) {
      this.latest = here;
      this.report(here);
    }
    const lineUp = this.fusion.lineUp!;
    const how = verdict.replaced ? 'replaced the line-up' : first ? 'lined up' : 'accepted';
    const detail = `${how}: turned ${(lineUp.yaw * 180 / Math.PI).toFixed(0)}°, x${lineUp.scale.toFixed(2)}, at ${describe(room.position)}`;
    this.events.positioned(detail, first || verdict.replaced);
    return detail;
  }

  /** 8th Wall starts a new world: fixes from before it no longer line it up. */
  private newWorld(): void {
    this.world++;
    this.fusion.reset();
  }

  private reportStatus(): void {
    const status = this.status;
    if (status === this.reported) return;
    this.reported = status;
    this.events.status(status, status === 'tracked' ? '' : status === 'inactive' ? STARTING_HINT : this.lostHint());
  }

  private lostHint(): string {
    const steep = this.latest !== null && pitchOf(this.latest.orientation) < STEEP_DOWN;
    return steep ? 'Tracking lost · raise the phone from the plain floor toward something with detail' :
      'Tracking lost · point at something with detail and move slower';
  }

  stop(): void {
    this.attempts++;
    this.starting = false;
    this.look.stop();
    this.grabber?.stop();
    if (!this.running) return;
    // A paused engine is stopped already.
    if (!this.pausedForCamera) this.engine.stop();
    this.pausedForCamera = false;
    this.running = false;
  }

  /**
   * The person taps where they stand on the room's map (#124), and drags the way they face. The
   * first tap places the phone there (keeping its heading for a tap without a drag). A second, at least CALIBRATE_APART away after a walk, also sets 8th Wall's scale and
   * heading: the room distance between the taps over 8th Wall's gives its scale, the turn between
   * the two directions its heading. Returns the calibration after a second tap, null otherwise;
   * throws `CalibrationRefused` before 8th Wall tracks.
   */
  placeAt(spot: { x: number; z: number }, heading: number | null): Calibration | null {
    const engine = this.tracked();
    const first = this.standingAt;
    if (first) {
      const apart = Math.hypot(spot.x - first.mark.x, spot.z - first.mark.z);
      const walked = Math.hypot(engine.position.x - first.at.x, engine.position.z - first.at.z);
      if (apart >= CALIBRATE_APART && walked >= CALIBRATE_WALKED) return this.calibrateBetween(first, spot, engine);
    }
    this.place(engine, spot, heading);
    this.events.placed(spot, heading);
    return null;
  }

  /** 8th Wall's pose now, or `CalibrationRefused` while it does not track. */
  private tracked(): RoomPose {
    const engine = this.engineAt;
    if (this.status !== 'tracked' || !engine) {
      throw new CalibrationRefused('Wait until 8th Wall is tracking, then tap again');
    }
    return engine;
  }

  /** Places the phone at `spot`, facing `heading`, or as it faces for null. */
  private place(engine: RoomPose, spot: { x: number; z: number }, heading: number | null): void {
    // 8th Wall's heading now is that heading in the room.
    if (heading !== null) {
      this.yaw = heading - yawOf(engine.orientation);
      this.turn.setFromAxisAngle(UP, this.yaw);
    }
    const scaled = this.scale.toRoom(engine.position);
    const turned = this.scratch.set(scaled.x, scaled.y, scaled.z).applyQuaternion(this.turn);
    this.shift.set(spot.x - turned.x, (this.latest?.position.y ?? scaled.y) - turned.y, spot.z - turned.z);
    this.lostFrom = null;
    this.turnAtLoss = null;
    // The person says where they are: fixes line the world up again from here.
    this.fusion.reset();
    this.standingAt = { mark: { id: MAP_SPOT, label: 'spot on the map', aliases: [], ...spot }, at: { ...engine.position } };
    this.latest = this.intoRoom({ position: scaled, orientation: engine.orientation });
    this.report(this.latest);
  }

  /**
   * Calibrates from the first tap on the map and the phone at `spot` now: the room distance over
   * 8th Wall's gives its scale, the turn between the two directions its heading, and `spot` the
   * place.
   */
  private calibrateBetween(
    first: { mark: RoomLandmark; at: Position }, spot: { x: number; z: number }, engine: RoomPose,
  ): Calibration {
    const apart = Math.hypot(spot.x - first.mark.x, spot.z - first.mark.z);
    const from = first.at;
    const to = { ...engine.position };
    const walked = Math.hypot(to.x - from.x, to.z - from.z);
    const ux = (spot.x - first.mark.x) / apart;
    const uz = (spot.z - first.mark.z) / apart;
    const factor = apart / walked;
    // The turn about the vertical that takes 8th Wall's direction of the walk to the room's.
    const vx = to.x - from.x;
    const vz = to.z - from.z;
    const turn = Math.atan2(vz * ux - vx * uz, vx * ux + vz * uz);
    this.scale.calibrate(factor, to);
    this.yaw = turn;
    this.turn.setFromAxisAngle(UP, turn);
    const turned = this.scratch.set(to.x, to.y, to.z).applyQuaternion(this.turn);
    this.shift.set(spot.x - turned.x, (this.latest?.position.y ?? to.y) - to.y, spot.z - turned.z);
    this.lostFrom = null;
    this.turnAtLoss = null;
    this.standingAt = null;
    // The phone is where the second tap puts it now, not at its next frame.
    this.latest = this.intoRoom({ position: this.scale.toRoom(to), orientation: engine.orientation });
    this.report(this.latest);
    this.calibration = {
      from: first.mark.id, to: MAP_SPOT, engine_distance_m: Number(walked.toFixed(3)),
      room_distance_m: Number(apart.toFixed(3)), scale: Number(factor.toFixed(3)),
      turn_deg: Math.round(turn * 180 / Math.PI),
    };
    this.events.calibrated(this.calibration);
    return this.calibration;
  }

  /** Whether the phone was placed on the map, and a second tap after a walk would set the scale. */
  get placedOnMap(): boolean { return this.standingAt !== null; }

  private uncalibrate(): void {
    this.standingAt = null;
    if (!this.calibration) return;
    this.calibration = null;
    this.events.calibrated(null);
  }

  /** Makes where the phone is now the starting viewpoint facing the desk. */
  recenter(): void {
    if (!this.running) return;
    this.straighten();
    // The engine starts its world again here: scaled from that start, and measured again.
    this.scale.restart(false);
    this.uncalibrate();
    this.newWorld();
    this.engine.XrController.recenter();
  }

  /** Back to the engine's own world, as at the start. */
  private straighten(): void {
    this.yaw = 0;
    this.turn.identity();
    this.shift.set(0, 0, 0);
    this.lostFrom = null;
    this.turnAtLoss = null;
  }

  /**
   * After a loss, the engine either finds its place again or restarts at the starting viewpoint
   * facing the desk, wherever the phone really is. On the iPhone every restart came back within
   * 0.1 m of the start and 15° of the desk. Only a restart is lined up again with the last good pose;
   * a found place is kept, so movement during the loss is not thrown away.
   */
  private recover(engine: RoomPose, from: RoomPose): void {
    this.lostFrom = null;
    // Judged in 8th Wall's own metres: that is where it restarts.
    const away = Math.hypot(engine.position.x - START_EYE.x, engine.position.z - START_EYE.z);
    if (away > RESTART_NEAR || Math.abs(yawOf(engine.orientation)) > RESTART_FACING) {
      // The same world, so its scale stands.
      this.events.realigned(`kept: the engine found its place again, ${away.toFixed(2)} m from the start`);
      return;
    }
    // A new world, scaled from its own start, and its scale measured again: a calibration of the
    // old world no longer holds.
    this.scale.restart(false);
    this.uncalibrate();
    this.newWorld();
    this.lineUp({ position: this.scale.toRoom(engine.position), orientation: engine.orientation }, from);
    this.events.restarted(this.lostAtFix);
    this.lostAtFix = false;
  }

  /**
   * Lines the engine's restarted world up with the last good pose: the phone is taken to be where it
   * was, facing as far round from then as the turn sensor says it turned. Height is kept too, since
   * the restarted engine's height was 0.9-2.8 m off on the iPhone.
   */
  private lineUp(raw: RoomPose, from: RoomPose): void {
    const now = this.turnYaw();
    const turned = now !== null && this.turnAtLoss !== null ? now - this.turnAtLoss : 0;
    this.yaw = yawOf(from.orientation) + turned - yawOf(raw.orientation);
    this.turn.setFromAxisAngle(UP, this.yaw);
    const turnedRaw = this.scratch.set(raw.position.x, raw.position.y, raw.position.z).applyQuaternion(this.turn);
    this.shift.set(from.position.x, from.position.y, from.position.z).sub(turnedRaw);
    this.turnAtLoss = null;
    const p = from.position;
    this.events.realigned(`lined up: engine restarted at (${raw.position.x.toFixed(2)}, ${raw.position.y.toFixed(2)}, ${raw.position.z.toFixed(2)}); ` +
      `kept the last good place (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}), turned ${(turned * 180 / Math.PI).toFixed(0)}° while lost`);
  }

  private intoRoom(raw: RoomPose): RoomPose {
    const p = this.scratch.set(raw.position.x, raw.position.y, raw.position.z).applyQuaternion(this.turn).add(this.shift);
    const o = this.scratchTurn.copy(this.turn).multiply(this.scratchRaw.set(raw.orientation.x, raw.orientation.y, raw.orientation.z, raw.orientation.w));
    return { position: { x: p.x, y: p.y, z: p.z }, orientation: { x: o.x, y: o.y, z: o.z, w: o.w } };
  }

  private turnYaw(): number | null {
    const turned = this.look.orientation();
    return turned ? yawOf(turned) : null;
  }

  pose(): RoomPose { return this.latest ?? START_VIEW; }

  /** Whether positioning fixes line 8th Wall's world up with the room now (#133). */
  get positioned(): boolean { return this.fusion.lineUp !== null; }

  reportedPose(): RoomPose { return this.pose(); }

  orientation(): Rotation | null { return this.latest?.orientation ?? null; }
}

function describe(p: Position): string {
  return `(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})`;
}
