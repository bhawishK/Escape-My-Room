"""The room's layout as part of the pipeline (#270): SpatialLM's lines become furniture, the floor
to the walls and the walls with their door (#269) when a room is built; SpatialLM runs in its own
env, or the stage is skipped with why. Unit and build seams; a fake SpatialLM."""

import json
import shutil
import sys
from pathlib import Path

import numpy as np
import pytest

from backend.live_room import LiveRooms
from backend.prepared_room import load_prepared_room
from backend.room_layout import LayoutUnavailable, placed_points, run_spatiallm, write_points

ROOT = Path(__file__).resolve().parents[1]
SPLAT_ROOM = ROOT / "assets" / "splat-room"

# SpatialLM's lines for a 2.4 x 2 m room (z up): four walls 2.4 m high, a door on the wall at
# x = 1.2, and a bed 1.9 x 1.0 m along x against the wall at room z = -1 (SpatialLM y = 1).
LAYOUT = """wall_0=Wall(-1.2,1.0,0.0,1.2,1.0,0.0,2.4,0.0)
wall_1=Wall(1.2,1.0,0.0,1.2,-1.0,0.0,2.4,0.0)
wall_2=Wall(1.2,-1.0,0.0,-1.2,-1.0,0.0,2.4,0.0)
wall_3=Wall(-1.2,-1.0,0.0,-1.2,1.0,0.0,2.4,0.0)
door_0=Door(wall_1,1.2,0.0,1.0,0.8,2.0)
bbox_0=Bbox(bed,0.0,0.45,0.28,0.0,1.9,1.0,0.56)
bbox_1=Bbox(curtain,-1.1,0.0,1.2,0.0,0.1,1.5,2.0)
"""


def reconstruction(tmp_path: Path, layout: str | None = LAYOUT) -> Path:
    """A reconstruction's output as the pipeline leaves it: the splat, its report, its layout."""
    folder = tmp_path / "reconstruction"
    folder.mkdir(parents=True)
    shutil.copy(SPLAT_ROOM / "room.ply", folder / "room.ply")
    (folder / "report.json").write_text(json.dumps({"cameras": []}), encoding="utf-8")
    if layout is not None:
        (folder / "layout.txt").write_text(layout, encoding="utf-8")
    return folder


def test_a_room_built_with_a_layout_has_its_furniture_floor_and_walls(tmp_path):
    rooms = LiveRooms(tmp_path / "data", SPLAT_ROOM)
    loaded, folder = rooms.build("job_ab", reconstruction(tmp_path), 7)
    ids = [entity.id for entity in loaded.entities]
    # The bed, not the curtain (soft things are left out).
    assert "layout_bed_1" in ids and not any("curtain" in id_ for id_ in ids)
    bed = next(e for e in loaded.entities if e.id == "layout_bed_1")
    assert bed.size.width == pytest.approx(1.9) and bed.size.depth == pytest.approx(1.0)
    # SpatialLM's (0, 0.45) is the room's (0, -0.45): y up, z = -y.
    assert bed.position.x == pytest.approx(0.0) and bed.position.z == pytest.approx(-0.45)
    assert bed.position.y == pytest.approx(0.0)
    floor = next(e for e in loaded.entities if e.id == "floor")
    assert floor.size.width == pytest.approx(2.4) and floor.size.depth == pytest.approx(2.0)
    # The walls with their door, for the dollhouse (#269).
    assert len(loaded.walls) == 5
    layout = json.loads((folder / "layout.json").read_text(encoding="utf-8"))
    assert layout["walls"]["height"] == 2.4
    assert [opening["kind"] for opening in layout["openings"]] == ["door"]


def test_a_room_built_without_a_layout_is_built_as_before(tmp_path):
    rooms = LiveRooms(tmp_path / "data", SPLAT_ROOM)
    loaded, folder = rooms.build("job_cd", reconstruction(tmp_path, layout=None), 8)
    assert not any(entity.id.startswith("layout_") for entity in loaded.entities)
    assert loaded.walls == [] and not (folder / "layout.json").exists()


def test_points_are_placed_as_the_room_builder_places_them():
    from backend.live_room import build_room

    module = build_room()
    place = {"rotation": (0.0, 0.3826834, 0.0, 0.9238795), "scale": 0.5, "lift": 0.7}
    points = np.array([[1.0, 2.0, 3.0], [-0.5, 0.1, 0.9]])
    ours = placed_points(points, place["rotation"], place["scale"], (0.0, place["lift"], 0.0))
    theirs = np.array([module.placed(place, tuple(point)) for point in points])
    assert ours == pytest.approx(theirs, abs=1e-6)


def test_spatiallm_s_point_cloud_is_z_up_and_without_far_strays(tmp_path):
    rng = np.random.default_rng(0)
    points = rng.uniform(-1, 1, size=(500, 3))
    points[0] = [50.0, 0.0, 0.0]  # a stray far outside
    count = write_points(tmp_path / "cloud.ply", points, np.full((500, 3), 0.5))
    assert count == 499
    data = (tmp_path / "cloud.ply").read_bytes()
    end = data.index(b"end_header\n") + len(b"end_header\n")
    rows = np.frombuffer(
        data[end:],
        dtype=[("x", "<f4"), ("y", "<f4"), ("z", "<f4"), ("r", "u1"), ("g", "u1"), ("b", "u1")],
    )
    # Room (x, y, z) with y up is (x, -z, y) for SpatialLM.
    kept = points[1:]
    assert np.allclose(rows["z"], kept[:, 1], atol=1e-6)
    assert np.allclose(rows["y"], -kept[:, 2], atol=1e-6)


def test_without_spatiallm_the_layout_is_unavailable_with_why(tmp_path, monkeypatch):
    monkeypatch.delenv("ESCAPE_ROOM_SPATIALLM_PYTHON", raising=False)
    with pytest.raises(LayoutUnavailable, match="isn't installed"):
        run_spatiallm(tmp_path / "cloud.ply", tmp_path / "layout.txt", folder=tmp_path / "none")


def test_spatiallm_is_run_in_its_own_folder_and_its_layout_written(tmp_path, monkeypatch):
    folder = tmp_path / "spatiallm"
    folder.mkdir()
    # A fake SpatialLM: checks its arguments, then writes the layout.
    (folder / "inference.py").write_text(
        "import sys\n"
        "args = sys.argv[1:]\n"
        "model = args[args.index('--model_path') + 1]\n"
        "assert model == 'manycore-research/SpatialLM1.1-Qwen-0.5B'\n"
        "open(args[args.index('--output') + 1], 'w').write(" + repr(LAYOUT) + ")\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("ESCAPE_ROOM_SPATIALLM_PYTHON", sys.executable)
    cloud = tmp_path / "cloud.ply"
    write_points(cloud, np.zeros((10, 3)), np.zeros((10, 3)))
    run_spatiallm(cloud, tmp_path / "layout.txt", folder=folder)
    assert (tmp_path / "layout.txt").read_text(encoding="utf-8") == LAYOUT


def test_a_spatiallm_that_fails_says_so(tmp_path, monkeypatch):
    folder = tmp_path / "spatiallm"
    folder.mkdir()
    (folder / "inference.py").write_text("raise SystemExit('out of memory')\n", encoding="utf-8")
    monkeypatch.setenv("ESCAPE_ROOM_SPATIALLM_PYTHON", sys.executable)
    with pytest.raises(LayoutUnavailable, match="out of memory"):
        run_spatiallm(tmp_path / "cloud.ply", tmp_path / "layout.txt", folder=folder)


def test_a_built_room_with_a_layout_still_loads_as_a_prepared_room(tmp_path):
    rooms = LiveRooms(tmp_path / "data", SPLAT_ROOM)
    _, folder = rooms.build("job_ef", reconstruction(tmp_path), 9)
    again = load_prepared_room(folder)
    assert again.room_version == 9 and len(again.walls) == 5


@pytest.mark.parametrize(
    ("change", "why"),
    [
        # Walls 3.46 m high, starting 0.9 m under the floor: as SpatialLM read room 10's raw splat.
        (lambda text: text.replace(",2.4,0.0)", ",3.46,0.0)"), "high"),
        (lambda text: text.replace(",0.0,", ",-0.9,").replace("(-0.9", "(0.0"), "from the floor"),
        # A room far bigger than the filmed floor.
        (
            lambda text: text.replace("1.2,", "4.2,").replace("-1.2", "-4.2"),
            "past the filmed floor",
        ),
        (
            lambda text: "\n".join(line for line in text.splitlines() if "Wall" not in line),
            "no walls",
        ),
    ],
)
def test_implausible_walls_are_left_out_but_the_furniture_on_the_floor_is_kept(
    tmp_path, change, why
):
    """#305: the drill needs the furniture even when SpatialLM misreads the walls."""
    rooms = LiveRooms(tmp_path / "data", SPLAT_ROOM)
    before, _ = rooms.build("job_ij", reconstruction(tmp_path / "a", layout=None), 10)
    loaded, folder = rooms.build("job_gh", reconstruction(tmp_path / "b", change(LAYOUT)), 11)
    assert [e.id for e in loaded.entities if e.id.startswith("layout_")] == ["layout_bed_1"]
    assert loaded.walls == []
    # The floor is the filmed one, not resized to the walls.
    floor = next(e for e in loaded.entities if e.id == "floor")
    assert floor.size == next(e for e in before.entities if e.id == "floor").size
    layout = json.loads((folder / "layout.json").read_text(encoding="utf-8"))
    assert layout["walls"] is None and layout["openings"] == []
    assert why in layout["walls_rejected"]


@pytest.mark.parametrize(
    "bed",
    [
        # Its bottom 0.9 m under the floor: a layout read from a misplaced cloud.
        "bbox_0=Bbox(bed,0.0,0.45,-0.62,0.0,1.9,1.0,0.56)",
        # Off the filmed floor.
        "bbox_0=Bbox(bed,9.0,0.45,0.28,0.0,1.9,1.0,0.56)",
    ],
)
def test_without_plausible_walls_furniture_off_the_floor_is_not_used(tmp_path, bed):
    text = LAYOUT.replace(",2.4,0.0)", ",3.9,0.0)").replace(LAYOUT.splitlines()[5], bed)
    rooms = LiveRooms(tmp_path / "data", SPLAT_ROOM)
    loaded, folder = rooms.build("job_kl", reconstruction(tmp_path, layout=text), 12)
    assert not any(entity.id.startswith("layout_") for entity in loaded.entities)
    assert loaded.walls == [] and not (folder / "layout.json").exists()


def test_an_implausible_layout_says_why():
    from backend.room_layout import implausible

    floor = {"size": {"width": 6.0, "depth": 4.0}, "position": {"x": 0.7, "z": -0.1}}
    # Room 10's raw splat as SpatialLM read it: 6.45 x 4.55 m, walls 3.46 m from 0.9 m under.
    assert "3.46 m high" in implausible((-2.26, 4.14, -2.28, 2.22), 3.46, -0.9, floor)
    assert "-0.90 m from the floor" in implausible((-2.26, 4.14, -2.28, 2.22), 2.5, -0.9, floor)
    assert "past the filmed floor" in implausible((-3.5, 4.14, -2.28, 2.22), 2.5, 0.0, floor)
    # Room 10 as it is: 3.95 x 2.83 m, 2.52 m high, inside its filmed floor.
    assert implausible((-1.39, 2.56, -1.17, 1.66), 2.52, 0.0, floor) is None


def test_only_the_filmed_room_is_given_to_spatiallm():
    """#303: a phone splat's floaters and background, tens of metres away or under the floor,
    are left out; the room round where the phone was is kept."""
    from backend.room_layout import filmed_room

    cameras = np.array([[0.0, 1.4, 0.0], [1.0, 1.4, 1.0]])
    points = np.array(
        [
            [0.5, 1.0, 0.5],  # in the room
            [3.4, 0.0, -2.4],  # a wall 2.4 m beyond the furthest camera: kept
            [30.0, 1.0, 0.0],  # background far away
            [0.5, -3.0, 0.5],  # under the floor
            [0.5, 4.5, 0.5],  # above the ceiling
        ]
    )
    kept, colours = filmed_room(points, np.arange(15.0).reshape(5, 3), cameras)
    assert kept.tolist() == points[:2].tolist()
    assert colours.tolist() == [[0.0, 1.0, 2.0], [3.0, 4.0, 5.0]]
    # Without cameras, nothing is cut.
    assert len(filmed_room(points, np.zeros((5, 3)), np.zeros((0, 3)))[0]) == 5


def test_a_failed_spatiallm_reports_its_real_error_not_the_later_timeout():
    from backend.room_layout import failure

    output = """Generating layout...
  File "transformers/generation/utils.py", line 3219, in _sample
torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.52 GiB.
Traceback (most recent call last):
  File "queue.py", line 179, in get
    raise Empty
_queue.Empty
"""
    assert failure(output).startswith("torch.OutOfMemoryError: CUDA out of memory")
    assert failure("one\ntwo\nthree\nfour") == "two | three | four"


def test_spatiallm_runs_with_less_fragmented_gpu_memory(tmp_path, monkeypatch):
    folder = tmp_path / "spatiallm"
    folder.mkdir()
    (folder / "inference.py").write_text(
        "import os, sys\n"
        "args = sys.argv[1:]\n"
        "assert os.environ['PYTORCH_CUDA_ALLOC_CONF'] == 'expandable_segments:True'\n"
        "open(args[args.index('--output') + 1], 'w').write('ok')\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("ESCAPE_ROOM_SPATIALLM_PYTHON", sys.executable)
    run_spatiallm(tmp_path / "cloud.ply", tmp_path / "layout.txt", folder=folder)
    assert (tmp_path / "layout.txt").read_text(encoding="utf-8") == "ok"


# A fake SpatialLM that fails the first time and writes the layout the second, logging the point
# count of each cloud it is given.
FLAKY = r"""import sys
args = sys.argv[1:]
cloud = open(args[args.index('--point_cloud') + 1], 'rb').read(400).decode('latin-1')
count = cloud.split('element vertex ')[1].split()[0]
open('runs.txt', 'a').write(count + '\n')
if len(open('runs.txt').read().split()) == 1:
    raise SystemExit('torch.OutOfMemoryError: CUDA out of memory')
"""


def test_a_failed_spatiallm_is_tried_once_more_on_less_of_the_room(tmp_path, monkeypatch):
    """#305: in the pipeline's layout stage, a run that fails (out of GPU memory on a large
    space) is retried on a tighter crop round the walk, with nobody restarting it."""
    from types import SimpleNamespace

    from backend.reconstruction.stages import video_to_room

    out = tmp_path / "reconstruction"
    out.mkdir()
    shutil.copy(SPLAT_ROOM / "room.ply", out / "room.ply")
    # Filmed from one corner of the 3 m test room, so the tighter crop leaves its far side out.
    cameras = [{"position": [-1.4 + 0.1 * i, 0.0, -1.4]} for i in range(5)]
    (out / "report.json").write_text(json.dumps({"cameras": cameras}), encoding="utf-8")
    folder = tmp_path / "spatiallm"
    folder.mkdir()
    writes = "open(args[args.index('--output') + 1], 'w').write(" + repr(LAYOUT) + ")\n"
    (folder / "inference.py").write_text(FLAKY + writes, encoding="utf-8")
    monkeypatch.setenv("ESCAPE_ROOM_LAYOUT", "spatiallm")
    monkeypatch.setenv("ESCAPE_ROOM_SPATIALLM_DIR", str(folder))
    monkeypatch.setenv("ESCAPE_ROOM_SPATIALLM_PYTHON", sys.executable)
    (stage,) = [s for s in video_to_room(tmp_path / "video.mp4", out) if s.name == "layout"]
    work = tmp_path / "work"
    work.mkdir()
    report = stage.run(SimpleNamespace(work=work))  # pyright: ignore[reportArgumentType]
    assert "out of memory" in report["first_try"] and report["objects"] == 2
    first, second = (int(n) for n in (folder / "runs.txt").read_text().split())
    assert second < first


def test_a_layout_of_another_placement_is_made_again_when_the_room_is_built(tmp_path, monkeypatch):
    """#311: a layout measured against a wrong floor must not outlive it."""
    folder = tmp_path / "spatiallm"
    folder.mkdir()
    writes = "open(args[args.index('--output') + 1], 'w').write(" + repr(LAYOUT) + ")\n"
    (folder / "inference.py").write_text(
        "import sys\nargs = sys.argv[1:]\nopen('runs.txt', 'a').write('x')\n" + writes,
        encoding="utf-8",
    )
    monkeypatch.setenv("ESCAPE_ROOM_LAYOUT", "spatiallm")
    monkeypatch.setenv("ESCAPE_ROOM_SPATIALLM_DIR", str(folder))
    monkeypatch.setenv("ESCAPE_ROOM_SPATIALLM_PYTHON", sys.executable)
    source = reconstruction(tmp_path, LAYOUT.replace("bed", "sofa"))
    (source / "layout-place.json").write_text("[0, 0, 0, 1, 1.7, -1.0]", encoding="utf-8")
    rooms = LiveRooms(tmp_path / "data", SPLAT_ROOM)
    loaded, _ = rooms.build("job_mn", source, 13)
    assert [e.id for e in loaded.entities if e.id.startswith("layout_")] == ["layout_bed_1"]
    # Now it's of this placement, and isn't made again.
    rooms.build("job_mn", source, 14)
    assert (folder / "runs.txt").read_text() == "x"


def test_a_layout_known_to_be_of_another_placement_is_never_used(tmp_path, monkeypatch):
    monkeypatch.setenv("ESCAPE_ROOM_SPATIALLM_DIR", str(tmp_path / "none"))
    source = reconstruction(tmp_path)
    (source / "layout-place.json").write_text("[0, 0, 0, 1, 1.7, -1.0]", encoding="utf-8")
    loaded, _ = LiveRooms(tmp_path / "data", SPLAT_ROOM).build("job_op", source, 15)
    assert not any(e.id.startswith("layout_") for e in loaded.entities)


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
