"""Finding and isolating an object on OpenRouter, and the spending limit (#313). A fake API."""

import base64
import json

import pytest

from backend.furniture_generation import GenerationError
from backend.openrouter_picture import OpenRouterPictures, PictureSettings, read_bounds
from backend.openrouter_spend import Spending
from backend.openrouter_video import OpenRouterVideo, VideoSettings


class FakeApi:
    def __init__(self, answer: dict, status: int = 200) -> None:
        self.answer, self.status, self.calls = answer, status, []

    def __call__(self, method: str, url: str, body: dict | None) -> tuple[int, bytes]:
        self.calls.append((method, url, body))
        return self.status, json.dumps(self.answer).encode()


def test_the_object_is_found_by_the_vision_model():
    items = '[{"label": "sofa", "bbox_2d": [100, 200, 500, 800]}, {"bbox_2d": [9, 9, 1, 1]}]'
    text = "```json " + items + "```"
    answer = {"choices": [{"message": {"content": text}}], "usage": {"cost": 0.0003}}
    api, spending = FakeApi(answer), Spending()
    made = OpenRouterPictures("key", PictureSettings("v/model", "p/model"), spending, api)
    assert made.find(b"jpeg", "sofa") == [(0.1, 0.2, 0.5, 0.8)]
    _, url, body = api.calls[0]
    assert url.endswith("/chat/completions") and body["model"] == "v/model"
    assert spending.spent == pytest.approx(0.0003)


def test_an_unreadable_answer_finds_nothing():
    assert read_bounds("none here") == [] and read_bounds("[broken") == []
    assert read_bounds('[{"bbox_2d": "x"}, 3]') == []


def test_the_object_is_isolated_by_the_picture_model():
    picture = base64.b64encode(b"png").decode()
    api = FakeApi({"data": [{"b64_json": picture}], "usage": {"cost": 0.033}})
    spending = Spending()
    made = OpenRouterPictures(
        "key", PictureSettings("v/model", "p/model"), spending, api, cutout="model"
    )
    assert made.isolate(b"crop", "sofa", (1, 1, 5, 5)) == b"png"
    _, url, body = api.calls[0]
    assert url.endswith("/images") and body["model"] == "p/model" and "sofa" in body["prompt"]
    assert spending.spent == pytest.approx(0.033)


def test_a_refused_call_costs_nothing_and_says_why():
    spending = Spending()
    api = FakeApi({"error": {"message": "no"}}, 503)
    with pytest.raises(GenerationError) as caught:
        OpenRouterPictures("key", None, spending, api, cutout="model").isolate(b"crop", "sofa")
    assert caught.value.reason == "room_picture" and spending.spent == 0
    with pytest.raises(GenerationError) as caught:
        refusing = FakeApi({}, 402)
        OpenRouterPictures("key", None, spending, refusing, cutout="model").isolate(b"c", "sofa")
    assert caught.value.reason == "quota"


def test_a_call_that_would_pass_the_limit_is_not_sent(tmp_path):
    path = tmp_path / "spend.json"
    first = Spending(path, 0.10)
    first.settle(first.reserve("video", 0.07), 0.07)
    # Remembered after a restart.
    spending = Spending(path, 0.10)
    api = FakeApi({})
    with pytest.raises(GenerationError) as caught:
        OpenRouterPictures("key", None, spending, api, cutout="model").isolate(b"crop", "sofa")
    assert caught.value.reason == "quota" and "limit" in caught.value.message
    video = OpenRouterVideo("key", VideoSettings(), send=api, spending=spending)
    with pytest.raises(GenerationError, match="quota"):
        video.video(b"png", "fire")
    assert api.calls == [] and spending.spent == pytest.approx(0.07)


def test_a_video_is_settled_at_its_cost_and_grok_is_sent_no_seed():
    spending = Spending()
    sent: list[dict] = []

    def api(method: str, url: str, body: dict | None) -> tuple[int, bytes]:
        if method == "POST":
            sent.append(body or {})
            return 202, b'{"id": "j", "status": "pending"}'
        if url.endswith("index=0"):
            return 200, b"mp4"
        return 200, json.dumps({"status": "completed", "usage": {"cost": 0.07}}).encode()

    settings = VideoSettings(model="x-ai/grok-imagine-video-1.5-lite")
    made = OpenRouterVideo("k", settings, send=api, sleep=lambda _: None, spending=spending)
    assert made.video(b"png", "fire") == b"mp4"
    assert "seed" not in sent[0] and spending.spent == pytest.approx(0.07)


def test_pictures_and_videos_share_one_spending_record(tmp_path, monkeypatch):
    """Seen live: two records of the same file wrote over each other's calls."""
    monkeypatch.setenv("ESCAPE_ROOM_DATA_DIR", str(tmp_path))
    first, second = Spending.from_environment(), Spending.from_environment()
    assert first is second
    first.reserve("picture", 0.03)
    second.reserve("video", 0.07)
    assert Spending(tmp_path / "openrouter-spend.json").spent == pytest.approx(0.10)


def test_the_object_is_cut_out_on_this_machine_by_default(monkeypatch):
    """Nothing is sent to OpenRouter to isolate it: segmentation keeps the filmed object."""
    import backend.object_cutout as cutout

    calls: list[tuple] = []
    monkeypatch.setattr(cutout, "cut_out", lambda crop, box: calls.append((crop, box)) or b"png")
    api = FakeApi({})
    made = OpenRouterPictures("key", None, Spending(), api)
    assert made.isolate(b"crop", "sofa", (1, 2, 3, 4)) == b"png"
    assert calls == [(b"crop", (1, 2, 3, 4))] and api.calls == []


@pytest.mark.parametrize(
    ("answer", "verdict"),
    [
        ('{"same_object": true, "same_side": false, "reason": "back, then front"}', False),
        ('{"same_object": false, "same_side": true}', False),
        ('{"same_object": true, "same_side": true}', True),
        ("", None),
    ],
)
def test_the_vision_model_says_whether_the_video_kept_the_object(answer, verdict):
    import numpy as np

    api = FakeApi({"choices": [{"message": {"content": answer}}], "usage": {"cost": 0.0003}})
    made = OpenRouterPictures("key", None, Spending(), api)
    image = np.zeros((40, 60, 3), np.uint8)
    assert made.same_object(image, image) is verdict
    assert api.calls[0][1].endswith("/chat/completions")
