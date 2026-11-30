"""The room's doors and windows found by Qwen (#276, #286), for rooms whose layout gives none.

SpatialLM's layout (#270) gives a room's doors and windows when its reading is plausible, and
`backend/room_exits.py` makes them exits (#280). On most newly filmed rooms it isn't, and then the
room has no exits for exit guidance (#275). Here, as room scale finds doors (#33), Qwen is shown
level views rendered from inside the room's splat (render-and-ask, #98) and asked for a box round
each door and window. The splat then places each one:

- **where:** at the depth of the nearest of the splat's points inside its box;
- **how big:** its box's edges at that depth;
- **which way it faces:** square to the line its points make on the floor, away from the camera,
  which stands inside the room.

Each answer is checked against the room, as other Qwen answers are: it must stand on the filmed
floor (give or take FLOOR_SLACK), have a plausible width and height for what it is, and a door
must reach the floor. The same opening seen from several views counts once. What is left becomes
exits in the form #280 sends, each with its anchor on the floor just inside it.
"""

import logging
import math
import os
import statistics
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from backend.boxes import Box, box_format
from backend.grab import Vector
from backend.openrouter import (
    OpenRouterClient,
    OpenRouterConfig,
    ProviderFailure,
    Reply,
    Unreadable,
)
from backend.prepared_room import load_prepared_room
from backend.room_exits import CORNER, INSET, RoomExit, layout_exits, write_exits
from backend.room_scale import NEAR_SHARE, box_depth, room_splats, scan_views
from backend.room_views import (
    RenderFailure,
    View,
    ask_about_views,
    depth,
    point_at,
    project,
    render_views,
)

LOG = logging.getLogger(__name__)
Kind = Literal["door", "window"]
LABELS: list[str] = ["door", "window"]

FIND_OPENINGS = (
    "Find every door a person walks through and every window in this image. Doors: room, hall "
    "and entrance doors, open or closed, not cupboard, wardrobe or cabinet doors. Windows: the "
    "glass and its frame, not mirrors, pictures or screens. "
    'Output ONLY a JSON list like [{"label": "door", "bbox_2d": [x1, y1, x2, y2]}], with '
    "coordinates from 0 to 1000 relative to the image width and height, and each label exactly "
    "one of: door, window. Output [] if there is neither."
)
OPENINGS = box_format(LABELS)

# An opening's points are those within this of its depth: further ones show through or past it.
FACE_DEPTH = 0.3
# Fewer points than this on the floor can't tell which way it faces; the camera's side is used.
MIN_FACE_POINTS = 12
# A box this near the view's edge may have lost that edge of the opening.
EDGE = 0.01
# Two openings of the same kind with centres closer than this are one, seen twice.
SAME_METRES = 0.6


@dataclass(frozen=True)
class Limits:
    """What an opening may measure, in room metres, to be believed."""

    door_width: tuple[float, float] = (0.6, 1.8)
    door_height: tuple[float, float] = (1.6, 2.6)
    window_width: tuple[float, float] = (0.4, 3.0)
    window_height: tuple[float, float] = (0.3, 2.5)
    # A door's bottom must be no higher than this above the floor.
    door_bottom: float = 0.3
    # Its middle must be on the filmed floor, or no further than this outside it.
    floor_slack: float = 0.3


LIMITS = Limits()


@dataclass(frozen=True)
class Placed:
    """An opening placed in the room from its box."""

    centre: Vector
    width: float
    height: float
    # Its lowest point above the floor; None when its box reaches the view's bottom edge.
    bottom: float | None
    outward: tuple[float, float]
    splats: int


@dataclass(frozen=True)
class Found:
    """An opening Qwen found: placed, and refused with the reason or kept."""

    view_number: int
    kind: Kind
    box: Box
    placed: Placed | None
    refused: str | None = None


@dataclass
class Openings:
    found: list[Found]
    exits: list[RoomExit]
    views: list[View]
    # Every view looked at, as PNGs, to check by eye.
    pngs: list[bytes] = field(default_factory=lambda: list[bytes]())


def place_opening(splats: Sequence[Vector], view: View, box: Box) -> Placed | None:
    """Where the opening in `box` is, how big it is and which way it faces, or None when its box
    shows too little of the splat."""
    found = box_depth(list(splats), view, box, NEAR_SHARE)
    if found is None:
        return None
    ahead, count = found
    left, top, right, bottom = box
    middle_x, middle_y = (left + right) / 2, (top + bottom) / 2
    at_left = point_at(view, left, middle_y, ahead)
    at_right = point_at(view, right, middle_y, ahead)
    at_top = point_at(view, middle_x, top, ahead)
    at_bottom = point_at(view, middle_x, bottom, ahead)
    width = math.hypot(at_right[0] - at_left[0], at_right[2] - at_left[2])
    height = at_top[1] - at_bottom[1]
    centre = (
        (at_left[0] + at_right[0]) / 2,
        (at_top[1] + at_bottom[1]) / 2,
        (at_left[2] + at_right[2]) / 2,
    )
    return Placed(
        centre=centre,
        width=width,
        height=height,
        bottom=None if bottom >= 1 - EDGE else at_bottom[1],
        outward=_facing(splats, view, box, ahead, centre),
        splats=count,
    )


def _facing(
    splats: Sequence[Vector], view: View, box: Box, ahead: float, centre: Vector
) -> tuple[float, float]:
    """Out of the room through the opening: square to the line its points make on the floor, on
    the side away from the camera. The camera's own heading when its points can't tell."""
    left, top, right, bottom = box
    near: list[tuple[float, float]] = []
    for point in splats:
        seen = project(view, point)
        if (
            seen
            and left <= seen[0] <= right
            and top <= seen[1] <= bottom
            and abs(depth(view, point) - ahead) <= FACE_DEPTH
        ):
            near.append((point[0], point[2]))
    away = (centre[0] - view.position[0], centre[2] - view.position[2])
    if len(near) >= MIN_FACE_POINTS:
        mx = statistics.fmean(x for x, _ in near)
        mz = statistics.fmean(z for _, z in near)
        sxx = sum((x - mx) ** 2 for x, _ in near)
        szz = sum((z - mz) ** 2 for _, z in near)
        sxz = sum((x - mx) * (z - mz) for x, z in near)
        # The line's direction across the floor, then square to it.
        angle = 0.5 * math.atan2(2 * sxz, sxx - szz)
        normal = (-math.sin(angle), math.cos(angle))
    else:
        normal = away
    length = math.hypot(*normal) or 1.0
    nx, nz = normal[0] / length, normal[1] / length
    if nx * away[0] + nz * away[1] < 0:
        nx, nz = -nx, -nz
    return (round(nx, 4) + 0.0, round(nz, 4) + 0.0)


def refusal(
    kind: Kind,
    placed: Placed,
    floor: tuple[float, float, float, float] | None,
    limits: Limits = LIMITS,
) -> str | None:
    """Why this can't be one of the room's openings, or None if it can."""
    x, _, z = placed.centre
    if floor is not None:
        x0, x1, z0, z1 = floor
        slack = limits.floor_slack
        if not (x0 - slack <= x <= x1 + slack and z0 - slack <= z <= z1 + slack):
            return "it is off the filmed floor"
    widths, heights = (
        (limits.door_width, limits.door_height)
        if kind == "door"
        else (limits.window_width, limits.window_height)
    )
    if not widths[0] <= placed.width <= widths[1]:
        size = "narrow" if placed.width < widths[0] else "wide"
        return f"{placed.width:.2f} m is too {size} for a {kind}"
    # With its bottom out of view, the height seen is only part of it: too short says nothing,
    # but too tall can only be taller (#293).
    too_short = placed.height < heights[0] and placed.bottom is not None
    if too_short or placed.height > heights[1]:
        size = "short" if too_short else "tall"
        return f"{placed.height:.2f} m is too {size} for a {kind}"
    if kind == "door" and placed.bottom is not None and placed.bottom > limits.door_bottom:
        return "a door must reach the floor"
    return None


def as_exits(
    kept: Sequence[tuple[Kind, Placed]], floor: tuple[float, float, float, float] | None
) -> list[RoomExit]:
    """The openings as exits, doors first, each seen once, with an anchor INSET inside it."""
    merged: list[tuple[Kind, Placed]] = []
    for kind, placed in sorted(kept, key=lambda item: -item[1].splats):
        if any(
            other_kind == kind
            and math.dist((placed.centre[0], placed.centre[2]), (other.centre[0], other.centre[2]))
            < SAME_METRES
            for other_kind, other in merged
        ):
            continue
        merged.append((kind, placed))
    merged.sort(key=lambda item: item[0] != "door")
    counts: dict[str, int] = {}
    exits: list[RoomExit] = []
    for kind, placed in merged:
        x, y, z = placed.centre
        nx, nz = placed.outward
        ax, az = x - nx * INSET, z - nz * INSET
        if floor is not None:
            # On the floor a person can stand on, off its corners.
            x0, x1, z0, z1 = floor
            ax = min(max(ax, x0 + CORNER), x1 - CORNER) if x1 - x0 > 2 * CORNER else (x0 + x1) / 2
            az = min(max(az, z0 + CORNER), z1 - CORNER) if z1 - z0 > 2 * CORNER else (z0 + z1) / 2
        number = counts.get(kind, 0)
        counts[kind] = number + 1
        height = placed.height if placed.bottom is not None else max(placed.height, y * 2)
        exits.append(
            RoomExit(
                id=f"{kind}_{number}",
                kind=kind,
                centre=(round(x, 4), round(y, 4), round(z, 4)),
                width=round(placed.width, 4),
                height=round(height, 4),
                outward=placed.outward,
                anchor=(round(ax, 4), round(az, 4)),
            )
        )
    return exits


def floor_of(room_dir: Path) -> tuple[float, float, float, float] | None:
    """The filmed floor's extent: x from, x to, z from, z to; None for a room without a floor."""
    room = load_prepared_room(room_dir)
    floor = next((entity for entity in room.entities if entity.id == "floor"), None)
    if floor is None:
        return None
    half_x, half_z = floor.size.width / 2, floor.size.depth / 2
    return (
        floor.position.x - half_x,
        floor.position.x + half_x,
        floor.position.z - half_z,
        floor.position.z + half_z,
    )


def find_openings(
    room_dir: Path,
    client: OpenRouterClient,
    on_reply: Callable[[Reply, str | None], None],
    views: list[View] | None = None,
    limits: Limits = LIMITS,
) -> Openings:
    """Ask Qwen for the doors and windows in each view, place each one in the room, refuse what
    the room can't have, and give the rest as exits."""
    views = views or scan_views(room_dir)
    rendered = render_views(room_dir, views)
    splats = room_splats(room_dir)
    floor = floor_of(room_dir)
    found: list[Found] = []
    for number, shot in enumerate(rendered, start=1):
        for label, box in ask_about_views(client, [shot], FIND_OPENINGS, OPENINGS, on_reply):
            kind: Kind = "door" if label == "door" else "window"
            placed = place_opening(splats, shot.view, box)
            if placed is None:
                found.append(
                    Found(number, kind, box, None, "too little of the splat inside its box")
                )
                continue
            found.append(Found(number, kind, box, placed, refusal(kind, placed, floor, limits)))
    kept: list[tuple[Kind, Placed]] = [
        (f.kind, f.placed) for f in found if f.placed is not None and f.refused is None
    ]
    return Openings(found, as_exits(kept, floor), views, [shot.png for shot in rendered])


def ensure_exits(
    room_dir: Path,
    client: OpenRouterClient,
    on_reply: Callable[[Reply, str | None], None] = lambda reply, problem: None,
    limits: Limits = LIMITS,
    views: list[View] | None = None,
) -> Openings | None:
    """Give the room in `room_dir` its exits from Qwen when its layout gives none (#287): found,
    kept in its `exits.json`, and returned. None, asking nothing, when the layout has exits."""
    if layout_exits(room_dir):
        return None
    openings = find_openings(room_dir, client, on_reply, views=views, limits=limits)
    write_exits(
        room_dir,
        openings.exits,
        {
            "source": "qwen",
            "model": client.config.model,
            "found": [
                {
                    "view": found.view_number,
                    "kind": found.kind,
                    "box": list(found.box),
                    "refused": found.refused,
                }
                for found in openings.found
            ],
        },
    )
    return openings


def exits_finder_from_environment() -> Callable[[Path], None] | None:
    """What gives a newly built room its exits from Qwen (#287), or None when there is no
    OpenRouter key or `ESCAPE_ROOM_EXITS_FROM_QWEN=0`. Its failures are logged, never raised:
    the room is still built, without exits."""
    key = os.environ.get("OPENROUTER_API_KEY")
    if not key or os.environ.get("ESCAPE_ROOM_EXITS_FROM_QWEN", "1") == "0":
        return None
    client = OpenRouterClient(OpenRouterConfig.from_environment(), key)

    def find(room_dir: Path) -> None:
        try:
            openings = ensure_exits(room_dir, client)
        except (ProviderFailure, RenderFailure, Unreadable, ValueError, OSError) as exc:
            LOG.warning("Qwen found no exits for %s: %s", room_dir.name, exc)
            return
        if openings is None:
            LOG.info("%s has its exits from its layout", room_dir.name)
        else:
            LOG.info("Qwen found %d exits for %s", len(openings.exits), room_dir.name)

    return find
