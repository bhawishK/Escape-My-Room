"""A room's layout, as part of the pipeline (#270; from the #206 experiment).

The furniture is found by a vision model on OpenRouter in the filmed frames (#317,
`backend.filmed_layout`), written as SpatialLM's lines; SpatialLM itself is still there with
ESCAPE_ROOM_LAYOUT=spatiallm. SpatialLM's two steps:
- **On the GPU desktop, at the end of a reconstruction** (`layout` stage): the splat's visible
  points, placed in metres as the room builder will place them, are written as SpatialLM's point
  cloud (z up, walls along x and y), and SpatialLM (its own env, like L4GM's) writes `layout.txt`:
  walls, doors, windows and furniture boxes, one per line.
- **When a room is built from it** (`apply_layout`): solid furniture becomes static entities,
  their tops checked against the splat; the floor becomes the rectangle the walls enclose; the
  movable box goes to the freest floor; and `layout.json` keeps the walls and openings, which give
  the dollhouse its walls (#269). Walls that fail the plausibility check are left out, but the
  furniture standing on the filmed floor is still used (#305): the drill needs it.

SpatialLM's frame is z up: a room point (x, y, z) with y up is (x, -z, y) there, and back.
"""

import json
import math
import os
import re
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

SPATIALLM_MODEL = "manycore-research/SpatialLM1.1-Qwen-0.5B"
SPATIALLM_SEED = 0
# Things that stand on the floor and are solid enough to bump into; soft or flat ones are left out.
SOLID = {
    "bed", "desk", "chair", "table", "sofa", "cabinet", "wardrobe", "nightstand", "shelf",
    "bookshelf", "dresser", "stool", "bench", "tv_cabinet", "washing_cabinet", "bar",
    "kitchen_counter", "refrigerator", "washing_machine",
}  # fmt: skip
# The first line of a layout not written by SpatialLM names what wrote it.
SOURCE = re.compile(r"^# source=(\S+)")
LINE = re.compile(r"^(\w+)=(\w+)\((.*)\)$")
MIN_OPACITY = 0.1
PLACE_FILE = "layout-place.json"
MARGIN = 0.5
# SpatialLM reads only the filmed room (#303): a phone video's splat also has floaters and
# background tens of metres away, which SpatialLM reads as a huge room (and which make its input
# too long for the 8 GB GPU). Kept: points within REACH of where the phone was, across the floor,
# and from just under the floor to CEILING.
REACH = 2.5
# A run that fails (out of GPU memory in a large open space) is tried once more on this reach.
RETRY_REACH = 1.5
UNDER_FLOOR = 0.2
CEILING = 3.0
# A layout is used only if it is plausible (#270): SpatialLM reads a phone video's splat, floaters
# and all, and can see a room twice the size, or walls starting a metre under the floor (seen on
# room 10's raw splat). Its walls must be this high, start this near the floor, and fit inside the
# floor the room builder found, give or take this much.
# Room v13's 3.28 m (#303) was a wrong floor, not a tall room (#311).
WALL_HEIGHTS = (2.2, 3.2)
WALL_BASE = 0.15
FLOOR_SLACK = 0.5
# Without plausible walls, a piece of furniture is kept only if its bottom is this near the floor
# (a layout read from a misplaced cloud stands everything under it) and it's on the filmed floor.
STANDING = 0.3


class LayoutUnavailable(Exception):
    """No layout could be made; the message says why. The room is built without a layout."""


class LayoutMissing(LayoutUnavailable):
    """What makes layouts isn't set up here (SpatialLM not installed, no OpenRouter key)."""


def layout_maker() -> str:
    """What makes layouts: "openrouter" (the default, #317) or "spatiallm"."""
    return os.environ.get("ESCAPE_ROOM_LAYOUT") or "openrouter"


def spatiallm_dir() -> Path:
    return Path(os.environ.get("ESCAPE_ROOM_SPATIALLM_DIR") or Path.home() / "spatiallm")


def z_up(points: np.ndarray) -> np.ndarray:
    """Room metres (y up) as SpatialLM's frame (z up)."""
    return np.column_stack([points[:, 0], -points[:, 2], points[:, 1]])


def to_room(x: float, y: float, z: float) -> tuple[float, float, float]:
    """A point of SpatialLM's frame in the room's (y up)."""
    return x, z, -y


def write_points(path: Path, points: np.ndarray, colours: np.ndarray) -> int:
    """`points` (room metres) as SpatialLM's coloured point cloud, strays far outside cut off."""
    cloud = z_up(points)
    low = np.percentile(cloud, 1, axis=0) - MARGIN
    high = np.percentile(cloud, 99, axis=0) + MARGIN
    core = np.all((cloud >= low) & (cloud <= high), axis=1)
    cloud, colours = cloud[core], colours[core]
    rows = np.zeros(
        len(cloud),
        dtype=[
            ("x", "<f4"),
            ("y", "<f4"),
            ("z", "<f4"),
            ("red", "u1"),
            ("green", "u1"),
            ("blue", "u1"),
        ],
    )
    for i, key in enumerate("xyz"):
        rows[key] = cloud[:, i]
    for i, key in enumerate(("red", "green", "blue")):
        rows[key] = np.round(np.clip(colours[:, i], 0, 1) * 255).astype(np.uint8)
    header = (
        "ply\nformat binary_little_endian 1.0\n"
        f"element vertex {len(rows)}\n"
        "property float x\nproperty float y\nproperty float z\n"
        "property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n"
    )
    with path.open("wb") as file:
        file.write(header.encode("ascii"))
        rows.tofile(file)
    return len(rows)


def filmed_room(
    points: np.ndarray, colours: np.ndarray, cameras: np.ndarray, reach: float = REACH
) -> tuple[np.ndarray, np.ndarray]:
    """The points of the filmed room (room metres, y up): within `reach` of the cameras'
    positions across the floor, and between just under the floor and CEILING. Without cameras,
    all of them."""
    if len(cameras) == 0:
        return points, colours
    low = cameras[:, [0, 2]].min(axis=0) - reach
    high = cameras[:, [0, 2]].max(axis=0) + reach
    across = points[:, [0, 2]]
    kept = (
        np.all((across >= low) & (across <= high), axis=1)
        & (points[:, 1] >= -UNDER_FLOOR)
        & (points[:, 1] <= CEILING)
    )
    return points[kept], colours[kept]


def run_spatiallm(points: Path, out: Path, folder: Path | None = None) -> None:
    """SpatialLM's layout of `points`, written to `out`. LayoutUnavailable when it can't run."""
    folder = folder or spatiallm_dir()
    # Its own env's Python; a setting can name another (the tests use a fake SpatialLM).
    configured = os.environ.get("ESCAPE_ROOM_SPATIALLM_PYTHON")
    python = Path(configured) if configured else folder / ".venv" / "bin" / "python"
    if not (folder / "inference.py").is_file() or not python.is_file():
        raise LayoutMissing(f"SpatialLM isn't installed in {folder}.")
    environment = {key: value for key, value in os.environ.items() if key != "HF_TOKEN"}
    # The model is downloaded once at install; a saved login that expired breaks downloads.
    environment |= {"HF_HUB_OFFLINE": "1", "HF_HUB_DISABLE_IMPLICIT_TOKEN": "1"}
    # Less fragmented GPU memory: on the 8 GB card a large room fell 30 MB short without it (#303).
    environment["PYTORCH_CUDA_ALLOC_CONF"] = "expandable_segments:True"
    # Written beside the old layout and swapped in, so a failed run never passes for a new one.
    made = out.with_name(out.name + ".new")
    made.unlink(missing_ok=True)
    command = [
        str(python), "inference.py", "--point_cloud", str(points.resolve()),
        "--output", str(made.resolve()), "--model_path", SPATIALLM_MODEL,
        "--seed", str(SPATIALLM_SEED),
    ]  # fmt: skip
    done = subprocess.run(
        command, cwd=folder, env=environment, capture_output=True, text=True, timeout=900
    )
    if done.returncode != 0 or not made.is_file():
        raise LayoutUnavailable("SpatialLM failed: " + failure(done.stderr or done.stdout))
    made.replace(out)


def make_layout(reconstruction: Path, work: Path) -> dict[str, Any]:
    """`layout.txt` for a reconstruction, with the placement it was measured in beside it, so a
    later placement (another floor, #311) is seen to need a new one. LayoutUnavailable if it
    can't be made. By SpatialLM, a failed run is tried once more on less of the room (#305)."""
    from backend.live_room import build_room
    from backend.reconstruction.splat import read_ply

    report = json.loads((reconstruction / "report.json").read_text(encoding="utf-8"))
    place = build_room().placement(reconstruction / "room.ply", report.get("cameras", []))
    where = (place["rotation"], place["scale"], (0.0, place["lift"], 0.0))
    visible, colours = visible_points(read_ply(reconstruction / "room.ply"), *where)
    if layout_maker() != "spatiallm":
        found = filmed_layout(reconstruction, place, visible)
        (reconstruction / PLACE_FILE).write_text(json.dumps(placed_by(place)), encoding="utf-8")
        return found
    cameras = np.array([c["position"] for c in report.get("cameras", [])], dtype=float)
    walk = placed_points(cameras.reshape(-1, 3), *where)
    cloud, out = work / "layout-points.ply", reconstruction / "layout.txt"
    count = write_points(cloud, *filmed_room(visible, colours, walk))
    first_try: str | None = None
    try:
        run_spatiallm(cloud, out)
    except LayoutUnavailable as exc:
        if isinstance(exc, LayoutMissing) or len(walk) == 0:
            raise
        first_try = str(exc)
        count = write_points(cloud, *filmed_room(visible, colours, walk, RETRY_REACH))
        run_spatiallm(cloud, out)
    (reconstruction / PLACE_FILE).write_text(json.dumps(placed_by(place)), encoding="utf-8")
    lines = out.read_text(encoding="utf-8").splitlines()
    return {
        "layout": out.name,
        **({"first_try": first_try} if first_try else {}),
        "points": count,
        "walls": sum("=Wall(" in line for line in lines),
        "objects": sum("=Bbox(" in line for line in lines),
    }


def filmed_layout(
    reconstruction: Path, place: dict[str, Any], visible: np.ndarray
) -> dict[str, Any]:
    """`layout.txt` from the furniture a vision model finds in the filmed frames (#317)."""
    from backend.filmed_layout import LABELS, LIST, find_pieces, layout_text, read_pieces
    from backend.filmed_object import filmed_cameras
    from backend.furniture_generation import GenerationError
    from backend.openrouter_picture import OpenRouterPictures, PictureSettings
    from backend.openrouter_spend import Spending
    from backend.prepared_room import SplatPlacement

    key = os.environ.get("OPENROUTER_API_KEY")
    if not key:
        raise LayoutMissing("The server has no OpenRouter key to find the furniture with.")
    if not (reconstruction / "work" / "colmap" / "undistorted").is_dir():
        raise LayoutMissing("The reconstruction has no filmed frames to find the furniture in.")
    x, y, z, w = place["rotation"]
    placement = SplatPlacement.model_validate(
        {
            "position": {"x": 0.0, "y": place["lift"], "z": 0.0},
            "rotation": {"x": x, "y": y, "z": z, "w": w},
            "scale": place["scale"],
        }
    )
    settings = PictureSettings.from_environment()
    pictures = OpenRouterPictures(key, settings, Spending.from_environment())
    question = LIST.format(labels=", ".join(LABELS))
    asked: list[str] = []

    def lister(frame: bytes) -> list[tuple[str, tuple[float, float, float, float]]]:
        try:
            answer = read_pieces(pictures.ask(frame, question, "list the furniture"))
        except GenerationError as exc:
            asked.append(exc.message)
            return []
        asked.append("")
        return answer

    pieces = find_pieces(filmed_cameras(reconstruction, placement), visible, lister)
    failed = [why for why in asked if why]
    if failed and len(failed) == len(asked):
        raise LayoutUnavailable(f"The vision model couldn't be asked: {failed[0]}")
    out = reconstruction / "layout.txt"
    made = out.with_name(out.name + ".new")
    made.write_text(layout_text(pieces, settings.vision_model), encoding="utf-8")
    made.replace(out)
    return {
        "layout": out.name,
        "source": settings.vision_model,
        "frames": len(asked),
        **({"frames_failed": len(failed)} if failed else {}),
        "walls": 0,
        "objects": len(pieces),
        "found": [f"{p.label} {p.width:.2f} x {p.depth:.2f} x {p.height:.2f} m" for p in pieces],
    }


def placed_by(place: dict[str, Any]) -> list[float]:
    """A placement as numbers to compare."""
    return [round(float(v), 4) for v in (*place["rotation"], place["scale"], place["lift"])]


def layout_is_current(reconstruction: Path, place: dict[str, Any]) -> bool:
    """Whether the reconstruction's layout was measured in this placement, by what makes layouts
    now: a room laid out by SpatialLM is found again in its frames once that is the default."""
    try:
        made_in = json.loads((reconstruction / PLACE_FILE).read_text(encoding="utf-8"))
        text = (reconstruction / "layout.txt").read_text(encoding="utf-8")
    except (OSError, ValueError):
        return False
    if (SOURCE.match(text) is not None) != (layout_maker() != "spatiallm"):
        return False
    now = placed_by(place)
    return bool(len(made_in) == len(now) and np.allclose(made_in, now, atol=1e-3))


def failure(output: str) -> str:
    """What went wrong, from a failed run's output: the first line naming an error (such as
    CUDA running out of memory, which a later timeout in SpatialLM's reader would hide), else the
    last lines."""
    lines = [line.strip() for line in output.strip().splitlines() if line.strip()]
    named = [line for line in lines if re.match(r"^[\w.]*(Error|Exception)\b", line)]
    return named[0][:300] if named else " | ".join(lines[-3:])


def placed_points(
    xyz: np.ndarray,
    rotation: tuple[float, float, float, float],
    scale: float,
    position: tuple[float, float, float],
) -> np.ndarray:
    """Splat points in room metres: turned by the unit quaternion (x, y, z, w), scaled, moved."""
    qx, qy, qz, qw = rotation
    q = np.array([qx, qy, qz])
    t = 2 * np.cross(q, xyz)
    turned = xyz + qw * t + np.cross(q, t)
    return np.asarray(position) + scale * turned


def visible_points(
    splat: dict[str, np.ndarray],
    rotation: tuple[float, float, float, float],
    scale: float,
    position: tuple[float, float, float],
) -> tuple[np.ndarray, np.ndarray]:
    """The splat's visible points in room metres, and their colours (0..1)."""
    shown = 1 / (1 + np.exp(-splat["opacities"])) > MIN_OPACITY
    colours = 0.5 + 0.28209479177387814 * splat["sh0"].reshape(len(splat["means"]), -1)[:, :3]
    return placed_points(splat["means"][shown], rotation, scale, position), colours[shown]


def room_points(room: Path) -> np.ndarray:
    """The visible points of the room in `room`, in room metres, as its manifest places them."""
    from backend.reconstruction.splat import read_ply

    manifest: dict[str, Any] = json.loads((room / "manifest.json").read_text(encoding="utf-8"))
    entry: dict[str, Any] = manifest.get("splat") or {}
    rotation: dict[str, float] = entry.get("rotation") or {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0}
    position: dict[str, float] = entry.get("position") or {"x": 0.0, "y": 0.0, "z": 0.0}
    points, _ = visible_points(
        read_ply(room / entry.get("asset", "room.ply")),
        (rotation["x"], rotation["y"], rotation["z"], rotation["w"]),
        float(entry.get("scale", 1.0)),
        (position["x"], position["y"], position["z"]),
    )
    return points


def parse(text: str) -> list[tuple[str, str, list[str]]]:
    items: list[tuple[str, str, list[str]]] = []
    for line in text.splitlines():
        match = LINE.match(line.strip())
        if match:
            name, kind, args = match.groups()
            items.append((name, kind, [arg.strip() for arg in args.split(",")]))
    return items


def turn_about_y(angle: float) -> dict[str, float]:
    return {"x": 0.0, "y": math.sin(angle / 2), "z": 0.0, "w": math.cos(angle / 2)}


def measured_top(
    points: np.ndarray, centre: tuple[float, float], size: tuple[float, float], top: float
) -> float:
    """The densest flat layer of splats inside the footprint's middle, if clearly below `top`:
    SpatialLM's box may include a bed's frame or posts."""
    (cx, cz), (width, depth) = centre, size
    inside = (
        (np.abs(points[:, 0] - cx) < width * 0.4)
        & (np.abs(points[:, 2] - cz) < depth * 0.4)
        & (points[:, 1] > 0.15)
        & (points[:, 1] < top + 0.3)
    )
    if inside.sum() < 200:
        return top
    counts, edges = np.histogram(points[inside, 1], np.arange(0.15, top + 0.3, 0.02))
    layer = float(edges[int(np.argmax(counts))] + 0.01)
    return layer if layer < 0.85 * top else top


def free_spot(
    x: tuple[float, float],
    z: tuple[float, float],
    footprints: list[tuple[float, float, float, float]],
    margin: float = 0.25,
) -> tuple[float, float]:
    """The floor point furthest from every footprint (x0, x1, z0, z1) and the walls."""
    best, far = ((x[0] + x[1]) / 2, (z[0] + z[1]) / 2), -1.0
    for px in np.arange(x[0] + margin, x[1] - margin, 0.05):
        for pz in np.arange(z[0] + margin, z[1] - margin, 0.05):
            gap = min(px - x[0], x[1] - px, pz - z[0], z[1] - pz)
            for fx0, fx1, fz0, fz1 in footprints:
                dx, dz = max(fx0 - px, 0, px - fx1), max(fz0 - pz, 0, pz - fz1)
                gap = min(gap, float(np.hypot(dx, dz)))
            if gap > far:
                best, far = (float(px), float(pz)), gap
    return best


def implausible(
    outline: tuple[float, float, float, float],
    height: float,
    base: float,
    floor: dict[str, Any] | None,
) -> str | None:
    """Why SpatialLM's walls can't be this room's, or None if they can (#270)."""
    if not WALL_HEIGHTS[0] <= height <= WALL_HEIGHTS[1]:
        return f"its walls are {height:.2f} m high, not {WALL_HEIGHTS[0]}–{WALL_HEIGHTS[1]} m"
    if abs(base) > WALL_BASE:
        return f"its walls start {base:+.2f} m from the floor"
    if floor is not None:
        x0, x1, z0, z1 = outline
        half_w, half_d = floor["size"]["width"] / 2, floor["size"]["depth"] / 2
        fx, fz = floor["position"]["x"], floor["position"]["z"]
        inside = (
            x0 >= fx - half_w - FLOOR_SLACK
            and x1 <= fx + half_w + FLOOR_SLACK
            and z0 >= fz - half_d - FLOOR_SLACK
            and z1 <= fz + half_d + FLOOR_SLACK
        )
        if not inside:
            return (
                f"its walls ({x1 - x0:.2f} x {z1 - z0:.2f} m) reach past the filmed floor "
                f"({2 * half_w:.2f} x {2 * half_d:.2f} m)"
            )
    return None


def standing(
    args: list[str], outline: tuple[float, float, float, float], measured: bool = False
) -> bool:
    """Whether a Bbox's piece stands on the floor (its bottom within STANDING of it) with its
    centre inside `outline` (x0, x1, z0, z1, room metres). One `measured` from the floor under it
    (#317) is on the floor already."""
    x, y, z, _, _, _, height = (float(v) for v in args[1:8])
    cx, cy, cz = to_room(x, y, z)
    x0, x1, z0, z1 = outline
    on_floor = measured or abs(cy - height / 2) <= STANDING
    return on_floor and x0 <= cx <= x1 and z0 <= cz <= z1


def apply_layout(
    room: Path,
    layout_text: str,
    points: np.ndarray,
    write_box: Callable[[Path, str, tuple[float, float, float], str], None],
) -> dict[str, Any]:
    """The room in `room` laid out by SpatialLM's `layout_text`: its manifest, box models and
    `layout.json` rewritten in place. `points` are the splat's visible points in room metres;
    `write_box(folder, name, size, colour)` writes a box model. Returns `layout.json`. Walls that
    aren't plausible are left out, with why as "walls_rejected", and only furniture standing on
    the filmed floor is kept; with no furniture either, nothing changes: {"rejected": why}."""
    items = parse(layout_text)
    named = SOURCE.match(layout_text)
    # A layout found in the filmed frames measured its pieces from the floor under them (#317).
    filmed = named is not None
    walls = [[float(v) for v in args] for _, kind, args in items if kind == "Wall"]
    manifest = json.loads((room / "manifest.json").read_text(encoding="utf-8"))
    floor = next((e for e in manifest["entities"] if e["id"] == "floor"), None)
    why: str | None = "no walls were measured" if filmed else "SpatialLM found no walls"
    x0 = x1 = z0 = z1 = height = 0.0
    if walls:
        corners = [to_room(*w[0:3]) for w in walls] + [to_room(*w[3:6]) for w in walls]
        xs, zs = [corner[0] for corner in corners], [corner[2] for corner in corners]
        x0, x1, z0, z1 = min(xs), max(xs), min(zs), max(zs)
        height = max(wall[6] for wall in walls)
        why = implausible((x0, x1, z0, z1), height, min(wall[2] for wall in walls), floor)
    if why is not None:
        if floor is None:
            return {"rejected": why}
        # The filmed floor stands in for the walls' outline.
        half_w, half_d = floor["size"]["width"] / 2, floor["size"]["depth"] / 2
        x0, x1 = floor["position"]["x"] - half_w, floor["position"]["x"] + half_w
        z0, z1 = floor["position"]["z"] - half_d, floor["position"]["z"] + half_d
        if not any(
            kind == "Bbox" and args[0] in SOLID and standing(args, (x0, x1, z0, z1), filmed)
            for _, kind, args in items
        ):
            return {"rejected": why}
    entities: list[dict[str, Any]] = []
    for entity in manifest["entities"]:
        if entity["id"].startswith(("wall_", "layout_")):
            continue  # physics builds the walls round the floor; old layouts are replaced
        if entity["id"] == "floor" and why is None:
            entity["size"].update({"width": x1 - x0, "depth": z1 - z0})
            entity["position"].update({"x": (x0 + x1) / 2, "z": (z0 + z1) / 2})
            write_box(room, "floor", (x1 - x0, entity["size"]["height"], z1 - z0), "#8d9399")
        entities.append(entity)

    counts: dict[str, int] = {}
    openings: list[dict[str, Any]] = []
    footprints: list[tuple[float, float, float, float]] = []
    kept: list[str] = []
    for name, kind, args in items:
        if kind in ("Door", "Window") and why is None:
            x, y, z = to_room(*(float(v) for v in args[1:4]))
            openings.append(
                {
                    "id": name,
                    "kind": kind.lower(),
                    "wall": args[0],
                    "centre": [x, y, z],
                    "width": float(args[4]),
                    "height": float(args[5]),
                }
            )
        if kind != "Bbox" or args[0] not in SOLID:
            continue
        if why is not None and not standing(args, (x0, x1, z0, z1), filmed):
            continue
        label = args[0]
        x, y, z, angle, sx, sy, sz = (float(v) for v in args[1:8])
        cx, cy, cz = to_room(x, y, z)
        counts[label] = counts.get(label, 0) + 1
        entity_id = f"layout_{label}_{counts[label]}"
        # Its footprint along the room's axes: turned a quarter, width and depth swap.
        quarter = abs(math.sin(angle)) > 0.7
        along_x, along_z = (sy, sx) if quarter else (sx, sy)
        if filmed:
            # Where the splat shows it: a phone video's floor can sit under the room's (#317).
            bottom, top = cy - sz / 2, cy + sz / 2
        else:
            bottom = max(0.0, cy - sz / 2)  # standing on the floor, never below it
            top = measured_top(points, (cx, cz), (along_x, along_z), cy + sz / 2)
        entities.append(
            {
                "id": entity_id,
                "label": label.replace("_", " ").capitalize(),
                "asset": f"{entity_id}.glb",
                "node": entity_id,
                "kind": "static",
                "selectable": False,
                "solid": True,
                "size": {"width": sx, "height": top - bottom, "depth": sy},
                "position": {"x": cx, "y": bottom, "z": cz},
                "rotation": turn_about_y(angle),
            }
        )
        write_box(room, entity_id, (sx, top - bottom, sy), "#b49a7a")
        footprints.append((cx - along_x / 2, cx + along_x / 2, cz - along_z / 2, cz + along_z / 2))
        kept.append(
            f"{entity_id} {sx:.2f} x {sy:.2f} x {top - bottom:.2f} m at x {cx:.2f}, z {cz:.2f}"
        )
    for entity in entities:
        if entity["kind"] == "movable":
            x, z = free_spot((x0, x1), (z0, z1), footprints)
            entity["position"].update({"x": x, "y": 0.0, "z": z})
    manifest["entities"] = entities
    (room / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    layout: dict[str, Any] = {
        "source": named.group(1) if named else SPATIALLM_MODEL.split("/")[-1],
        "walls": {"x": [x0, x1], "z": [z0, z1], "height": height} if why is None else None,
        "openings": openings,
        "furniture": kept,
        "raw": layout_text.splitlines(),
    }
    if why is not None:
        layout["walls_rejected"] = why
    (room / "layout.json").write_text(json.dumps(layout, indent=2), encoding="utf-8")
    return layout
