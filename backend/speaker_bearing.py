"""Where a room object is from the commander who speaks a drill (#375).

The headset sends where the commander stands and which way they face, in room metres; this says
whether an object is in front, behind, to the left or to the right of them, and how far, so "the
sofa in front of me" can be told apart from the sofa behind. Worked out here rather than by Qwen,
which reads geometry unreliably (#375's evaluation: "furthest" right only 46% of the time).

Headings turn as three.js turns rotation.y, like the headset's presence: 0 faces -z, and a
positive heading turns left.
"""

import math
import re
from dataclasses import dataclass
from typing import Literal

from pydantic import Field

from backend.protocol import WireModel

Direction = Literal["front", "behind", "left", "right"]
# Within this many degrees of straight ahead, behind or to a side, an object is on that side.
SIDE_DEGREES = 45.0
# Further off a side's middle than this, its words say which way it leans.
LEAN_DEGREES = 15.0


class Speaker(WireModel):
    """The commander as the headset sends them: where they stand and which way they face."""

    x: float = Field(allow_inf_nan=False)
    z: float = Field(allow_inf_nan=False)
    heading: float = Field(allow_inf_nan=False)


@dataclass(frozen=True)
class Bearing:
    direction: Direction
    distance: float
    # Degrees clockwise from straight ahead, -180 to 180: 90 is to the right.
    angle: float
    words: str


def bearing(speaker: Speaker, x: float, z: float) -> Bearing:
    """Where the room point (x, z) is from the speaker."""
    dx, dz = x - speaker.x, z - speaker.z
    # The speaker's forward and right, as three.js turns -z and +x by the heading.
    ahead = -math.sin(speaker.heading) * dx - math.cos(speaker.heading) * dz
    right = math.cos(speaker.heading) * dx - math.sin(speaker.heading) * dz
    angle = math.degrees(math.atan2(right, ahead))
    distance = math.hypot(dx, dz)
    metres = f"{distance:.1f} m"
    if abs(angle) <= SIDE_DEGREES:
        direction: Direction = "front"
        words = f"{metres} in front of you"
        if abs(angle) >= LEAN_DEGREES:
            words += ", a little to your " + ("right" if angle > 0 else "left")
    elif abs(angle) >= 180 - SIDE_DEGREES:
        direction = "behind"
        words = f"{metres} behind you"
    elif angle > 0:
        direction = "right"
        words = f"{metres} to your right"
    else:
        direction = "left"
        words = f"{metres} to your left"
    return Bearing(direction=direction, distance=distance, angle=angle, words=words)


# The commander placing an object by themselves, as people say it: "in front of me", "behind me",
# "on my left", "left to me", "to the right of me". Read here, not by Qwen, which was seen to name
# a side for words that have none (#375).
SIDES: list[tuple[Direction, re.Pattern[str]]] = [
    ("front", re.compile(r"\b(in front of|ahead of|facing) me\b|\bin my front\b")),
    ("behind", re.compile(r"\b(behind|in back of) me\b|\bat my back\b")),
    ("left", re.compile(r"\bmy left\b|\bleft (to|of) me\b|\bthe left of me\b")),
    ("right", re.compile(r"\bmy right\b|\bright (to|of) me\b|\bthe right of me\b")),
]


def side_said(words: str) -> Direction | None:
    """The side of the commander the words place an object on, if they say one."""
    said = words.lower()
    for side, pattern in SIDES:
        if pattern.search(said):
            return side
    return None


def without_side(words: str) -> str:
    """The words with any side of the commander taken out: "the chair in front of me" is "the
    chair"."""
    said = words.lower()
    for _, pattern in SIDES:
        said = pattern.sub(" ", said)
    return said
