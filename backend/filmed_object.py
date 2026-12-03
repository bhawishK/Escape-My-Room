"""A hazard on an object, pictured from its filmed frames and lined up through their cameras (#313).

The reconstruction knows where the phone was for every frame, so an object's box shows which frames
see it best and where. A vision model finds the object there, and it is cut out of the best one
(segmentation on the GPU, or an image model), for the video (#224). L4GM's 3D is then fitted to the
object: its turn, tilt, size and place on the floor are searched until, through the same cameras, it
covers the isolated object's shape and the boxes found in the other frames. The overlap is also the
final check.

The tilt is put into the frames themselves: L4GM's object leans by how far from above its picture
was taken, and the devices' placement only turns about the vertical.
"""

import logging
import math
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import cv2
import numpy as np

from backend.furniture_generation import GenerationError
from backend.hazard_placement import Box, Placement, place, solid, turned_about_y
from backend.prepared_room import SceneEntity, SplatPlacement

LOG = logging.getLogger(__name__)

# Frames looked at for an object, this far apart, and how many must show it.
MAX_FRAMES = 6
FRAME_GAP = 4
MIN_SEEN = 0.5
VIEWS = 3
# A found box is the object if it overlaps the projected box this much.
MIN_MATCH = 0.25
FRAME_SIDE = 1024
# The crop round the found object, and its size for the image model.
CROP_FRAMING = 1.35
CROP_SIDE = 1024
# The isolated object must still be where it was in the crop.
MIN_KEPT = 0.6
# And look as it did there, edge for edge: the sofa kept as it was 0.83, mirrored 0.26.
MIN_ALIKE = 0.55
ALIKE_SIDE = 160
ALIKE_SHIFT = 6
WHITE = 238
# The video's picture: the object this share of it, its foot this far down: room above for flames.
PICTURE_SIDE = 768
OBJECT_SHARE = 0.58
FOOT = 0.92
# The fit: points and raster used, and what its overlap must reach.
FIT_POINTS = 2000
RASTER = 128
FIT_STEPS = 160
OTHER_WEIGHT = 0.5
MIN_OVERLAP = 0.75
MIN_OTHER = 0.35

type Splats = dict[str, np.ndarray]
type Pixels = tuple[float, float, float, float]


class Pictures(Protocol):
    def find(self, frame: bytes, name: str) -> list[tuple[float, float, float, float]]: ...

    def isolate(self, crop: bytes, name: str, box: tuple[float, float, float, float]) -> bytes: ...


@dataclass(frozen=True)
class FilmedCamera:
    """A filmed frame, and how it sees the room: room metres to its pixels."""

    name: str
    path: Path
    width: int
    height: int
    K: np.ndarray
    # Room to camera: turn then move.
    rotation: np.ndarray
    offset: np.ndarray

    @property
    def centre(self) -> np.ndarray:
        return -self.rotation.T @ self.offset

    def project(self, points: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """The points' pixels, and their depths (behind the camera: not positive)."""
        seen = points @ self.rotation.T + self.offset
        depth = seen[:, 2]
        safe = np.where(depth > 1e-6, depth, np.nan)
        return (seen @ self.K.T)[:, :2] / safe[:, None], depth


def filmed_cameras(reconstruction: Path, placement: SplatPlacement) -> list[FilmedCamera]:
    """The reconstruction's frames as they see the room its splat is placed in by `placement`."""
    import json

    from backend.reconstruction.colmap import load_scene
    from backend.reconstruction.levelling import apply_transform

    report = json.loads((reconstruction / "report.json").read_text(encoding="utf-8"))
    cameras, points, _ = load_scene(reconstruction / "work" / "colmap" / "undistorted")
    cameras, _ = apply_transform(np.array(report["levelling_transform"]), cameras, points)
    q, p = placement.rotation, placement.position
    turn = _matrix(q.x, q.y, q.z, q.w)
    moved = np.array([p.x, p.y, p.z])
    made: list[FilmedCamera] = []
    for camera in cameras:
        to_world: np.ndarray = camera["camera_to_world"]
        rotation = to_world[:3, :3].T @ turn.T
        centre = placement.scale * (turn @ to_world[:3, 3]) + moved
        made.append(
            FilmedCamera(
                name=camera["name"],
                path=camera["path"],
                width=int(camera["width"]),
                height=int(camera["height"]),
                K=camera["K"],
                rotation=rotation,
                offset=-rotation @ centre,
            )
        )
    return made


def _matrix(x: float, y: float, z: float, w: float) -> np.ndarray:
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
            [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
            [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
        ]
    )


def box_of(entity: SceneEntity) -> Box:
    p, r, size = entity.position, entity.rotation, entity.size
    yaw = 2 * math.atan2(r.y, r.w)
    return Box(x=p.x, y=p.y, z=p.z, yaw=yaw, width=size.width, depth=size.depth)


def corners(entity: SceneEntity) -> np.ndarray:
    box, height = box_of(entity), entity.size.height
    c, s = math.cos(box.yaw), math.sin(box.yaw)
    points: list[tuple[float, float, float]] = []
    for up in (0.0, height):
        for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            x, z = a * box.width / 2, b * box.depth / 2
            points.append((box.x + x * c + z * s, box.y + up, box.z - x * s + z * c))
    return np.array(points)


def _bounds(uv: np.ndarray) -> Pixels:
    low, high = uv.min(axis=0), uv.max(axis=0)
    return float(low[0]), float(low[1]), float(high[0]), float(high[1])


def _clipped(b: Pixels, camera: FilmedCamera) -> Pixels:
    return max(0.0, b[0]), max(0.0, b[1]), min(camera.width, b[2]), min(camera.height, b[3])


def _area(b: Pixels) -> float:
    return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])


def overlap(a: Pixels, b: Pixels) -> float:
    """Two boxes' intersection over their union."""
    both = _area((max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])))
    return both / max(1e-9, _area(a) + _area(b) - both)


def views_of(cameras: list[FilmedCamera], entity: SceneEntity) -> list[tuple[FilmedCamera, Pixels]]:
    """The frames that show the object's box best, best first and FRAME_GAP apart, with it."""
    box = corners(entity)
    ranked: list[tuple[float, int, FilmedCamera, Pixels]] = []
    for number, camera in enumerate(cameras):
        uv, depth = camera.project(box)
        if (depth < 0.2).any():
            continue
        whole = _bounds(uv)
        shown = _area(_clipped(whole, camera))
        seen = shown / max(1e-9, _area(whole))
        if seen < MIN_SEEN:
            continue
        # Large, but not so close that it fills the frame.
        share = min(0.5, shown / (camera.width * camera.height))
        ranked.append((seen * share, number, camera, whole))
    ranked.sort(key=lambda view: -view[0])
    kept: list[tuple[float, int, FilmedCamera, Pixels]] = []
    for view in ranked:
        if all(abs(view[1] - other[1]) >= FRAME_GAP for other in kept):
            kept.append(view)
        if len(kept) == MAX_FRAMES:
            break
    return [(view[2], view[3]) for view in kept]


@dataclass(frozen=True)
class FilmedObject:
    """An object as filmed: its picture for the video, and what its 3D is lined up with."""

    png: bytes
    box: Box
    camera: FilmedCamera
    # The isolated object's shape, and where its square lies in the camera's frame (x, y, side).
    mask: np.ndarray
    square: tuple[float, float, float]
    # Where other frames show it.
    others: list[tuple[FilmedCamera, Pixels]]


def film_object(
    cameras: list[FilmedCamera],
    entity: SceneEntity,
    name: str,
    pictures: Pictures,
    keep: Path | None = None,
) -> FilmedObject:
    """The object found in its best frames and isolated from the best, or why it can't be.
    With `keep`, every crop and picture tried is saved there with its scores, to see why."""
    seen: list[tuple[FilmedCamera, Pixels]] = []
    for camera, expected in views_of(cameras, entity):
        image = cv2.imread(str(camera.path))
        if image is None:
            continue
        for found in pictures.find(_jpeg(image, FRAME_SIDE), name):
            box = (
                found[0] * camera.width,
                found[1] * camera.height,
                found[2] * camera.width,
                found[3] * camera.height,
            )
            if overlap(box, _clipped(expected, camera)) >= MIN_MATCH:
                seen.append((camera, box))
                break
        if len(seen) == VIEWS:
            break
    if not seen:
        raise GenerationError(
            "room_picture",
            f"The video's frames don't show the {name} clearly. Film it again, closer.",
        )
    # Whole in the frame before cut off by its edge.
    seen.sort(key=lambda view: _touches_edge(*view))
    for number, (camera, box) in enumerate(seen):
        image = cv2.imread(str(camera.path))
        if image is None:
            continue
        crop, square = square_crop(image, box)
        x, y, side = square
        # As the JPEG has it: shrunk to CROP_SIDE if larger.
        k = min(1.0, CROP_SIDE / side)
        inside = ((box[0] - x) * k, (box[1] - y) * k, (box[2] - x) * k, (box[3] - y) * k)
        made = pictures.isolate(_jpeg(crop, CROP_SIDE), name, inside)
        drawn = cv2.imdecode(np.frombuffer(made, np.uint8), cv2.IMREAD_COLOR)
        if drawn is None:
            continue
        drawn = cv2.resize(drawn, (CROP_SIDE, CROP_SIDE), interpolation=cv2.INTER_AREA)
        mask = object_mask(drawn)
        if mask is None:
            continue
        ys, xs = np.nonzero(mask)
        x, y, side = square
        k = side / CROP_SIDE
        shape = (
            x + xs.min() * k,
            y + ys.min() * k,
            x + (xs.max() + 1) * k,
            y + (ys.max() + 1) * k,
        )
        same = alike(drawn, crop, mask)
        if keep is not None:
            keep.mkdir(parents=True, exist_ok=True)
            stem = f"{number}-{Path(camera.name).stem}"
            cv2.imwrite(str(keep / f"{stem}-crop.jpg"), crop)
            cv2.imwrite(str(keep / f"{stem}-picture.jpg"), drawn)
            scores = f"kept in place {overlap(shape, box):.2f}, alike {same:.2f}\n"
            (keep / f"{stem}.txt").write_text(scores, encoding="utf-8")
        if overlap(shape, box) < MIN_KEPT:
            LOG.warning(
                "The isolated %s moved in %s (%.2f)", name, camera.name, overlap(shape, box)
            )
            continue
        if same < MIN_ALIKE:
            LOG.warning("The isolated %s isn't as filmed in %s (%.2f)", name, camera.name, same)
            continue
        others = [view for n, view in enumerate(seen) if n != number]
        return FilmedObject(
            video_picture(drawn, mask), box_of(entity), camera, mask, square, others
        )
    raise GenerationError(
        "room_picture", f"The {name} couldn't be told apart from the room. Try again."
    )


def _touches_edge(camera: FilmedCamera, box: Pixels) -> bool:
    edge = 0.03 * camera.width
    return (
        box[0] < edge
        or box[1] < edge
        or box[2] > camera.width - edge
        or box[3] > camera.height - edge
    )


def _jpeg(image: np.ndarray, side: int) -> bytes:
    k = min(1.0, side / max(image.shape[:2]))
    small = cv2.resize(image, None, fx=k, fy=k, interpolation=cv2.INTER_AREA) if k < 1 else image
    return cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, 92])[1].tobytes()


def square_crop(image: np.ndarray, box: Pixels) -> tuple[np.ndarray, tuple[float, float, float]]:
    """A square of the frame round the box, white past the frame's edge, and where it lies."""
    side = round(max(box[2] - box[0], box[3] - box[1]) * CROP_FRAMING)
    x, y = round((box[0] + box[2] - side) / 2), round((box[1] + box[3] - side) / 2)
    out = np.full((side, side, 3), 255, np.uint8)
    h, w = image.shape[:2]
    x0, y0, x1, y1 = max(0, x), max(0, y), min(w, x + side), min(h, y + side)
    out[y0 - y : y1 - y, x0 - x : x1 - x] = image[y0:y1, x0:x1]
    return out, (float(x), float(y), float(side))


def alike(drawn: np.ndarray, crop: np.ndarray, mask: np.ndarray) -> float:
    """How well the isolated object's edges follow the filmed ones, in strength and direction,
    give or take a small shift: 1 the same, near 0 unrelated (a mirrored or turned object)."""
    side = (ALIKE_SIDE, ALIKE_SIDE)

    def edges(image: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        grey = cv2.resize(
            cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), side, interpolation=cv2.INTER_AREA
        )
        soft = cv2.GaussianBlur(grey.astype(np.float32), (0, 0), 2)
        return cv2.Sobel(soft, cv2.CV_32F, 1, 0), cv2.Sobel(soft, cv2.CV_32F, 0, 1)

    inside = cv2.erode(cv2.resize(mask.astype(np.uint8), side), np.ones((7, 7), np.uint8))
    ax, ay = edges(drawn)
    bx, by = edges(crop)
    best = 0.0
    for dx in range(-ALIKE_SHIFT, ALIKE_SHIFT + 1, 2):
        for dy in range(-ALIKE_SHIFT, ALIKE_SHIFT + 1, 2):
            k = np.roll(inside, (dy, dx), axis=(0, 1)) > 0
            sx, sy = np.roll(ax, (dy, dx), axis=(0, 1))[k], np.roll(ay, (dy, dx), axis=(0, 1))[k]
            fx, fy = bx[k], by[k]
            norm = math.sqrt(float((sx**2 + sy**2).sum() * (fx**2 + fy**2).sum()) + 1e-9)
            best = max(best, float((sx * fx + sy * fy).sum()) / norm)
    return best


def object_mask(drawn: np.ndarray) -> np.ndarray | None:
    """The isolated object's shape: the largest thing that isn't white."""
    standing = (drawn.min(axis=2) < WHITE).astype(np.uint8)
    standing = cv2.morphologyEx(standing, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    count, labels, stats, _ = cv2.connectedComponentsWithStats(standing)
    if count < 2:
        return None
    return labels == 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))


def video_picture(drawn: np.ndarray, mask: np.ndarray) -> bytes:
    """The object on white for the video, with room above it for flames, as a PNG."""
    ys, xs = np.nonzero(mask)
    x0, x1, y0, y1 = int(xs.min()), int(xs.max()) + 1, int(ys.min()), int(ys.max()) + 1
    alone = np.where(cv2.dilate(mask.astype(np.uint8), np.ones((5, 5)))[..., None] > 0, drawn, 255)
    cut = alone[y0:y1, x0:x1].astype(np.uint8)
    k = OBJECT_SHARE * PICTURE_SIDE / max(x1 - x0, y1 - y0)
    small = cv2.resize(cut, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
    h, w = small.shape[:2]
    out = np.full((PICTURE_SIDE, PICTURE_SIDE, 3), 255, np.uint8)
    left, top = (PICTURE_SIDE - w) // 2, round(FOOT * PICTURE_SIDE) - h
    out[top : top + h, left : left + w] = small
    return cv2.imencode(".png", out)[1].tobytes()


def tilted(splats: Splats, pitch: float) -> Splats:
    """The splats leant about x by `pitch`, their own turns with them."""
    c, s = math.cos(pitch), math.sin(pitch)
    x, y, z = splats["xyz"].T
    out = {**splats, "xyz": np.stack([x, y * c - z * s, y * s + z * c], axis=1)}
    if "rotation" in splats:
        a, b = math.cos(pitch / 2), math.sin(pitch / 2)
        w, i, j, k = splats["rotation"].T
        out["rotation"] = np.stack(
            [a * w - b * i, a * i + b * w, a * j - b * k, a * k + b * j], axis=1
        )
    return out


@dataclass(frozen=True)
class Fit:
    placement: Placement
    pitch: float
    # The overlap with the isolated object's shape, and the mean with the other frames' boxes
    # (None without any).
    overlap: float
    others: float | None

    @property
    def good(self) -> bool:
        return self.overlap >= MIN_OVERLAP and (self.others is None or self.others >= MIN_OTHER)


def fit(first: Splats, filmed: FilmedObject, hide: str | None, seed: int = 0) -> Fit:
    """The first frame's turn, tilt, size and place that cover the object as filmed best."""
    rng = np.random.default_rng(seed)
    points = solid(first)
    if len(points) < 50:
        raise GenerationError("animate", "The 3D animation's first frame is too faint to place.")
    points = points[rng.choice(len(points), min(FIT_POINTS, len(points)), replace=False)]
    middle = points.mean(axis=0)
    box = filmed.box
    mask = (
        cv2.resize(filmed.mask.astype(np.uint8), (RASTER, RASTER), interpolation=cv2.INTER_AREA) > 0
    )

    def put(p: np.ndarray) -> tuple[np.ndarray, Placement]:
        turn, pitch, scale, x, z = (float(v) for v in p)
        leant = tilted({"xyz": points - middle}, pitch)["xyz"]
        turned = turned_about_y(leant * scale, turn)
        base = float(np.quantile(turned[:, 1], 0.02))
        move = np.array([x, box.y - base, z])
        # The same, said of the frames tilted about their own origin.
        about = turned_about_y(tilted({"xyz": middle[None]}, pitch)["xyz"] * scale, turn)[0]
        px, py, pz = (float(v) for v in move - about)
        return turned + move, Placement(position=(px, py, pz), turn=turn, scale=scale, hide=hide)

    def scores(world: np.ndarray) -> tuple[float, float | None]:
        uv, depth = filmed.camera.project(world)
        x, y, side = filmed.square
        cells = np.floor((uv - [x, y]) / side * RASTER)
        ok = np.isfinite(cells).all(axis=1) & (depth > 0)
        inside = ok & ((cells >= 0) & (cells < RASTER)).all(axis=1)
        drawn = np.zeros((RASTER, RASTER), np.uint8)
        at = cells[inside].astype(int)
        drawn[at[:, 1], at[:, 0]] = 1
        shape = cv2.morphologyEx(drawn, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8)) > 0
        # What falls outside the square counts against it.
        missed = (~inside).mean() * mask.sum()
        main = float((shape & mask).sum() / max(1.0, float((shape | mask).sum()) + missed))
        rest: list[float] = []
        for camera, found in filmed.others:
            uv, depth = camera.project(world)
            near = uv[(depth > 0.1) & np.isfinite(uv).all(axis=1)]
            if len(near) < 10:
                rest.append(0.0)
                continue
            low, high = np.quantile(near, [0.01, 0.99], axis=0)
            seen = _clipped((low[0], low[1], high[0], high[1]), camera)
            rest.append(overlap(seen, found))
        return main, float(np.mean(rest)) if rest else None

    def cost(p: np.ndarray) -> float:
        if p[2] <= 0:
            return 9.0
        main, rest = scores(put(p)[0])
        return (1 - main) + (0.0 if rest is None else OTHER_WEIGHT * (1 - rest))

    towards = filmed.camera.centre - np.array([box.x, box.y, box.z])
    facing = math.atan2(towards[0], towards[2])
    down = math.atan2(towards[1], math.hypot(towards[0], towards[2]))
    size = place(first, box, (math.sin(facing), math.cos(facing))).scale
    steps = np.array([0.2, 0.15, 0.15 * size, 0.25, 0.25])
    best, best_cost = np.array([facing, -down, size, box.x, box.z]), math.inf
    for turn in (-15, 0, 15):
        for lean in (0.0, -down):
            p = np.array([facing + math.radians(turn), lean, size, box.x, box.z])
            c = cost(p)
            for n in range(FIT_STEPS):
                tried = p + rng.normal(size=5) * steps * (1 - 0.85 * n / FIT_STEPS)
                found = cost(tried)
                if found < c:
                    p, c = tried, found
            if c < best_cost:
                best, best_cost = p, c
    world, placement = put(best)
    main, rest = scores(world)
    return Fit(placement, float(best[1]), main, rest)


def aligner(
    filmed: FilmedObject, name: str, hide: str
) -> Callable[[list[Splats]], tuple[list[Splats], Placement]]:
    """Lines a hazard's frames up with the object as filmed, and checks it: tried twice, then
    refused, rather than put where it doesn't belong."""

    def align(frames: list[Splats]) -> tuple[list[Splats], Placement]:
        found: Fit | None = None
        for seed in (0, 1):
            found = fit(frames[0], filmed, hide, seed)
            LOG.info("Lined up with the %s: %s, tilt %.0f deg", name, _said(found), _deg(found))
            if found.good:
                return [tilted(frame, found.pitch) for frame in frames], found.placement
        assert found is not None
        raise GenerationError(
            "animate",
            f"The hazard couldn't be lined up with the {name} ({_said(found)}). Try again.",
        )

    return align


def _deg(found: Fit) -> float:
    return math.degrees(found.pitch)


def _said(found: Fit) -> str:
    rest: Any = "none" if found.others is None else f"{found.others:.2f}"
    return f"overlap {found.overlap:.2f}, other frames {rest}"
