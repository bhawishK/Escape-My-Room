import type { SessionHazard } from './hazard-playback';
export type Role = 'mobile_master' | 'vr_solver';
export type TrackingStatus = 'inactive' | 'tracked' | 'lost';
/** Phone positions arrive in room coordinates. */
export type ReferenceSpace = 'room';
export interface Position { x: number; y: number; z: number }

/** An object the room knows the place of, on the floor, with the other names Qwen gave it (#120). */
export interface RoomLandmark {
  id: string;
  label: string;
  aliases: string[];
  x: number;
  z: number;
}
/** A unit quaternion in (x, y, z, w) order. */
export interface Rotation { x: number; y: number; z: number; w: number }

/** Room frame: meters, right-handed, +Y up; position and rotation place the bottom-face center. */
export interface RoomEntity {
  id: string;
  label: string;
  asset_url: string;
  node: string;
  kind: 'static' | 'movable';
  selectable: boolean;
  position: Position;
  rotation: Rotation;
  size: { width: number; height: number; depth: number };
  /** The catalogue piece it was placed from (#181); absent or null for the room's own objects. */
  furniture?: string | null;
  /** Safety equipment (#346) the occupant can carry (#347). */
  safety?: boolean;
  /** How many times its catalogue size a placed piece is drawn (#202); `size` is already scaled. */
  scale?: number;
}

/** A job making a piece of furniture from a description or a photo (#186, #187). */
export interface FurnitureJob {
  id: string;
  state: 'queued' | 'image_ready' | 'ready' | 'failed' | 'cancelled';
  error: string | null;
  image_url: string | null;
  item: CatalogueItem | null;
}

/** A piece the designer can place (#181), from GET /api/furniture. */
export interface CatalogueItem {
  id: string;
  name: string;
  node: string;
  size: { width: number; height: number; depth: number };
  model_url: string;
  /** Made from a description (#186), rather than built in. */
  generated?: boolean;
}

export interface RoomState {
  available: boolean;
  room_version: number | null;
  units: 'meters' | null;
  frame: 'y_up_right_handed' | null;
  quaternion_order: 'xyzw' | null;
  error: string | null;
  entities: RoomEntity[];
  /** A Gaussian splat drawn as the room's look; static entities are then not drawn. */
  splat_url: string | null;
  /** A lighter copy of the splat for phones, or null when they draw the full one (#109). */
  splat_phone_url: string | null;
  /** Objects the phone can calibrate by standing at two of them (#120); none without a map. */
  landmarks: RoomLandmark[];
  /** The room seen from above, and the floor area it shows; null without a map image (#124). */
  map: { url: string; min_x: number; max_x: number; min_z: number; max_z: number } | null;
  /** Where the splat sits: scaled, rotated, then moved; it levels a splat trained tilted. */
  splat_placement: { position: Position; rotation: Rotation; scale: number } | null;
  loaded_by: { mobile_master: number | null; vr_solver: number | null };
  /** Hazards in the room (#229): their frames, placement, the object hidden, and when they started. */
  hazards?: SessionHazard[];
  /** The walls from the room's layout, drawn in the dollhouse (#269); none without a layout. */
  walls?: { start: [number, number]; end: [number, number]; height: number; thickness: number }[];
  /** The room's doors and windows, to guide the occupant out (#280); none without a layout. */
  exits?: RoomExit[];
  /** The exit the commander chose and the occupant's route to it (#281); null until one is chosen. */
  guidance?: RoomGuidance | null;
  /** A fire offered for the commander's verdict, and the last verdict given (#348). */
  verdict_offer?: VerdictOffer | null;
  verdict?: SafetyVerdict | null;
}

/** The occupant's way out (#281), worked out by Python from where the phone is. */
export interface RoomGuidance {
  exit: string;
  /** waiting: the phone isn't seen yet; no_route: nothing walkable reaches the exit. */
  status: 'waiting' | 'routing' | 'no_route' | 'arrived';
  /** The points where the route turns, from the occupant to the exit's anchor (x, z). */
  route: [number, number][] | null;
  /** The route's length in metres. */
  length: number | null;
}

/** A door or window of the room (#280), in room metres. */
export interface RoomExit {
  id: string;
  kind: 'door' | 'window';
  /** The middle of the opening, on its wall: x, y (its middle's height), z. */
  centre: [number, number, number];
  width: number;
  height: number;
  /** Out of the room through the opening, a unit vector on the floor (x, z). */
  outward: [number, number];
  /** Where a person stands at this exit: on the floor, just inside the opening (x, z). */
  anchor: [number, number];
}

export interface AlignmentState {
  status: 'not_aligned' | 'aligned';
  yaw: number;
  origin: Position;
}

export type PresenceStatus = 'inactive' | 'tracked' | 'lost' | 'stale';

/** One person in the room. Heading 0 faces the desk; positive turns left. */
export interface PresenceState {
  tracking_status: PresenceStatus;
  position: Position | null;
  heading: number | null;
}

export const NO_PRESENCE: PresenceState = {
  tracking_status: 'inactive', position: null, heading: null,
};

export interface SessionState {
  revision: number;
  /** The server's clock when this state was made, for setting this device's against it (#229). */
  server_time_ms?: number;
  /**
   * The drill being prepared or ready (#234). The headset is told on which object and how far
   * along; the phone only that one is coming.
   */
  drill?: { state: 'preparing' | 'ready' | 'failed'; entity?: string | null; description?: string | null; hazard?: string; job?: string | null; hazard_id?: string | null; error?: string | null } | null;
  /** Counts pieces added to the catalogue, so pages reload it when one is made (#187). */
  catalogue_version: number;
  mobile_connected: boolean;
  vr_connected: boolean;
  marker: {
    tracking_status: TrackingStatus;
    reference_space: ReferenceSpace | null;
    position: Position | null;
    heading: number | null;
    pitch: number | null;
  };
  participants: { mobile_master: PresenceState; vr_solver: PresenceState };
  alignment: { mobile_master: AlignmentState; vr_solver: AlignmentState };
  /** How Python is delivering: an induced delay for testing slow networks, 0 normally. */
  delivery: { simulated_delay_ms: number };
  /** The hold in progress, if any: the held object follows its owner's phone. */
  manipulation: { id: number; entity: string; owner: Role; sequence: number | null } | null;
  /** Who has a microphone open for the voice call (#13); `session` counts each time they start. */
  voice: Record<Role, { ready: boolean; session: number; muted: boolean }>;
  room: RoomState;
}

/** One step of setting up the voice call, as this device sends it. */
export type VoiceSignalInput =
  | { kind: 'offer' | 'answer'; sdp: string }
  | { kind: 'candidate'; candidate: RTCIceCandidateInit | null };

/** A set-up message from the other person, with their voice session, as Python passes it on. */
export interface VoiceSignal {
  from: Role;
  session: number;
  kind: 'offer' | 'answer' | 'candidate';
  sdp: string | null;
  candidate: RTCIceCandidateInit | null;
}

export interface PoseInput {
  tracking_status: TrackingStatus;
  reference_space: ReferenceSpace | null;
  position: Position | null;
  /** Which way the phone faces in radians: 0 toward the desk (-Z), positive turning left. */
  heading: number | null;
  /** How far the screen centre looks above level in radians; negative looks down. */
  pitch: number | null;
}

/** Python's private answer to the phone's selection request: the selection now, and any refusal. */
export interface SelectionResult {
  id: string | null;
  rejected: { code: string; message: string } | null;
}

export interface PresenceInput {
  tracking_status: 'inactive' | 'tracked' | 'lost';
  position: Position | null;
  heading: number | null;
}

export type ServerEvent =
  | { type: 'welcome'; state: SessionState }
  | ({ type: 'selection' } & SelectionResult)
  | { type: 'state'; state: SessionState }
  | ({ type: 'voice_signal' } & VoiceSignal)
  /** The headset's hand inside the dollhouse, for the phone (#185); null when none is. */
  | { type: 'designer_hand'; position: Position | null; length: number | null }
  | { type: 'guide'; spot: Position | null }
  | { type: 'error'; code: string; message: string };

/** The commander's verdict on a fire the occupant reached with safety equipment (#348). */
export interface SafetyVerdict {
  /** The fire. */
  hazard: string;
  /** What the occupant brought: fire_extinguisher or fire_blanket. */
  item: string;
  choice: 'put_out' | 'too_big';
}

/** A fire the phone carries the extinguisher or blanket to, offered to the commander (#348). */
export interface VerdictOffer {
  hazard: string;
  /** The burning object, where the commander's buttons stand. */
  object: string;
  /** The carried entity and the item it is. */
  entity: string;
  item: string;
}
