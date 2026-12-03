"""The room's layout as part of the pipeline (#270, #317): the furniture found in the filmed frames
becomes the room's objects when it is built; a layout of another placement, or one SpatialLM made
before #317, is found again. Build seams, with the vision model's part faked."""

import json
import shutil
from pathlib import Path

import numpy as np
import pytest

from backend.live_room import LiveRooms
from backend.prepared_room import load_prepared_room
from backend.room_layout import PLACE_FILE, LayoutMissing, layout_is_current, placed_points

ROOT = Path(__file__).resolve().parents[1]
SPLAT_ROOM = ROOT / "assets" / "splat-room"

# A layout found in the frames: a bed 1.9 x 1.0 m along x, its floor 5 cm under the room's, and a
# curtain, which isn't solid.
LAYOUT = """# source=qwen/qwen3.8-flash
bbox_0=Bbox(bed,0.0000,-0.0500,-0.4500,0.0000,1.9000,1.0000,0.5600)
bbox_1=Bbox(curtain,-1.1000,0.0000,0.0000,0.0000,0.1000,1.5000,2.0000)
"""
# What SpatialLM wrote for the same room before #317: z up, with walls.
SPATIALLM = """wall_0=Wall(-1.2,1.0,0.0,1.2,1.0,0.0,2.4,0.0)
bbox_0=Bbox(sofa,0.0,0.45,0.28,0.0,1.9,1.0,0.56)
"""


def reconstruction(tmp_path: Path, layout: str | None = LAYOUT, current: bool = True) -> Path:
    """A reconstruction's output as the pipeline leaves it: the splat, its report, its layout and
    the placement that layout was measured in."""
    folder = tmp_path / "reconstruction"
    folder.mkdir(parents=True)
    shutil.copy(SPLAT_ROOM / "room.ply", folder / "room.ply")
    (folder / "report.json").write_text(json.dumps({"cameras": []}), encoding="utf-8")
    if layout is not None:
        (folder / "layout.txt").write_text(layout, encoding="utf-8")
        place = placed_now(folder) if current else [0, 0, 0, 1, 1.7, -1.0]
        (folder / PLACE_FILE).write_text(json.dumps(place), encoding="utf-8")
    return folder


def placed_now(folder: Path) -> list[float]:
    from backend.live_room import build_room
    from backend.room_layout import placed_by

    return placed_by(build_room().placement(folder / "room.ply", []))


@pytest.fixture
def finder(monkeypatch):
    """The vision model's part, faked: each call writes LAYOUT and is counted."""
    calls: list[Path] = []

    def found(reconstruction: Path, place, visible):
        calls.append(reconstruction)
        (reconstruction / "layout.txt").write_text(LAYOUT, encoding="utf-8")
        return {"layout": "layout.txt", "objects": 1}

    monkeypatch.setattr("backend.room_layout.filmed_layout", found)
    return calls


def test_a_room_built_with_a_layout_has_its_furniture_where_the_splat_shows_it(tmp_path, finder):
    rooms = LiveRooms(tmp_path / "data", SPLAT_ROOM)
    before, _ = rooms.build("job_aa", reconstruction(tmp_path / "a", layout=None), 6)
    loaded, folder = rooms.build("job_ab", reconstruction(tmp_path / "b"), 7)
    ids = [entity.id for entity in loaded.entities]
    # The bed, not the curtain (soft things are left out).
    assert "layout_bed_1" in ids and not any("curtain" in id_ for id_ in ids)
    bed = next(e for e in loaded.entities if e.id == "layout_bed_1")
    assert (bed.size.width, bed.size.height, bed.size.depth) == pytest.approx((1.9, 0.56, 1.0))
    assert (bed.position.x, bed.position.y, bed.position.z) == pytest.approx((0.0, -0.05, -0.45))
    # The floor stays as filmed, and a layout gives no walls.
    floor = next(e for e in loaded.entities if e.id == "floor")
    assert floor.size == next(e for e in before.entities if e.id == "floor").size
    assert loaded.walls == []
    layout = json.loads((folder / "layout.json").read_text(encoding="utf-8"))
    assert layout["source"] == "qwen/qwen3.8-flash" and layout["walls"] is None
    # Its layout was current, so only the room without one had one found.
    assert finder == [tmp_path / "a" / "reconstruction"]


def test_a_room_built_without_a_layout_has_one_found(tmp_path, finder):
    loaded, _ = LiveRooms(tmp_path / "data", SPLAT_ROOM).build(
        "job_cd", reconstruction(tmp_path, layout=None), 8
    )
    assert len(finder) == 1
    assert "layout_bed_1" in [entity.id for entity in loaded.entities]


def test_a_layout_spatiallm_made_is_found_again_in_the_frames(tmp_path, finder):
    """#317: room v16 kept SpatialLM's one "sofa"; now its layout is made again."""
    source = reconstruction(tmp_path, SPATIALLM)
    loaded, _ = LiveRooms(tmp_path / "data", SPLAT_ROOM).build("job_sp", source, 16)
    assert len(finder) == 1
    assert [e.id for e in loaded.entities if e.id.startswith("layout_")] == ["layout_bed_1"]


def test_a_layout_of_another_placement_is_made_again_when_the_room_is_built(tmp_path, finder):
    """#311: a layout measured against a wrong floor must not outlive it."""
    source = reconstruction(tmp_path, current=False)
    rooms = LiveRooms(tmp_path / "data", SPLAT_ROOM)
    rooms.build("job_mn", source, 13)
    assert len(finder) == 1
    # Now it's of this placement, and isn't made again.
    rooms.build("job_mn", source, 14)
    assert len(finder) == 1


def test_a_layout_that_can_t_be_made_again_is_never_used(tmp_path, monkeypatch):
    def missing(reconstruction, place, visible):
        raise LayoutMissing("The server has no OpenRouter key to find the furniture with.")

    monkeypatch.setattr("backend.room_layout.filmed_layout", missing)
    for name, source in (
        ("old", reconstruction(tmp_path / "a", current=False)),
        ("spatiallm", reconstruction(tmp_path / "b", SPATIALLM)),
    ):
        loaded, folder = LiveRooms(tmp_path / name, SPLAT_ROOM).build("job_op", source, 15)
        assert not any(e.id.startswith("layout_") for e in loaded.entities)
        assert not (folder / "layout.json").exists()


def test_furniture_off_the_filmed_floor_is_not_used(tmp_path, finder):
    away = LAYOUT.replace("Bbox(bed,0.0000", "Bbox(bed,9.0000")
    loaded, folder = LiveRooms(tmp_path / "data", SPLAT_ROOM).build(
        "job_kl", reconstruction(tmp_path, away), 12
    )
    assert not any(entity.id.startswith("layout_") for entity in loaded.entities)
    assert not (folder / "layout.json").exists()


def test_a_built_room_with_a_layout_still_loads_as_a_prepared_room(tmp_path, finder):
    rooms = LiveRooms(tmp_path / "data", SPLAT_ROOM)
    _, folder = rooms.build("job_ef", reconstruction(tmp_path), 9)
    again = load_prepared_room(folder)
    assert again.room_version == 9 and any(e.id == "layout_bed_1" for e in again.entities)


def test_only_a_layout_found_in_the_frames_in_this_placement_is_current(tmp_path):
    place = {"rotation": (0.0, 0.0, 0.0, 1.0), "scale": 1.0, "lift": 0.0}
    folder = tmp_path / "r"
    folder.mkdir()
    assert not layout_is_current(folder, place)
    (folder / PLACE_FILE).write_text("[0, 0, 0, 1, 1, 0]", encoding="utf-8")
    (folder / "layout.txt").write_text(SPATIALLM, encoding="utf-8")
    assert not layout_is_current(folder, place)
    (folder / "layout.txt").write_text(LAYOUT, encoding="utf-8")
    assert layout_is_current(folder, place)
    assert not layout_is_current(folder, {**place, "lift": 0.3})


def test_the_layout_stage_is_skipped_with_why_when_it_can_t_be_made(tmp_path, monkeypatch):
    from types import SimpleNamespace

    from backend.reconstruction.stages import video_to_room

    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    out = reconstruction(tmp_path, layout=None)
    (stage,) = [s for s in video_to_room(tmp_path / "video.mp4", out) if s.name == "layout"]
    report = stage.run(SimpleNamespace(work=tmp_path))  # pyright: ignore[reportArgumentType]
    assert "OpenRouter key" in report["skipped"]


def test_points_are_placed_as_the_room_builder_places_them():
    from backend.live_room import build_room

    module = build_room()
    place = {"rotation": (0.0, 0.3826834, 0.0, 0.9238795), "scale": 0.5, "lift": 0.7}
    points = np.array([[1.0, 2.0, 3.0], [-0.5, 0.1, 0.9]])
    ours = placed_points(points, place["rotation"], place["scale"], (0.0, place["lift"], 0.0))
    theirs = np.array([module.placed(place, tuple(point)) for point in points])
    assert ours == pytest.approx(theirs, abs=1e-6)


def test_the_levelled_floor_is_taken_over_more_crowded_furniture():
    """#311: room v13's most crowded height, 0.58, was furniture; its floor, at 0, had 60% as many
    splats."""
    from backend.live_room import build_room

    module = build_room()
    walk = [(x / 5, 1.4, 0.0) for x in range(11)]
    floor = [(x / 100, 0.0, 0.5) for x in range(60)]
    tops = [(x / 100, 0.58, 0.5) for x in range(100)]
    assert module.right_floor(floor + tops, walk, 0.58) == 0.0
    # A levelled floor hardly seen, or far from the walk, is no evidence.
    assert module.right_floor(floor[:20] + tops, walk, 0.58) == 0.58
    away = [(x + 20, y, z) for x, y, z in floor]
    assert module.right_floor(away + tops, walk, 0.58) == 0.58
    # A floor the builder found at or below the levelled one is kept (rooms v8 and v11).
    assert module.right_floor(floor + tops, walk, -0.27) == -0.27
