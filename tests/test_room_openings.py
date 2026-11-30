"""The room's doors and windows found by Qwen (#286): placed in the room from the splat, checked
against it, and given as exits.

Placing is checked on made-up splats, where the answer is known exactly; the whole run on the
committed test room, whose red block (`assets/splat-room`) stands in for a door, with a fake
OpenRouter. The block stands on the floor at z = -1, facing +z; its splats' centres run from
x = -0.5 to 0.38 and up to y = 0.72.
"""

import math

import pytest
from test_room_scale import TEST_ROOM, client_for, red_box, thousandths

from backend.grab import Vector
from backend.openrouter import Reply
from backend.room_exits import INSET
from backend.room_openings import (
    SAME_METRES,
    Limits,
    Placed,
    as_exits,
    find_openings,
    place_opening,
    refusal,
)
from backend.room_views import View, project, render_views
from tests.fake_openrouter import fake_openrouter

EYE = (0.0, 1.1, 0.0)
FORWARD = View(position=EYE, look_at=(0.0, 1.1, -1.0), fov_degrees=80.0)
FLOOR = (-3.0, 3.0, -3.0, 3.0)


def panel(
    centre: tuple[float, float], width: float, bottom: float, top: float, turn: float = 0.0
) -> list[Vector]:
    """Splats on an upright panel: `width` wide across the floor, from `bottom` to `top`, its
    middle at `centre` (x, z), facing +z turned by `turn` radians about the vertical."""
    along = (math.cos(turn), -math.sin(turn))
    points: list[Vector] = []
    steps = round(width / 0.04)
    for i in range(steps + 1):
        offset = -width / 2 + width * i / steps
        x, z = centre[0] + along[0] * offset, centre[1] + along[1] * offset
        for j in range(round((top - bottom) / 0.04) + 1):
            points.append((x, bottom + 0.04 * j, z))
    return points


def box_round(view: View, points: list[Vector]) -> tuple[float, float, float, float]:
    """The box round where `points` are drawn in `view`, as Qwen would give it."""
    seen = [p for p in (project(view, point) for point in points) if p is not None]
    xs, ys = [x for x, _ in seen], [y for _, y in seen]
    return min(xs), min(ys), max(xs), max(ys)


def placed(
    centre: Vector = (0.0, 1.0, -2.0),
    width: float = 0.9,
    height: float = 2.0,
    bottom: float | None = 0.0,
    outward: tuple[float, float] = (0.0, -1.0),
    splats: int = 100,
) -> Placed:
    return Placed(centre, width, height, bottom, outward, splats)


def test_a_door_ahead_is_placed_where_it_stands_at_its_size_facing_out():
    door = panel((0.0, -2.0), 0.9, 0.0, 2.0)
    found = place_opening(door, FORWARD, box_round(FORWARD, door))
    assert found is not None
    assert found.centre == pytest.approx((0.0, 1.0, -2.0), abs=0.03)
    assert found.width == pytest.approx(0.9, abs=0.03)
    assert found.height == pytest.approx(2.0, abs=0.03)
    assert found.bottom == pytest.approx(0.0, abs=0.03)
    # Out of the room is away from the camera, which stands inside it.
    assert found.outward == pytest.approx((0.0, -1.0), abs=0.01)


def test_a_door_on_a_wall_at_an_angle_faces_square_to_that_wall():
    turn = math.radians(30)
    door = panel((0.6, -2.0), 0.9, 0.0, 2.0, turn)
    found = place_opening(door, FORWARD, box_round(FORWARD, door))
    assert found is not None
    # The panel runs along (cos 30°, -sin 30°); square to it, away from the camera.
    assert found.outward == pytest.approx((-math.sin(turn), -math.cos(turn)), abs=0.02)


def test_a_box_with_nothing_in_it_is_not_placed():
    assert place_opening([], FORWARD, (0.4, 0.4, 0.6, 0.6)) is None


def test_a_box_reaching_the_view_s_bottom_has_no_known_bottom():
    door = panel((0.0, -2.0), 0.9, 0.0, 2.0)
    left, top, right, _ = box_round(FORWARD, door)
    found = place_opening(door, FORWARD, (left, top, right, 1.0))
    assert found is not None and found.bottom is None


@pytest.mark.parametrize(
    ("kind", "opening", "why"),
    [
        ("door", placed(centre=(4.0, 1.0, 0.0)), "it is off the filmed floor"),
        ("door", placed(width=0.3), "0.30 m is too narrow for a door"),
        ("door", placed(width=2.4), "2.40 m is too wide for a door"),
        ("door", placed(height=1.0), "1.00 m is too short for a door"),
        ("door", placed(bottom=0.8, height=1.9), "a door must reach the floor"),
        # Seen this tall with its bottom out of view: it can only be taller (#293).
        ("door", placed(height=3.5, bottom=None), "3.50 m is too tall for a door"),
        ("window", placed(width=0.2, height=1.0, bottom=1.0), "0.20 m is too narrow for a window"),
    ],
)
def test_an_opening_the_room_can_t_have_is_refused_with_the_reason(kind, opening, why):
    assert refusal(kind, opening, FLOOR) == why


def test_plausible_openings_are_kept_and_an_unknown_bottom_is_not_held_against_them():
    assert refusal("door", placed(), FLOOR) is None
    assert refusal("window", placed(width=1.2, height=1.2, bottom=0.9), FLOOR) is None
    # Its bottom cut off by the view: its height is a guess, so it isn't judged by it.
    assert refusal("door", placed(height=1.2, bottom=None), FLOOR) is None
    # Off the floor by less than the slack.
    assert refusal("door", placed(centre=(3.2, 1.0, 0.0)), FLOOR) is None


def test_the_same_opening_seen_twice_is_one_exit_doors_first_with_anchors_inside():
    door = placed(centre=(0.0, 1.0, -2.0), splats=50)
    again = placed(centre=(SAME_METRES / 2, 1.0, -2.0), splats=80)
    window = placed(centre=(2.0, 1.4, 0.0), width=1.2, height=1.0, bottom=0.9, outward=(1.0, 0.0))
    exits = as_exits([("window", window), ("door", door), ("door", again)], FLOOR)
    assert [(e.id, e.kind) for e in exits] == [("door_0", "door"), ("window_0", "window")]
    kept, kept_window = exits
    # The sighting with more splats is kept.
    assert kept.centre[0] == pytest.approx(SAME_METRES / 2)
    assert kept.anchor == pytest.approx((SAME_METRES / 2, -2.0 + INSET))
    assert kept_window.anchor == pytest.approx((2.0 - INSET, 0.0))
    assert kept_window.outward == (1.0, 0.0)


def test_two_doors_further_apart_are_two_exits():
    exits = as_exits(
        [("door", placed()), ("door", placed(centre=(SAME_METRES + 0.2, 1.0, -2.0)))], FLOOR
    )
    assert [e.id for e in exits] == ["door_0", "door_1"]


def test_qwen_s_door_in_the_test_room_becomes_an_exit_where_it_stands(monkeypatch):
    """The red block stands in for a door, so the limits are scaled to its size."""
    front = View(position=(0.0, 1.2, 1.0), look_at=(-0.06, 0.36, -1.0))
    away = View(position=(0.0, 1.2, 1.0), look_at=(0.0, 1.2, 3.0))
    [shot] = render_views(TEST_ROOM, [front])
    replies: list[tuple[Reply, str | None]] = []
    block = Limits(door_width=(0.6, 1.2), door_height=(0.5, 1.0))
    with fake_openrouter() as fake:
        fake.answer(
            f'[{{"label": "door", "bbox_2d": {thousandths(red_box(shot.png))}}}, '
            # A window Qwen saw where the splat has nothing to measure.
            '{"label": "window", "bbox_2d": [0, 0, 60, 60]}]'
        )
        fake.answer("[]")
        found = find_openings(
            TEST_ROOM,
            client_for(fake, monkeypatch),
            lambda reply, problem: replies.append((reply, problem)),
            views=[front, away],
            limits=block,
        )

    door, window = found.found
    assert (door.view_number, door.kind, door.refused) == (1, "door", None)
    assert (window.kind, window.refused) == ("window", "too little of the splat inside its box")
    (exit_,) = found.exits
    assert exit_.id == "door_0" and exit_.kind == "door"
    assert exit_.centre[0] == pytest.approx(-0.06, abs=0.1)
    assert exit_.centre[2] == pytest.approx(-1.0, abs=0.1)
    assert 0.8 < exit_.width < 1.1
    assert exit_.outward == pytest.approx((0.0, -1.0), abs=0.15)
    assert exit_.anchor[1] == pytest.approx(exit_.centre[2] + INSET, abs=0.05)
    assert len(replies) == 2 and all(problem is None for _, problem in replies)
    assert len(found.pngs) == 2


def test_an_answer_off_the_room_s_floor_is_refused(monkeypatch):
    """A door placed past the test room's 2.64 m floor is refused, however door-like."""
    far = View(position=(0.0, 1.2, 1.0), look_at=(-0.06, 0.36, -1.0))
    [shot] = render_views(TEST_ROOM, [far])
    tight = Limits(door_width=(0.6, 1.2), door_height=(0.5, 1.0), floor_slack=-1.0)
    with fake_openrouter() as fake:
        fake.answer(f'[{{"label": "door", "bbox_2d": {thousandths(red_box(shot.png))}}}]')
        found = find_openings(
            TEST_ROOM, client_for(fake, monkeypatch), lambda r, p: None, views=[far], limits=tight
        )
    (door,) = found.found
    assert door.refused == "it is off the filmed floor"
    assert found.exits == []
