"""An object found in filmed frames, and isolated on white, by OpenRouter's models (#313).

Two jobs, each with its own model setting: a vision model says where the object is in a frame, and
an image model keeps only that object, as it is, on plain white. The key is sent only in the
Authorization header and never recorded; paid calls go through the spending limit.
"""

import base64
import json
import os
import re
from dataclasses import dataclass
from typing import Any, cast

import cv2
import numpy as np

from backend.furniture_generation import GenerationError
from backend.openrouter_spend import Spending
from backend.openrouter_video import DEFAULT_URL, Send, sender

VISION_MODEL = "qwen/qwen3.8-flash"
PICTURE_MODEL = "qwen/qwen-image-3"
# What each call is counted as before its cost is known, in USD.
VISION_ESTIMATE = 0.005
PICTURE_ESTIMATE = 0.05

FIND = (
    "Find every {name} in this image, including ones partly hidden or seen from behind. "
    'Output ONLY a JSON list like [{{"label": "{name}", "bbox_2d": [x1, y1, x2, y2]}}], with '
    "coordinates from 0 to 1000 relative to the image width and height. Output [] if there is none."
)
ISOLATE = (
    "Keep only the main {name} in the middle of this photo, exactly as it is: the same shape, "
    "colour, material, position, size and viewing angle. Do not mirror or turn it. Remove "
    "everything else and complete any part of the {name} hidden by something. Plain pure white "
    "background, no shadow, the whole {name} visible, photo-realistic."
)

SAME = (
    "Left: a photo of an object. Right: the first frame of a video made from it. Is the right one "
    "the SAME individual object (same design, same number of seats or parts, same proportions), "
    "seen from the SAME side (front, back or end), not a different or redesigned one? Output ONLY "
    'JSON {"same_object": true|false, "same_side": true|false, "reason": "short"}'
)

# x1, y1, x2, y2 as shares of the image.
type Bounds = tuple[float, float, float, float]


@dataclass(frozen=True)
class PictureSettings:
    vision_model: str = VISION_MODEL
    picture_model: str = PICTURE_MODEL

    @classmethod
    def from_environment(cls) -> "PictureSettings":
        return cls(
            os.environ.get("ESCAPE_ROOM_OPENROUTER_VISION_MODEL") or VISION_MODEL,
            os.environ.get("ESCAPE_ROOM_OPENROUTER_PICTURE_MODEL") or PICTURE_MODEL,
        )


class OpenRouterPictures:
    def __init__(
        self,
        api_key: str | None,
        settings: PictureSettings | None = None,
        spending: Spending | None = None,
        send: Send | None = None,
        url: str = DEFAULT_URL,
        cutout: str = "sam",
    ) -> None:
        self.api_key = api_key
        self.settings = settings or PictureSettings()
        self.spending = spending or Spending()
        self.send = send or sender(api_key)
        self.url = url
        self.cutout = cutout

    def _call(self, path: str, body: dict[str, Any], estimate: float, what: str) -> dict[str, Any]:
        if not self.api_key:
            raise GenerationError("room_picture", "The server has no OpenRouter key for pictures.")
        number = self.spending.reserve(f"{what} {body['model']}", estimate)
        status, raw = self.send("POST", self.url + path, body)
        try:
            found: object = json.loads(raw or b"{}")
        except ValueError:
            found = {}
        answer = cast(dict[str, Any], found) if isinstance(found, dict) else {}
        if status != 200 or "error" in answer:
            # A refused call isn't billed.
            self.spending.settle(number, 0.0)
            if status == 402:
                raise GenerationError("quota", "OpenRouter's credit is used up: add credit.")
            raise GenerationError(
                "room_picture", f"OpenRouter couldn't {what} (HTTP {status}). Try again."
            )
        usage = answer.get("usage")
        cost = cast(dict[str, Any], usage).get("cost") if isinstance(usage, dict) else None
        self.spending.settle(number, float(cost) if cost is not None else None)
        return answer

    def find(self, frame: bytes, name: str) -> list[Bounds]:
        """Where the JPEG frame shows objects of this name."""
        content = [
            {"type": "text", "text": FIND.format(name=name)},
            {"type": "image_url", "image_url": {"url": _data_url(frame, "jpeg")}},
        ]
        body: dict[str, Any] = {
            "model": self.settings.vision_model,
            "messages": [{"role": "user", "content": content}],
            "max_tokens": 1500,
            "reasoning": {"effort": "low"},
            "usage": {"include": True},
        }
        answer = self._call("/chat/completions", body, VISION_ESTIMATE, "find the object")
        try:
            text = str(answer["choices"][0]["message"]["content"] or "")
        except (KeyError, IndexError, TypeError):
            return []
        return read_bounds(text)

    def ask(self, frame: bytes, question: str, what: str) -> str:
        """The vision model's answer to a question about a JPEG frame."""
        content = [
            {"type": "text", "text": question},
            {"type": "image_url", "image_url": {"url": _data_url(frame, "jpeg")}},
        ]
        body: dict[str, Any] = {
            "model": self.settings.vision_model,
            "messages": [{"role": "user", "content": content}],
            "max_tokens": 3000,
            "reasoning": {"effort": "low"},
            "usage": {"include": True},
        }
        answer = self._call("/chat/completions", body, VISION_ESTIMATE, what)
        try:
            return str(answer["choices"][0]["message"]["content"] or "")
        except (KeyError, IndexError, TypeError):
            return ""

    def same_object(self, picture: np.ndarray, frame: np.ndarray) -> bool | None:
        """Whether the video's frame (RGB) shows the picture's object (RGB), from the same side;
        None when the vision model can't say, or can't be asked."""
        side = 384
        both = np.hstack(
            [
                cv2.resize(picture, (side, side)),
                np.zeros((side, 16, 3), np.uint8),
                cv2.resize(frame, (side, side)),
            ]
        )
        jpeg = cv2.imencode(".jpg", np.ascontiguousarray(both[..., ::-1]))[1].tobytes()
        content = [
            {"type": "text", "text": SAME},
            {"type": "image_url", "image_url": {"url": _data_url(jpeg, "jpeg")}},
        ]
        body: dict[str, Any] = {
            "model": self.settings.vision_model,
            "messages": [{"role": "user", "content": content}],
            "max_tokens": 1500,
            "reasoning": {"effort": "low"},
            "usage": {"include": True},
        }
        try:
            answer = self._call("/chat/completions", body, VISION_ESTIMATE, "compare the object")
            text = str(answer["choices"][0]["message"]["content"] or "")
            found = json.loads(re.search(r"\{.*\}", text, re.DOTALL).group(0))  # type: ignore[union-attr]
        except (GenerationError, KeyError, IndexError, TypeError, ValueError, AttributeError):
            return None
        if not isinstance(found, dict):
            return None
        verdict = cast(dict[str, object], found)
        if verdict.get("same_object") is False or verdict.get("same_side") is False:
            return False
        if verdict.get("same_object") is True and verdict.get("same_side") is True:
            return True
        return None

    def isolate(
        self, crop: bytes, name: str, box: tuple[float, float, float, float] | None = None
    ) -> bytes:
        """The crop's main object alone on white, where it was in the crop, as an image: cut
        out on this machine's GPU (`ESCAPE_ROOM_OBJECT_CUTOUT=sam`, the default), else redrawn
        by the image model, which can mirror or redesign it."""
        if self.cutout == "sam" and box is not None:
            from backend.object_cutout import cut_out

            return cut_out(crop, box)
        body: dict[str, Any] = {
            "model": self.settings.picture_model,
            "prompt": ISOLATE.format(name=name),
            "n": 1,
            "aspect_ratio": "1:1",
            "input_references": [
                {"type": "image_url", "image_url": {"url": _data_url(crop, "jpeg")}}
            ],
        }
        answer = self._call("/images", body, PICTURE_ESTIMATE, "isolate the object")
        try:
            return base64.b64decode(answer["data"][0]["b64_json"])
        except (KeyError, IndexError, TypeError, ValueError) as exc:
            raise GenerationError("room_picture") from exc


def _data_url(data: bytes, kind: str) -> str:
    return f"data:image/{kind};base64," + base64.b64encode(data).decode("ascii")


def read_bounds(text: str) -> list[Bounds]:
    """The boxes in a vision model's answer, as shares of the image; broken ones left out."""
    match = re.search(r"\[.*\]", text, re.DOTALL)
    try:
        items: object = json.loads(match.group(0)) if match else []
    except ValueError:
        return []
    found: list[Bounds] = []
    for item in cast(list[object], items) if isinstance(items, list) else []:
        box = cast(dict[str, object], item).get("bbox_2d") if isinstance(item, dict) else None
        try:
            x1, y1, x2, y2 = (float(v) / 1000 for v in cast(list[float], box))
        except (TypeError, ValueError):
            continue
        if 0 <= x1 < x2 <= 1 and 0 <= y1 < y2 <= 1:
            found.append((x1, y1, x2, y2))
    return found


def pictures_from_environment() -> OpenRouterPictures | None:
    """The maker of object pictures, when ESCAPE_ROOM_HAZARD_PICTURE=openrouter."""
    if os.environ.get("ESCAPE_ROOM_HAZARD_PICTURE") != "openrouter":
        return None
    key = os.environ.get("OPENROUTER_API_KEY")
    return OpenRouterPictures(
        key,
        PictureSettings.from_environment(),
        Spending.from_environment(),
        cutout=os.environ.get("ESCAPE_ROOM_OBJECT_CUTOUT") or "sam",
    )
