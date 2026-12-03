"""A room's furniture found in its filmed frames by a vision model on OpenRouter (#317), in place
of SpatialLM, which read room v16's bed, desk and shelves as one 4 m "sofa".

OpenRouter has no model that reads a 3D room, so the 3D comes from the reconstruction itself:
- A spread of filmed frames goes to the vision model, which lists the furniture standing on the
  floor in each, with a box round each piece.
- Each box is lifted into the room through its frame's camera: the splat's points inside it. Other
  frames that see those points and found the same kind of piece there carve them down to the points
  inside all of their boxes (the wall behind a bed falls outside the bed's box from another side),
  and the largest connected part is the piece.
- The pieces are written as SpatialLM's `layout.txt` lines, so the rest of the pipeline (making the
  room live, the stale check, fires on objects) is unchanged. No walls are written: the filmed
  floor stands in for them, as when SpatialLM's were rejected.
"""

import json
import math
import re
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol, cast

import cv2
import numpy as np

# What the vision model may call a piece: things standing on the floor, solid enough to bump into.
LABELS = (
    "bed", "sofa", "chair", "desk", "table", "cabinet", "wardrobe", "shelf", "bookshelf",
    "nightstand", "dresser", "stool", "bench", "tv_cabinet", "kitchen_counter", "refrigerator",
    "washing_machine",
)  # fmt: skip
LIST = (
    "List the furniture and large appliances standing on the floor in this photo of a room: not "
    "small things on them, not walls, doors, windows, curtains, rugs or bedding alone. Use only "
    "these labels: {labels}. Output ONLY a JSON list like "
    '[{{"label": "bed", "bbox_2d": [x1, y1, x2, y2]}}], one entry per piece, its box round the '
    "part you can see, with coordinates from 0 to 1000 relative to the image width and height. "
    "Output [] if there is none."
)

# Frames asked about, spread along the video.
FRAMES = 24
ASKED_AT_ONCE = 8
FRAME_SIDE = 1024
# Points used, and the room's height band: above the floor, under the ceiling.
MAX_POINTS = 200_000
ABOVE_FLOOR = 0.05
BELOW_CEILING = 2.6
NEAR = 0.3
# The floor: in cells this wide, the densest layer of the points from -1 m to LOW_ENOUGH.
FLOOR_CELL = 0.5
LOW_ENOUGH = 0.5
MIN_FLOOR_POINTS = 30
FLOOR_TOLERANCE = 0.12
# A box is shrunk by this share on each side, so its edges' background isn't taken.
INSET = 0.04
# Another frame's box is the same piece if it holds this share of the piece's points it can see.
MIN_SHARED = 0.3
# A piece needs this many frames, and this many points after carving.
MIN_VIEWS = 2
MIN_POINTS = 120
# The connected part: points within this of each other.
VOXEL = 0.08
# A piece's size: anything outside these is not one piece.
MIN_SIDE, MAX_SIDE, MAX_HEIGHT = 0.3, 3.2, 2.6
# A piece seen only from its front (a wardrobe) is given this depth, behind what was seen.
MIN_DEPTH = 0.45
# Names the vision model gives one piece from different sides.
KINDS = ({"wardrobe", "cabinet"}, {"desk", "table"}, {"shelf", "bookshelf"}, {"sofa", "bench"})
# Two pieces whose footprints overlap this much are one.
SAME_PIECE = 0.35

type Pixels = tuple[float, float, float, float]
# A JPEG frame -> the pieces the vision model found in it, as (label, box as shares of the image).
type Lister = Callable[[bytes], list[tuple[str, Pixels]]]


class Camera(Protocol):
    """A filmed frame as `backend.filmed_object.FilmedCamera` has it."""

    @property
    def path(self) -> Path: ...
    @property
    def width(self) -> int: ...
    @property
    def height(self) -> int: ...
    @property
    def centre(self) -> np.ndarray: ...

    def project(self, points: np.ndarray) -> tuple[np.ndarray, np.ndarray]: ...


@dataclass(frozen=True)
class Piece:
    """A piece of furniture in room metres: its footprint's centre, turn about the vertical (the
    room builder's: local x lies along (cos, -sin)), width along it, depth across, and height."""

    label: str
    x: float
    z: float
    yaw: float
    width: float
    depth: float
    height: float
    views: int
    points: int
    # Where the floor under it is (a phone video's floor isn't flat).
    bottom: float = 0.0

    def layout_line(self, name: str) -> str:
        """As SpatialLM writes a box (z up: room (x, y, z) is (x, -z, y)), centre at half height."""
        middle = self.bottom + self.height / 2
        values = (self.x, -self.z, middle, self.yaw, self.width, self.depth, self.height)
        return f"{name}=Bbox({self.label}," + ",".join(f"{v:.4f}" for v in values) + ")"


def read_pieces(text: str) -> list[tuple[str, Pixels]]:
    """The labelled boxes in a vision model's answer, as shares of the image; others left out."""
    match = re.search(r"\[.*\]", text, re.DOTALL)
    try:
        items: object = json.loads(match.group(0)) if match else []
    except ValueError:
        return []
    found: list[tuple[str, Pixels]] = []
    for item in cast(list[object], items) if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        entry = cast(dict[str, object], item)
        label = str(entry.get("label") or "").strip().lower().replace(" ", "_")
        try:
            x1, y1, x2, y2 = (float(v) / 1000 for v in cast(list[float], entry.get("bbox_2d")))
        except (TypeError, ValueError):
            continue
        if label in LABELS and 0 <= x1 < x2 <= 1 and 0 <= y1 < y2 <= 1:
            found.append((label, (x1, y1, x2, y2)))
    return found


def spread(cameras: Sequence[Camera], count: int = FRAMES) -> list[Camera]:
    """`count` frames evenly along the video (the cameras are in filming order)."""
    if len(cameras) <= count:
        return list(cameras)
    picks = np.linspace(0, len(cameras) - 1, count).round().astype(int)
    return [cameras[int(i)] for i in picks]


@dataclass
class _Found:
    view: int
    label: str
    box: Pixels  # pixels
    inside: np.ndarray  # the points inside it


def find_pieces(
    cameras: Sequence[Camera], points: np.ndarray, lister: Lister, seed: int = 0
) -> list[Piece]:
    """The furniture the vision model finds in a spread of the frames, measured in `points` (the
    splat's visible points, room metres, y up, floor at 0)."""
    # A phone video's floor isn't flat (room v16's bows 35 cm), so heights are from the floor
    # under each point.
    floor = floor_under(points)
    above = points[:, 1] - floor
    points = np.column_stack([points, floor])
    band = points[(above > ABOVE_FLOOR) & (above < BELOW_CEILING)]
    if len(band) > MAX_POINTS:
        band = band[np.random.default_rng(seed).choice(len(band), MAX_POINTS, replace=False)]
    views = spread(cameras)
    frames = [cv2.imread(str(camera.path)) for camera in views]
    # The frames are asked about at the same time: one at a time took 3 minutes for 12.
    with ThreadPoolExecutor(ASKED_AT_ONCE) as pool:
        answers = list(pool.map(_asker(lister), frames))
    framed: list[np.ndarray] = []
    found: list[_Found] = []
    for number, (camera, listed) in enumerate(zip(views, answers, strict=True)):
        uv, depth = camera.project(band[:, :3])
        seen = (
            (depth > NEAR)
            & (uv[:, 0] >= 0)
            & (uv[:, 0] < camera.width)
            & (uv[:, 1] >= 0)
            & (uv[:, 1] < camera.height)
        )
        framed.append(seen)
        for label, share in listed:
            box = (
                share[0] * camera.width,
                share[1] * camera.height,
                share[2] * camera.width,
                share[3] * camera.height,
            )
            found.append(_Found(number, label, box, seen & _within(uv, box)))
    pieces: list[Piece] = []
    used: set[int] = set()
    # Larger boxes first: a piece is best started from a frame that shows it whole.
    order = sorted(range(len(found)), key=lambda i: -int(found[i].inside.sum()))
    for start in order:
        if start in used or found[start].inside.sum() < MIN_POINTS:
            continue
        first = found[start]
        group = [start]
        kept = first.inside.copy()
        for view in range(len(views)):
            if view == first.view:
                continue
            visible = kept & framed[view]
            if visible.sum() < MIN_POINTS:
                continue
            best, best_share = None, MIN_SHARED
            for other, candidate in enumerate(found):
                if candidate.view != view or other in used:
                    continue
                if not alike(candidate.label, first.label):
                    continue
                share = float((visible & candidate.inside).sum()) / float(visible.sum())
                if share > best_share:
                    best, best_share = other, share
            if best is not None:
                group.append(best)
                # Carve: points this frame sees must be inside its box.
                kept &= ~framed[view] | found[best].inside
        if len(group) < MIN_VIEWS:
            continue
        labels = [found[i].label for i in group]
        label = max(labels, key=labels.count)
        viewer = np.mean([views[found[i].view].centre for i in group], axis=0)[[0, 2]]
        piece = _measured(label, band[_largest_part(band[:, :3], kept)], len(group), viewer)
        if piece is not None:
            used.update(group)
            pieces.append(piece)
    return _distinct(pieces)


def floor_under(points: np.ndarray) -> np.ndarray:
    """The floor's height under each point: a smooth surface (a bowl at most) through the densest
    layer of low points in each cell of FLOOR_CELL, cells well above it (furniture tops) left out;
    points far under the floor are a video's strays."""
    low = (points[:, 1] < LOW_ENOUGH) & (points[:, 1] > -1.0)
    keys = np.floor(points[low][:, [0, 2]] / FLOOR_CELL).astype(np.int64)
    cells: list[tuple[float, float, float]] = []
    heights: np.ndarray = points[low][:, 1]
    listed: list[list[int]] = keys.tolist()
    for a, b in {(k[0], k[1]) for k in listed}:
        here: np.ndarray = (keys[:, 0] == a) & (keys[:, 1] == b)
        if here.sum() >= MIN_FLOOR_POINTS:
            layers = np.histogram(heights[here], np.arange(-1.0, LOW_ENOUGH, 0.04))
            height = float(layers[1][int(np.argmax(layers[0]))] + 0.02)
            cells.append(((a + 0.5) * FLOOR_CELL, (b + 0.5) * FLOOR_CELL, height))
    if len(cells) < 6:
        return np.zeros(len(points))
    table = np.array(cells)
    use = np.ones(len(table), dtype=bool)
    fit = np.zeros(6)
    for _ in range(5):
        fit = np.linalg.lstsq(_bowl(table[use, 0], table[use, 1]), table[use, 2], rcond=None)[0]
        off = table[:, 2] - _bowl(table[:, 0], table[:, 1]) @ fit
        use = off < FLOOR_TOLERANCE
        if use.sum() < 6:
            break
    return _bowl(points[:, 0], points[:, 2]) @ fit


def _bowl(x: np.ndarray, z: np.ndarray) -> np.ndarray:
    return np.column_stack([np.ones_like(x), x, z, x * x, x * z, z * z])


def _asker(lister: Lister) -> Callable[[np.ndarray | None], list[tuple[str, Pixels]]]:
    """Asks about a frame read from disk; one that couldn't be read shows nothing."""
    return lambda image: lister(_jpeg(image)) if image is not None else []


def _within(uv: np.ndarray, box: Pixels) -> np.ndarray:
    x1, y1, x2, y2 = box
    dx, dy = (x2 - x1) * INSET, (y2 - y1) * INSET
    u, v = uv[:, 0], uv[:, 1]
    return (u >= x1 + dx) & (u <= x2 - dx) & (v >= y1 + dy) & (v <= y2 - dy)


def _largest_part(points: np.ndarray, kept: np.ndarray) -> np.ndarray:
    """`kept` narrowed to its largest connected part, cells of VOXEL touching."""
    chosen = np.flatnonzero(kept)
    if len(chosen) == 0:
        return kept
    cells = np.floor(points[chosen] / VOXEL).astype(np.int64)
    keys = [tuple(cell) for cell in cells.tolist()]
    members: dict[tuple[int, ...], list[int]] = {}
    for number, key in enumerate(keys):
        members.setdefault(key, []).append(number)
    part_of: dict[tuple[int, ...], int] = {}
    sizes: list[int] = []
    steps = [(a, b, c) for a in (-1, 0, 1) for b in (-1, 0, 1) for c in (-1, 0, 1)]
    for key in members:
        if key in part_of:
            continue
        part = len(sizes)
        part_of[key] = part
        stack, size = [key], 0
        while stack:
            here = stack.pop()
            size += len(members[here])
            for a, b, c in steps:
                near = (here[0] + a, here[1] + b, here[2] + c)
                if near in members and near not in part_of:
                    part_of[near] = part
                    stack.append(near)
        sizes.append(size)
    biggest = int(np.argmax(sizes))
    narrowed = np.zeros_like(kept)
    members_of_biggest = [
        i for i, key in zip(chosen.tolist(), keys, strict=True) if part_of[key] == biggest
    ]
    narrowed[members_of_biggest] = True
    return narrowed


def alike(a: str, b: str) -> bool:
    return a == b or any(a in kind and b in kind for kind in KINDS)


def _measured(label: str, points: np.ndarray, views: int, viewer: np.ndarray) -> Piece | None:
    """The piece's box: turned along its footprint's main direction, edges at the 3rd and 97th
    percentiles, from the floor to its top; None when it isn't the size of one piece. One seen
    only from the front, from `viewer` (x, z), is given MIN_DEPTH away from it."""
    if len(points) < MIN_POINTS:
        return None
    across = points[:, [0, 2]]
    middle = across.mean(axis=0)
    _, vectors = np.linalg.eigh(np.cov((across - middle).T))
    main = vectors[:, 1]
    yaw = math.atan2(-main[1], main[0])
    c, s = math.cos(yaw), math.sin(yaw)
    along = (across - middle) @ np.array([c, -s])
    side = (across - middle) @ np.array([s, c])
    a0, a1 = np.percentile(along, [3, 97])
    b0, b1 = np.percentile(side, [3, 97])
    floor = float(np.median(points[:, 3]))
    height = float(np.percentile(points[:, 1], 97)) - floor
    if b1 - b0 < MIN_DEPTH:
        if (middle - viewer) @ np.array([s, c]) >= 0:
            b1 = b0 + MIN_DEPTH
        else:
            b0 = b1 - MIN_DEPTH
    width, depth = float(a1 - a0), float(b1 - b0)
    if not (MIN_SIDE <= width and max(width, depth) <= MAX_SIDE):
        return None
    if not 0.2 <= height <= MAX_HEIGHT:
        return None
    centre = middle + ((a0 + a1) / 2) * np.array([c, -s]) + ((b0 + b1) / 2) * np.array([s, c])
    x, z = float(centre[0]), float(centre[1])
    return Piece(label, x, z, yaw, width, depth, height, views, len(points), floor)


def _footprint(piece: Piece) -> np.ndarray:
    c, s = math.cos(piece.yaw), math.sin(piece.yaw)
    corners: list[tuple[float, float]] = []
    for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        x, z = a * piece.width / 2, b * piece.depth / 2
        corners.append((piece.x + x * c + z * s, piece.z - x * s + z * c))
    return np.array(corners, dtype=np.float32)


def footprint_overlap(a: Piece, b: Piece) -> float:
    """How much of the smaller footprint the other covers."""
    both, _ = cv2.intersectConvexConvex(_footprint(a), _footprint(b))
    return float(both) / max(1e-9, min(a.width * a.depth, b.width * b.depth))


def _distinct(pieces: list[Piece]) -> list[Piece]:
    """One piece where several were found on the same spot: the one seen in most frames."""
    ranked = sorted(pieces, key=lambda p: (-p.views, -p.points))
    kept: list[Piece] = []
    for piece in ranked:
        if all(footprint_overlap(piece, other) < SAME_PIECE for other in kept):
            kept.append(piece)
    return kept


def layout_text(pieces: list[Piece], model: str) -> str:
    """The pieces as `layout.txt`."""
    lines = [f"# source={model}"]
    lines += [piece.layout_line(f"bbox_{number}") for number, piece in enumerate(pieces)]
    return "\n".join(lines) + "\n"


def _jpeg(image: np.ndarray) -> bytes:
    height, width = image.shape[:2]
    k = FRAME_SIDE / max(height, width)
    if k < 1:
        size = (round(width * k), round(height * k))
        image = cv2.resize(image, size, interpolation=cv2.INTER_AREA)
    return cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 88])[1].tobytes()
