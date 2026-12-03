"""A room's furniture, as part of the pipeline (#270, #317).

Two steps:
- **At the end of a reconstruction** (`layout` stage): a vision model on OpenRouter finds the
  furniture in the filmed frames, and the reconstruction's cameras place it in the room
  (`backend.filmed_layout`). `layout.txt` keeps one piece per line,
  `bbox_N=Bbox(label,x,bottom,z,yaw,width,depth,height)` in room metres (y up), after a
  `# source=<model>` line, with the placement it was measured in beside it (`layout-place.json`).
- **When a room is built from it** (`apply_layout`): each solid piece on the filmed floor becomes
  a static entity, the movable box goes to the freest floor, and `layout.json` records what was
  used. A layout gives no walls or openings: physics walls the floor, and exits come from Qwen's
  door finding (`backend.room_openings`).

SpatialLM made the layouts before #317; it read room v16's two beds, desk and wardrobes as one
4 m "sofa". A layout it made has no source line and is made again.
"""

import json
import math
import os
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

# Things that stand on the floor and are solid enough to bump into.
SOLID = {
    "bed", "desk", "chair", "table", "sofa", "cabinet", "wardrobe", "nightstand", "shelf",
    "bookshelf", "dresser", "stool", "bench", "tv_cabinet", "kitchen_counter", "refrigerator",
    "washing_machine",
}  # fmt: skip
# A layout's first line names what made it.
SOURCE = re.compile(r"^# source=(\S+)")
LINE = re.compile(r"^(\w+)=(\w+)\((.*)\)$")
MIN_OPACITY = 0.1
PLACE_FILE = "layout-place.json"


class LayoutUnavailable(Exception):
    """No layout could be made; the message says why. The room is built without a layout."""


class LayoutMissing(LayoutUnavailable):
    """What makes layouts isn't set up here (no OpenRouter key, no filmed frames)."""


def make_layout(reconstruction: Path) -> dict[str, Any]:
    """`layout.txt` for a reconstruction, with the placement it was measured in beside it, so a
    later placement (another floor, #311) is seen to need a new one. LayoutUnavailable if it
    can't be made."""
    from backend.live_room import build_room
    from backend.reconstruction.splat import read_ply

    report = json.loads((reconstruction / "report.json").read_text(encoding="utf-8"))
    place = build_room().placement(reconstruction / "room.ply", report.get("cameras", []))
    where = (place["rotation"], place["scale"], (0.0, place["lift"], 0.0))
    visible, _ = visible_points(read_ply(reconstruction / "room.ply"), *where)
    found = filmed_layout(reconstruction, place, visible)
    (reconstruction / PLACE_FILE).write_text(json.dumps(placed_by(place)), encoding="utf-8")
    return found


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
    """Whether the reconstruction's layout was found in its frames (not SpatialLM's, from before
    #317) in this placement."""
    try:
        made_in = json.loads((reconstruction / PLACE_FILE).read_text(encoding="utf-8"))
        text = (reconstruction / "layout.txt").read_text(encoding="utf-8")
    except (OSError, ValueError):
        return False
    now = placed_by(place)
    return SOURCE.match(text) is not None and bool(
        len(made_in) == len(now) and np.allclose(made_in, now, atol=1e-3)
    )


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


def apply_layout(
    room: Path,
    layout_text: str,
    write_box: Callable[[Path, str, tuple[float, float, float], str], None],
) -> dict[str, Any]:
    """The room in `room` laid out by `layout_text`: its manifest, box models and `layout.json`
    rewritten in place. `write_box(folder, name, size, colour)` writes a box model. Returns
    `layout.json`; with no solid piece on the filmed floor, nothing changes: {"rejected": why}."""
    named = SOURCE.match(layout_text)
    if named is None:
        return {"rejected": "it wasn't found in the filmed frames (SpatialLM's, from before #317)"}
    manifest = json.loads((room / "manifest.json").read_text(encoding="utf-8"))
    floor = next((e for e in manifest["entities"] if e["id"] == "floor"), None)
    if floor is None:
        return {"rejected": "the room has no floor"}
    half_w, half_d = floor["size"]["width"] / 2, floor["size"]["depth"] / 2
    x0, x1 = floor["position"]["x"] - half_w, floor["position"]["x"] + half_w
    z0, z1 = floor["position"]["z"] - half_d, floor["position"]["z"] + half_d
    pieces = [
        (args[0], [float(v) for v in args[1:8]])
        for _, kind, args in parse(layout_text)
        if kind == "Bbox" and args[0] in SOLID and len(args) == 8
    ]
    # On the filmed floor.
    pieces = [(label, v) for label, v in pieces if x0 <= v[0] <= x1 and z0 <= v[2] <= z1]
    if not pieces:
        return {"rejected": "no furniture was found on the filmed floor"}
    # Physics builds the walls round the floor; an old layout's pieces are replaced.
    entities = [e for e in manifest["entities"] if not e["id"].startswith(("wall_", "layout_"))]
    counts: dict[str, int] = {}
    footprints: list[tuple[float, float, float, float]] = []
    kept: list[str] = []
    for label, (x, bottom, z, yaw, width, depth, height) in pieces:
        counts[label] = counts.get(label, 0) + 1
        entity_id = f"layout_{label}_{counts[label]}"
        # Where the splat shows it: a phone video's floor can sit under the room's (#317).
        entities.append(
            {
                "id": entity_id,
                "label": label.replace("_", " ").capitalize(),
                "asset": f"{entity_id}.glb",
                "node": entity_id,
                "kind": "static",
                "selectable": False,
                "solid": True,
                "size": {"width": width, "height": height, "depth": depth},
                "position": {"x": x, "y": bottom, "z": z},
                "rotation": turn_about_y(yaw),
            }
        )
        write_box(room, entity_id, (width, height, depth), "#b49a7a")
        # Its footprint along the room's axes: turned a quarter, width and depth swap.
        along_x, along_z = (depth, width) if abs(math.sin(yaw)) > 0.7 else (width, depth)
        footprints.append((x - along_x / 2, x + along_x / 2, z - along_z / 2, z + along_z / 2))
        kept.append(
            f"{entity_id} {width:.2f} x {depth:.2f} x {height:.2f} m at x {x:.2f}, z {z:.2f}"
        )
    for entity in entities:
        if entity["kind"] == "movable":
            spot_x, spot_z = free_spot((x0, x1), (z0, z1), footprints)
            entity["position"].update({"x": spot_x, "y": 0.0, "z": spot_z})
    manifest["entities"] = entities
    (room / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    layout: dict[str, Any] = {
        "source": named.group(1),
        "walls": None,
        "openings": [],
        "furniture": kept,
        "raw": layout_text.splitlines(),
    }
    (room / "layout.json").write_text(json.dumps(layout, indent=2), encoding="utf-8")
    return layout
