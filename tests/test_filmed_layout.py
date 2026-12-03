"""The room's furniture found in its filmed frames (#317): synthetic cameras round a room with a
bed against a wall and a wardrobe seen only from the front, and a fake vision model that boxes
what each frame shows."""

import json
import math
from pathlib import Path

import cv2
import numpy as np
import pytest

from backend.filmed_layout import (
    MIN_DEPTH,
    Piece,
    find_pieces,
    floor_under,
    layout_text,
    read_pieces,
    spread,
)
from backend.filmed_object import FilmedCamera
from backend.room_layout import apply_layout

WIDTH, HEIGHT = 480, 640
RNG = np.random.default_rng(0)


def block(low: list[float], high: list[float], count: int) -> np.ndarray:
    return RNG.uniform(low, high, (count, 3))


# A 4 x 4 m room whose floor bows down 20 cm in the middle, as a phone video's can.
FLOOR = block([-2, 0, -2], [2, 0, 2], 20000)
FLOOR[:, 1] = -0.2 + 0.05 * (FLOOR[:, 0] ** 2 + FLOOR[:, 2] ** 2) / 4
BED = block([-1.9, 0.0, -1.0], [-0.9, 0.5, 1.0], 6000)  # 1 x 2 m, 50 cm high, by the x = -2 wall
WALL = block([-2.0, 0.0, -2.0], [-1.98, 2.5, 2.0], 8000)
# A wardrobe on the far wall, only its front filmed: 1.2 m wide, 2 m high.
WARDROBE = block([0.4, 0.0, -1.85], [1.6, 2.0, -1.84], 4000)


def floor_at(points: np.ndarray) -> np.ndarray:
    return -0.2 + 0.05 * (points[:, 0] ** 2 + points[:, 2] ** 2) / 4


def standing(points: np.ndarray) -> np.ndarray:
    return points + np.column_stack(
        [np.zeros(len(points)), floor_at(points), np.zeros(len(points))]
    )


ROOM = np.concatenate([FLOOR, standing(BED), WALL, standing(WARDROBE)])


def camera(
    eye: tuple[float, float, float], at: tuple[float, float, float], name: str, folder: Path
):
    centre = np.array(eye)
    forward = np.array(at) - centre
    forward /= np.linalg.norm(forward)
    right = np.cross(forward, [0.0, 1.0, 0.0])
    right /= np.linalg.norm(right)
    rotation = np.stack([right, -np.cross(right, forward), forward])
    K = np.array([[400.0, 0, WIDTH / 2], [0, 400.0, HEIGHT / 2], [0, 0, 1]])
    cv2.imwrite(str(folder / name), np.full((HEIGHT, WIDTH, 3), 200, np.uint8))
    return FilmedCamera(name, folder / name, WIDTH, HEIGHT, K, rotation, -rotation @ centre)


def boxed(seen: FilmedCamera, points: np.ndarray) -> tuple[float, float, float, float] | None:
    """Where a piece is in a frame, as shares of it, as a vision model would box it."""
    uv, depth = seen.project(points)
    at = uv[depth > 0]
    at = at[(at[:, 0] >= 0) & (at[:, 0] < WIDTH) & (at[:, 1] >= 0) & (at[:, 1] < HEIGHT)]
    if len(at) < 0.2 * len(points):
        return None
    return (
        float(at[:, 0].min() / WIDTH),
        float(at[:, 1].min() / HEIGHT),
        float(at[:, 0].max() / WIDTH),
        float(at[:, 1].max() / HEIGHT),
    )


@pytest.fixture
def cameras(tmp_path: Path) -> list[FilmedCamera]:
    """Filmed turning round from the middle of the room and walking a little."""
    made = []
    for step in range(16):
        angle = 2 * math.pi * step / 16
        eye = (0.4 * math.cos(angle), 1.3, 0.4 * math.sin(angle))
        at = (eye[0] + 2 * math.cos(angle + 2.4), 0.5, eye[2] + 2 * math.sin(angle + 2.4))
        made.append(camera(eye, at, f"frame_{step:03d}.jpg", tmp_path))
    return made


def vision(cameras: list[FilmedCamera], names: dict[str, str] | None = None):
    """A fake vision model: the bed and the wardrobe boxed where each frame shows them. `names`
    renames a piece in some frames, as the model does."""
    order = iter(cameras)

    def lister(_frame: bytes) -> list[tuple[str, tuple[float, float, float, float]]]:
        seen = next(order)
        found = []
        for label, points in (("bed", standing(BED)), ("wardrobe", standing(WARDROBE))):
            box = boxed(seen, points)
            if box is not None:
                found.append(((names or {}).get(f"{label}@{seen.name}", label), box))
        return found

    return lister


@pytest.fixture(autouse=True)
def one_at_a_time(monkeypatch):
    # The fake model answers frames in the order it's asked.
    monkeypatch.setattr("backend.filmed_layout.ASKED_AT_ONCE", 1)


def test_the_bed_is_measured_where_the_frames_show_it(cameras):
    pieces = {p.label: p for p in find_pieces(cameras, ROOM, vision(cameras))}
    bed = pieces["bed"]
    footprint = sorted((bed.width, bed.depth))
    assert footprint == pytest.approx([1.0, 2.0], abs=0.25)
    assert (bed.x, bed.z) == pytest.approx((-1.4, 0.0), abs=0.2)
    # Measured from the floor under it, not from 0: the floor there is 15 cm lower.
    assert bed.height == pytest.approx(0.5, abs=0.1)
    assert bed.bottom == pytest.approx(floor_at(np.array([[-1.4, 0, 0]]))[0], abs=0.06)


def test_a_piece_seen_only_from_the_front_is_given_depth_behind_it(cameras):
    wardrobe = next(p for p in find_pieces(cameras, ROOM, vision(cameras)) if p.label == "wardrobe")
    assert max(wardrobe.width, wardrobe.depth) == pytest.approx(1.2, abs=0.2)
    assert min(wardrobe.width, wardrobe.depth) == pytest.approx(MIN_DEPTH, abs=0.05)
    # Behind its front, towards the wall, not into the room.
    assert wardrobe.z < -1.84
    assert wardrobe.height == pytest.approx(2.0, abs=0.15)


def test_one_piece_called_two_names_is_one_piece(cameras):
    names = {f"wardrobe@{c.name}": "cabinet" for c in cameras[::2]}
    pieces = find_pieces(cameras, ROOM, vision(cameras, names))
    labels = sorted(p.label for p in pieces)
    assert len(pieces) == 2 and labels[0] == "bed" and labels[1] in ("cabinet", "wardrobe")


def test_a_piece_found_in_only_one_frame_is_not_trusted(cameras):
    only = cameras[3].name

    calls = iter(cameras)

    def once(frame: bytes):
        seen = next(calls)
        box = boxed(seen, standing(BED))
        return [("bed", box)] if seen.name == only and box else []

    assert find_pieces(cameras, ROOM, once) == []
    assert find_pieces(cameras, ROOM, lambda frame: []) == []


def test_the_floor_under_a_bowed_video_is_followed():
    found = floor_under(ROOM)
    on_floor = np.abs(ROOM[:, 1] - floor_at(ROOM)) < 1e-6
    assert np.abs(found[on_floor] - floor_at(ROOM[on_floor])).max() < 0.05


def test_the_vision_model_s_answer_is_read_with_only_known_labels():
    text = (
        'Here: [{"label": "Bed", "bbox_2d": [0, 500, 600, 1000]}, '
        '{"label": "lamp", "bbox_2d": [1, 2, 3, 4]}, '
        '{"label": "tv cabinet", "bbox_2d": [9, 9, 8, 8]},'
        ' {"label": "kitchen counter", "bbox_2d": [100, 200, 300, 400]}]'
    )
    assert read_pieces(text) == [
        ("bed", (0.0, 0.5, 0.6, 1.0)),
        ("kitchen_counter", (0.1, 0.2, 0.3, 0.4)),
    ]
    assert read_pieces("none here") == []


def test_frames_are_spread_along_the_video():
    assert spread(list(range(100)), 5) == [0, 25, 50, 74, 99]  # pyright: ignore[reportArgumentType]
    assert spread(list(range(3)), 5) == [0, 1, 2]  # pyright: ignore[reportArgumentType]


def test_a_found_layout_builds_the_room_with_its_pieces_where_the_splat_shows_them(tmp_path):
    """Written as SpatialLM's lines, the room builder takes it as it is: no walls, the filmed
    floor in their place, and a bed whose floor is under the room's kept there."""
    bed = Piece("bed", -1.4, 0.0, 0.0, 1.0, 2.0, 0.5, views=6, points=900, bottom=-0.15)
    room = tmp_path / "room"
    room.mkdir()
    floor = {
        "id": "floor",
        "label": "Floor",
        "asset": "floor.glb",
        "node": "floor",
        "kind": "static",
        "selectable": False,
        "size": {"width": 4.0, "height": 0.02, "depth": 4.0},
        "position": {"x": 0.0, "y": -0.02, "z": 0.0},
        "rotation": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0},
    }
    (room / "manifest.json").write_text(json.dumps({"entities": [floor]}), encoding="utf-8")
    written: list[str] = []
    layout = apply_layout(
        room,
        layout_text([bed], "qwen/qwen3.8-flash"),
        ROOM,
        lambda folder, name, size, colour: written.append(name),
    )
    assert layout["source"] == "qwen/qwen3.8-flash"
    assert layout["walls"] is None and layout["walls_rejected"] == "no walls were measured"
    manifest = json.loads((room / "manifest.json").read_text(encoding="utf-8"))
    (made,) = [e for e in manifest["entities"] if e["id"] == "layout_bed_1"]
    assert made["position"]["y"] == pytest.approx(-0.15)
    assert made["size"] == pytest.approx({"width": 1.0, "height": 0.5, "depth": 2.0})
    assert (made["position"]["x"], made["position"]["z"]) == pytest.approx((-1.4, 0.0), abs=1e-3)
    assert "layout_bed_1" in written


def test_a_room_laid_out_by_spatiallm_is_laid_out_again_once_it_is_found_in_frames(
    tmp_path, monkeypatch
):
    """Room v16 kept SpatialLM's one "sofa" though its floor hadn't changed: the layout of the
    maker no longer used is stale."""
    from backend.room_layout import PLACE_FILE, layout_is_current, placed_by

    place = {"rotation": (0.0, 0.0, 0.0, 1.0), "scale": 1.0, "lift": 0.0}
    (tmp_path / PLACE_FILE).write_text(json.dumps(placed_by(place)), encoding="utf-8")
    (tmp_path / "layout.txt").write_text("bbox_0=Bbox(sofa,0,0,0.3,0,2,1,0.6)\n", encoding="utf-8")
    monkeypatch.delenv("ESCAPE_ROOM_LAYOUT", raising=False)
    assert not layout_is_current(tmp_path, place)
    monkeypatch.setenv("ESCAPE_ROOM_LAYOUT", "spatiallm")
    assert layout_is_current(tmp_path, place)
    (tmp_path / "layout.txt").write_text(layout_text([], "qwen"), encoding="utf-8")
    assert not layout_is_current(tmp_path, place)
    monkeypatch.delenv("ESCAPE_ROOM_LAYOUT")
    assert layout_is_current(tmp_path, place)
