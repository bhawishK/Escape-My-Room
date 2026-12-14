"""One shared room for the connected phone and VR prototype."""

import asyncio
import math
import time
from collections.abc import Callable, Coroutine
from dataclasses import dataclass, field
from typing import Any, Literal

from fastapi import WebSocket

from backend.alignment import Alignment
from backend.delivery import Outbox
from backend.furniture import (
    CatalogueItem,
    distance_to,
    free_spot,
    furniture_entity,
    kept_on,
    on_floor,
    overlapping,
    support_under,
)
from backend.grab import grab_offset, grabbed_point, normalize
from backend.guidance import Guidance
from backend.hazard_generation import HazardAsset
from backend.physics import PhysicsWorker
from backend.prepared_room import (
    FRAME,
    QUATERNION_ORDER,
    UNITS,
    EntitySize,
    RoomLandmark,
    RoomMap,
    Rotation,
    SceneEntity,
    SplatPlacement,
    floor_bounds,
    floor_top,
)
from backend.protocol import (
    MarkerState,
    PoseMessage,
    Position,
    PresenceMessage,
    PresenceState,
    Role,
    Velocity,
)
from backend.room_exits import RoomExit
from backend.room_walls import WallSegment

# A tracked participant who stops sending is marked stale after this long. The last place stays.
PRESENCE_STALE_AFTER = 1.5

# A room holds at most this many placed pieces (#181), so a stuck client can't fill it without end.
MAX_FURNITURE = 24
# Hazards in the room at once (#229), and how far ahead of the asking a start is set, so both
# devices have the first frames before it plays.
MAX_HAZARDS = 4
HAZARD_START_LEAD_SECONDS = 1.0


@dataclass
class Drill:
    """The drill being prepared or ready (#234): on which object, what happens to it, the job
    making its fire (if one is being made) and its hazard in the room once there."""

    # A room object's id; or, for a new object (#233), its description and where it stands.
    entity: str | None
    hazard: str
    state: Literal["preparing", "ready", "failed"]
    job: str | None = None
    hazard_id: str | None = None
    error: str | None = None
    description: str | None = None
    at: tuple[float, float] | None = None
    # A new object's body, placed as furniture under its fire (#233).
    body_entity: str | None = None

    def wire(self, role: Role) -> dict[str, Any]:
        # The phone learns that a drill is coming, never what it will be.
        if role == "mobile_master":
            return {"state": self.state}
        return {
            "entity": self.entity,
            "description": self.description,
            "hazard": self.hazard,
            "state": self.state,
            "job": self.job,
            "hazard_id": self.hazard_id,
            "error": self.error,
            # Where a new object will stand, then which object it is once placed, so the headset
            # shows its status there (#379).
            "at": list(self.at) if self.at is not None else None,
            "body_entity": self.body_entity,
        }


@dataclass
class SessionHazard:
    """A finished hazard in the room (#229): its frames, where they go and the object they hide,
    and, while it plays, when it started (milliseconds on the server's clock)."""

    id: str
    asset: HazardAsset
    started_at: float | None = None
    # A new object's fire is made at the room's origin and moved to where its body stands (#233),
    # hiding that body while it plays.
    offset: tuple[float, float] = (0.0, 0.0)
    hide: str | None = None
    # Put out by the occupant (#348): stopped, and its object stays hidden, burnt.
    out: bool = False

    def wire(self) -> dict[str, Any]:
        asset = self.asset
        placement = asset.placement
        if placement is not None and self.offset != (0.0, 0.0):
            x, y, z = placement.position
            placement = placement.model_copy(
                update={"position": (x + self.offset[0], y, z + self.offset[1]), "hide": self.hide}
            )
        elif placement is not None and self.hide is not None:
            placement = placement.model_copy(update={"hide": self.hide})
        return {
            "id": self.id,
            "asset": asset.id,
            "hazard": asset.hazard,
            "frames": asset.frames,
            "frames_per_second": asset.frames_per_second,
            "frame_url": asset.frame_url,
            "seconds": asset.seconds,
            "loops": asset.loops,
            "placement": placement.model_dump() if placement is not None else None,
            "hide": placement.hide if placement is not None else None,
            "playing": self.started_at is not None,
            "out": self.out,
            "started_at": self.started_at,
        }


# The commander is offered a verdict (#348) when the occupant carries one of these this close to
# a burning object's box, in metres, until it is further than the second.
FIRE_FIGHTING = {"fire_extinguisher", "fire_blanket"}
OFFER_METRES = 1.5
OFFER_LEAVE_METRES = 2.0

# A placed piece is resized to between these times its catalogue size (#202).
SMALLEST_SCALE = 0.25
LARGEST_SCALE = 3.0

# A carried object sits where the screen's centre meets the floor, no nearer or further than this.
CARRY_NEAREST = 0.3
CARRY_FARTHEST = 4.0
# An object physics has this far below the floor got out of the room and is put back (#213).
FALLEN_BELOW = 1.0
# The physics status before the server has started its worker: a worker not yet started.
NO_PHYSICS = PhysicsWorker(lambda: None).status()


@dataclass
class Manipulation:
    """One hold. The phone aims across the floor; the headset keeps the object on its grip."""

    id: int
    entity: str
    owner: Role
    # The floor height the object rested at when the phone picked it up.
    rest_y: float
    # The pose or grip sequence of the latest movement applied, or None before the first.
    sequence: int | None = None
    # Box position in the headset grip's local frame. None for a phone hold.
    offset: tuple[float, float, float] | None = None
    # Where the phone has carried it lately, with when (#219): its speed at let-go throws it.
    track: list[tuple[float, float, float, float]] = field(
        default_factory=lambda: list[tuple[float, float, float, float]]()
    )


# The phone throws (#219) at the speed it carried the object over this last stretch, if at least
# THROW_MIN_SPEED: slower, the object just falls where it is let go. Physics caps the speed.
THROW_WINDOW_SECONDS = 0.15
THROW_MIN_SPEED = 0.3


def phone_throw(track: list[tuple[float, float, float, float]], now: float) -> Velocity | None:
    """The carried object's velocity over the last THROW_WINDOW_SECONDS, from where the phone put
    it; None when it was still or slow, or nothing recent is known."""
    recent = [point for point in track if now - point[0] <= THROW_WINDOW_SECONDS]
    if len(recent) < 2:
        return None
    (t0, x0, _, z0), (t1, x1, _, z1) = recent[0], recent[-1]
    if t1 - t0 <= 1e-3:
        return None
    vx, vz = (x1 - x0) / (t1 - t0), (z1 - z0) / (t1 - t0)
    if math.hypot(vx, vz) < THROW_MIN_SPEED:
        return None
    return Velocity(x=vx, y=0.0, z=vz)


def in_room(
    entity: SceneEntity,
    where: tuple[float, float, float],
    entities: list[SceneEntity],
    floor_level: bool = True,
) -> Position:
    """`where` for the entity's bottom centre, kept in the room: whole on the floor's rectangle
    and, with `floor_level`, no lower than its top. Any place for a room without a floor, within
    the protocol's ±100 m."""
    x, y, z = where
    bounds = floor_bounds(entities)
    if bounds is not None:
        margin = max(entity.size.width, entity.size.depth) / 2
        min_x, max_x, min_z, max_z = bounds
        x = max(min_x + margin, min(max_x - margin, x))
        z = max(min_z + margin, min(max_z - margin, z))
    floor = floor_top(entities) if floor_level else None
    if floor is not None:
        y = max(floor, y)

    def bounded(value: float) -> float:
        return max(-100, min(100, value))

    return Position(x=bounded(x), y=bounded(y), z=bounded(z))


@dataclass
class PrototypeRoom:
    sockets: dict[Role, WebSocket] = field(default_factory=lambda: dict[Role, WebSocket]())
    # Each connected device's outbox, which shared state is published to.
    outboxes: dict[Role, Outbox] = field(default_factory=lambda: dict[Role, Outbox]())
    # Seconds every delivery is held back, to reproduce a slow network on purpose; 0 normally.
    delivery_delay: float = 0.0
    revision: int = 0
    marker: MarkerState = field(default_factory=MarkerState)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    entities: list[SceneEntity] = field(default_factory=lambda: list[SceneEntity]())
    room_version: int | None = None
    # The Gaussian splat drawn as the room's look, when the prepared room has one.
    splat_url: str | None = None
    # A lighter copy for phones, or None when phones draw the full one.
    splat_phone_url: str | None = None
    # The room seen from above (#124).
    map: RoomMap | None = None
    # Objects the phone can calibrate by (#120).
    landmarks: list[RoomLandmark] = field(default_factory=lambda: list[RoomLandmark]())
    # The room's walls from its layout, for the dollhouse (#269).
    walls: list[WallSegment] = field(default_factory=lambda: list[WallSegment]())
    # The room's doors and windows, each with an anchor on the floor inside it (#280).
    exits: list[RoomExit] = field(default_factory=lambda: list[RoomExit]())
    # The exit the commander chose and the occupant's route to it (#281); None until one is chosen.
    guidance: Guidance | None = None
    guidance_timer: asyncio.TimerHandle | None = None
    # Told each time the route or its status changes, to log it (#284).
    guidance_changed: Callable[[dict[str, Any]], None] | None = None
    splat_placement: SplatPlacement | None = None
    load_error: str | None = None
    loaded_versions: dict[Role, int | None] = field(
        default_factory=lambda: {"mobile_master": None, "vr_solver": None}
    )
    # The phone's private selection; it is never part of the shared snapshot.
    selection: str | None = None
    # The one hold in progress, shared with both devices; its id counts up across holds.
    manipulation: Manipulation | None = None
    manipulation_count: int = 0
    # Told of each hold that starts ("picked_up") or ends ("put_down") by any path (#347).
    hold_changed: Callable[[str, Manipulation], None] | None = None
    # Placed furniture is numbered furniture_1, furniture_2, ... and a number is never reused.
    furniture_count: int = 0
    # Counts pieces added to the catalogue, so pages reload it when one is made (#187).
    catalogue_version: int = 0
    # Hazards in the room (#229), numbered hazard_1, hazard_2, ... never reused.
    hazards: list[SessionHazard] = field(default_factory=lambda: list[SessionHazard]())
    hazard_count: int = 0
    # The drill being prepared or ready (#234), if any.
    drill: Drill | None = None
    # A fire the occupant brought the extinguisher or blanket to, offered to the commander, and
    # the last verdict given (#348); the fires a verdict was given on aren't offered again.
    verdict_offer: dict[str, str] | None = None
    verdict: dict[str, str] | None = None
    verdicts_given: set[str] = field(default_factory=lambda: set[str]())
    # Whether both devices draw the room's smoke (#401); the headset page turns it off and on.
    smoke: bool = True
    alignment: dict[Role, Alignment] = field(
        default_factory=lambda: {
            "mobile_master": Alignment(),
            "vr_solver": Alignment(),
        }
    )
    presence: dict[Role, PresenceState] = field(
        default_factory=lambda: {
            "mobile_master": PresenceState(),
            "vr_solver": PresenceState(),
        }
    )
    presence_seen: dict[Role, float] = field(default_factory=dict)
    # One timer per role, armed only while that person is tracked.
    presence_timers: dict[Role, asyncio.TimerHandle] = field(default_factory=dict)
    # The server's one physics simulation (#159), or None before the server has started it.
    physics: PhysicsWorker | None = None
    # Who has a microphone open for the voice call (#13). Never touches an object or a hold.
    voice_ready: dict[Role, bool] = field(
        default_factory=lambda: {"mobile_master": False, "vr_solver": False}
    )
    # Who has muted their microphone while staying in the call. Starting voice starts unmuted.
    voice_muted: dict[Role, bool] = field(
        default_factory=lambda: {"mobile_master": False, "vr_solver": False}
    )
    # Counts each time a role becomes ready. Devices are sent only the newest state, so a quick
    # stop and start can pass unseen; a new number tells the other device to set the call up again.
    voice_sessions: dict[Role, int] = field(
        default_factory=lambda: {"mobile_master": 0, "vr_solver": 0}
    )
    # Work started from callbacks, held until it has run: physics news, catalogue news.
    background_tasks: set[asyncio.Task[None]] = field(
        default_factory=lambda: set[asyncio.Task[None]]()
    )

    def snapshot(self) -> dict[str, Any]:
        available = self.load_error is None and self.room_version is not None
        return {
            "revision": self.revision,
            # The server's clock when this state was made, for devices to set theirs against it
            # (a hazard's start time is on it, #229).
            "server_time_ms": round(time.time() * 1000),
            "mobile_connected": "mobile_master" in self.sockets,
            "catalogue_version": self.catalogue_version,
            "vr_connected": "vr_solver" in self.sockets,
            # Recorded with motion measurements, so each is read against its network conditions.
            "delivery": {"simulated_delay_ms": round(self.delivery_delay * 1000)},
            "marker": self.marker.model_dump(),
            "participants": {role: value.model_dump() for role, value in self.presence.items()},
            "alignment": {role: value.model_dump() for role, value in self.alignment.items()},
            "physics": NO_PHYSICS if self.physics is None else self.physics.status(),
            "voice": {
                role: {
                    "ready": ready,
                    "session": self.voice_sessions[role],
                    "muted": self.voice_muted[role],
                }
                for role, ready in self.voice_ready.items()
            },
            "manipulation": None
            if self.manipulation is None
            else {
                "id": self.manipulation.id,
                "entity": self.manipulation.entity,
                "owner": self.manipulation.owner,
                "sequence": self.manipulation.sequence,
            },
            "room": {
                "available": available,
                "room_version": self.room_version,
                "units": UNITS if available else None,
                "frame": FRAME if available else None,
                "quaternion_order": QUATERNION_ORDER if available else None,
                "error": self.load_error,
                "entities": [entity.model_dump() for entity in self.entities],
                "splat_url": self.splat_url if available else None,
                "splat_phone_url": self.splat_phone_url if available else None,
                "landmarks": [mark.model_dump() for mark in self.landmarks] if available else [],
                "map": self.map.model_dump() if available and self.map else None,
                "splat_placement": self.splat_placement.model_dump()
                if available and self.splat_placement is not None
                else None,
                "loaded_by": dict(self.loaded_versions),
                "hazards": [hazard.wire() for hazard in self.hazards] if available else [],
                "walls": [wall.model_dump() for wall in self.walls] if available else [],
                "exits": [exit_.model_dump() for exit_ in self.exits] if available else [],
                "guidance": self.guidance.wire() if available and self.guidance else None,
                "verdict_offer": self.verdict_offer if available else None,
                "verdict": self.verdict if available else None,
                "smoke": self.smoke,
            },
        }

    def accept_room_version(self, role: Role, version: int) -> str:
        if self.load_error is not None or self.room_version is None:
            return "unavailable"
        if version != self.room_version:
            return "mismatch"
        self.loaded_versions[role] = version
        self.revision += 1
        return "ok"

    def move_entity(self, entity_id: str, position: Position) -> str:
        if self.load_error is not None or self.room_version is None:
            return "unavailable"
        for entity in self.entities:
            if entity.id == entity_id:
                if entity.kind != "movable":
                    return "static"
                if self.manipulation is not None and self.manipulation.entity == entity_id:
                    return "controlled"
                entity.position = position
                if self.physics is not None:
                    self.physics.place(entity)
                self.revision += 1
                return "ok"
        return "unknown"

    def add_furniture(
        self, room_version: int, item: CatalogueItem | None, position: Position, yaw: float
    ) -> str:
        """Place a catalogue piece (#181). It starts no lower than the floor, and physics drops
        it there from higher up."""
        if self.load_error is not None or self.room_version is None:
            return "unavailable"
        if room_version != self.room_version:
            return "mismatch"
        if item is None:
            return "unknown_item"
        if sum(1 for entity in self.entities if entity.furniture) >= MAX_FURNITURE:
            return "too_many"
        start = on_floor(self.entities, position, item.size, yaw)
        if start is None:
            return "outside"
        entity = furniture_entity(f"furniture_{self.furniture_count + 1}", item, start, yaw)
        if item.role == "safety":
            # Safety equipment (#346) stands where it is put: on the object under it, which is
            # made solid so physics holds it there, or on the floor.
            support = support_under(self.entities, position)
            spot = start
            if support is not None:
                spot = kept_on(support, start, item.size, yaw)
                if support.kind != "movable" and not support.solid:
                    support.solid = True
                    if self.physics is not None:
                        self.physics.add(support)
        else:
            # Placed on another piece, it goes beside it instead of being shoved out by physics.
            spot = free_spot(entity, start, self.entities)
        if spot is None:
            return "no_room"
        self.furniture_count += 1
        entity.position = spot
        self.entities.append(entity)
        if self.physics is not None:
            self.physics.add(entity)
        self.revision += 1
        return "ok"

    def resize_furniture(
        self, role: Role, room_version: int, entity_id: str, scale: float, final: bool
    ) -> str:
        """Resize a placed piece evenly to `scale` times its catalogue size (#202), standing where
        it stands. Physics gets it at its new size. When the resize ends, a piece grown into
        another is put beside it, as a drop is. A piece the other person holds stays as it is."""
        if self.load_error is not None or self.room_version is None:
            return "unavailable"
        if room_version != self.room_version:
            return "mismatch"
        entity = next((entity for entity in self.entities if entity.id == entity_id), None)
        if entity is None:
            return "unknown"
        if not entity.furniture:
            return "not_furniture"
        held = self.manipulation
        if held is not None and held.entity == entity_id and held.owner != role:
            return "controlled_by_other"
        scale = max(SMALLEST_SCALE, min(LARGEST_SCALE, scale))
        change = scale / entity.scale
        size = entity.size
        entity.size = EntitySize(
            width=size.width * change, height=size.height * change, depth=size.depth * change
        )
        entity.scale = scale
        if final and overlapping(entity, entity.position, self.entities):
            spot = free_spot(entity, entity.position, self.entities)
            if spot is not None:
                entity.position = spot
        if self.physics is not None:
            # A body's size is fixed, so it is taken out and put back at the new size.
            self.physics.remove(entity_id)
            self.physics.add(entity)
            if held is not None and held.entity == entity_id:
                self.physics.hold(entity_id)
        self.revision += 1
        return "ok"

    def remove_furniture(self, role: Role, room_version: int, entity_id: str) -> str:
        """Take a placed piece away (#183): from the room, the phone's selection and physics. A
        piece the other person holds stays; one this person holds is let go of and taken."""
        if self.load_error is not None or self.room_version is None:
            return "unavailable"
        if room_version != self.room_version:
            return "mismatch"
        entity = next((entity for entity in self.entities if entity.id == entity_id), None)
        if entity is None:
            return "unknown"
        if not entity.furniture:
            return "not_furniture"
        held = self.manipulation
        if held is not None and held.entity == entity_id:
            if held.owner != role:
                return "controlled_by_other"
            self.manipulation = None
        if self.selection == entity_id:
            self.selection = None
        self.entities.remove(entity)
        if self.physics is not None:
            self.physics.remove(entity_id)
        self.revision += 1
        return "ok"

    def drill_ready(
        self, asset: HazardAsset, offset: tuple[float, float] = (0.0, 0.0), hide: str | None = None
    ) -> str:
        """The drill's fire is made or found: it goes into the room, stopped."""
        drill = self.drill
        if drill is None or self.room_version is None:
            return "unknown"
        result = self.add_hazard(self.room_version, asset, offset, hide)
        if result != "ok":
            drill.state, drill.error = "failed", "The fire couldn't be put into the room."
            return result
        drill.state, drill.job, drill.hazard_id = "ready", None, self.hazards[-1].id
        return "ok"

    def drop_drill(self) -> str | None:
        """Calls the drill off: its fire leaves the room. Returns the job to stop, if any."""
        drill = self.drill
        if drill is None:
            return None
        self.hazards = [hazard for hazard in self.hazards if hazard.id != drill.hazard_id]
        # A new object's body goes with it (#233).
        body = next((e for e in self.entities if e.id == drill.body_entity), None)
        if body is not None:
            self.entities.remove(body)
            if self.physics is not None:
                self.physics.remove(body.id)
        self.drill = None
        self.revision += 1
        return drill.job if drill.state == "preparing" else None

    def add_hazard(
        self,
        room_version: int,
        asset: HazardAsset | None,
        offset: tuple[float, float] = (0.0, 0.0),
        hide: str | None = None,
    ) -> str:
        """Put a finished hazard into the room, stopped (#229)."""
        if self.load_error is not None or self.room_version is None:
            return "unavailable"
        if room_version != self.room_version:
            return "mismatch"
        if asset is None or asset.placement is None:
            return "unknown"
        if len(self.hazards) >= MAX_HAZARDS:
            return "too_many"
        self.hazard_count += 1
        self.hazards.append(
            SessionHazard(id=f"hazard_{self.hazard_count}", asset=asset, offset=offset, hide=hide)
        )
        self.revision += 1
        return "ok"

    def control_hazard(
        self,
        room_version: int,
        hazard_id: str,
        action: Literal["start_hazard", "stop_hazard", "remove_hazard"],
        now_ms: float | None = None,
    ) -> str:
        """Start a hazard a moment ahead on the server's clock, the same for both devices; stop
        it; or take it away (#229)."""
        if self.load_error is not None or self.room_version is None:
            return "unavailable"
        if room_version != self.room_version:
            return "mismatch"
        hazard = next((hazard for hazard in self.hazards if hazard.id == hazard_id), None)
        if hazard is None:
            return "unknown"
        if action == "start_hazard":
            now = time.time() * 1000 if now_ms is None else now_ms
            hazard.started_at = round(now + HAZARD_START_LEAD_SECONDS * 1000)
            # A fire lit again is a new fire to fight (#348).
            hazard.out = False
            self.verdicts_given.discard(hazard.id)
            if self.verdict is not None and self.verdict["hazard"] == hazard.id:
                self.verdict = None
        elif action == "stop_hazard":
            hazard.started_at = None
        else:
            self.hazards.remove(hazard)
        self.revision += 1
        return "ok"

    def accept_alignment(self, role: Role, yaw: float, origin: Position) -> str:
        if self.load_error is not None or self.room_version is None:
            return "unavailable"
        self.alignment[role] = Alignment(status="aligned", yaw=yaw, origin=origin)
        self.revision += 1
        return "ok"

    def clear_alignment(self, role: Role) -> None:
        """Drop a device's alignment after its reference space resets or its VR session ends."""
        self.alignment[role] = Alignment()
        self.revision += 1

    def set_voice_ready(self, role: Role, ready: bool) -> bool:
        """Record whether a device is ready to talk. Returns whether anything changed."""
        if self.voice_ready[role] == ready:
            return False
        self.voice_ready[role] = ready
        self.voice_muted[role] = False
        if ready:
            self.voice_sessions[role] += 1
        self.revision += 1
        return True

    def stop_voice(self, role: Role) -> None:
        """A device that left, or was replaced by a new page, has no microphone open."""
        self.voice_ready[role] = False
        self.voice_muted[role] = False

    def set_voice_muted(self, role: Role, muted: bool) -> str:
        """Record a mute. Only a device that has started voice has a microphone to mute."""
        if not self.voice_ready[role]:
            return "not_ready"
        if self.voice_muted[role] != muted:
            self.voice_muted[role] = muted
            self.revision += 1
        return "ok"

    def voice_refusal(self, role: Role) -> str | None:
        """Why a call set-up message from this role can't be passed on, or None when it can."""
        other: Role = "vr_solver" if role == "mobile_master" else "mobile_master"
        if not self.voice_ready[role]:
            return "not_ready"
        if other not in self.outboxes:
            return "peer_gone"
        if not self.voice_ready[other]:
            return "peer_not_ready"
        return None

    def select(
        self, room_version: int, entity_id: str | None
    ) -> Literal["ok", "unavailable", "mismatch", "unknown", "not_selectable", "held"]:
        """Choose the phone's selection; anything but "ok" leaves the current one in place."""
        if self.load_error is not None or self.room_version is None:
            return "unavailable"
        if room_version != self.room_version:
            return "mismatch"
        if self.manipulation is not None:
            return "held"
        if entity_id is not None:
            entity = next((entity for entity in self.entities if entity.id == entity_id), None)
            if entity is None:
                return "unknown"
            if entity.kind != "movable" or not entity.selectable:
                return "not_selectable"
        self.selection = entity_id
        return "ok"

    def acquire(
        self,
        role: Role,
        room_version: int,
        entity_id: str,
        grip: tuple[Position, tuple[float, float, float, float]] | None = None,
    ) -> Literal[
        "ok",
        "unavailable",
        "mismatch",
        "not_selected",
        "not_tracked",
        "already_held",
        "controlled_by_other",
        "unknown",
        "not_selectable",
        "no_grip",
    ]:
        """The phone aims its selection. The headset grabs without moving the object."""
        if self.load_error is not None or self.room_version is None:
            return "unavailable"
        if room_version != self.room_version:
            return "mismatch"
        held = self.manipulation
        if held is not None:
            return "already_held" if held.owner == role else "controlled_by_other"
        if role == "vr_solver":
            return self.acquire_grip(entity_id, grip)
        if self.selection is None or entity_id != self.selection:
            return "not_selected"
        if self.marker.tracking_status != "tracked" or self.marker.position is None:
            return "not_tracked"
        self.manipulation_count += 1
        self.manipulation = Manipulation(
            id=self.manipulation_count,
            entity=entity_id,
            owner="mobile_master",
            rest_y=self.carry_height(entity_id),
        )
        if self.physics is not None:
            self.physics.hold(entity_id)
        self.carry()
        self.revision += 1
        self.tell_hold("picked_up")
        return "ok"

    def carry_height(self, entity_id: str) -> float:
        """The height the phone carries an object at: where it rests, or the floor's height if
        physics is moving it, as when the phone catches a falling object (#163). The phone carries
        on the floor, so a box caught as it falls toward a raised surface is carried on the floor
        too. Read before the hold, which takes the object out of physics' moving list."""
        resting = self.entity(entity_id).position.y
        if self.physics is None or not self.physics.is_moving(entity_id):
            return resting
        floor = floor_top(self.entities)
        return resting if floor is None else floor

    def acquire_grip(
        self,
        entity_id: str,
        grip: tuple[Position, tuple[float, float, float, float]] | None,
    ) -> Literal["ok", "unknown", "not_selectable", "no_grip"]:
        entity = next((entity for entity in self.entities if entity.id == entity_id), None)
        if entity is None:
            return "unknown"
        if entity.kind != "movable" or not entity.selectable:
            return "not_selectable"
        if grip is None:
            return "no_grip"
        orientation = normalize(grip[1])
        if orientation is None:
            return "no_grip"
        place = entity.position
        self.manipulation_count += 1
        self.manipulation = Manipulation(
            id=self.manipulation_count,
            entity=entity_id,
            owner="vr_solver",
            rest_y=place.y,
            offset=grab_offset(
                (grip[0].x, grip[0].y, grip[0].z),
                orientation,
                (place.x, place.y, place.z),
            ),
        )
        if self.physics is not None:
            self.physics.hold(entity_id)
        self.revision += 1
        self.tell_hold("picked_up")
        return "ok"

    def accept_grip(
        self,
        role: Role,
        manipulation_id: int,
        sequence: int,
        position: Position,
        orientation: tuple[float, float, float, float],
    ) -> Literal["ok", "stale", "controlled_by_other", "no_grip"]:
        """Move the headset's object with its grip. Anyone else's grip is refused."""
        held = self.manipulation
        if held is None or held.id != manipulation_id:
            return "stale"
        if held.owner != role or held.offset is None:
            return "controlled_by_other"
        unit = normalize(orientation)
        if unit is None:
            return "no_grip"
        point = grabbed_point((position.x, position.y, position.z), unit, held.offset)

        def bounded(value: float) -> float:
            return max(-100, min(100, value))

        self.entity(held.entity).position = Position(
            x=bounded(point[0]), y=bounded(point[1]), z=bounded(point[2])
        )
        held.sequence = sequence
        self.revision += 1
        return "ok"

    def release(
        self,
        role: Role,
        manipulation_id: int,
        velocity: Velocity | None = None,
    ) -> Literal["ok", "stale", "controlled_by_other"]:
        """The holder lets go, throwing it if the headset sent its velocity (#162). The other
        person cannot end the hold or take the object."""
        if self.manipulation is None or self.manipulation.id != manipulation_id:
            return "stale"
        if self.manipulation.owner != role:
            return "controlled_by_other"
        if role == "mobile_master":
            # The phone throws at the speed it was carrying the object (#219), only when it lets
            # go: lost tracking or leaving drops the object where it is.
            velocity = phone_throw(self.manipulation.track, time.monotonic())
        self.drop(velocity)
        self.revision += 1
        return "ok"

    async def broadcast(self, exclude: WebSocket | None = None) -> None:
        """Hand the newest state to each device's outbox; no device waits on another's network."""
        self.refresh_guidance()
        self.refresh_verdict_offer()
        state = self.snapshot()
        for role, outbox in list(self.outboxes.items()):
            if outbox.socket is not exclude:
                outbox.publish(self.for_role(state, role))

    def for_role(self, state: dict[str, Any], role: Role) -> dict[str, Any]:
        """The state as `role` sees it: only the drill differs (#234)."""
        return state | {"drill": None if self.drill is None else self.drill.wire(role)}

    def choose_exit(self, exit_id: str | None) -> Literal["ok", "unknown_exit"]:
        """Guide the occupant to one of the room's exits (#281), or stop guiding with None."""
        if exit_id is None:
            self.guidance = None
        else:
            chosen = next((exit_ for exit_ in self.exits if exit_.id == exit_id), None)
            if chosen is None:
                return "unknown_exit"
            if self.guidance is None or self.guidance.exit.id != exit_id:
                self.guidance = Guidance(exit=chosen)
        self.revision += 1
        return "ok"

    def fires(self) -> set[str]:
        """The room objects on fire now: those hidden by a playing hazard (#229)."""
        hidden = (hazard.wire()["hide"] for hazard in self.hazards if hazard.started_at is not None)
        return {entity for entity in hidden if isinstance(entity, str)}

    def refresh_verdict_offer(self) -> None:
        """Offer the commander a verdict (#348) while the phone carries the extinguisher or blanket
        within OFFER_METRES of a burning object. The offer stays until the occupant moves more
        than OFFER_LEAVE_METRES from it (the item while carried, which is held out ahead of the
        phone; the phone once it is put down), or the fire stops."""
        offer = self.verdict_offer
        if offer is not None:
            hazard = next((h for h in self.hazards if h.id == offer["hazard"]), None)
            if hazard is None or hazard.started_at is None:
                self.verdict_offer = None
                return
            held = self.manipulation
            carried = held is not None and held.entity == offer["entity"]
            burning = self.find(self.burning(hazard))
            item = self.find(offer["entity"])
            phone = self.marker.position if self.marker.tracking_status == "tracked" else None
            if carried and item is not None:
                at = (item.position.x, item.position.z)
            elif phone is not None:
                at = (phone.x, phone.z)
            else:
                return
            if burning is None or distance_to(burning, *at) > OFFER_LEAVE_METRES:
                self.verdict_offer = None
            return
        held = self.manipulation
        if held is None or held.owner != "mobile_master":
            return
        item = self.find(held.entity)
        if item is None or item.furniture not in FIRE_FIGHTING:
            return
        for hazard in self.hazards:
            if hazard.started_at is None or hazard.id in self.verdicts_given:
                continue
            away = self.fire_distance(hazard, item)
            if away is not None and away <= OFFER_METRES:
                self.verdict_offer = {
                    "hazard": hazard.id,
                    "object": self.burning(hazard),
                    "entity": item.id,
                    "item": item.furniture,
                }
                return

    def find(self, entity_id: str) -> SceneEntity | None:
        return next((entity for entity in self.entities if entity.id == entity_id), None)

    def burning(self, hazard: SessionHazard) -> str:
        """The id of the object the fire burns, as fires() has it, else the one it was made for."""
        hidden = hazard.wire()["hide"]
        return hidden if isinstance(hidden, str) else hazard.asset.target.entity or ""

    def fire_distance(self, hazard: SessionHazard, item: SceneEntity | None) -> float | None:
        """How far the item is, across the floor, from the burning object's box; None without
        either."""
        burning = self.find(self.burning(hazard))
        if item is None or burning is None:
            return None
        return distance_to(burning, item.position.x, item.position.z)

    def put_out_fires(self) -> list[str]:
        """Clear smoke (#401): every fire burning is put out, as the extinguisher puts one out, so
        its smoke goes for good. The fires put out."""
        out = [hazard for hazard in self.hazards if hazard.started_at is not None]
        for hazard in out:
            hazard.started_at = None
            hazard.out = True
        return [hazard.id for hazard in out]

    def give_verdict(
        self, room_version: int, hazard_id: str, choice: Literal["put_out", "too_big"]
    ) -> str:
        """The commander's verdict on the fire offered (#348). Put out stops it, burnt; too big
        tells the occupant to get out while it burns on."""
        if self.load_error is not None or self.room_version is None:
            return "unavailable"
        if room_version != self.room_version:
            return "mismatch"
        offer = self.verdict_offer
        if offer is None or offer["hazard"] != hazard_id:
            return "no_offer"
        hazard = next(h for h in self.hazards if h.id == hazard_id)
        if choice == "put_out":
            hazard.started_at = None
            hazard.out = True
        self.verdict = {"hazard": hazard_id, "item": offer["item"], "choice": choice}
        self.verdicts_given.add(hazard_id)
        self.verdict_offer = None
        self.revision += 1
        return "ok"

    def refresh_guidance(self) -> None:
        """Bring the occupant's route up to date with where they and the room's objects are."""
        if self.guidance is None:
            return
        phone = self.presence.get("mobile_master")
        at = None
        if phone is not None and phone.position is not None and phone.tracking_status != "inactive":
            at = (phone.position.x, phone.position.z)
        now = time.monotonic()
        if self.guidance.update(self.entities, self.fires(), at, now):
            self.revision += 1
            if self.guidance_changed is not None:
                self.guidance_changed(self.guidance.wire())
        if self.guidance.due is not None and self.guidance_timer is None:
            try:
                loop = asyncio.get_running_loop()
            except RuntimeError:
                return
            self.guidance_timer = loop.call_later(self.guidance.due - now, self._guidance_due)

    def _guidance_due(self) -> None:
        self.guidance_timer = None
        task = asyncio.get_running_loop().create_task(self._reroute())
        self.background_tasks.add(task)
        task.add_done_callback(self.background_tasks.discard)

    async def _reroute(self) -> None:
        async with self.lock:
            if self.guidance is not None:
                await self.broadcast()

    def accept_presence(self, role: Role, presence: PresenceMessage) -> None:
        self.presence[role] = PresenceState(
            tracking_status=presence.tracking_status,
            position=presence.position,
            heading=presence.heading,
        )
        if presence.tracking_status == "tracked":
            self.presence_seen[role] = time.monotonic()
        else:
            self.presence_seen.pop(role, None)
        self.revision += 1
        self.arm_presence(role)

    def cancel_presence_timer(self, role: Role) -> None:
        pending = self.presence_timers.pop(role, None)
        if pending is not None:
            pending.cancel()

    def arm_presence(self, role: Role, delay: float = PRESENCE_STALE_AFTER) -> None:
        """Mark this person stale `delay` seconds after the sighting, without a polling task."""

        self.cancel_presence_timer(role)
        if self.presence[role].tracking_status != "tracked" or role not in self.presence_seen:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        seen = self.presence_seen[role]
        self.presence_timers[role] = loop.call_later(delay, self._presence_due, role, seen)

    def track(self, work: Coroutine[Any, Any, None]) -> None:
        """Run `work` on the event loop, held until it has run: the loop keeps only a weak
        reference to a task."""
        task = asyncio.get_running_loop().create_task(work)
        self.background_tasks.add(task)
        task.add_done_callback(self.background_tasks.discard)

    def physics_changed(self) -> None:
        """The physics status changed: tell both devices, after anything in progress."""
        self.track(self._publish_physics())

    def physics_moved(self, poses: list[dict[str, Any]]) -> None:
        """Physics moved some objects, or they came to rest: place them and tell both devices."""
        self.track(self._apply_physics(poses))

    async def _apply_physics(self, poses: list[dict[str, Any]]) -> None:
        async with self.lock:
            held = None if self.manipulation is None else self.manipulation.entity
            for pose in poses:
                if pose["id"] == held:
                    continue
                entity = next((entity for entity in self.entities if entity.id == pose["id"]), None)
                if entity is None:
                    continue
                entity.rotation = Rotation.model_validate(pose["rotation"])
                where = pose["position"]
                entity.position = in_room(
                    entity, (where["x"], where["y"], where["z"]), [], floor_level=False
                )
                floor = floor_top(self.entities)
                if floor is not None and where["y"] < floor - FALLEN_BELOW:
                    # It got out of the room and fell (#213): back on the floor where it left.
                    entity.position = in_room(
                        entity, (where["x"], floor, where["z"]), self.entities
                    )
                    spot = free_spot(entity, entity.position, self.entities)
                    if spot is not None:
                        entity.position = spot
                    if self.physics is not None:
                        self.physics.place(entity)
            self.revision += 1
            await self.broadcast()

    async def _publish_physics(self) -> None:
        async with self.lock:
            self.revision += 1
            await self.broadcast()

    def _presence_due(self, role: Role, seen: float) -> None:
        self.presence_timers.pop(role, None)
        asyncio.get_running_loop().create_task(self._apply_stale(role, seen))

    async def _apply_stale(self, role: Role, seen: float) -> None:
        async with self.lock:
            if self.presence_seen.get(role) != seen:
                return
            if self.expire_presence():
                await self.broadcast()
                return
            # The timer can land on the 1.5 s boundary, which is not stale yet.
            if self.presence[role].tracking_status == "tracked":
                self.arm_presence(role, 0.05)

    def expire_presence(self, now: float | None = None) -> bool:
        """Mark tracked participants stale when their last update is too old."""

        clock = time.monotonic() if now is None else now
        changed = False
        for role, seen in list(self.presence_seen.items()):
            current = self.presence[role]
            if current.tracking_status == "tracked" and clock - seen > PRESENCE_STALE_AFTER:
                current.tracking_status = "stale"
                changed = True
        if changed:
            self.revision += 1
        return changed

    def accept_pose(self, pose: PoseMessage) -> None:
        self.marker = MarkerState(
            tracking_status=pose.tracking_status,
            reference_space=pose.reference_space,
            position=pose.position,
            heading=pose.heading,
            pitch=pose.pitch,
        )
        held = self.manipulation
        # A phone pose moves only the phone's hold. The headset's object stays with its grip.
        if held is not None and held.owner == "mobile_master":
            if pose.position is None:
                self.drop()
            else:
                self.carry()
                held.sequence = pose.sequence
        self.revision += 1

    def entity(self, entity_id: str) -> SceneEntity:
        return next(entity for entity in self.entities if entity.id == entity_id)

    def carry(self) -> None:
        """
        Place the held object where the ray from the phone's screen centre meets the floor it
        rests on. Turning swings it around the phone; tilting slides it nearer or further.
        """
        held, phone = self.manipulation, self.marker.position
        if held is None or phone is None:
            return
        heading = self.marker.heading or 0.0
        pitch = self.marker.pitch or 0.0
        drop = phone.y - held.rest_y
        # Level, upward or a phone below the floor never meets it, so the object goes furthest.
        distance = drop / math.tan(-pitch) if pitch < 0 and drop > 0 else CARRY_FARTHEST
        distance = max(CARRY_NEAREST, min(CARRY_FARTHEST, distance))

        x = phone.x - math.sin(heading) * distance
        z = phone.z - math.cos(heading) * distance
        entity = self.entity(held.entity)
        # Aimed past the floor's edge, the object stays whole on the floor.
        entity.position = in_room(entity, (x, held.rest_y, z), self.entities, floor_level=False)
        now = time.monotonic()
        held.track.append((now, entity.position.x, entity.position.y, entity.position.z))
        held.track = [point for point in held.track if now - point[0] <= THROW_WINDOW_SECONDS]

    def drop(self, velocity: Velocity | None = None) -> None:
        """End the hold where the object is; it falls there if physics runs (#161), thrown at
        `velocity` when let go with one (the headset's grip, or the phone's carry, #219)."""
        held = self.manipulation
        if held is None:
            return
        entity = self.entity(held.entity)
        # Physics' walls stop only what it moves, so a held piece can be carried through them or
        # under the floor; let go there, it would fall forever (#213).
        where = entity.position
        entity.position = in_room(entity, (where.x, where.y, where.z), self.entities)
        # Let go inside another piece, it is put beside it rather than shoved out by physics (#183).
        if overlapping(entity, entity.position, self.entities):
            spot = free_spot(entity, entity.position, self.entities)
            if spot is not None:
                entity.position = spot
        if self.physics is not None:
            self.physics.release(entity, velocity)
        self.tell_hold("put_down")
        self.manipulation = None

    def tell_hold(self, event: str) -> None:
        """Tell `hold_changed` that the hold going has started or is ending."""
        if self.hold_changed is not None and self.manipulation is not None:
            self.hold_changed(event, self.manipulation)

    def disconnect(self, role: Role) -> None:
        self.sockets.pop(role, None)
        self.loaded_versions[role] = None
        self.alignment[role] = Alignment()
        self.cancel_presence_timer(role)
        self.presence[role] = PresenceState(tracking_status="lost")
        self.presence_seen.pop(role, None)
        self.stop_voice(role)
        # The object stays at the last accepted place. The other person keeps their own hold.
        if self.manipulation is not None and self.manipulation.owner == role:
            self.drop()
        if role == "mobile_master":
            self.marker = MarkerState(tracking_status="lost")
            self.selection = None
        self.revision += 1
