"""The commander's verdict at a fire (#348): the occupant carries the extinguisher near a burning
object, the headset is offered Put out or Too big · get out, and the verdict is logged.
WebSocket seam, real Havok worker; the fire is one already made, kept on disk, on the box."""

import json
import math

import pytest
from test_furniture import add, furniture
from test_manipulation import error_code, open_socket, receive_until
from test_session_hazards import made_hazard
from test_session_logs import lines, logs, started

# The default room's box, 0.2 m across, stands at (-0.5, -0.4); the fire is on it. Its +x side is
# at x = -0.4. Held 45° down from 1.5 m up, facing -z, a carried object sits 1.5 m ahead.
NEAR = 1.0  # 1.4 m from the box's side
STILL_NEAR = 1.4  # 1.8 m
FAR = 1.75  # 2.15 m


class Occupant:
    """The phone, carrying an object about the room."""

    def __init__(self, ws):
        self.ws = ws
        self.sequence = 0

    def stand(self, x):
        """Stand so the carried object is at (x, -0.4); the state once it is there."""
        self.sequence += 1
        self.ws.send(
            json.dumps(
                {
                    "type": "pose",
                    "sequence": self.sequence,
                    "tracking_status": "tracked",
                    "reference_space": "room",
                    "position": {"x": x, "y": 1.5, "z": 1.1},
                    "heading": 0.0,
                    "pitch": -math.pi / 4,
                }
            )
        )
        return self.until(
            lambda state: (
                state["manipulation"] is not None
                and held(state)["position"]["x"] == pytest.approx(x, abs=0.01)
            )
        )

    def pick_up(self, entity_id):
        self.ws.send(json.dumps({"type": "select", "room_version": 1, "id": entity_id}))
        self.sequence += 1
        self.ws.send(
            json.dumps(
                {
                    "type": "pose",
                    "sequence": self.sequence,
                    "tracking_status": "tracked",
                    "reference_space": "room",
                    "position": {"x": FAR, "y": 1.5, "z": 1.1},
                    "heading": 0.0,
                    "pitch": -math.pi / 4,
                }
            )
        )
        self.ws.send(json.dumps({"type": "acquire", "room_version": 1, "id": entity_id}))
        return self.until(lambda state: state["manipulation"] is not None)

    def until(self, predicate):
        return receive_until(
            self.ws, lambda event: event["type"] == "state" and predicate(event["state"])
        )["state"]


def held(state):
    entity_id = state["manipulation"]["entity"]
    return next(entity for entity in state["room"]["entities"] if entity["id"] == entity_id)


def carrying(headset, phone, item):
    """The fire started, `item` placed in a far corner and the phone carrying it, far from the
    fire; the occupant and the fire's id."""
    hazard_id = started(headset, phone)
    add(headset, item, {"x": 1.5, "y": 0.0, "z": 1.5})
    entity = receive_until(
        phone, lambda event: event["type"] == "state" and furniture(event["state"])
    )["state"]
    occupant = Occupant(phone)
    occupant.pick_up(furniture(entity)[0]["id"])
    return occupant, hazard_id


def verdict(headset, hazard_id, choice):
    headset.send(
        json.dumps(
            {"type": "safety_verdict", "room_version": 1, "hazard": hazard_id, "choice": choice}
        )
    )


def test_the_extinguisher_carried_near_the_fire_offers_a_verdict_until_it_is_taken_away(
    start_service, tmp_path
):
    made_hazard(tmp_path)
    with (
        start_service(tmp_path) as url,
        open_socket(url, "vr_solver") as headset,
        open_socket(url, "mobile_master") as phone,
    ):
        occupant, hazard_id = carrying(headset, phone, "fire_extinguisher")

        assert occupant.stand(FAR)["room"]["verdict_offer"] is None
        offer = occupant.stand(NEAR)["room"]["verdict_offer"]
        assert offer["hazard"] == hazard_id and offer["item"] == "fire_extinguisher"
        # Between 1.5 and 2 m it stays; past 2 m it goes.
        assert occupant.stand(STILL_NEAR)["room"]["verdict_offer"] == offer
        assert occupant.stand(FAR)["room"]["verdict_offer"] is None


def test_put_out_stops_the_fire_for_both_devices_keeps_it_burnt_and_is_logged(
    start_service, tmp_path
):
    made_hazard(tmp_path)
    with (
        start_service(tmp_path) as url,
        open_socket(url, "vr_solver") as headset,
        open_socket(url, "mobile_master") as phone,
    ):
        occupant, hazard_id = carrying(headset, phone, "fire_extinguisher")
        occupant.stand(NEAR)
        verdict(headset, hazard_id, "put_out")

        state = occupant.until(lambda state: state["room"]["verdict"] is not None)
        (fire,) = state["room"]["hazards"]
        assert not fire["playing"] and fire["out"]
        assert state["room"]["verdict"] == {
            "hazard": hazard_id,
            "item": "fire_extinguisher",
            "choice": "put_out",
        }
        assert state["room"]["verdict_offer"] is None

        (run,) = logs(url)
        (line,) = [
            line
            for line in lines(url, run["id"])
            if line["kind"] == "safety" and line["event"] == "verdict"
        ]
    assert line["item"] == "fire_extinguisher" and line["hazard"] == hazard_id
    assert line["choice"] == "put_out"


def test_too_big_tells_the_phone_to_get_out_and_the_fire_burns_on_unoffered(
    start_service, tmp_path
):
    made_hazard(tmp_path)
    with (
        start_service(tmp_path) as url,
        open_socket(url, "vr_solver") as headset,
        open_socket(url, "mobile_master") as phone,
    ):
        occupant, hazard_id = carrying(headset, phone, "fire_extinguisher")
        occupant.stand(NEAR)
        verdict(headset, hazard_id, "too_big")

        state = occupant.until(lambda state: state["room"]["verdict"] is not None)
        assert state["room"]["verdict"]["choice"] == "too_big"
        assert state["room"]["hazards"][0]["playing"]
        # Still at the fire, the verdict is given: it isn't offered again.
        assert occupant.stand(NEAR + 0.1)["room"]["verdict_offer"] is None

        (run,) = logs(url)
        verdicts = [line for line in lines(url, run["id"]) if line.get("event") == "verdict"]
    assert [line["choice"] for line in verdicts] == ["too_big"]


def test_a_chair_carried_to_the_fire_offers_nothing_and_a_verdict_unoffered_is_refused(
    start_service, tmp_path
):
    made_hazard(tmp_path)
    with (
        start_service(tmp_path) as url,
        open_socket(url, "vr_solver") as headset,
        open_socket(url, "mobile_master") as phone,
    ):
        occupant, hazard_id = carrying(headset, phone, "chair")
        assert occupant.stand(NEAR)["room"]["verdict_offer"] is None

        verdict(headset, hazard_id, "put_out")
        assert error_code(headset) == "no_verdict_offer"


def test_the_extinguisher_put_down_at_the_fire_keeps_the_offer_until_the_occupant_walks_away(
    start_service, tmp_path
):
    made_hazard(tmp_path)
    with (
        start_service(tmp_path) as url,
        open_socket(url, "vr_solver") as headset,
        open_socket(url, "mobile_master") as phone,
    ):
        occupant, _ = carrying(headset, phone, "fire_extinguisher")
        held_now = occupant.stand(NEAR)
        offer = held_now["room"]["verdict_offer"]
        assert offer is not None
        # Put down by the fire, with the occupant 2 m from it, the offer stays.
        phone.send(
            json.dumps({"type": "release", "manipulation_id": held_now["manipulation"]["id"]})
        )
        assert (
            occupant.until(lambda state: state["manipulation"] is None)["room"]["verdict_offer"]
            == offer
        )
        # The occupant walks off, leaving it there: the offer goes.
        occupant.sequence += 1
        phone.send(
            json.dumps(
                {
                    "type": "pose",
                    "sequence": occupant.sequence,
                    "tracking_status": "tracked",
                    "reference_space": "room",
                    "position": {"x": 1.8, "y": 1.5, "z": 1.8},
                    "heading": 0.0,
                    "pitch": -math.pi / 4,
                }
            )
        )
        occupant.until(lambda state: state["room"]["verdict_offer"] is None)
