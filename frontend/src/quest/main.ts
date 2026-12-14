/**
 * The headset's page (#156): the room in Immersive Web SDK, with hands as well as controllers.
 * It joins the same session as the phone's page, as the headset, and leaves the phone's page and
 * its build alone.
 */
import '../style.css';
import './quest.css';
import { ReferenceSpaceType, VERSION, World } from '@iwsdk/core';
import type * as THREE from 'three';
import { alignmentFromPose, roomDirection, roomOrientation, roomPoint, type CalibrationInput } from '../alignment';
import { errorMessage } from '../api';
import { element } from '../dom';
import { RAY_REACH_METERS, grabbedPosition, offsetOf, rayForward, targetAlongRay } from '../grab';
import type {
  AlignmentState, CatalogueItem, FurnitureJob, Position, PresenceInput, RoomEntity, Rotation, SessionState,
} from '../protocol';
import { RoomMap, type Spot } from '../room-map';
import { SessionClient } from '../session';
import { VoiceCall, voiceLine, voiceNote } from '../voice';
import {
  DollhouseCarry, DollhouseScaling, GripSmoother, dollhousePlacement, fromDollhouse,
  throwInRoom, yawOf, orientationFromDollhouse, scaleLabel, velocityFromDollhouse,
} from './dollhouse';
import { FloorTouch, refloored, saveFloor, savedFloor, withFloor } from './floor-touch';
import { Dictation } from './dictation';
import { roomMarks, understoodLine, voiceLines, type DrillPlanReply, type RoomMark, type VoiceStatus } from './voice-status';
import { askLine, drillLine, drillObjects, drillPlaying, fireMarks, fireStep, objectStatus, startDrillOn, type DrillState } from './drill';
import { pieceLine, progressFraction, ticked, type JobProgress } from './progress';
import { OFFER_GRACE_MS, exitAlongRay, exitName, guidingLine } from './exits';
import { Dwell, unmuteHint, watchFacing } from './gestures';
import { readFrame, type FrameSample, type InputSample, type Pose, type Ray } from './hands';
import { Hud } from './hud';
import { PieceResize, TAP_MS, isTap, sizeLabel } from './piece-resize';
import { CUE_TEXT, modeBanner, pinchCue } from './pinch-cue';
import { pointChoice, pointMenu, type PointAction, type PointMenu } from './point-menu';
import { updateJointPinches } from './joint-pinch';
import { QuestRoom, type DrawnRay } from './room-view';
import { ThrowVelocity } from './throw';
import { WatchToggle, wristChoice, wristMenu, type WristMenu, type WristTab } from './wrist-menu';

/** How often presence, a held object's grip and the report are sent or shown, in milliseconds. */
const PRESENCE_MS = 50;
const GRIP_MS = 100;
const REPORT_MS = 500;
/** A press waits this long for a second one, which together scale the room instead (#180). */
const PAIR_MS = 150;
/**
 * A tapped piece stays chosen for Move and Resize on the wrist menu this long (#204); resize mode
 * waits this long for two pinches (#202); a resize is sent this often.
 */
const CHOSEN_MS = 20000;
const RESIZE_WAIT_MS = 6000;
const RESIZE_MS = 100;
/** Resting the gaze this long on an object starts a topic about it. */
const DWELL_MS = 1500;
/** A pointing finger draws its ray once it has pointed this long, so a hand passing through does not. */
const POINT_MS = 200;
/** A gesture line in the headset stays this long. */
const SAID_MS = 2000;
/** How far the gaze reaches for an object at life size, in room metres. */
const GAZE_METRES = 6;
/** Static objects this thin are the floor, which the gaze is not starting a topic about. */
const FLOOR_METRES = 0.05;
/** Before a tracked head pose, lining up takes the `local` origin as the floor centre. */
const NO_CALIBRATION: CalibrationInput = { yaw: 0, origin: { x: 0, y: 0, z: 0 } };
const BLOCKED = 'The other person is holding that object.';

const connectButton = element<HTMLButtonElement>('connect');
const enterButton = element<HTMLButtonElement>('enter-vr');
const disconnectButton = element<HTMLButtonElement>('disconnect');
const voiceButton = element<HTMLButtonElement>('voice-toggle');
const muteButton = element<HTMLButtonElement>('voice-mute');
const sceneElement = element('scene');

let connected = false;
let busy = false;
let xrSupported = false;
let xrActive = false;
let state: SessionState | null = null;
/** Where the head is now, as the alignment lining up here would save; null before a tracked frame. */
let calibrationNow: CalibrationInput | null = null;
/**
 * Whether the session's reference space is `local-floor`, whose y = 0 is the real floor (#207):
 * the room's floor is then put on it. Else `local`, and the eyes are taken as 1.5 m up.
 */
let onFloor = false;
/**
 * The real floor's height in the `local-floor` space, as touched with a palm (#218), kept from
 * session to session; used only when the headset has a floor space. And whether a touch is awaited.
 */
let touchedFloor: number | null = savedFloor();
let touchingFloor = false;
const floorTouch = new FloorTouch();
/** The floor this session's alignments use: the touched one, when the headset has a floor space. */
const floorNow = () => (onFloor ? touchedFloor : null);
let head: Pose | null = null;
let tracking: FrameSample['tracking'] = 'lost';
/** The hands whose pinch the session has selected. */
const pinching = new Set<XRInputSource>();
/** The Vision Pro page (/vision/) reads pinches from the hands' joints instead (`joint-pinch.ts`). */
const PINCH_FROM_JOINTS = document.body.dataset.pinch === 'joints';
/** The input holding an object, and the offset that keeps the object from jumping to it. */
let holder: XRInputSource | null = null;
let grabOffset: { x: number; y: number; z: number } | null = null;
let releasing: number | null = null;
/** The held object's recent places, for the speed it is thrown at, and the latest grip. */
const swing = new ThrowVelocity();
/** Steadies the holding hand in a small room, where its tremble is many times larger (#184). */
const smoother = new GripSmoother();
/** The catalogue, for the palette above the hand while the room is small (#184). */
let catalogueItems: CatalogueItem[] = [];
/** The safety equipment the commander places from the Drill tab (#346). */
let safetyItems: CatalogueItem[] = [];
/** A piece taken from the palette, the input holding it, and where it was last held. */
let taking: { item: CatalogueItem; source: XRInputSource; last: Pose | null } | null = null;
let lastGripPose: { position: Position; orientation: Rotation } | null = null;
/** Each input's holding and confirm last frame, to tell a press from a hold. */
const wasHolding = new WeakMap<XRInputSource, boolean>();
const wasConfirming = new WeakMap<XRInputSource, boolean>();
const wasMuting = new WeakMap<XRInputSource, boolean>();
/** When each input's press began, while it waits to see whether a second pinch scales the room. */
const pressedAt = new WeakMap<XRInputSource, number>();
/** What the voice call last said in the headset, and until when (#173). */
let voiceSaid: { text: string; until: number } | null = null;
/** Since when each hand has pointed. */
const pointingSince = new WeakMap<XRInputSource, number>();
/** Shown in the headset after a loss, a reset or the phone leaving, until the person acts. */
let pauseNotice: string | null = null;
/** What a gesture last said in the headset, and until when. */
let gestureLine: { text: string; until: number } | null = null;
/** A fist held up mutes and unmutes the voice call (#175). */
/** Two pinches shrink the room into a dollhouse and grow it back (#180). Only this headset's view. */
const scaling = new DollhouseScaling();
/** One hand holding nothing carries a small room, to move and turn it (#182). */
const carry = new DollhouseCarry();
let carrier: XRInputSource | null = null;
/** The menu a tap opened at an object (#297), until when; it stays where it opened. */
let pointed: { menu: PointMenu; until: number } | null = null;
/** When each input's press began, to tell a tap however the press went on (#297). */
const pressBegan = new WeakMap<XRInputSource, number>();
/**
 * What each hand's pointing finger was last on, and when; and what it was on as a press began
 * (#277). Pinching ends pointing, and the system's own hand ray, from near the shoulder, misses a
 * small piece in the dollhouse: so a pinch just after pointing takes, or taps, what was pointed at.
 */
interface Aim { movable: string | null; object: string | null }
const fingerAim = new WeakMap<XRInputSource, Aim & { seen: number }>();
const pressAim = new WeakMap<XRInputSource, Aim>();
/**
 * The wrist menu above the left hand (#204): open on checking the left wrist like a watch (#337),
 * its tab (Drill first, #277), and the input holding Hold to speak.
 */
const watch = new WatchToggle();
let wristTab: WristTab = 'drill';
let speaking: XRInputSource | null = null;
/** A piece in resize mode (#202), and when its scale was last sent. */
const resize = new PieceResize();
let lastResize = -Infinity;
/** Resize mode ends by itself if both hands haven't pinched by then. */
let resizeUntil = -Infinity;
/** The current hold, from when its press began and where the hand was, to tell a tap (#202). */
let holdStart: { since: number; at: Position; id: string } | null = null;
/** The object the last hold took, known before Python confirms the hold. */
let heldId: string | null = null;
const dwell = new Dwell(DWELL_MS);
let lastPresence = -Infinity;
let presenceSent = false;
let lastGrip = -Infinity;
let lastReport = -Infinity;
/** When the phone's held object last glided on, in `performance.now()` milliseconds. */
let lastGlide: number | null = null;
/** XR frames in the last five seconds, for the frame rate in the report. */
const frameTimes: number[] = [];
const gestureLog: { at: string; gesture: string }[] = [];

function showError(message: string | null): void {
  element('error').textContent = message ?? '';
  element('error').hidden = message === null;
}

const entities = (): RoomEntity[] => state?.room.entities ?? [];
const label = (id: string) => entities().find(entity => entity.id === id)?.label ?? id;
const aligned = (): AlignmentState | null =>
  state?.alignment.vr_solver.status === 'aligned' ? state.alignment.vr_solver : null;
/** The hold this headset owns, if Python has one in progress. */
const ownHold = (): SessionState['manipulation'] =>
  state?.manipulation?.owner === 'vr_solver' ? state.manipulation : null;
const phoneHolds = (id: string | null): boolean =>
  id !== null && state?.manipulation?.owner === 'mobile_master' && state.manipulation.entity === id;

function controls(): void {
  connectButton.disabled = connected || busy;
  disconnectButton.disabled = !connected;
  voiceButton.disabled = !connected;
  enterButton.disabled = !connected || !xrSupported || xrActive || busy;
  element('quest-map').classList.toggle('picking', connected);
  element('xr-status').textContent = !isSecureContext ? 'VR needs the trusted HTTPS link'
    : !navigator.xr ? 'WebXR is unavailable here. Open this page in the Quest browser.'
      : xrActive ? `In VR · ${inputMode()}`
        : xrSupported ? 'VR available' : 'VR unavailable on this device';
}

function inputMode(): 'hands' | 'controllers' | 'none' {
  const sources = Array.from(world?.session?.inputSources ?? []);
  if (sources.some(source => source.hand)) return 'hands';
  return sources.length ? 'controllers' : 'none';
}

function report(): void {
  const now = performance.now();
  lastReport = now;
  while (frameTimes.length && now - frameTimes[0] > 5000) frameTimes.shift();
  element('report').textContent = JSON.stringify({
    iwsdk_version: VERSION,
    xr_supported: xrSupported,
    xr_active: xrActive,
    input_mode: inputMode(),
    input_sources: Array.from(world?.session?.inputSources ?? []).map(source => `${source.targetRayMode}:${source.handedness}`),
    positional_tracking: xrActive ? tracking : 'not-tested',
    xr_frame_rate_hz: Number((frameTimes.length / 5).toFixed(1)),
    room_version: state?.room.room_version ?? null,
    splat: sceneElement.dataset.splat === 'shown',
    room_scale: scaleLabel(scaling.view.scale),
    floor: xrActive
      ? (onFloor ? (touchedFloor === null ? 'real (local-floor)' : `touched: ${(touchedFloor * 100).toFixed(1)} cm from local-floor`) : 'assumed: eyes 1.5 m up (local)')
      : 'not-tested',
    gestures: gestureLog.slice(-20),
    voice: voice.report(),
    user_agent: navigator.userAgent,
  }, null, 2);
}

/** Mutes or unmutes from inside VR, where the page's Mute button cannot be reached. */
function toggleMute(how: 'menu' | 'button', now: number): void {
  // Not while dictating: the call stays muted until the description is said (#188).
  if (!voice.on || dictationListening) return;
  const muted = !voice.status.muted;
  voice.setMuted(muted);
  // Muting is followed by the line that stays, saying how to unmute.
  gesture(muted ? `Microphone muted (${how})` : 'Microphone on', now);
}

function gesture(text: string, now: number): void {
  gestureLine = { text, until: now + SAID_MS };
  element('gesture-status').textContent = text;
  gestureLog.push({ at: new Date().toISOString(), gesture: text });
}

let world: World | null = null;
let room: QuestRoom | null = null;
const hud = new Hud();

/** The voice call with the phone user (#13). Started on the page, before Enter VR. */
/** Muted for dictation (#188): the call is unmuted when dictation ends. */
let mutedForDictation = false;
/** Whether dictation is listening; a flag, as the call's callback can run before it exists. */
let dictationListening = false;
/** While dictating, the call stays muted, whenever it connects or is unmuted. */
function keepDictationMuted(): void {
  if (!dictationListening || !voice.on || voice.status.muted || voice.status.phase === 'asking') return;
  mutedForDictation = true;
  voice.setMuted(true);
}

const voice = new VoiceCall({
  sendReady: ready => client.sendVoiceReady(ready),
  sendSignal: signal => client.sendVoiceSignal(signal),
  sendMuted: muted => client.sendVoiceMuted(muted),
  changed: status => {
    // A call that connects, or is unmuted, while dictating is muted again (#188).
    keepDictationMuted();
    muteButton.hidden = status.phase === 'off' || status.phase === 'asking';
    muteButton.textContent = status.muted ? 'Unmute' : 'Mute';
    const line = element('voice-status');
    line.textContent = voiceLine(status, 'the phone');
    line.dataset.voice = status.phase;
    line.dataset.receiving = String(status.receiving);
    line.dataset.path = status.path ? (status.path.relayed ? 'relayed' : 'direct') : '';
    voiceButton.textContent = status.phase === 'off' ? 'Start voice' : 'Stop voice';
    // In VR the page is out of sight: say each change of the call in the headset for a moment.
    const note = voiceNote(status, 'the phone', unmuteHint(inputMode()));
    if (note !== voiceSaid?.text) voiceSaid = note === null ? null : { text: note, until: performance.now() + SAID_MS };
    // The report shows how the call connected, and outside VR nothing else refreshes it.
    report();
  },
});
muteButton.addEventListener('click', () => voice.setMuted(!voice.status.muted));
// Inside the tap: the browser asks for the microphone, and plays the other person, only then.
voiceButton.addEventListener('click', () => {
  if (voice.on) voice.stop();
  else if (connected) void voice.start('vr_solver');
});

/**
 * Whether the person wants the headset connected: Connect pressed and Disconnect not (#299). A
 * connection lost without that is made again by itself, and the state it is welcomed with brings
 * the drill's line up to date.
 */
let wantConnected = false;
let joining = false;
let rejoinTimer: number | null = null;
/** A lost connection is tried again this long after. */
const REJOIN_MS = 2000;
/** A page hidden this long is connected afresh when it is shown, in case its socket died quietly. */
const ASLEEP_MS = 10000;
/** Another tab connected as the headset: this one leaves it be. */
const REPLACED = 'Device connected in another tab';

async function joinSession(): Promise<void> {
  joining = true;
  try {
    await client.join('vr_solver');
    // Voice was on in this tab before a reload or a disconnect: bring it back with the connection.
    if (voice.wanted) void voice.start('vr_solver');
  } finally {
    joining = false;
  }
}

function rejoinSoon(): void {
  if (!wantConnected || joining || rejoinTimer !== null) return;
  rejoinTimer = window.setTimeout(() => {
    rejoinTimer = null;
    if (!wantConnected || connected) return;
    void joinSession().catch(() => rejoinSoon());
  }, REJOIN_MS);
}

function stopRejoining(): void {
  wantConnected = false;
  if (rejoinTimer !== null) window.clearTimeout(rejoinTimer);
  rejoinTimer = null;
}

let hiddenAt: number | null = null;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = performance.now();
    return;
  }
  const asleep = hiddenAt !== null && performance.now() - hiddenAt >= ASLEEP_MS;
  hiddenAt = null;
  if (wantConnected && !joining && (asleep || !connected)) void joinSession().catch(() => rejoinSoon());
});

const client = new SessionClient({
  state: applyState,
  voice: signal => { void voice.signal(signal); },
  connection: value => {
    connected = value;
    const lost = !value && wantConnected && !joining;
    element('connection').textContent = value ? 'Connected · VR headset' : lost ? 'Connection lost · reconnecting…' : 'Not connected';
    if (lost) {
      rejoinSoon();
      if (xrActive) gesture('Connection lost · reconnecting…', performance.now());
    }
    if (!value) {
      voice.connectionLost();
      state = null;
      holder = null;
      grabOffset = null;
      releasing = null;
      room?.predict(null);
    }
    controls();
  },
  selection: () => {},
  error: message => {
    if (message === REPLACED) {
      stopRejoining();
      element('connection').textContent = 'Not connected';
    }
    showError(message);
    // In VR the page is out of sight, so a refusal, such as a piece let go off the floor, is
    // said in the headset too.
    if (xrActive) gesture(message, performance.now());
  },
});

function applyState(next: SessionState): void {
  if (state && next.revision < state.revision) return;
  const phoneWas = state?.mobile_connected ?? false;
  const phoneHeld = state?.manipulation?.owner === 'mobile_master';
  state = next;
  voice.applyState(next);
  map.showRoom(next.room);
  map.showPlayers(next.participants, 'vr_solver');
  room?.align(next.alignment.vr_solver);
  room?.showPhone(next.participants.mobile_master);
  showPlaced(next);
  showDrill(next);
  // A piece made from a description or a photo joined the catalogue (#187).
  if (catalogueShown !== null && next.catalogue_version !== catalogueShown) void showCatalogue();
  catalogueShown = next.catalogue_version;
  const held = next.manipulation;
  room?.showControl(held?.entity ?? null);
  room?.glide(held?.owner === 'mobile_master' ? held.entity : null);
  const mine = ownHold();
  if (!mine && grabOffset) {
    room?.predict(null);
    grabOffset = null;
    releasing = null;
  }
  // The pinch or grip let go before Python accepted the hold: put it down at once.
  if (mine && !holder) release();
  element('phone-status').textContent = next.mobile_connected ? 'Phone connected' : 'Waiting for phone';
  element('alignment-status').textContent = next.alignment.vr_solver.status === 'aligned'
    ? 'Aligned' : 'Not aligned · in VR press A, or pinch';
  if (phoneWas && !next.mobile_connected) {
    pauseNotice = phoneHeld ? 'Phone left. The object stays where it was.' : 'Phone left. The room is still here.';
  } else if (!phoneWas && next.mobile_connected && pauseNotice?.startsWith('Phone left')) {
    pauseNotice = null;
  }
  const status = element('room-status');
  if (!next.room.available) status.textContent = next.room.error ?? 'No room yet';
  void room?.sync(next).then(result => {
    if (!result || state?.room.room_version !== result.version) return;
    if (result.loaded) client.sendRoomLoaded(result.version);
    status.textContent = `Room ready · version ${result.version}`;
  }).catch(error => {
    const message = error instanceof Error ? error.message : 'The room could not be loaded.';
    status.textContent = message;
    showError(message);
  });
}

/** The placed pieces, each with a button to take it away unless the phone holds it (#183). */
const placedList = element('placed-list');
let placedShown = '';
// The drill (#234): choosing its object by touch, its fire being made, then Start and Stop.
/** The object chosen on the Drill menu in VR, as on the Drill card's list (#234). */
let drillChosen: string | null = null;
/** Which of several objects the spoken drill meant (#375), asked until one is chosen. */
let drillQuestion: string | null = null;
/** The last spoken drill's words (#377), as heard; kept until the next command or a tapped drill. */
let voiceWords = '';
/** What the last spoken drill was understood as (#377); kept until the next. */
let voiceUnderstood: string | null = null;
/** Why the last spoken drill couldn't be made, or nothing was heard (#377); kept until the next. */
let voiceFailed: string | null = null;
/** The objects the last spoken drill chose or asks between, outlined and labelled in the room (#378). */
let spokenMarks: RoomMark[] = [];
/** Whether the room had a drill when last shown, so its going takes the marks (#378). */
let hadDrill = false;
/**
 * Forgets the last spoken command (#377), as when a drill is chosen by tapping instead; its words
 * are kept when `keepWords`, as when the tap answers the spoken question (#378).
 */
function forgetSpoken(keepWords = false): void {
  spokenMarks = [];
  if (!keepWords) voiceWords = '';
  voiceUnderstood = null;
  voiceFailed = null;
  drillQuestion = null;
}
/** How far the drill's fire job is (#335), polled while it is being made, and when it was heard. */
let drillJob: { id: string; progress: JobProgress; heard: number } | null = null;

/** The drill's fire job's progress now, its clock run on since it was last heard (#335). */
function drillProgress(): JobProgress | null {
  return drillJob ? ticked(drillJob.progress, drillJob.heard, performance.now()) : null;
}
const drillForm = element<HTMLFormElement>('drill-form');
const drillObject = element<HTMLSelectElement>('drill-object');
const drillRun = element<HTMLButtonElement>('drill-run');
const drillCancel = element<HTMLButtonElement>('drill-cancel');
const drillStatus = element('drill-status');
const drillLibrary = element('drill-library');
const drillProgressBar = element<HTMLProgressElement>('drill-progress');
const drillInAdvance = element<HTMLButtonElement>('drill-in-advance');
/** The room objects with a fire already made, so a drill on them starts at once (#235). */
let readyFires = new Set<string>();
let drillChoices = '';

/** The drill as the headset is told it, or none. */
function currentDrill(): DrillState | null {
  // The headset is told what the drill is; the phone only its state.
  const drill = state?.drill;
  return drill?.hazard !== undefined ? (drill as DrillState) : null;
}

function drillText(): string {
  // Asked which of several objects (#375), until one is chosen.
  if (drillQuestion && !currentDrill() && !drillChosen) return drillQuestion;
  // In VR an object is chosen by tapping it (#297).
  if (!currentDrill() && !drillChosen) return 'Tap an object and pinch Set on fire, or hold to speak';
  return drillLine(currentDrill(), entities(), state?.room.hazards ?? [], drillChosen, drillProgress())
    .replace('pinch Prepare', 'pinch Prepare fire').replace('pinch Start', 'pinch Start fire');
}

/** The room's fires already made (#235), shown on the Drill card and as ticks on the Drill menu. */
async function showLibrary(): Promise<void> {
  try {
    const response = await fetch('/api/hazards');
    if (!response.ok) return;
    const found = (await response.json()) as { fires: { object: string }[] };
    readyFires = new Set(found.fires.map(fire => fire.object));
  } catch {
    return;
  }
  const names = drillObjects(entities()).filter(object => readyFires.has(object.id)).map(object => object.label);
  drillLibrary.textContent = names.length ? 'Fires ready: ' + names.join(', ') : 'No fires made in this room yet';
  showFireMarks();
}

/** Flames over the room objects with a fire already made (#339), none while a fire plays. */
function showFireMarks(): void {
  room?.showFireMarks(fireMarks(readyFires, entities(), state?.room.hazards ?? []));
}

drillInAdvance.addEventListener('click', () => {
  drillLibrary.textContent = 'Asking for fires on every object…';
  void fetch('/api/hazards/in-advance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    .then(async response => {
      if (response.status === 503) {
        drillLibrary.textContent = "This server can't make fires.";
        return;
      }
      if (!response.ok) {
        drillLibrary.textContent = "Fires couldn't be asked for.";
        return;
      }
      const asked = (await response.json()) as { jobs: unknown[]; already: string[] };
      drillLibrary.textContent = asked.jobs.length
        ? 'Making ' + asked.jobs.length + ' fire' + (asked.jobs.length === 1 ? '' : 's') + ' in advance, one at a time…'
        : 'Every object already has a fire';
    })
    .catch(() => { drillLibrary.textContent = "Fires couldn't be asked for."; });
});
// The library is read now and then: fires made in advance arrive one by one.
void showLibrary();
window.setInterval(() => { void showLibrary(); }, 5000);

/** Prepares a drill on a room object: the server finds or makes its fire. */
function prepareDrill(entity: string): void {
  const version = state?.room.room_version;
  if (version === null || version === undefined) return;
  drillJob = null;
  drillQuestion = null;
  drillChosen = entity;
  drillObject.value = entity;
  client.sendPrepareDrill(version, { entity });
}

/** Starts the drill's fire, or stops it while it runs. */
function runDrill(): void {
  const drill = currentDrill();
  const version = state?.room.room_version;
  if (!drill?.hazard_id || version === null || version === undefined) return;
  const running = drillPlaying(drill, state?.room.hazards ?? []);
  client.sendHazardControl(running ? 'stop_hazard' : 'start_hazard', version, drill.hazard_id);
}

function showDrill(next: SessionState): void {
  const objects = drillObjects(next.room.entities);
  const choices = objects.map(entity => entity.id + ":" + entity.label).join(',');
  if (choices !== drillChoices) {
    drillChoices = choices;
    const chosen = drillObject.value;
    drillObject.replaceChildren(...objects.map(entity => new Option(entity.label, entity.id)));
    if (objects.some(entity => entity.id === chosen)) drillObject.value = chosen;
  }
  const drill = currentDrill();
  const running = drillPlaying(drill, next.room.hazards ?? []);
  drillRun.disabled = drill?.state !== 'ready';
  drillRun.textContent = running ? 'Stop' : 'Start';
  drillCancel.disabled = drill === null;
  if (drill?.state !== 'preparing') drillJob = null;
  // A drill that has gone, called off here, on the phone or by the server, takes its marks (#378);
  // not one still to come, just planned. The question of which object (#375) stays until it is
  // answered, though an older drill runs.
  if (hadDrill && !drill && !drillQuestion) spokenMarks = [];
  hadDrill = drill !== null;
  // The same line as in VR, where buttons are pinched; on the page they are pressed.
  drillStatus.textContent = drillQuestion
    ?? drillLine(drill, next.room.entities, next.room.hazards ?? [], null, drillProgress()).replace('pinch ', 'press ');
  showFireMarks();
  const fraction = drill?.state === 'preparing' ? progressFraction(drillProgress()) : null;
  drillProgressBar.hidden = fraction === null;
  drillProgressBar.value = fraction ?? 0;
}

const drillSayForm = element<HTMLFormElement>('drill-say-form');
const drillSay = element<HTMLInputElement>('drill-say');
const drillDictate = element<HTMLButtonElement>('drill-dictate');
/**
 * Where the commander stands and faces in the room as they speak (#375), so "the sofa in front of
 * me" can be found: the head at life size, or the room point it is over in a dollhouse.
 */
function speaker(): { x: number; z: number; heading: number } | null {
  const alignment = aligned();
  if (!xrActive || !head || !alignment) return null;
  const { position, yaw } = dollhousePlacement(scaling.view, alignment, head.position, head.orientation);
  return { x: position.x, z: position.z, heading: yaw };
}

/** What was said, while Qwen works it out (#232). */
let planning: string | null = null;

/**
 * What the commander said, made a drill by Qwen (#232): an object in the room is chosen and
 * prepared at once; something not in the room waits for new objects (#233).
 */
async function planDrill(said: string): Promise<void> {
  planning = said;
  forgetSpoken();
  voiceWords = said;
  drillStatus.textContent = 'Working out: ' + said;
  try {
    const response = await fetch('/api/drill/plan', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: said, speaker: speaker() }),
    });
    if (!response.ok) {
      voiceFailed = await errorMessage(response, "That couldn't be made a drill.");
      drillStatus.textContent = voiceFailed;
      return;
    }
    const plan = (await response.json()) as DrillPlanReply;
    // How it was understood, shown on the Voice tab and in the room (#378).
    voiceUnderstood = understoodLine(plan, entities());
    spokenMarks = roomMarks(plan);
    const version = state?.room.room_version;
    if (plan.kind === 'ask' && plan.candidates?.length) {
      // The words fit several objects (#375): the commander says it again or taps one.
      drillChosen = null;
      drillQuestion = askLine(plan.candidates);
      drillStatus.textContent = drillQuestion;
    } else if (plan.kind === 'room_object' && plan.entity) {
      drillObject.value = plan.entity;
      prepareDrill(plan.entity);
      drillStatus.textContent = (plan.label ?? plan.entity) + ' ' + plan.hazard + ' · preparing';
    } else if (plan.description && version !== null && version !== undefined) {
      // Not in the room (#233): it is drawn, given a body and set on fire where it's asked for.
      drillChosen = null;
      drillJob = null;
      client.sendPrepareDrill(version, { description: plan.description, near: plan.near });
      drillStatus.textContent = plan.description + ' ' + plan.hazard + ' · making it, a few minutes';
    }
  } catch {
    voiceFailed = 'The server could not be reached. Try again.';
    drillStatus.textContent = voiceFailed;
  } finally {
    planning = null;
  }
}

/** Where the spoken drill stands now (#377), for the Voice tab and the page's drill card. */
function voiceStatus(): VoiceStatus {
  const drill = currentDrill();
  return {
    listening: dictationListening && dictatingFor === 'drill',
    words: voiceWords,
    working: planning !== null,
    understood: voiceUnderstood,
    question: drill || drillChosen ? null : drillQuestion,
    failed: voiceFailed,
    drill: drill || drillChosen ? drillLine(drill, entities(), state?.room.hazards ?? [], drillChosen, drillProgress()) : null,
  };
}

/** The page's drill card's list of the Voice tab's lines (#377), and what it shows now. */
const voiceList = element<HTMLUListElement>('voice-lines');
let voiceShown = '';
/** The page's drill card shows the Voice tab's lines too (#377), checked a few times a second while the page is seen. */
function showVoiceLines(): void {
  if (document.hidden) return;
  const lines = voiceLines(voiceStatus());
  const text = lines.join('\n');
  if (text === voiceShown) return;
  voiceShown = text;
  voiceList.replaceChildren(...lines.map(line => Object.assign(document.createElement('li'), { textContent: line })));
}
window.setInterval(showVoiceLines, 250);

drillSayForm.addEventListener('submit', event => {
  event.preventDefault();
  const said = drillSay.value.trim();
  if (said.length >= 3) void planDrill(said);
});
drillDictate.addEventListener('pointerdown', event => {
  try {
    drillDictate.setPointerCapture(event.pointerId);
  } catch {
    // Listening goes on without the capture.
  }
  startDictation('drill');
});
for (const name of ['pointerup', 'pointercancel'] as const) {
  drillDictate.addEventListener(name, () => {
    dictationHeld = false;
    dictation.stop();
  });
}

drillForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!drillObject.value) return;
  forgetSpoken();
  prepareDrill(drillObject.value);
});
drillRun.addEventListener('click', runDrill);
drillCancel.addEventListener('click', cancelDrill);

/**
 * The floor touched at `height` (#218): kept, the room stood on it, and an alignment already made
 * moved up or down to it, so the server and the phone agree.
 */
function floorTouched(height: number, time: number): void {
  const before = floorNow();
  touchedFloor = height;
  touchingFloor = false;
  saveFloor(height);
  room?.setFloor(floorNow());
  const lined = state?.alignment.vr_solver;
  if (onFloor && lined?.status === 'aligned') {
    client.sendCalibration(refloored({ yaw: lined.yaw, origin: lined.origin }, before, floorNow()));
  }
  gesture(`Floor set ${Math.abs(height * 100).toFixed(1)} cm ${height < 0 ? 'below' : 'above'} where the headset had it`, time);
  report();
}

/** Calls the drill off: its fire leaves the room. */
function cancelDrill(): void {
  // Called off: its object is no longer marked (#378).
  spokenMarks = [];
  const version = state?.room.room_version;
  if (version !== null && version !== undefined) client.sendCancelDrill(version);
}

// While the drill's fire is being made, its steps are read every second (#335).
window.setInterval(() => {
  const drill = currentDrill();
  if (drill?.state !== 'preparing' || !drill.job) return;
  const job = drill.job;
  void fetch("/api/hazards/jobs/" + job).then(response => response.ok ? response.json() : null).then(found => {
    if (!found || currentDrill()?.job !== job) return;
    drillJob = { id: job, progress: found as JobProgress, heard: performance.now() };
    if (state) showDrill(state);
  }).catch(() => undefined);
}, 1000);

function showPlaced(next: SessionState): void {
  const pieces = next.room.entities.filter(entity => entity.furniture);
  const phoneHolds = next.manipulation?.owner === 'mobile_master' ? next.manipulation.entity : null;
  // Rebuilt only when the list or what the phone holds changes, not with every move.
  const shown = JSON.stringify([pieces.map(piece => piece.id), phoneHolds]);
  if (shown === placedShown) return;
  placedShown = shown;
  placedList.replaceChildren(...pieces.map(piece => {
    const row = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = piece.label;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = 'Take away';
    button.setAttribute('aria-label', `Take away ${piece.label}`);
    button.disabled = piece.id === phoneHolds;
    button.addEventListener('click', () => {
      const version = state?.room.room_version;
      if (version !== null && version !== undefined) client.sendRemoveFurniture(version, piece.id);
    });
    row.append(name, button);
    return row;
  }));
}

/** The person stands on the page's map: the alignment is turned and moved so they are there. */
function standOnMap(spot: Spot, heading: number | null): void {
  if (!connected) return;
  lifeSize();
  const now = calibrationNow ?? NO_CALIBRATION;
  const current = aligned();
  // A tap without a drag keeps the way the person faces now.
  const turn = heading ?? (current ? current.yaw - now.yaw : 0);
  const cosine = Math.cos(turn);
  const sine = Math.sin(turn);
  const { x, y, z } = now.origin;
  client.sendCalibration({
    yaw: Math.atan2(Math.sin(now.yaw + turn), Math.cos(now.yaw + turn)),
    origin: { x: cosine * x + sine * z + spot.x, y, z: -sine * x + cosine * z + spot.z },
  });
}

/** The catalogue piece the next press on the map places (#181), or null to stand there instead. */
let chosenPiece: CatalogueItem | null = null;
const furnitureList = element('furniture-list');
const furnitureStatus = element('furniture-status');
const FURNITURE_HINT = furnitureStatus.textContent ?? '';

function choosePiece(item: CatalogueItem | null): void {
  chosenPiece = chosenPiece?.id === item?.id ? null : item;
  for (const button of furnitureList.querySelectorAll<HTMLButtonElement>('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.item === chosenPiece?.id));
  }
  const where = chosenPiece?.generated ? 'your new piece' : `the ${chosenPiece?.name.toLowerCase()}`;
  furnitureStatus.textContent = chosenPiece
    ? `Press on the room map where ${where} goes, and drag the way it faces.`
    : FURNITURE_HINT;
}

/** Making a piece from a description (#186): the job, polled until it ends. */
const makeForm = element<HTMLFormElement>('furniture-make');
const makeInput = element<HTMLInputElement>('furniture-description');
const makeButton = element<HTMLButtonElement>('furniture-make-button');
const cancelButton = element<HTMLButtonElement>('furniture-cancel');
const preview = element<HTMLImageElement>('furniture-preview');
/** How often a job is asked about, in milliseconds. */
const JOB_POLL_MS = 1000;
let making: string | null = null;
/** The piece being made (#338): its description, its progress and when that was heard, for the Room tab's line and bar. */
let makingJob: { description: string; progress: JobProgress; heard: number } | null = null;
const makeProgress = element<HTMLProgressElement>('furniture-progress');

/** The piece being made's progress now, its clock run on since it was last heard (#338). */
function pieceProgress(): JobProgress | null {
  return making && makingJob ? ticked(makingJob.progress, makingJob.heard, performance.now()) : null;
}

/** What the Room tab and the page say while a piece is made (#338). */
function makingLine(): string {
  const progress = pieceProgress();
  return progress && makingJob ? pieceLine(makingJob.description, progress) : furnitureStatus.textContent ?? '';
}

/** The catalogue version last seen, to reload the catalogue when a piece is added (#187). */
let catalogueShown: number | null = null;

/** Shows a job's progress on the page and its picture in the hand in VR; ends it when it's done. */
function showJob(job: FurnitureJob & JobProgress & { description?: string }): void {
  making = job.state === 'queued' || job.state === 'image_ready' ? job.id : null;
  makingJob = making ? { description: job.description ?? makingJob?.description ?? '', progress: job, heard: performance.now() } : null;
  const fraction = progressFraction(pieceProgress());
  makeProgress.hidden = fraction === null;
  makeProgress.value = fraction ?? 0;
  makeButton.disabled = making !== null;
  cancelButton.hidden = making === null;
  preview.hidden = job.image_url === null || making === null;
  if (job.image_url && !preview.hidden && preview.getAttribute('src') !== job.image_url) preview.src = job.image_url;
  room?.showCard(making && job.image_url ? job.image_url : null);
  if (making) furnitureStatus.textContent = makingLine();
  else if (job.state === 'failed') furnitureStatus.textContent = job.error ?? 'The piece could not be made.';
  else if (job.state === 'cancelled') furnitureStatus.textContent = 'Stopped. Nothing was added.';
  else if (job.item) {
    const item = job.item;
    void showCatalogue().then(() => {
      chosenPiece = null;
      choosePiece(item);
    });
  }
}

async function followJob(id: string): Promise<void> {
  while (making === id) {
    await new Promise(resolve => setTimeout(resolve, JOB_POLL_MS));
    if (making !== id) return;
    try {
      const response = await fetch(`/api/furniture/jobs/${id}`);
      if (response.ok) showJob(await response.json() as FurnitureJob);
      // Jobs live in the server's memory: after a restart this one is gone, so stop asking.
      else if (response.status === 404 && making === id) {
        showJob({ id, state: 'failed', error: 'The server lost this piece, perhaps because it restarted. Make it again.', image_url: null, item: null });
      }
    } catch {
      // A dropped request is asked again next time.
    }
  }
}

makeForm.addEventListener('submit', event => {
  event.preventDefault();
  const description = makeInput.value.trim();
  if (description.length < 3 || making) return;
  makeButton.disabled = true;
  void (async () => {
    const response = await fetch('/api/furniture/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description }),
    }).catch(() => null);
    if (!response?.ok) {
      makeButton.disabled = false;
      furnitureStatus.textContent = response
        ? await errorMessage(response, 'The piece could not be started.')
        : 'The server could not be reached. Try again.';
      return;
    }
    const job = await response.json() as FurnitureJob;
    showJob(job);
    void followJob(job.id);
  })();
});
/**
 * Holding the talk button says the description instead of typing it (#188). The call is kept
 * muted while it listens, so the phone user doesn't hear the dictation, and unmuted after if it
 * was on. A click, as from the keyboard, starts or stops listening instead of a hold.
 */
const dictateButton = element<HTMLButtonElement>('furniture-dictate');
/** Whether the button is held, and whether this hold has failed, for what the status says. */
let dictationHeld = false;
let dictationFailed = false;
const listeningLine = (): string => mutedForDictation
  ? 'Listening, with the call muted… let go when you have said it.'
  : 'Listening… let go when you have said it.';
/** What dictation is for: Make's description, or what happens in the drill (#232). */
let dictatingFor: 'make' | 'drill' = 'make';
/** Said when nothing has been heard a while after listening started (#299). */
let dictationQuiet: string | null = null;
const dictation = new Dictation({
  heard: text => {
    if (text) {
      dictationQuiet = null;
      if (dictatingFor === 'drill') voiceFailed = null;
    }
    if (dictatingFor === 'drill') {
      drillSay.value = text;
      voiceWords = text.trim();
      if (dictationHeld) drillStatus.textContent = listeningLine();
      return;
    }
    makeInput.value = text;
    // Late words after letting go don't say "listening" again.
    if (dictationHeld) furnitureStatus.textContent = listeningLine();
  },
  quiet: message => {
    dictationQuiet = message;
    if (dictatingFor === 'drill') voiceFailed = message;
    (dictatingFor === 'drill' ? drillStatus : furnitureStatus).textContent = message;
  },
  failed: message => {
    dictationFailed = true;
    if (dictatingFor === 'drill') voiceFailed = message;
    (dictatingFor === 'drill' ? drillStatus : furnitureStatus).textContent = message;
  },
  ended: () => {
    dictationQuiet = null;
    dictationHeld = false;
    dictationListening = false;
    dictateButton.setAttribute('aria-pressed', 'false');
    drillDictate.setAttribute('aria-pressed', 'false');
    if (mutedForDictation) {
      mutedForDictation = false;
      voice.setMuted(false);
    }
    if (dictatingFor === 'drill') {
      // Said for the drill: Qwen makes it a plan at once.
      if (!dictationFailed && drillSay.value.trim()) void planDrill(drillSay.value.trim());
      return;
    }
    if (!dictationFailed && makeInput.value.trim()) furnitureStatus.textContent = 'Check the description, then press Make it.';
  },
});
function startDictation(forWhat: 'make' | 'drill' = 'make'): void {
  if (dictation.listening) return;
  dictationFailed = false;
  dictationQuiet = null;
  dictatingFor = forWhat;
  if (!dictation.start()) return;
  if (forWhat === 'drill') {
    // A new command: the Voice tab shows it from the start (#377).
    wristTab = 'voice';
    forgetSpoken();
  }
  // Cleared only once listening has started, so a browser that can't listen keeps what was typed.
  (forWhat === 'drill' ? drillSay : makeInput).value = '';
  dictationHeld = true;
  dictationListening = true;
  (forWhat === 'drill' ? drillDictate : dictateButton).setAttribute('aria-pressed', 'true');
  keepDictationMuted();
  (forWhat === 'drill' ? drillStatus : furnitureStatus).textContent = listeningLine();
}
dictateButton.addEventListener('pointerdown', event => {
  // Held to the button, so a wobbling ray or finger doesn't end the hold early. A pointer the
  // browser doesn't know as active can't be captured, which never stops dictation.
  try {
    dictateButton.setPointerCapture(event.pointerId);
  } catch {
    // Listening goes on without the capture.
  }
  startDictation();
});
for (const name of ['pointerup', 'pointercancel'] as const) {
  dictateButton.addEventListener(name, () => {
    dictationHeld = false;
    dictation.stop();
  });
}
dictateButton.addEventListener('click', event => {
  // A pointer's hold has its own events; a keyboard's click starts or stops listening.
  if (event.detail !== 0) return;
  if (dictation.listening) {
    dictationHeld = false;
    dictation.stop();
  } else {
    startDictation();
  }
});

cancelButton.addEventListener('click', () => {
  const id = making;
  if (!id) return;
  void fetch(`/api/furniture/jobs/${id}/cancel`, { method: 'POST' })
    .then(response => response.ok ? response.json() as Promise<FurnitureJob> : null)
    .then(job => { if (job) showJob(job); });
});

/** The catalogue's pieces as buttons, each with its true size. */
async function showCatalogue(): Promise<void> {
  try {
    const response = await fetch('/api/furniture');
    if (!response.ok) throw new Error();
    const { items } = await response.json() as { items: CatalogueItem[] };
    catalogueItems = items;
    furnitureList.replaceChildren(...items.map(item => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.item = item.id;
      // A reload, when a piece joins, keeps the piece chosen before it.
      button.setAttribute('aria-pressed', String(item.id === chosenPiece?.id));
      const { width, depth, height } = item.size;
      button.textContent = `${item.name} · ${width} × ${depth} × ${height} m`;
      button.addEventListener('click', () => choosePiece(item));
      return button;
    }));
  } catch {
    furnitureStatus.textContent = 'The furniture catalogue could not be loaded. Reload to try again.';
  }
}

/** A press on the map places the chosen piece there, facing the way dragged; else the person stands there. */
function pickOnMap(spot: Spot, heading: number | null): void {
  const piece = chosenPiece;
  const version = state?.room.room_version;
  if (!piece) {
    standOnMap(spot, heading);
    return;
  }
  if (!connected || version === null || version === undefined) {
    // The piece stays chosen, for when the room is back.
    furnitureStatus.textContent = `The ${piece.name.toLowerCase()} can be placed once the headset is connected and the room has loaded.`;
    return;
  }
  // Python lifts it to the floor's top; it faces -z unless dragged another way.
  client.sendAddFurniture(version, piece.id, { x: spot.x, y: 0, z: spot.z }, heading ?? 0);
  choosePiece(null);
}
const map = new RoomMap(element('quest-map'), 'quest-map', { pick: pickOnMap });
void showCatalogue();

/** The safety equipment (#346): made once and fixed, so loaded once. */
void fetch('/api/furniture?role=safety')
  .then(response => response.ok ? response.json() as Promise<{ items: CatalogueItem[] }> : { items: [] })
  .then(({ items }) => { safetyItems = items; })
  .catch(() => { safetyItems = []; });

/** Places the piece taken from the palette where it was last held (#184); it then falls there. */
function placeTaken(): void {
  const piece = taking;
  taking = null;
  const alignment = aligned();
  const version = state?.room.room_version;
  if (!piece?.last || !alignment || version === null || version === undefined) return;
  const { position, yaw } = dollhousePlacement(scaling.view, alignment, piece.last.position, piece.last.orientation);
  // Python takes a yaw from -π to π.
  client.sendAddFurniture(version, piece.item.id, position, Math.atan2(Math.sin(yaw), Math.cos(yaw)));
}

/** Back to life size: the dollhouse is drawn from an alignment that is about to change or is gone. */
function lifeSize(): void {
  taking = null;
  carry.end();
  carrier = null;
  scaling.reset();
  room?.setDollhouse(scaling.view);
}

function confirmAlignment(): void {
  if (!connected) return;
  pauseNotice = null;
  lifeSize();
  client.sendCalibration(calibrationNow ?? NO_CALIBRATION);
}

/**
 * Let go of the held object. Opening the hand or the grip throws it at the speed it was moving
 * (#162); losing tracking, the controller or the session, or pausing, only puts it down.
 */
function release(throwing = false): void {
  const mine = ownHold();
  holder = null;
  const moving = throwing ? swing.velocity(performance.now()) : null;
  const velocity = moving ? throwInRoom(scaling.view, moving) ?? undefined : undefined;
  swing.clear();
  const finalGrip = lastGripPose;
  lastGripPose = null;
  if (!mine || releasing === mine.id) return;
  releasing = mine.id;
  // The object leaves from where the hand is now, not from the last grip sent up to 100 ms ago.
  if (finalGrip) client.sendGrip(mine.id, finalGrip);
  client.sendRelease(mine.id, velocity);
}

/**
 * Tracking, the session or the reference space can no longer move a held object. A loss keeps
 * the alignment. A reset or a new session forgets it, because that `local` origin is not the one
 * lined up; forgetting it lets a pinch line the room up again, as A does.
 */
function pause(reason: 'lost' | 'ended' | 'reset'): void {
  const wasHolding = ownHold() !== null;
  release();
  grabOffset = null;
  if (reason === 'lost' && !wasHolding) return;
  if (reason !== 'lost') {
    client.sendClearAlignment();
    lifeSize();
  }
  pauseNotice = reason === 'lost'
    ? 'Tracking lost. The object stays where it was. Take hold again when the line is orange.'
    : 'Line the room up again: press A, or pinch. The object stays where it was.';
}

/**
 * A point, a direction or a turn in the `local` space, in room metres: through the dollhouse
 * first, so a hand in a small room reaches what is drawn under it.
 */
const inRoom = (alignment: AlignmentState, point: Position) => roomPoint(alignment, fromDollhouse(scaling.view, point));
const directionInRoom = (alignment: AlignmentState, direction: Position) =>
  roomDirection(alignment, velocityFromDollhouse(scaling.view, direction));
const turnInRoom = (alignment: AlignmentState, orientation: Rotation) =>
  roomOrientation(alignment, orientationFromDollhouse(scaling.view, orientation));

/** The movable object a ray is on, and whether the phone holds it. */
function aimedAt(ray: Ray | null): { hit: string | null; blocked: boolean } {
  const alignment = aligned();
  if (!ray || !alignment) return { hit: null, blocked: false };
  // A ray reaches as far in a small room as it does at life size.
  const hit = targetAlongRay(
    inRoom(alignment, ray.origin), directionInRoom(alignment, ray.direction), entities(), RAY_REACH_METERS / scaling.view.scale);
  const blocked = phoneHolds(hit);
  return { hit: blocked ? null : hit, blocked };
}

/** Any object the head looks at, for starting a topic: furniture too, but not the floor. */
function lookedAt(): string | null {
  const alignment = aligned();
  if (!head || !alignment) return null;
  const topics = entities()
    .filter(entity => entity.kind === 'movable' || entity.size.height > FLOOR_METRES)
    // Every object counts here, not only the ones that can be picked up.
    .map(entity => ({ ...entity, kind: 'movable' as const, selectable: true }));
  return targetAlongRay(
    inRoom(alignment, head.position), directionInRoom(alignment, rayForward(head.orientation)), topics,
    GAZE_METRES / scaling.view.scale);
}

/** Where a held object is carried from: the grip, else the ray's start turned as the head is. */
function gripOf(input: InputSample): Pose | null {
  if (input.grip) return input.grip;
  return input.ray && head ? { position: input.ray.origin, orientation: head.orientation } : null;
}

/** Starts holding with `input`: before alignment it lines up; after, it takes what it aims at. */
function takeHold(input: InputSample, chosen?: string): 'held' | 'refused' | 'nothing' {
  const alignment = aligned();
  if (!alignment) {
    confirmAlignment();
    return 'refused';
  }
  pauseNotice = null;
  const pointedFirst = chosen ?? pressAim.get(input.source)?.movable ?? null;
  const aimed = pointedFirst ? { hit: pointedFirst, blocked: phoneHolds(pointedFirst) } : aimedAt(input.ray);
  const { hit, blocked } = aimed;
  if (blocked) {
    gestureLine = { text: BLOCKED, until: performance.now() + SAID_MS };
    return 'refused';
  }
  // Only what the ray is on: looking and pinching took what the head looked at, and is gone (#298).
  const target = hit;
  const version = state?.room.room_version;
  const entity = entities().find(candidate => candidate.id === target);
  const grip = gripOf(input);
  if (!entity || !grip || version === null || version === undefined) return 'nothing';
  const position = inRoom(alignment, grip.position);
  const orientation = turnInRoom(alignment, grip.orientation);
  holder = input.source;
  heldId = entity.id;
  smoother.reset();
  grabOffset = offsetOf(position, orientation, entity.position);
  client.sendAcquire(version, entity.id, { position, orientation });
  return 'held';
}

/** The room object or placed piece a ray is on, for a tap (#297): not the floor or the walls. */
function pointedAt(ray: Ray | null): string | null {
  const alignment = aligned();
  if (!ray || !alignment) return null;
  const objects = drillObjects(entities())
    .filter(entity => entity.furniture || entity.size.height > FLOOR_METRES)
    // Every object counts, not only the ones that can be picked up.
    .map(entity => ({ ...entity, kind: 'movable' as const, selectable: true }));
  const hit = targetAlongRay(
    inRoom(alignment, ray.origin), directionInRoom(alignment, ray.direction), objects, RAY_REACH_METERS / scaling.view.scale);
  return phoneHolds(hit) ? null : hit;
}

/**
 * Opens the menu at what a tap was on (#297): Set on fire for a room object; Move, Resize and
 * Remove for a placed piece. A tap on nothing, or on what the phone holds, closes it.
 */
function openPointMenu(id: string | null, time: number, ray: Ray | null = null): void {
  // A tap on one of the objects a spoken drill asks between chooses it (#378).
  const asked = drillQuestion !== null && spokenMarks.find(mark => mark.id === id);
  if (asked && id) {
    // The candidate's label without the tap hint: its name and where it is from the commander.
    const said = asked.text.replace(/ · tap to choose$/, '');
    forgetSpoken(true);
    voiceUnderstood = `${said}, chosen by tapping`;
    spokenMarks = [{ id, text: said }];
    prepareDrill(id);
    drillStatus.textContent = `${label(id)} · preparing`;
    gesture(`Preparing a fire on ${label(id)}`, time);
    return;
  }
  const object = entities().find(entity => entity.id === id);
  // Its drawn top, else, for an object a splat room draws no shape for, a point along the ray.
  const along = ray ? Math.hypot(ray.direction.x, ray.direction.y, ray.direction.z) : 0;
  const top = (object ? room?.pieceTop(object.id) : null) ?? (ray && along > 0 ? {
    x: ray.origin.x + ray.direction.x / along * 2, y: ray.origin.y + ray.direction.y / along * 2, z: ray.origin.z + ray.direction.z / along * 2,
  } : null);
  if (!object || !top || !head || phoneHolds(object.id)) {
    pointed = null;
    return;
  }
  pointed = { menu: pointMenu(object.id, object.furniture ? 'furniture' : 'object', head.position, top), until: time + CHOSEN_MS };
}

/** The menu's object's name, and whether its fire is ready (#235). */
function pointTitle(menu: PointMenu): string {
  const name = label(menu.id);
  const offer = state?.room.verdict_offer;
  if (menu.kind === 'verdict' && offer) return `Occupant has the ${label(offer.entity).toLowerCase()} here`;
  return menu.kind === 'object' && readyFires.has(menu.id) ? `${name} · fire ready` : name;
}

/** The menu at an object, and the chosen piece's name above it, until its time is up or the object goes. */
function showPointed(time: number): void {
  // A fire the occupant brought the extinguisher or blanket to (#348): the verdict waits by it, over
  // any other menu, until it is given or the occupant moves away.
  const offer = state?.room.verdict_offer ?? null;
  if (pointed?.menu.kind === 'verdict' && (!offer || offer.object !== pointed.menu.id)) pointed = null;
  if (offer && pointed?.menu.kind !== 'verdict' && head) {
    // Its drawn top; a splat room draws no shape for its own objects, so else the top of its box.
    const burning = entities().find(entity => entity.id === offer.object);
    const top = room?.pieceTop(offer.object) ?? (burning ? room?.inScene({
      x: burning.position.x, y: burning.position.y + burning.size.height, z: burning.position.z,
    }) : null);
    if (top) pointed = { menu: pointMenu(offer.object, 'verdict', head.position, top), until: Infinity };
  }
  if (pointed && (time > pointed.until || !entities().some(entity => entity.id === pointed?.menu.id) || phoneHolds(pointed.menu.id))) {
    pointed = null;
  }
  room?.showPointMenu(pointed?.menu ?? null, pointed ? pointTitle(pointed.menu) : '');
}

/** What a pinch on the menu at an object does (#297); the menu closes after. */
function pointAction(input: InputSample, action: PointAction, time: number): void {
  const id = pointed?.menu.id;
  pointed = null;
  const object = entities().find(entity => entity.id === id);
  const version = state?.room.room_version;
  if (!object || version === null || version === undefined) return;
  if (action === 'put_out' || action === 'too_big') {
    const offer = state?.room.verdict_offer;
    if (offer) client.sendSafetyVerdict(version, offer.hazard, action);
    gesture(action === 'put_out' ? 'Put out · the occupant is told the fire is out' : 'Too big · the occupant is told to get out', time);
    return;
  }
  if (action === 'start') {
    // Start drill (#383): this thing's fire, once ready; else why not.
    const { start, say } = startDrillOn(currentDrill(), state?.room.hazards ?? [], object.id, object.label);
    if (start) client.sendHazardControl('start_hazard', version, start);
    gesture(say, time);
  } else if (action === 'fire') {
    wristTab = 'drill';
    forgetSpoken();
    prepareDrill(object.id);
    gesture(`Preparing a fire on ${object.label} · the wrist menu's Drill tab shows how far along`, time);
  } else if (action === 'remove') {
    client.sendRemoveFurniture(version, object.id);
  } else if (action === 'move') {
    if (takeHold(input, object.id) === 'held') holdStart = null;
  } else {
    resize.begin(object.id, object.scale ?? 1);
    resizeUntil = time + RESIZE_WAIT_MS;
    // Both hands are the resize's now: a hand carrying the dollhouse lets go of it.
    carry.end();
    carrier = null;
    gesture('Resize: pinch with both hands, then pull apart or together', time);
  }
}

/** The wrist menu's line of text for its tab (#204, #277). */
function wristLine(): string {
  if (touchingFloor) return 'Rest a hand flat on the floor for a second';
  // The Voice tab shows its panel of lines instead (#377).
  if (wristTab === 'voice') return '';
  // Where the phone user is being guided, or how to start (#383).
  if (wristTab === 'guidance') return guidingLine(guidance(), state?.room.exits ?? []) ?? 'Point at an exit and pinch to guide the trainee out';
  if (wristTab === 'drill') {
    if (speaking && dictatingFor === 'drill') return drillSay.value.trim() ? 'Listening: ' + drillSay.value.trim() : dictationQuiet ?? 'Listening… say what happens, then let go';
    if (planning) return 'Working out: ' + planning;
    return drillText();
  }
  const said = makeInput.value.trim();
  if (speaking) return said ? `Listening: ${said}` : dictationQuiet ?? 'Listening… say what to make, then let go';
  if (making) return makingLine();
  if (said) return `${said} · pinch Make it`;
  return catalogueItems.length ? 'Pinch a piece, carry it and let go where it goes' : 'No pieces yet: hold to speak and say one to make';
}

/** The fire button's step now (#277). */
const fireNow = () => fireStep(currentDrill(), state?.room.hazards ?? [], drillChosen);

/** The fire button (#277): prepares a fire on the chosen object, says to wait, or starts or stops it. */
function pressFire(time: number): void {
  const step = fireNow();
  if (step === 'making') {
    gesture('The fire is still being made · a few minutes', time);
    return;
  }
  if (step === 'start' || step === 'stop') {
    runDrill();
    return;
  }
  // Again on the object chosen, or the drill's; else it says how to choose one (#297).
  const again = drillChosen ?? currentDrill()?.entity ?? null;
  if (again) prepareDrill(again);
  else gesture('Tap an object and pinch Set on fire, or hold to speak', time);
}

/**
 * The piece in resize mode follows the two pinches (#202): drawn at once, sent to Python every
 * 100 ms, and sent as final when either hand lets go. Without a room, or with no two pinches
 * within six seconds, it leaves resize mode.
 */
function resizePiece(pinches: readonly Position[], lined: boolean, time: number): void {
  const id = resize.piece;
  const piece = entities().find(entity => entity.id === id);
  const version = state?.room.room_version;
  if (!id || !piece || !lined || version === null || version === undefined || phoneHolds(id)) {
    if (id) resize.cancel();
    room?.showResize(null);
    return;
  }
  const step = resize.update(pinches);
  if (step.phase === 'waiting' && time > resizeUntil) {
    resize.cancel();
    room?.showResize(null);
    return;
  }
  const catalogue = piece.scale ?? 1;
  const size = {
    width: piece.size.width / catalogue, height: piece.size.height / catalogue, depth: piece.size.depth / catalogue,
  };
  if (step.phase === 'done') {
    client.sendResizeFurniture(version, id, step.scale, true);
    room?.showResize(null);
    gesture(`${piece.label} · ${sizeLabel(size, step.scale)}`, time);
    return;
  }
  room?.showResize(id, step.scale, `${piece.label} · ${sizeLabel(size, step.scale)}`);
  if (step.phase === 'resizing' && time - lastResize >= RESIZE_MS) {
    client.sendResizeFurniture(version, id, step.scale, false);
    lastResize = time;
  }
}

/** Moves the phone's held object on toward where Python last put it. */
function glide(): void {
  const now = performance.now();
  room?.tick(lastGlide === null ? 0 : now - lastGlide);
  lastGlide = now;
}

/** Each XR frame: tracking, holding, gestures, presence and what the headset shows. */
function frame(xrFrame: XRFrame, time: number): void {
  const reference = world?.xrReferenceSpace;
  if (!reference) return;
  frameTimes.push(performance.now());
  // The page's own animation frames stop in VR, so the glide moves on here.
  glide();
  if (PINCH_FROM_JOINTS) updateJointPinches(xrFrame, reference, xrFrame.session.inputSources, pinching);
  const sample = readFrame(xrFrame, reference, pinching);
  if (sample.tracking !== tracking) {
    tracking = sample.tracking;
    if (tracking !== 'tracked') pause('lost');
  }
  head = sample.head;
  if (head) calibrationNow = withFloor(alignmentFromPose(head.position, head.orientation, onFloor), floorNow());
  const alignment = aligned();

  // The wrist menu opens on checking the left wrist like a watch, its back turned toward the eyes
  // (#337); with a controller, it is always there.
  const leftHand = sample.inputs.find(input => input.source.handedness === 'left');
  const facing = leftHand?.kind === 'hand' ? watchFacing(leftHand.wrist, leftHand.back, head?.position ?? null) : null;
  const wristOpen = watch.update(facing, time) || leftHand?.kind === 'controller';

  // Muting is the wrist menu's Mute button, or B or Y on a controller: no fist (#273).

  // Two pinches holding nothing scale the room, and take hold of nothing while they do (#180).
  // First, so the gaze and every hand below reach into the room as it is drawn this frame.
  // The dollhouse is drawn from the alignment: without one, back to life size, carried or not.
  if (!alignment) lifeSize();
  const pinches = sample.inputs
    .filter(input => input.holding && input.source !== holder && input.source !== taking?.source)
    .flatMap(input => input.pinchAt ? [input.pinchAt] : []);
  // A piece in resize mode takes the two pinches, not the room (#202).
  resizePiece(pinches, alignment !== null, time);
  room?.setDollhouse(scaling.update(resize.piece ? [] : pinches, alignment !== null && !holder && !ownHold()));

  // Gestures from the head and hands.
  const looking = lookedAt();
  const rest = dwell.update(looking, time);
  if (rest.started && rest.target) gesture(`Looking at ${label(rest.target)} · a topic to talk about`, time);

  // The wrist menu floats above the open left hand (#204), at life size too: a slider of the
  // catalogue (#184), making a piece, Move and Resize, and Exit (#200). Not while that hand
  // pinches, or two hands scale the room or resize a piece.
  const paletteAt = leftHand?.grip?.position ?? leftHand?.pinchAt ?? null;
  showPointed(time);
  const menu: WristMenu | null = wristOpen && !leftHand?.holding && !scaling.scaling && !resize.piece && head && paletteAt
    ? wristMenu(paletteAt, yawOf(head.orientation), wristTab, { pieces: catalogueItems.length, safety: safetyItems.length, guiding: guidance() !== null })
    : null;
  room?.showWristMenu(catalogueItems, menu, wristLine(), {
    speaking: speaking !== null, making: making !== null, fire: fireNow(),
    progress: wristTab === 'drill' || wristTab === 'voice'
      ? (currentDrill()?.state === 'preparing' ? progressFraction(drillProgress()) : null)
      : progressFraction(pieceProgress()),
    flooring: touchingFloor, muted: voice.on && voice.status.muted,
  }, safetyItems, wristTab === 'voice' ? voiceLines(voiceStatus()) : []);
  // The spoken drill's objects, outlined and labelled where they stand (#378).
  room?.showSpokenMarks(spokenMarks, head?.position ?? null, spokenMarks.length ? entities() : []);
  // The drill's status over its object (#379): how far its fire is, then ready or on fire.
  const statusAbove = objectStatus(currentDrill(), state?.room.hazards ?? [], drillProgress(), entities());
  room?.showObjectStatus(statusAbove, head?.position ?? null, statusAbove?.anchor ? entities() : []);

  // Touching the floor (#218): a hand resting flat on the real floor sets the room's floor there.
  if (touchingFloor) {
    for (const input of sample.inputs) {
      if (input.kind !== 'hand' || input.holding) continue;
      const height = floorTouch.add(input.joints, time);
      if (height !== null) floorTouched(height, time);
    }
  }

  // Holding: a press of the grip or a pinch takes hold; letting go puts the object down.
  for (const input of sample.inputs) {
    if (input.confirm && !wasConfirming.get(input.source)) confirmAlignment();
    wasConfirming.set(input.source, input.confirm);
    // B or Y mutes and unmutes: the page's Mute button cannot be reached from inside VR.
    if (input.mute && !wasMuting.get(input.source)) toggleMute('button', time);
    wasMuting.set(input.source, input.mute);
    const before = wasHolding.get(input.source) ?? false;
    wasHolding.set(input.source, input.holding);
    // A pinch on the wrist menu (#204, #277): on a tab, turns to it; on a piece, takes it into the
    // hand at once (#184); on a button, does what it says.
    if (input.holding && !before && !holder && !taking && menu && input.pinchAt &&
      input.source !== leftHand?.source) {
      const choice = wristChoice(menu, input.pinchAt);
      if (choice) pressedAt.delete(input.source);
      if (choice?.kind === 'tab') {
        wristTab = choice.tab;
        continue;
      }
      if (choice?.kind === 'piece') {
        taking = { item: catalogueItems[choice.index], source: input.source, last: null };
        continue;
      }
      // Safety equipment (#346) is carried and let go as a piece is; the server stands it on what
      // is under it.
      if (choice?.kind === 'safety') {
        taking = { item: safetyItems[choice.index], source: input.source, last: null };
        continue;
      }
      if (choice?.kind === 'button') {
        if (choice.button === 'exit') {
          void world?.session?.end();
          return;
        }
        if (choice.button === 'speak') {
          // Held like the page's talk button: listening until the pinch lets go (#188). On the
          // Drill and Voice tabs, what is said becomes the drill (#232, #377).
          speaking = input.source;
          startDictation(wristTab === 'room' ? 'make' : 'drill');
        } else if (choice.button === 'make') {
          if (making) cancelButton.click();
          else makeForm.requestSubmit();
        } else if (choice.button === 'fire') {
          pressFire(time);
        } else if (choice.button === 'cancel') {
          cancelDrill();
        } else if (choice.button === 'guide') {
          // Shown only while guiding: it stops (#282, #277).
          chooseExit(null, time);
        } else if (choice.button === 'mute') {
          toggleMute('menu', time);
        } else if (choice.button === 'floor') {
          touchingFloor = !touchingFloor;
          floorTouch.reset();
        }
        continue;
      }
    }
    // A pinch on the menu at an object (#297) does what its button says.
    if (input.holding && !before && !holder && !taking && pointed && input.pinchAt) {
      const action = pointChoice(pointed.menu, input.pinchAt);
      if (action) {
        pressedAt.delete(input.source);
        pointAction(input, action, time);
        continue;
      }
    }
    // "Exit · guide here" (#282): a pinch while an exit is offered, or just after pointing at it
    // ended in that pinch, guides the phone user out through it.
    if (exitOffer && time - exitOffer.seen <= OFFER_GRACE_MS && input.holding && !before && alignment && !holder &&
      input.source !== leftHand?.source) {
      chooseExit(exitOffer.exit, time);
      exitOffer = null;
      pressedAt.delete(input.source);
      continue;
    }
    // A pinch holding Hold to speak listens until it lets go.
    if (speaking === input.source) {
      if (!input.holding) {
        speaking = null;
        dictationHeld = false;
        dictation.stop();
      }
      continue;
    }
    // Let go, the piece taken is placed at the room point under the fingertip (#184).
    if (taking?.source === input.source && !input.holding) {
      placeTaken();
      continue;
    }
    // In resize mode, pinches resize the piece and take hold of nothing (#202).
    if (resize.piece) {
      pressedAt.delete(input.source);
      continue;
    }
    // A quick pinch that took hold of nothing is a tap (#297): it opens the menu at what it is on,
    // or closes the menu on nothing. One that took hold of a piece is told below, as it lets go.
    if (!input.holding && before && holder !== input.source) {
      const began = pressBegan.get(input.source);
      pressBegan.delete(input.source);
      if (began !== undefined && !holder && alignment && time - began < TAP_MS) {
        openPointMenu(pressAim.get(input.source)?.object ?? pointedAt(input.ray), time, input.ray);
      }
    }
    // A press while something is held, or while scaling, takes hold of nothing.
    if (input.holding && !before && !holder) {
      pressedAt.set(input.source, time);
      pressBegan.set(input.source, time);
      const aim = fingerAim.get(input.source);
      pressAim.set(input.source, aim && time - aim.seen <= OFFER_GRACE_MS ? aim : { movable: null, object: null });
    }
    // A pinch of two hands scaling the room is no tap.
    if (scaling.scaling) pressBegan.delete(input.source);
    if (!input.holding || holder || scaling.scaling) pressedAt.delete(input.source);
    // Lined up, a press waits a moment for the other hand, so two pinches can scale the room
    // instead of the first one taking hold. Before that, a pinch lines the room up at once.
    const since = pressedAt.get(input.source);
    if (since !== undefined && (!alignment || time - since >= PAIR_MS)) {
      pressedAt.delete(input.source);
      // A press on nothing in a small room takes hold of the dollhouse itself (#182).
      // Only a real grip turns the dollhouse: without one, the head's turn would.
      const grip = input.grip;
      const took = takeHold(input);
      if (took === 'nothing' && grip && carry.begin(grip, scaling.view)) {
        carrier = input.source;
      }
      const from = took === 'held' ? gripOf(input) : null;
      holdStart = from && heldId ? { since, at: from.position, id: heldId } : null;
    }
    if (carrier === input.source && !input.holding) {
      carry.end();
      carrier = null;
    }
    // Opening the hand throws what it held: in the dollhouse as far as the toss looks, and a
    // slow drift only puts it down (#184).
    if (!input.holding && before && holder === input.source) {
      // A quick pinch on placed furniture that hardly moved it is a tap: it is put down where
      // it was, and its menu opens (#202, #297).
      const start = holdStart;
      const here = gripOf(input)?.position;
      const tap = start !== null && here !== undefined && isTap(start.since, start.at, time, here);
      holdStart = null;
      pressBegan.delete(input.source);
      release(!tap);
      if (tap) openPointMenu(start.id, time);
    }
  }
  // A hand lost while it holds Hold to speak lets go of it (#204).
  if (speaking && !sample.inputs.some(input => input.source === speaking)) {
    speaking = null;
    dictationHeld = false;
    dictation.stop();
  }
  // The carried dollhouse follows its hand; two pinches scaling it, or the hand gone, end that.
  const carrierInput = sample.inputs.find(input => input.source === carrier);
  const carryGrip = carrierInput?.grip ?? null;
  if (carrier && (!carryGrip || scaling.scaling)) {
    carry.end();
    carrier = null;
  } else if (carryGrip) {
    scaling.view = carry.update(carryGrip);
    room?.setDollhouse(scaling.view);
  }
  const takingInput = taking ? sample.inputs.find(input => input.source === taking?.source) : undefined;
  if (taking && !takingInput) {
    taking = null;
  } else if (taking && takingInput?.pinchAt && takingInput.grip) {
    taking.last = { position: takingInput.pinchAt, orientation: takingInput.grip.orientation };
  }
  room?.showHeld(
    taking?.item ?? null,
    taking?.last ? { position: taking.last.position, yaw: yawOf(taking.last.orientation) } : null,
    scaling.view.scale,
  );
  const mine = ownHold();
  const holding = sample.inputs.find(input => input.source === holder);
  if (holder && !holding) release();
  const grip = holding && gripOf(holding);
  if (mine && grip && grabOffset && alignment) {
    // Steadied in a small room, then in room metres (#180, #184).
    const steady = smoother.smooth(grip.position, time, scaling.view.scale);
    const position = inRoom(alignment, steady);
    const orientation = turnInRoom(alignment, grip.orientation);
    const carried = grabbedPosition(position, orientation, grabOffset);
    room?.predict(mine.entity, carried);
    // A throw is the held point's own motion in room metres, wrist flick included, measured
    // without the smoothing's lag; its regression over 100 ms steadies it instead.
    const unsteadied = inRoom(alignment, grip.position);
    swing.add(grabbedPosition(unsteadied, orientation, grabOffset), performance.now());
    lastGripPose = { position, orientation };
    if (time - lastGrip >= GRIP_MS && client.sendGrip(mine.id, lastGripPose)) lastGrip = time;
  }

  // Rays: each controller's, a pinching hand's, and a pointing finger's.
  const drawn: DrawnRay[] = [];
  let aimed: string | null = null;
  for (const input of sample.inputs) {
    if (input.fingerRay) {
      if (!pointingSince.has(input.source)) pointingSince.set(input.source, time);
    } else {
      pointingSince.delete(input.source);
    }
    const pointing = input.fingerRay !== null && time - (pointingSince.get(input.source) ?? time) >= POINT_MS;
    const ray = pointing ? input.fingerRay : input.ray;
    if (!ray || (input.kind === 'hand' && !pointing && !input.holding)) continue;
    const { hit, blocked } = aimedAt(ray);
    aimed ??= hit;
    if (pointing) fingerAim.set(input.source, { movable: hit, object: pointedAt(ray), seen: time });
    // A pointing finger or a controller on an exit offers it (#282); not a hand already pinching.
    const onExit = (pointing || input.kind !== 'hand') && !holder ? exitAimedAt(ray) : null;
    if (onExit) exitOffer = { exit: onExit, seen: time };
    drawn.push({ ...ray, look: blocked ? 'blocked' : hit ? 'target' : 'miss' });
  }
  room?.showRays(drawn);
  if (exitOffer && time - exitOffer.seen > OFFER_GRACE_MS) exitOffer = null;
  room?.showExits(state?.room.exits ?? [], exitOffer?.exit ?? null, guidance()?.exit ?? null);
  showCue(sample.inputs, menu, leftHand?.source ?? null);
  room?.showRoute(guidance()?.route ?? null);
  // What a ray is on, else the object the gaze has rested on long enough to start a topic.
  const topic = rest.progress >= 1 ? rest.target : null;
  room?.showHighlight(mine ? null : aimed ?? topic);

  // The picture of a piece being made rides above the left hand, else the first one (#186).
  const carrying = sample.inputs.find(input => input.source.handedness === 'left') ?? sample.inputs[0];
  room?.placeCard(carrying?.pinchAt ?? carrying?.grip?.position ?? null, head?.position ?? null);

  // The dollhouse's walls are cut away where they would stand between the viewer and the room (#269).
  if (alignment && head) {
    const at = inRoom(alignment, head.position);
    room?.cutWalls([at.x, at.z]);
  } else {
    room?.cutWalls(null);
  }
  publishPresence(time);
  showHud(time, drawn.some(ray => ray.look === 'blocked'));
  if (performance.now() - lastReport >= REPORT_MS) report();
}

/**
 * At the fingertip of the hand that would pinch, what its pinch does now (#298): the right hand,
 * else any but the one under the wrist menu. Nothing while a hand holds, takes or scales.
 */
function showCue(inputs: readonly InputSample[], menu: WristMenu | null, wristHand: XRInputSource | null): void {
  const busy = holder || taking || carrier || scaling.scaling || resize.piece || speaking;
  const hand = busy ? undefined
    : inputs.find(input => input.source.handedness === 'right' && !input.holding)
      ?? inputs.find(input => input.source !== wristHand && !input.holding);
  const at = hand?.pinchAt ?? hand?.ray?.origin ?? null;
  if (!hand || !at) {
    room?.showCue(null);
    return;
  }
  // A pointing finger aims, as its pinch will take what it points at.
  const ray = hand.fingerRay ?? hand.ray;
  const aimed = aimedAt(ray).hit ? 'movable' : pointedAt(ray) ? 'object' : null;
  const onMenu = menu && hand.pinchAt ? wristChoice(menu, hand.pinchAt) : null;
  const onPointMenu = pointed && hand.pinchAt ? pointChoice(pointed.menu, hand.pinchAt) : null;
  // On a button, the button says what it does.
  const cue = onMenu?.kind === 'button' || onMenu?.kind === 'tab' || onPointMenu ? null : pinchCue({
    aligned: aligned() !== null,
    onPiece: onMenu?.kind === 'piece',
    onExit: exitOffer !== null && (hand.fingerRay !== null || hand.kind !== 'hand'),
    aimed,
    small: scaling.view.scale < 1,
  });
  room?.showCue(cue ? CUE_TEXT[cue] : null, at);
}

/** The exit a ray points at and when it last did (#282): "Exit · guide here" shows there. */
let exitOffer: { exit: string; seen: number } | null = null;

/** The exit the phone user is being guided to and their route, as Python keeps it (#281). */
const guidance = () => state?.room.guidance ?? null;

/** The exit a ray is on, in the dollhouse or the room; null without an aligned room. */
function exitAimedAt(ray: Ray): string | null {
  const alignment = aligned();
  const exits = state?.room.exits ?? [];
  if (!alignment || exits.length === 0) return null;
  const hit = exitAlongRay(
    exits, inRoom(alignment, ray.origin), directionInRoom(alignment, ray.direction), RAY_REACH_METERS / scaling.view.scale);
  return hit?.id ?? null;
}

/** Guides the phone user out through an exit, or stops guiding with null (#282). */
function chooseExit(exit: string | null, time: number): void {
  const version = state?.room.room_version;
  if (version === null || version === undefined || !client.sendGuideExit(version, exit)) return;
  gesture(exit ? `Guiding the phone user to ${exitName(state?.room.exits ?? [], exit)}` : 'Guiding stopped', time);
}

function publishPresence(time: number): void {
  if (!connected) return;
  const alignment = aligned();
  let presence: PresenceInput | null = null;
  if (xrActive && head && alignment) {
    presence = {
      tracking_status: 'tracked',
      position: roomPoint(alignment, head.position),
      heading: yawOf(roomOrientation(alignment, head.orientation)),
    };
  }
  if (!presence) {
    if (presenceSent) presenceSent = !client.sendPresence({ tracking_status: 'inactive', position: null, heading: null });
    return;
  }
  if (time - lastPresence < PRESENCE_MS || !client.sendPresence(presence)) return;
  lastPresence = time;
  presenceSent = true;
}

function showHud(time: number, blocked: boolean): void {
  const held = state?.manipulation ?? null;
  if (gestureLine && time > gestureLine.until) gestureLine = null;
  const resizing = entities().find(entity => entity.id === resize.piece)?.label ?? null;
  const text = pauseNotice
    // A mode says how to leave it (#298).
    ?? modeBanner({ resizing, touchingFloor })
    ?? (scaling.scaling ? `Room at ${scaleLabel(scaling.view.scale)} · let go to keep this size` : null)
    ?? (carrier ? 'Carrying the room · let go to leave it here' : null)
    ?? (taking ? `${taking.item.name} · let go over the dollhouse to place it` : null)
    ?? (blocked ? BLOCKED : null)
    ?? (held?.owner === 'mobile_master' ? `Phone is holding ${label(held.entity)}` : null)
    ?? (held?.owner === 'vr_solver' ? `Holding ${label(held.entity)} · let go to put it down` : null)
    ?? gestureLine?.text
    ?? (aligned() ? null : 'Stand where you like, then press A or pinch to line up')
    // A change in the call shows for a moment; being muted stays, so nobody talks to no one.
    // It names the way to unmute for what is in use now: hands, or controllers.
    ?? (voice.status.muted ? voiceNote(voice.status, 'the phone', unmuteHint(inputMode())) : null)
    ?? (voiceSaid && time <= voiceSaid.until ? voiceSaid.text : null)
    // While guiding, how far the phone user has to go, until they are out (#284).
    ?? guidingLine(guidance(), state?.room.exits ?? []);
  hud.show(text, text === gestureLine?.text || (text === voiceSaid?.text && voice.status.phase === 'connected' && !voice.status.muted));
}

async function start(): Promise<void> {
  try {
    world = await World.create(sceneElement, {
      // The page offers VR from its own button, once connected.
      xr: {
        offer: 'none',
        // The real floor where the headset knows it (#207); `local`, whose origin is the eyes,
        // where it doesn't.
        referenceSpace: { type: ReferenceSpaceType.LocalFloor, fallbackOrder: [ReferenceSpaceType.Local] },
        features: { handTracking: true },
      },
      render: { near: 0.01, far: 100, camera: { position: [0, 1.5, 0], lookAt: [0, 1.1, -1.2] } },
      // No locomotion: the player rig stays where the `local` space puts it, so head poses in
      // that space are where the room's alignment expects them.
      features: { locomotion: false, grabbing: false, spatialUI: false },
    });
  } catch {
    showError('The 3D view could not start. Enable WebGL/hardware acceleration and reload.');
    return;
  }
  // One three.js copy draws everything on this page (vite.quest.config.ts); its types differ only in version.
  const scene = world.scene as unknown as THREE.Scene;
  const renderer = world.renderer as unknown as THREE.WebGLRenderer;
  const head = world.camera as unknown as THREE.Camera;
  room = new QuestRoom(scene, renderer, sceneElement, head);
  head.add(hud.sprite);
  if (state) applyState(state);
  world.onXRFrame((xrFrame, _delta, time) => frame(xrFrame, time * 1000));
  const onPage = () => {
    if (!xrActive) glide();
    requestAnimationFrame(onPage);
  };
  requestAnimationFrame(onPage);
  renderer.xr.addEventListener('sessionstart', () => {
    xrActive = true;
    // A new session has a new `local` origin, so an alignment saved before is in the wrong place.
    client.sendClearAlignment();
    onFloor = false;
    room?.setPresenting(true);
    const session = renderer.xr.getSession();
    // IWSDK takes `local-floor` whenever the session supports it, so asking tells which it took.
    void session?.requestReferenceSpace('local-floor').then(() => {
      onFloor = true;
      room?.setPresenting(xrActive, true);
      room?.setFloor(floorNow());
      report();
    }, () => undefined);
    if (!PINCH_FROM_JOINTS) {
      session?.addEventListener('selectstart', event => { if (event.inputSource.hand) pinching.add(event.inputSource); });
      session?.addEventListener('selectend', event => { pinching.delete(event.inputSource); });
    }
    session?.addEventListener('inputsourceschange', () => { controls(); report(); });
    // three.js has the reference space before it says the session started.
    world?.xrReferenceSpace?.addEventListener('reset', () => {
      calibrationNow = null;
      pause('reset');
    });
    controls();
  });
  renderer.xr.addEventListener('sessionend', () => {
    xrActive = false;
    pinching.clear();
    pause('ended');
    room?.setPresenting(false);
    room?.showRays([]);
    room?.showCue(null);
    room?.showPointMenu(null);
    pointed = null;
    hud.show(null);
    controls();
    report();
  });
  xrSupported = Boolean(isSecureContext && await navigator.xr?.isSessionSupported('immersive-vr').catch(() => false));
  controls();
  report();
}

connectButton.addEventListener('click', () => {
  busy = true;
  showError(null);
  controls();
  wantConnected = true;
  void joinSession().catch(error => {
    stopRejoining();
    showError(error instanceof Error ? error.message : 'Unable to connect. Try again.');
  }).finally(() => {
    busy = false;
    controls();
  });
});
disconnectButton.addEventListener('click', () => {
  stopRejoining();
  client.leave();
  world?.exitXR();
});
// Asked inside the button press: the browser allows VR only from a person's tap.
enterButton.addEventListener('click', () => world?.launchXR());

controls();
void start();
