"""The commander places safety equipment (#346): on the floor, or on top of the object it is put
on, and the placing is logged. WebSocket seam, real Havok worker."""

import pytest
from test_furniture import add, furniture
from test_manipulation import open_socket, receive_until
from test_physics_fall import ready, until_rest
from test_physics_solid import DESK_TOP, room_with_desk
from test_session_hazards import made_hazard
from test_session_logs import SPLAT_ROOM, lines, logs, started


def test_an_extinguisher_put_down_over_open_floor_stands_on_the_floor_for_both_devices(
    start_service, tmp_path
):
    with (
        start_service(tmp_path) as url,
        open_socket(url, "vr_solver") as headset,
        open_socket(url, "mobile_master") as phone,
    ):
        ready(headset)
        add(headset, "fire_extinguisher", {"x": 1.0, "y": 0.6, "z": 0.6})
        states = until_rest(headset)

        (extinguisher,) = furniture(states[-1][1])
        assert extinguisher["asset_url"] == "/api/safety/fire_extinguisher.glb"
        assert extinguisher["size"]["height"] == 0.5
        assert extinguisher["position"]["y"] == pytest.approx(0.0, abs=0.01)
        assert extinguisher["position"]["x"] == pytest.approx(1.0, abs=0.02)
        assert extinguisher["position"]["z"] == pytest.approx(0.6, abs=0.02)
        seen = receive_until(
            phone, lambda event: event["type"] == "state" and furniture(event["state"])
        )
        assert furniture(seen["state"])[0]["id"] == extinguisher["id"]


def test_an_extinguisher_put_down_over_a_desk_stands_on_its_top_where_it_was_put(
    start_service, tmp_path
):
    # The desk isn't marked solid: a box let go over it falls to the floor (#211).
    room = room_with_desk(tmp_path, None)
    with (
        start_service(tmp_path / "data", ESCAPE_ROOM_PREPARED_DIR=str(room)) as url,
        open_socket(url, "vr_solver") as headset,
    ):
        ready(headset)
        add(headset, "fire_extinguisher", {"x": 0.2, "y": DESK_TOP + 0.3, "z": -1.2})
        states = until_rest(headset)

        (extinguisher,) = furniture(states[-1][1])
        assert extinguisher["position"]["y"] == pytest.approx(DESK_TOP, abs=0.02)
        assert extinguisher["position"]["x"] == pytest.approx(0.2, abs=0.02)
        assert extinguisher["position"]["z"] == pytest.approx(-1.2, abs=0.02)


def test_an_extinguisher_put_down_at_the_desks_edge_is_moved_in_to_stand_wholly_on_it(
    start_service, tmp_path
):
    # The desk's right edge is at x = 0.6; the extinguisher is 0.2643 m wide.
    room = room_with_desk(tmp_path, None)
    with (
        start_service(tmp_path / "data", ESCAPE_ROOM_PREPARED_DIR=str(room)) as url,
        open_socket(url, "vr_solver") as headset,
    ):
        ready(headset)
        add(headset, "fire_extinguisher", {"x": 0.58, "y": DESK_TOP + 0.3, "z": -1.2})
        states = until_rest(headset)

        (extinguisher,) = furniture(states[-1][1])
        assert extinguisher["position"]["y"] == pytest.approx(DESK_TOP, abs=0.02)
        assert extinguisher["position"]["x"] == pytest.approx(0.6 - 0.2643 / 2, abs=0.02)
        assert extinguisher["position"]["z"] == pytest.approx(-1.2, abs=0.02)


def test_an_extinguisher_held_below_the_desk_top_goes_on_the_floor_under_it(
    start_service, tmp_path
):
    room = room_with_desk(tmp_path, None)
    with (
        start_service(tmp_path / "data", ESCAPE_ROOM_PREPARED_DIR=str(room)) as url,
        open_socket(url, "vr_solver") as headset,
    ):
        ready(headset)
        add(headset, "fire_extinguisher", {"x": 0.2, "y": 0.1, "z": -1.2})
        states = until_rest(headset)

        (extinguisher,) = furniture(states[-1][1])
        assert extinguisher["position"]["y"] == pytest.approx(0.0, abs=0.02)


def test_placing_safety_equipment_during_a_drill_is_logged(start_service, tmp_path):
    made_hazard(tmp_path)
    with (
        start_service(tmp_path, ESCAPE_ROOM_PREPARED_DIR=str(SPLAT_ROOM)) as url,
        open_socket(url, "vr_solver") as headset,
        open_socket(url, "mobile_master") as phone,
    ):
        started(headset, phone)
        add(headset, "fire_extinguisher", {"x": 0.5, "y": 0.3, "z": 0.5})
        placed = receive_until(
            phone, lambda event: event["type"] == "state" and furniture(event["state"])
        )
        entity_id = furniture(placed["state"])[0]["id"]

        (run,) = logs(url)
        (line,) = [line for line in lines(url, run["id"]) if line["kind"] == "safety"]
    assert line["event"] == "placed"
    assert line["item"] == "fire_extinguisher" and line["id"] == entity_id
    assert line["position"]["x"] == pytest.approx(0.5, abs=0.01)
