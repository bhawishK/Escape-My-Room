"""Hazard jobs (#222): the furniture generator's jobs extended with video and 4D steps.

A hazard is made for an object already in the room (its picture cut from the room, #223) or for a
new one (its picture drawn from words, as furniture is). The picture becomes a short video of the
hazard (#224), and the video a sequence of 3D splat frames (#226). Through a spawned service with
the fixture generator, which fakes each step."""

import io
import time
from typing import Any

import httpx
import pytest
from PIL import Image
from test_room_object_picture import BLOCK, entity, room_with

GENERATOR = {"ESCAPE_ROOM_FURNITURE_GENERATOR": "fixture"}


def start(url: str, target: dict[str, str], hazard: str = "catches fire") -> httpx.Response:
    return httpx.post(
        f"{url}/api/hazards/jobs", json={"target": target, "hazard": hazard}, timeout=5
    )


def job(url: str, job_id: str) -> dict[str, Any]:
    return httpx.get(f"{url}/api/hazards/jobs/{job_id}", timeout=5).json()


def wait_for(url: str, job_id: str, states: set[str], timeout: float = 10) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    current: dict[str, Any] = {}
    while time.monotonic() < deadline:
        current = job(url, job_id)
        if current["state"] in states:
            return current
        time.sleep(0.05)
    raise AssertionError(f"Job {job_id} never reached {states}; it is {current.get('state')}.")


def test_a_new_object_becomes_a_picture_then_a_video_then_4d_frames(start_service, tmp_path):
    with start_service(tmp_path, **GENERATOR) as url:
        response = start(url, {"description": "a space heater"})
        assert response.status_code == 202, response.text
        started = response.json()
        assert started["state"] in ("queued", "image_ready")

        pictured = wait_for(url, started["id"], {"image_ready", "video_ready", "ready"})
        assert (
            httpx.get(f"{url}{pictured['image_url']}", timeout=5).headers["content-type"]
            == "image/png"
        )
        filmed = wait_for(url, started["id"], {"video_ready", "ready"})
        video = httpx.get(f"{url}{filmed['video_url']}", timeout=5)
        assert video.headers["content-type"] == "video/mp4"

        done = wait_for(url, started["id"], {"ready"})
        asset = done["asset"]
        assert asset["target"] == {"description": "a space heater"}
        assert asset["hazard"] == "catches fire"
        assert asset["frames"] >= 2 and asset["frames_per_second"] > 0
        first = httpx.get(f"{url}{asset['frame_url'].format(n=0)}", timeout=5)
        assert first.status_code == 200
        # Small SPZ (#227): gzipped, and checked against the video they came from.
        assert first.content.startswith(b"\x1f\x8b")
        assert asset["frame_url"].endswith("/{n}.spz")
        assert len(asset["check"]) == 3 and min(asset["check"]) > 0
        assert asset["size_bytes"] > 0
        # Placed true to size (#228): a space heater's usual size, on the floor, hiding nothing.
        placement = asset["placement"]
        assert placement["hide"] is None and placement["scale"] > 0
        assert placement["turn"] == 0.0
        assert asset["seconds"] == round(asset["frames"] / asset["frames_per_second"], 3)
        assert asset["loops"] is False
        last = httpx.get(f"{url}{asset['frame_url'].format(n=asset['frames'] - 1)}", timeout=5)
        assert last.status_code == 200
        past = httpx.get(f"{url}{asset['frame_url'].format(n=asset['frames'])}", timeout=5)
        assert past.status_code == 404


def splat_room(tmp_path):
    """The splat test room with its red block as an object (#223 pictures it from the splat)."""
    block = entity("block", BLOCK["x"], BLOCK["z"], BLOCK["width"], BLOCK["depth"], BLOCK["height"])
    block["asset"] = "block.glb"
    return room_with(tmp_path, block)


def test_an_object_in_the_room_starts_from_its_own_picture_cut_from_the_splat(
    start_service, tmp_path
):
    room = splat_room(tmp_path)
    with start_service(tmp_path / "data", **GENERATOR, ESCAPE_ROOM_PREPARED_DIR=str(room)) as url:
        response = start(url, {"entity": "block"})
        assert response.status_code == 202, response.text
        done = wait_for(url, response.json()["id"], {"ready", "failed"}, timeout=60)
        assert done["state"] == "ready", done
        assert done["asset"]["target"] == {"entity": "block"}
        # Placed in the block's box (#228): the block is hidden, the front turned to the side it
        # was pictured from, and the frames stand on the floor.
        placement = done["asset"]["placement"]
        assert placement["hide"] == "block"
        assert placement["scale"] > 0
        picture = httpx.get(f"{url}{done['image_url']}", timeout=5)
        image = Image.open(io.BytesIO(picture.content))
        assert image.size == (768, 768)


def test_an_object_the_video_barely_showed_is_refused_with_the_reason(start_service, tmp_path):
    room = splat_room(tmp_path)
    with start_service(tmp_path / "data", **GENERATOR, ESCAPE_ROOM_PREPARED_DIR=str(room)) as url:
        response = start(url, {"entity": "box"})
        failed = wait_for(url, response.json()["id"], {"ready", "failed"}, timeout=60)
        assert failed["state"] == "failed"
        assert failed["error"].startswith("Too little of the room's video shows the box")


def test_an_object_not_in_the_room_is_refused(start_service, tmp_path):
    with start_service(tmp_path, **GENERATOR) as url:
        response = start(url, {"entity": "no_such_thing"})
        assert response.status_code == 422
        assert "no_such_thing" in response.json()["detail"]


@pytest.mark.parametrize(
    ("fail", "kept", "message"),
    [
        ("video", "image_url", "The generator couldn't make a video of that. Try again."),
        ("animate", "video_url", "The video couldn't be turned into a 3D animation. Try again."),
    ],
)
def test_a_failed_step_says_why_and_keeps_what_was_made(
    start_service, tmp_path, fail, kept, message
):
    # On a room object: a new object's failed animation leaves its body instead (#233, below).
    room = splat_room(tmp_path)
    settings = GENERATOR | {
        "ESCAPE_ROOM_FIXTURE_GENERATOR_FAIL": fail,
        "ESCAPE_ROOM_PREPARED_DIR": str(room),
    }
    with start_service(tmp_path / "data", **settings) as url:
        started = start(url, {"entity": "block"}).json()
        # Picturing a room object from its splat takes longer than drawing one.
        failed = wait_for(url, started["id"], {"failed", "ready"}, timeout=60)
        assert failed["state"] == "failed"
        assert failed["error"] == message
        assert failed["asset"] is None
        assert httpx.get(f"{url}{failed[kept]}", timeout=5).status_code == 200


def test_a_new_object_whose_animation_fails_keeps_its_body_and_says_why(start_service, tmp_path):
    settings = GENERATOR | {"ESCAPE_ROOM_FIXTURE_GENERATOR_FAIL": "animate"}
    with start_service(tmp_path, **settings) as url:
        started = start(url, {"description": "a space heater"}).json()
        done = wait_for(url, started["id"], {"failed", "ready"})
        assert done["state"] == "ready"
        asset = done["asset"]
        assert asset["frames"] == 0
        assert asset["note"] == "The video couldn't be turned into a 3D animation. Try again."
        assert asset["body"]["size"]["height"] > 0
        assert httpx.get(f"{url}/api/hazards/{asset['id']}/body.glb", timeout=5).status_code == 200


def test_a_hazard_can_be_cancelled_at_any_step_and_makes_nothing(start_service, tmp_path):
    slow = GENERATOR | {"ESCAPE_ROOM_FIXTURE_GENERATOR_SECONDS": "0.6"}
    with start_service(tmp_path, **slow) as url:
        started = start(url, {"description": "a space heater"}).json()
        wait_for(url, started["id"], {"video_ready"})
        cancelled = httpx.post(f"{url}/api/hazards/jobs/{started['id']}/cancel", timeout=5).json()
        assert cancelled["state"] == "cancelled"
        time.sleep(1.5)
        after = job(url, started["id"])
        assert after["state"] == "cancelled"
        assert after["asset"] is None


def test_a_server_without_a_generator_says_so(service_url):
    response = start(service_url, {"description": "a space heater"})
    assert response.status_code == 503
    assert "isn't set up" in response.json()["detail"]


def test_the_candidate_videos_are_made_at_the_same_time(tmp_path):
    """#307: a fire waits for one video, not for each candidate in turn. Each fake video waits
    for the other to start, so made one after the other they would never finish."""
    import threading

    from backend.furniture_generation import FixtureGenerator
    from backend.hazard_generation import HazardGeneration, HazardRequest, HazardTarget

    both = threading.Barrier(2, timeout=5)

    class Together(FixtureGenerator):
        def video(self, picture: bytes, prompt: str, seed: int = 7) -> bytes:
            both.wait()
            return super().video(picture, prompt, seed)

    hazards = HazardGeneration(tmp_path / "hazards", Together(0.0, None))
    made = hazards.start(
        HazardRequest(target=HazardTarget(description="a wooden chair"), hazard="catches fire")
    )
    for _ in range(200):
        finished = hazards.get(made.id)
        assert finished is not None
        if finished.state in ("ready", "failed"):
            break
        threading.Event().wait(0.05)
    assert not both.broken
    assert sorted(p.name for p in (tmp_path / "hazards").rglob("video-*.mp4")) == [
        "video-0.mp4",
        "video-1.mp4",
    ]


def test_a_fire_being_made_says_which_step_it_is_on_and_how_long_it_has_taken(tmp_path):
    """#335: the headset shows the fire's progress live: its step of all the steps, how many
    candidate videos are done, the seconds taken, and how many fires wait ahead of it."""
    import threading

    from backend.furniture_generation import FixtureGenerator
    from backend.hazard_generation import (
        VIDEO_SEEDS,
        HazardGeneration,
        HazardRequest,
        HazardTarget,
    )

    filming = threading.Event()
    release = threading.Event()

    class Slow(FixtureGenerator):
        def video(self, picture: bytes, prompt: str, seed: int = 7) -> bytes:
            made = super().video(picture, prompt, seed)
            # The first candidate is done at once; the other waits to be let go.
            if seed != VIDEO_SEEDS[0]:
                filming.set()
                release.wait(5)
            return made

    hazards = HazardGeneration(tmp_path / "hazards", Slow(0.0, None))
    request = HazardRequest(
        target=HazardTarget(description="a wooden chair"), hazard="catches fire"
    )
    first = hazards.start(request)
    second = hazards.start(request)
    assert filming.wait(5)
    for _ in range(100):
        going = hazards.get(first.id)
        assert going is not None
        if going.videos_done == 1:
            break
        threading.Event().wait(0.02)
    assert going.state == "image_ready"
    assert (going.step, going.step_number, going.steps) == ("videos", 3, 6)
    assert (going.videos_done, going.videos) == (1, 2)
    assert going.seconds >= going.step_seconds >= 0
    waiting = hazards.get(second.id)
    assert waiting is not None
    assert (waiting.state, waiting.step, waiting.ahead) == ("queued", None, 1)
    release.set()
    for _ in range(200):
        finished = hazards.get(first.id)
        assert finished is not None
        if finished.state in ("ready", "failed"):
            break
        threading.Event().wait(0.05)
    assert finished.state == "ready"
    assert finished.step is None
    assert hazards.get(second.id).ahead == 0  # type: ignore[union-attr]


def test_an_object_in_the_room_has_its_own_steps(start_service, tmp_path):
    """#335: a fire on a room object starts by cutting it from the room, five steps in all."""
    room = splat_room(tmp_path)
    with start_service(tmp_path / "data", **GENERATOR, ESCAPE_ROOM_PREPARED_DIR=str(room)) as url:
        made = start(url, {"entity": "block"}).json()
        assert made["steps"] == 5
        done = wait_for(url, made["id"], {"ready", "failed"}, timeout=60)
        assert done["state"] == "ready", done
        assert done["step"] is None and done["ahead"] == 0 and done["seconds"] >= 0
