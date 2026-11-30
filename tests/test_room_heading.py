"""A room is turned so its walls run along x and z (#305): SpatialLM expects them so, and the
room's outline (walls, floor, exits, routes) is a rectangle along the axes."""

import math
from pathlib import Path

import numpy as np
import pytest

from backend.live_room import build_room

MODULE = build_room()
WALK = [(-0.5, 1.4, 0.0), (0.5, 1.4, 0.0), (0.0, 1.4, 0.5)]


def about_y(degrees: float) -> tuple[float, float, float, float]:
    angle = math.radians(degrees)
    return (0.0, math.sin(angle / 2), 0.0, math.cos(angle / 2))


def room_points(turned: float, seed: int = 0) -> list[tuple[float, float, float]]:
    """A 4 x 3 m room's walls (y 0..2.5), floor and a box of furniture, turned about +y."""
    rng = np.random.default_rng(seed)
    points = []
    for _ in range(6000):
        t, y = rng.uniform(-1, 1), rng.uniform(0, 2.5)
        x, z = [(2.0 * t, -1.5), (2.0, 1.5 * t), (2.0 * t, 1.5), (-2.0, 1.5 * t)][rng.integers(4)]
        points.append((x, y, z))
    points += [(rng.uniform(-2, 2), 0.0, rng.uniform(-1.5, 1.5)) for _ in range(3000)]
    points += [
        (rng.uniform(1, 1.8), rng.uniform(0, 0.8), rng.uniform(0.5, 1.3)) for _ in range(800)
    ]
    return [MODULE.rotate(about_y(turned), p) for p in points]


def quarter_error(degrees: float) -> float:
    """How far an angle is from a multiple of 90 degrees."""
    return abs((degrees + 45) % 90 - 45)


@pytest.mark.parametrize("turned", [20.0, -33.0, 0.0, 44.0])
def test_the_heading_lines_the_walls_up_with_the_axes(turned):
    heading = math.degrees(MODULE.wall_heading(room_points(turned), WALK, 0.0, 1.4))
    assert quarter_error(heading + turned) < 1.0
    assert -45 <= heading <= 45


def test_without_walls_the_room_is_not_turned():
    rng = np.random.default_rng(1)
    noise = [tuple(p) for p in rng.uniform([-2, 0, -2], [2, 2.5, 2], size=(8000, 3))]
    assert MODULE.wall_heading(noise, WALK, 0.0, 1.4) == 0.0
    assert MODULE.wall_heading([], WALK, 0.0, 1.4) == 0.0


def test_the_turns_compose_as_one_then_the_other():
    level = (0.1, 0.0, -0.05, math.sqrt(1 - 0.0125))
    both = MODULE.multiply(about_y(30.0), level)
    for point in [(1.0, 2.0, 3.0), (-0.4, 0.2, 1.1)]:
        assert MODULE.rotate(both, point) == pytest.approx(
            MODULE.rotate(about_y(30.0), MODULE.rotate(level, point)), abs=1e-9
        )


def test_a_built_room_is_turned_to_its_walls(tmp_path: Path):
    """The builder's placement carries the heading, so the manifest, the layout stage, the map
    and positioning all see the same turned room."""
    rows = np.array([(*p, 5.0) for p in room_points(25.0)], dtype="<f4")
    header = f"ply\nformat binary_little_endian 1.0\nelement vertex {len(rows)}\n"
    header += "".join(f"property float {n}\n" for n in ("x", "y", "z", "opacity"))
    splat = tmp_path / "room.ply"
    splat.write_bytes((header + "end_header\n").encode("ascii") + rows.tobytes())
    place = MODULE.placement(splat, [{"position": list(p)} for p in WALK])
    assert quarter_error(place["heading"] + 25.0) < 1.0
    # A point on the wall at x = 2 is back on a wall along the axes.
    x, _, z = MODULE.placed(place, MODULE.rotate(about_y(25.0), (2.0, 1.0, 0.3)))
    assert x == pytest.approx(2.0 * place["scale"], abs=0.05)
    assert z == pytest.approx(0.3 * place["scale"], abs=0.05)
