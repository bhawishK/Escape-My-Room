"""The occupant picks up and carries safety equipment on the phone (#347), and it is logged.
WebSocket seam, real Havok worker; the fire is one already made, kept on disk."""

import json
import math

from test_furniture import add, furniture
from test_manipulation import receive_until
from test_session_hazards import made_hazard
from test_session_logs import SPLAT_ROOM, lines, logs, open_socket, started


def placed(headset, phone, item, position, known=frozenset()):
    """Places `item` from the headset; its entity once the phone has it. `known` are the ids
    already placed."""
    add(headset, item, position)
    state = receive_until(
        phone,
        lambda event: (
            event["type"] == "state"
            and any(entity["id"] not in known for entity in furniture(event["state"]))
        ),
    )["state"]
    return next(entity for entity in furniture(state) if entity["id"] not in known)


def held_by(event, role):
    """A state in which `role` holds something."""
    held = event["type"] == "state" and event["state"]["manipulation"]
    return bool(held) and held["owner"] == role


def carry(phone, entity_id, sequence):
    """The phone selects the entity, stands looking at the floor, picks it up and lets it go."""
    phone.send(json.dumps({"type": "select", "room_version": 1, "id": entity_id}))
    phone.send(
        json.dumps(
            {
                "type": "pose",
                "sequence": sequence,
                "tracking_status": "tracked",
                "reference_space": "room",
                "position": {"x": 0.0, "y": 1.5, "z": 0.8},
                "heading": 0.0,
                "pitch": -math.pi / 4,
            }
        )
    )
    phone.send(json.dumps({"type": "acquire", "room_version": 1, "id": entity_id}))
    held = receive_until(
        phone, lambda event: event["type"] == "state" and event["state"]["manipulation"]
    )["state"]["manipulation"]
    assert held["entity"] == entity_id
    phone.send(json.dumps({"type": "release", "manipulation_id": held["id"]}))
    receive_until(
        phone, lambda event: event["type"] == "state" and event["state"]["manipulation"] is None
    )


def test_picking_up_and_putting_down_safety_equipment_is_logged_and_furniture_is_not(
    start_service, tmp_path
):
    made_hazard(tmp_path)
    with (
        start_service(tmp_path, ESCAPE_ROOM_PREPARED_DIR=str(SPLAT_ROOM)) as url,
        open_socket(url, "vr_solver") as headset,
        open_socket(url, "mobile_master") as phone,
    ):
        started(headset, phone)
        extinguisher = placed(headset, phone, "fire_extinguisher", {"x": 0.5, "y": 0.3, "z": 0.5})
        chair = placed(
            headset, phone, "chair", {"x": -0.6, "y": 0.0, "z": -0.6}, {extinguisher["id"]}
        )
        assert extinguisher["safety"] is True
        assert chair["safety"] is False

        carry(phone, extinguisher["id"], 1)
        carry(phone, chair["id"], 2)

        (run,) = logs(url)
        logged = [line for line in lines(url, run["id"]) if line["kind"] == "safety"]
    assert [line["event"] for line in logged] == ["placed", "picked_up", "put_down"]
    for line in logged:
        assert line["id"] == extinguisher["id"] and line["item"] == "fire_extinguisher"


def test_a_carry_ended_by_lost_tracking_is_logged_and_a_headset_grab_is_not(
    start_service, tmp_path
):
    made_hazard(tmp_path)
    with (
        start_service(tmp_path, ESCAPE_ROOM_PREPARED_DIR=str(SPLAT_ROOM)) as url,
        open_socket(url, "vr_solver") as headset,
        open_socket(url, "mobile_master") as phone,
    ):
        started(headset, phone)
        extinguisher = placed(headset, phone, "fire_extinguisher", {"x": 0.5, "y": 0.3, "z": 0.5})

        # The headset grabs and lets go: the occupant didn't carry it.
        headset.send(
            json.dumps(
                {
                    "type": "acquire",
                    "room_version": 1,
                    "id": extinguisher["id"],
                    "position": extinguisher["position"],
                    "orientation": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0},
                }
            )
        )
        held = receive_until(headset, lambda event: held_by(event, "vr_solver"))["state"][
            "manipulation"
        ]
        headset.send(json.dumps({"type": "release", "manipulation_id": held["id"]}))
        receive_until(
            headset,
            lambda event: event["type"] == "state" and event["state"]["manipulation"] is None,
        )

        # The phone picks it up, then loses tracking, which drops it.
        phone.send(json.dumps({"type": "select", "room_version": 1, "id": extinguisher["id"]}))
        pose = {
            "type": "pose",
            "sequence": 1,
            "tracking_status": "tracked",
            "reference_space": "room",
            "position": {"x": 0.0, "y": 1.5, "z": 0.8},
            "heading": 0.0,
            "pitch": -math.pi / 4,
        }
        phone.send(json.dumps(pose))
        phone.send(json.dumps({"type": "acquire", "room_version": 1, "id": extinguisher["id"]}))
        receive_until(phone, lambda event: held_by(event, "mobile_master"))
        phone.send(
            json.dumps(
                pose
                | {"sequence": 2, "tracking_status": "lost", "position": None}
                | {"heading": None, "pitch": None}
            )
        )
        receive_until(
            phone, lambda event: event["type"] == "state" and event["state"]["manipulation"] is None
        )

        (run,) = logs(url)
        logged = [line for line in lines(url, run["id"]) if line["kind"] == "safety"]
    assert [line["event"] for line in logged] == ["placed", "picked_up", "put_down"]
