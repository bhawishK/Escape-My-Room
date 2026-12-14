"""Smoke on/off and Clear smoke from the headset page (#401). The server keeps the switch, so the
phone and the Quest show or hide the room's smoke together; Clear smoke puts out every fire burning,
so their smoke goes for good. WebSocket seam, real service."""

from test_manipulation import error_code, open_socket, receive_until
from test_session_hazards import ASSET, made_hazard, send


def room_where(ws, predicate) -> dict:
    """The room of the first state that matches."""
    event = receive_until(
        ws,
        lambda event: event["type"] in ("welcome", "state") and predicate(event["state"]["room"]),
    )
    return event["state"]["room"]


def test_smoke_is_on_until_the_headset_turns_it_off_for_both_devices(start_service, tmp_path):
    with (
        start_service(tmp_path) as url,
        open_socket(url, "vr_solver") as headset,
        open_socket(url, "mobile_master") as phone,
    ):
        room_where(phone, lambda room: room["smoke"] is True)
        send(headset, "set_smoke", room_version=1, on=False)
        room_where(phone, lambda room: room["smoke"] is False)
        room_where(headset, lambda room: room["smoke"] is False)
        send(headset, "set_smoke", room_version=1, on=True)
        room_where(phone, lambda room: room["smoke"] is True)


def test_clear_smoke_puts_out_every_fire_burning(start_service, tmp_path):
    made_hazard(tmp_path)
    with (
        start_service(tmp_path) as url,
        open_socket(url, "vr_solver") as headset,
        open_socket(url, "mobile_master") as phone,
    ):
        for hazard in ("hazard_1", "hazard_2"):
            send(headset, "add_hazard", room_version=1, asset=ASSET)
            send(headset, "start_hazard", room_version=1, id=hazard)
        room_where(phone, lambda room: [h["playing"] for h in room["hazards"]] == [True, True])
        send(headset, "clear_smoke", room_version=1)
        room = room_where(phone, lambda room: not any(h["playing"] for h in room["hazards"]))
        # Put out, as with the extinguisher: burnt, not gone.
        assert [(h["id"], h["out"]) for h in room["hazards"]] == [
            ("hazard_1", True),
            ("hazard_2", True),
        ]
        # Smoke stays on for the next fire.
        assert room["smoke"] is True


def test_only_the_headset_changes_the_smoke(start_service, tmp_path):
    with (
        start_service(tmp_path) as url,
        open_socket(url, "vr_solver") as headset,
        open_socket(url, "mobile_master") as phone,
    ):
        send(phone, "set_smoke", room_version=1, on=False)
        assert error_code(phone) == "role_forbidden"
        send(phone, "clear_smoke", room_version=1)
        assert error_code(phone) == "role_forbidden"
        send(headset, "set_smoke", room_version=2, on=False)
        assert error_code(headset) == "room_version_mismatch"
