"""Hazard videos from OpenRouter's video API (#307), in place of the Hugging Face Space's daily
GPU quota.

The object's picture is the video's first frame. A job is submitted (`POST /videos`), polled
until it ends, and its video downloaded with the same key. Settings: the model, resolution and
length (`ESCAPE_ROOM_OPENROUTER_VIDEO_*`); the key is the server's `OPENROUTER_API_KEY`, sent
only in the Authorization header and never recorded.

A spending limit or used-up credit is the "quota" failure, as the Space's quota was: the user is
told, and it is not tried again.
"""

import base64
import json
import os
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, cast

from backend.furniture_generation import GenerationError
from backend.openrouter_spend import Spending

DEFAULT_URL = "https://openrouter.ai/api/v1"
DEFAULT_MODEL = "alibaba/wan-3.0"
# A video that hasn't ended by then is given up on (the job's own step timeout may be shorter).
MAX_WAIT_SECONDS = 540.0
ENDED = ("completed", "failed", "cancelled", "expired")

# Models that take no seed.
SEEDLESS = ("x-ai/",)
# What a video is counted as before its cost is known, in USD.
VIDEO_ESTIMATE = 0.16

# (method, url, JSON body or None) -> (HTTP status, response bytes).
type Send = Callable[[str, str, dict[str, Any] | None], tuple[int, bytes]]


@dataclass(frozen=True)
class VideoSettings:
    model: str = DEFAULT_MODEL
    resolution: str = "480p"
    aspect_ratio: str = "1:1"
    duration: int = 3
    poll_seconds: float = 5.0

    @classmethod
    def from_environment(cls) -> "VideoSettings":
        def setting(name: str, default: str) -> str:
            return os.environ.get(f"ESCAPE_ROOM_OPENROUTER_VIDEO_{name}") or default

        return cls(
            model=setting("MODEL", DEFAULT_MODEL),
            resolution=setting("RESOLUTION", "480p"),
            aspect_ratio=setting("ASPECT_RATIO", "1:1"),
            duration=int(setting("SECONDS", "3")),
        )


def sender(api_key: str | None) -> Send:
    """Sends a request to OpenRouter with the key; an error status is returned, not raised."""

    def send(method: str, url: str, body: dict[str, Any] | None) -> tuple[int, bytes]:
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(url, data=data, method=method)
        request.add_header("Authorization", f"Bearer {api_key}")
        if data is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=180) as response:  # noqa: S310 - https host
                return response.status, response.read()
        except urllib.error.HTTPError as exc:
            return exc.code, exc.read()

    return send


class OpenRouterVideo:
    """`video(picture, prompt, seed)` as the generators have it, made on OpenRouter."""

    def __init__(
        self,
        api_key: str | None,
        settings: VideoSettings | None = None,
        send: Send | None = None,
        url: str = DEFAULT_URL,
        sleep: Callable[[float], None] = time.sleep,
        spending: Spending | None = None,
    ) -> None:
        self.api_key = api_key
        self.settings = settings or VideoSettings()
        self.send = send or sender(api_key)
        self.url = url.rstrip("/")
        self.sleep = sleep
        self.spending = spending or Spending()

    def video(self, picture: bytes, prompt: str, seed: int = 7) -> bytes:
        if not self.api_key:
            raise GenerationError(
                "video_unset", "The server has no OpenRouter key for making hazard videos."
            )
        first = "data:image/png;base64," + base64.b64encode(picture).decode("ascii")
        body: dict[str, Any] = {
            "model": self.settings.model,
            "prompt": prompt,
            "duration": self.settings.duration,
            "resolution": self.settings.resolution,
            "aspect_ratio": self.settings.aspect_ratio,
            "generate_audio": False,
            "frame_images": [
                {"type": "image_url", "image_url": {"url": first}, "frame_type": "first_frame"}
            ],
        }
        if not self.settings.model.startswith(SEEDLESS):
            body["seed"] = seed
        number = self.spending.reserve(f"video {self.settings.model}", VIDEO_ESTIMATE)
        status, raw = self.send("POST", f"{self.url}/videos", body)
        try:
            job = _checked(status, raw)
        except GenerationError:
            # A refused request isn't billed.
            self.spending.settle(number, 0.0)
            raise
        job_id = str(job.get("id") or "")
        if not job_id:
            raise GenerationError("video")
        waited = 0.0
        while str(job.get("status")) not in ENDED:
            if waited >= MAX_WAIT_SECONDS:
                raise GenerationError("timeout")
            self.sleep(self.settings.poll_seconds)
            waited += self.settings.poll_seconds
            job = _checked(*self.send("GET", f"{self.url}/videos/{job_id}", None))
        usage = job.get("usage")
        cost = cast(dict[str, Any], usage).get("cost") if isinstance(usage, dict) else None
        self.spending.settle(number, float(cost) if cost is not None else None)
        if job.get("status") != "completed":
            raise GenerationError("video", _failed_message(job))
        status, video = self.send("GET", f"{self.url}/videos/{job_id}/content?index=0", None)
        if status != 200 or not video:
            raise GenerationError("video")
        return video


def _checked(status: int, raw: bytes) -> dict[str, Any]:
    """The response's JSON, or the failure the user is told."""
    try:
        found = json.loads(raw or b"{}")
    except ValueError:
        found = {}
    body = cast(dict[str, Any], found) if isinstance(found, dict) else {}
    if status in (200, 201, 202):
        return body
    message = _detail(body.get("error"))
    if status == 402:
        raise GenerationError(
            "quota", "OpenRouter's credit for videos is used up: add credit, then try again."
        )
    if status == 401 or status == 403:
        raise GenerationError(
            "video_unset", f"OpenRouter refused the video: {message or 'the key is not accepted'}."
        )
    if status == 429:
        raise GenerationError("video", "OpenRouter is limiting requests right now. Try again.")
    raise GenerationError(
        "video", f"OpenRouter couldn't make the video{': ' + message if message else '.'}"
    )


def _detail(error: object) -> str:
    """An error's message, whether it is given as text or as {"message": ...}."""
    if isinstance(error, dict):
        return str(cast(dict[str, Any], error).get("message") or "")
    return str(error or "")


def _failed_message(job: dict[str, Any]) -> str:
    detail = _detail(job.get("error"))
    return (
        f"OpenRouter couldn't make the video: {detail}"
        if detail
        else "OpenRouter couldn't make the video."
    )
