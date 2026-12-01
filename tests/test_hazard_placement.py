"""Where a hazard's 4D frames go in the room (#228).

`bed-4d-first-frame.ply` is spike #220's first L4GM frame of bed 2 in room 10, which the spike
placed by hand at ×2.4, along the far wall, standing on the floor.
"""

import math
from pathlib import Path

import numpy as np
import pytest

from backend.hazard_placement import Box, footprint, place, solid, true_size_box, turned_about_y
from backend.splat_frames import read_frame

FIXTURES = Path(__file__).parent / "fixtures" / "hazard"
# Room 10's bed 2, from its SpatialLM layout: 1.92 m along the far wall (x), turned half round.
BED_2 = Box(x=0.1325, y=0.0, z=-0.7654, yaw=-math.pi, width=1.921875, depth=1.03125)


def first_frame() -> dict[str, np.ndarray]:
    return read_frame((FIXTURES / "bed-4d-first-frame.ply").read_bytes())


def in_room(splats: dict[str, np.ndarray], placement) -> np.ndarray:
    """The solid splats where the placement puts them, as three.js does: scale, turn, move."""
    xyz = turned_about_y(solid(splats) * placement.scale, placement.turn)
    return xyz + np.array(placement.position)


def test_the_spikes_bed_comes_out_of_its_box_and_its_extent():
    # Bed 2 was pictured from its open side, +z.
    placement = place(first_frame(), BED_2, facing=(0.0, 1.0), hide="layout_bed_2")
    assert placement.scale == pytest.approx(2.4, rel=0.08)
    assert placement.turn == pytest.approx(0.0, abs=1e-9)
    assert placement.hide == "layout_bed_2"
    shape = footprint(in_room(first_frame(), placement))
    # Along the far wall, on the box's centre and standing on the floor.
    assert shape.long == pytest.approx(BED_2.width, rel=0.01)
    assert abs(shape.axis[0]) > 0.9
    assert shape.centre == pytest.approx((BED_2.x, BED_2.z), abs=0.02)
    assert shape.base == pytest.approx(0.0, abs=0.01)


def test_a_turned_box_gives_a_turned_placement():
    turned = Box(x=1.0, y=0.4, z=2.0, yaw=-math.pi / 2, width=1.921875, depth=1.03125)
    # Its long side now runs along z; it is pictured from +x, its open side.
    placement = place(first_frame(), turned, facing=(1.0, 0.0))
    assert placement.turn == pytest.approx(math.pi / 2)
    assert placement.hide is None
    shape = footprint(in_room(first_frame(), placement))
    assert shape.long == pytest.approx(turned.width, rel=0.01)
    assert abs(shape.axis[1]) > 0.9
    assert shape.centre == pytest.approx((1.0, 2.0), abs=0.02)
    assert shape.base == pytest.approx(0.4, abs=0.01)


def test_the_front_faces_where_the_picture_was_taken_from():
    # L4GM puts the picture's camera at +z (#228's measure on the live bed); so +z turns to face it.
    for facing in [(0.0, 1.0), (1.0, 0.0), (0.0, -1.0), (-0.6, 0.8)]:
        placement = place(first_frame(), BED_2, facing=facing)
        front = (math.sin(placement.turn), math.cos(placement.turn))
        assert front == pytest.approx(facing, abs=1e-6)


def test_a_new_object_is_true_to_size_on_the_floor():
    box = true_size_box("a 2 m long sofa", at=(0.5, -1.0))
    assert (box.x, box.y, box.z) == (0.5, 0.0, -1.0)
    placement = place(first_frame(), box, facing=(0.0, 1.0))
    shape = footprint(in_room(first_frame(), placement))
    assert shape.long == pytest.approx(2.0, rel=0.01)
    assert shape.base == pytest.approx(0.0, abs=0.01)


def test_a_new_object_sized_by_its_height_stands_that_tall():
    box = true_size_box("a 90 cm tall space heater", at=(0.0, 0.0))
    placement = place(first_frame(), box, facing=(0.0, 1.0))
    shape = footprint(in_room(first_frame(), placement))
    assert shape.height == pytest.approx(0.9, rel=0.01)


def ghost(frame: dict[str, np.ndarray], solid_kept: int = 9) -> dict[str, np.ndarray]:
    """The frame as a faint ghost, as a blurry picture starts L4GM (#309): all but a few splats,
    bunched in the middle, too faint to count as solid."""
    faint = {key: value.copy() for key, value in frame.items()}
    faint["opacity"][:] = -4.0
    faint["opacity"][:solid_kept] = 4.0
    faint["xyz"][:solid_kept] = faint["xyz"][:solid_kept] * 0.01
    return faint


SOFA = Box(x=-1.78, y=0.0, z=-0.67, yaw=0.0, width=5.19, depth=2.25)


def test_a_ghost_first_frame_is_not_measured_by_its_few_solid_splats():
    """#309: room v14's sofa fire came out scaled 231 times, 85 m up."""
    from backend.hazard_placement import place_frames

    good = first_frame()
    frames = [ghost(good), ghost(good), good, good]
    placement = place_frames(frames, BED_2, facing=(0.0, 1.0))
    # As if the good frame had been first.
    assert placement.scale == pytest.approx(place(good, BED_2, facing=(0.0, 1.0)).scale)


def test_with_no_good_frame_all_splats_are_measured_and_it_stays_under_the_ceiling():
    from backend.hazard_placement import TALLEST, place_frames

    frames = [ghost(first_frame()) for _ in range(4)]
    placement = place_frames(frames, SOFA, facing=(0.0, 1.0))
    for frame in frames:
        xyz = turned_about_y(frame["xyz"] * placement.scale, placement.turn)
        xyz += np.array(placement.position)
        low, high = np.quantile(xyz[:, 1], [0.02, 0.98])
        assert -0.01 <= low and high <= TALLEST + 0.01
    # Still over the sofa.
    middle = np.quantile(xyz[:, [0, 2]], [0.02, 0.98], axis=0).mean(axis=0)
    assert middle == pytest.approx([SOFA.x, SOFA.z], abs=0.3)


def test_a_fire_taller_than_the_room_is_shrunk_onto_its_box():
    from backend.hazard_placement import TALLEST, place_frames

    # A 5 m box would make the bed 2.5 m tall; it's kept to TALLEST, still standing on the box.
    box = Box(x=1.0, y=0.4, z=2.0, yaw=0.0, width=9.0, depth=4.0)
    placement = place_frames([first_frame()], box, facing=(0.0, 1.0))
    shape = footprint(in_room(first_frame(), placement))
    assert shape.height <= TALLEST + 0.01
    assert shape.base == pytest.approx(0.4, abs=0.01)
    assert shape.centre == pytest.approx((1.0, 2.0), abs=0.05)
