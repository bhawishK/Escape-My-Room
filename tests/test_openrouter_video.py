"""Hazard videos from OpenRouter's video API (#307): submitted with the object's picture as the
first frame, polled until done, downloaded; failures told as the Space's were. A fake API."""

import base64
import json

import pytest

from backend.furniture_generation import GenerationError, HuggingFaceGenerator
from backend.openrouter_video import OpenRouterVideo, VideoSettings

PICTURE = b"\x89PNG\r\n\x1a\nfake picture"
MP4 = b"\x00\x00\x00\x14ftypisom fake video"


class FakeApi:
    """OpenRouter's video API: the job ends after `polls` status checks, as `ending`."""

    def __init__(self, polls: int = 2, ending: str = "completed", submit_status: int = 202):
        self.calls: list[tuple[str, str, dict | None]] = []
        self.polls = polls
        self.ending = ending
        self.submit_status = submit_status

    def __call__(self, method: str, url: str, body: dict | None) -> tuple[int, bytes]:
        self.calls.append((method, url, body))
        if method == "POST":
            if self.submit_status != 202:
                error = {"error": {"code": self.submit_status, "message": "no"}}
                return self.submit_status, json.dumps(error).encode()
            return 202, json.dumps({"id": "job-1", "status": "pending"}).encode()
        if url.endswith("/content?index=0"):
            return 200, MP4
        self.polls -= 1
        if self.polls > 0:
            return 200, json.dumps({"id": "job-1", "status": "in_progress"}).encode()
        job = {"id": "job-1", "status": self.ending}
        if self.ending == "failed":
            job["error"] = "content moderation"
        return 200, json.dumps(job).encode()


def maker(api: FakeApi, key: str | None = "key") -> OpenRouterVideo:
    return OpenRouterVideo(key, VideoSettings(), send=api, sleep=lambda _seconds: None)


def test_the_picture_is_the_first_frame_and_the_video_is_downloaded_when_done():
    api = FakeApi(polls=3)
    video = maker(api).video(PICTURE, "the sofa catches fire; static camera", seed=11)
    assert video == MP4
    method, url, body = api.calls[0]
    assert (method, url) == ("POST", "https://openrouter.ai/api/v1/videos")
    assert body is not None
    assert body["model"] == "alibaba/wan-3.0" and body["prompt"].startswith("the sofa")
    assert (body["duration"], body["resolution"], body["aspect_ratio"]) == (3, "480p", "1:1")
    assert body["seed"] == 11 and body["generate_audio"] is False
    (frame,) = body["frame_images"]
    assert frame["frame_type"] == "first_frame"
    assert frame["image_url"]["url"] == "data:image/png;base64," + base64.b64encode(PICTURE).decode(
        "ascii"
    )
    # Polled until it ended, then the content fetched.
    assert [c[1].rsplit("/", 1)[-1] for c in api.calls[1:]] == [
        "job-1",
        "job-1",
        "job-1",
        "content?index=0",
    ]


def test_used_up_credit_is_the_quota_failure():
    with pytest.raises(GenerationError) as caught:
        maker(FakeApi(submit_status=402)).video(PICTURE, "fire")
    assert caught.value.reason == "quota" and "credit" in caught.value.message


@pytest.mark.parametrize(
    ("status", "reason"), [(401, "video_unset"), (429, "video"), (500, "video")]
)
def test_a_refused_request_says_why(status, reason):
    with pytest.raises(GenerationError) as caught:
        maker(FakeApi(submit_status=status)).video(PICTURE, "fire")
    assert caught.value.reason == reason


def test_a_failed_video_says_why():
    with pytest.raises(GenerationError) as caught:
        maker(FakeApi(ending="failed")).video(PICTURE, "fire")
    assert caught.value.reason == "video" and "content moderation" in caught.value.message


def test_without_a_key_nothing_is_sent():
    api = FakeApi()
    with pytest.raises(GenerationError) as caught:
        maker(api, key=None).video(PICTURE, "fire")
    assert caught.value.reason == "video_unset" and api.calls == []


def test_a_video_that_never_ends_is_given_up_on():
    with pytest.raises(GenerationError) as caught:
        maker(FakeApi(polls=10_000)).video(PICTURE, "fire")
    assert caught.value.reason == "timeout"


def test_the_generator_makes_its_videos_on_openrouter_when_set():
    made: list[tuple[bytes, str, int]] = []

    def videos(picture: bytes, prompt: str, seed: int) -> bytes:
        made.append((picture, prompt, seed))
        return MP4

    def no_space(_space: str):
        raise AssertionError("the Space isn't asked")

    generator = HuggingFaceGenerator(None, client=no_space, videos=videos)
    assert generator.video(PICTURE, "fire", 23) == MP4 and made == [(PICTURE, "fire", 23)]


def test_the_setting_chooses_openrouter_for_videos(monkeypatch):
    pytest.importorskip("gradio_client")
    from backend.furniture_generation import generator_from_environment

    monkeypatch.setenv("ESCAPE_ROOM_FURNITURE_GENERATOR", "huggingface")
    monkeypatch.setenv("ESCAPE_ROOM_HAZARD_VIDEO", "openrouter")
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")
    generator = generator_from_environment()
    assert isinstance(generator, HuggingFaceGenerator) and generator.videos is not None
    monkeypatch.delenv("ESCAPE_ROOM_HAZARD_VIDEO")
    generator = generator_from_environment()
    assert isinstance(generator, HuggingFaceGenerator) and generator.videos is None
