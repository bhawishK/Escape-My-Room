"""The hazard video's quality gate (#225, part of #221), on real Wan 2.2 videos.

`bed-fire.mp4` is spike #220's: Wan tidies the bed into a straighter view in its first frames,
then the camera stays still while it burns. `strip-fire.mp4` is the power strip's, steady
throughout. A camera that pans is made here by sliding the steady one's frames along.
"""

from pathlib import Path

import cv2
import numpy as np
import pytest

from backend.furniture_generation import GenerationError
from backend.video_gate import (
    OUTPUT_SIDE,
    flames_seen,
    footing_drift,
    gate,
    read_frames,
    trim_point,
    write_video,
)

FIXTURES = Path(__file__).parent / "fixtures" / "hazard"


def video(name: str) -> bytes:
    return (FIXTURES / f"{name}.mp4").read_bytes()


def picture(name: str) -> bytes:
    return (FIXTURES / f"{name}-picture.png").read_bytes()


def panned(data: bytes, step: int = 3) -> bytes:
    """The video with its camera panning `step` pixels a frame to the side."""
    frames = read_frames(data)
    slid = []
    for number, frame in enumerate(frames):
        shift = np.float32([[1, 0, -step * number], [0, 1, 0]])
        slid.append(
            cv2.warpAffine(
                frame, shift, (frame.shape[1], frame.shape[0]), borderValue=(235, 235, 235)
            )
        )
    return write_video(slid, 16)


def test_frames_wan_spends_straightening_the_view_are_trimmed():
    assert trim_point(read_frames(video("bed-fire"))) == 8
    assert trim_point(read_frames(video("strip-fire"))) == 0


def test_a_still_camera_keeps_its_footing_and_a_panning_one_does_not():
    assert footing_drift(read_frames(video("strip-fire")), 0) < 0.02
    assert footing_drift(read_frames(video("bed-fire")), 8) < 0.12
    assert footing_drift(read_frames(panned(video("strip-fire"))), 0) > 0.12


def test_the_better_candidate_comes_out_trimmed_on_white_and_square():
    result = gate([panned(video("strip-fire")), video("strip-fire")], picture("strip"))
    assert result.chosen == 1
    assert [candidate["passed"] for candidate in result.candidates] == [False, True]
    frames = read_frames(result.video)
    assert len(frames) == 49
    assert frames[0].shape == (OUTPUT_SIDE, OUTPUT_SIDE, 3)
    first = frames[0].astype(int)
    border = np.concatenate(
        [
            first[:4].reshape(-1, 3),
            first[-4:].reshape(-1, 3),
            first[:, :4].reshape(-1, 3),
            first[:, -4:].reshape(-1, 3),
        ]
    )
    # The background is pure white, allowing for the video codec.
    assert border.min() >= 240
    # The object is whole: nothing of it touches the edge.
    middle = (first < 200).any(axis=2)
    assert middle.any()
    assert (
        not middle[0].any()
        and not middle[-1].any()
        and not middle[:, 0].any()
        and not middle[:, -1].any()
    )


def test_the_trim_is_kept_in_the_chosen_video():
    result = gate([video("bed-fire")], picture("bed"))
    assert result.candidates[0]["trimmed"] == 8
    assert len(read_frames(result.video)) == 49 - 8


def test_when_every_candidate_moves_the_camera_the_hazard_fails_with_why():
    with pytest.raises(GenerationError) as failed:
        gate([panned(video("strip-fire")), panned(video("strip-fire"), step=4)], picture("strip"))
    assert failed.value.reason == "video_gate"
    assert "camera" in failed.value.message


def test_a_video_where_the_bed_never_burns_is_refused_and_the_burning_one_kept():
    # Live, room 10's bed 2 (2026-11-23): Wan made one video of a tidy bed that never caught
    # fire, which looked most like the picture, and one of the bed burning.
    candidates = [video("bed2-no-fire"), video("bed2-fire")]
    result = gate(candidates, picture("bed2"), "catches fire")
    assert result.chosen == 1
    unburnt, burning = result.candidates
    assert unburnt["passed"] is False and unburnt["reason"] == "no fire was seen"
    assert burning["passed"] is True and burning["flames"] >= 0.015
    assert unburnt["flames"] < 0.015


def test_when_no_candidate_shows_the_fire_the_hazard_fails_with_why():
    with pytest.raises(GenerationError) as failed:
        gate([video("bed2-no-fire")], picture("bed2"), "catches fire")
    assert failed.value.reason == "video_gate"
    assert "didn't show" in failed.value.message


def test_every_fire_seen_so_far_shows_enough_flames():
    # Not the power strip: its picture, drawn from words in spike #220, already shows the flames,
    # so its video adds none. The pipeline's pictures are of the object before the hazard.
    for name, pictured in [("bed-fire", "bed"), ("bed2-fire", "bed2")]:
        result = gate([video(name)], picture(pictured), "catches fire")
        assert result.candidates[0]["flames"] >= 0.015, name


def test_a_picture_already_on_fire_gives_no_new_flames():
    assert flames_seen(read_frames(video("strip-fire")), 0, decoded(picture("strip"))) < 0.015


def decoded(data: bytes):
    return cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)[..., ::-1]


def test_a_hazard_that_is_not_fire_is_not_looked_for_as_flames():
    result = gate([video("bed2-no-fire")], picture("bed2"), "is flooded")
    assert result.candidates[0]["passed"] is True
    assert result.candidates[0]["flames"] is None


def test_a_faster_video_is_read_at_the_rate_it_is_played():
    """#311: OpenRouter's videos are 30 fps; kept frame for frame they played in slow motion."""
    frames = [np.full((64, 64, 3), 2 * number, np.uint8) for number in range(90)]
    read = read_frames(write_video(frames, 30))
    assert len(read) == 48
    # Evenly through the video, and to its end.
    assert read[24].mean() == pytest.approx(frames[45].mean(), abs=4)
    assert read[-1].mean() > frames[85].mean()


def test_a_smeared_candidate_is_not_chosen_over_a_sharp_one():
    """#311: likeness to a smeared picture chose the smear."""
    sharp = read_frames(video("strip-fire"))
    smeared = [cv2.GaussianBlur(frame, (0, 0), 6) for frame in sharp]
    blurred_picture = cv2.imencode(".png", smeared[0][..., ::-1])[1].tobytes()
    result = gate([write_video(smeared), video("strip-fire")], blurred_picture)
    assert all(candidate["passed"] for candidate in result.candidates)
    assert result.candidates[0]["likeness"] > result.candidates[1]["likeness"]
    assert result.chosen == 1


def test_a_video_whose_object_changed_is_refused():
    """Seen live: a sofa's back became another sofa's front. The bed's video is the same bed,
    tidied (likeness 0.61): asked, a "no" refuses it, "yes" or no answer keeps it."""
    asked: list[tuple] = []

    def no(picture, frame):
        asked.append((picture.shape, frame.shape))
        return False

    with pytest.raises(GenerationError) as caught:
        gate([video("bed-fire")], picture("bed"), "catches fire", same=no)
    assert "different one" in caught.value.message and len(asked) == 1
    for answer in (True, None):
        result = gate(
            [video("bed-fire")], picture("bed"), "catches fire", lambda a, b, said=answer: said
        )
        assert result.candidates[0]["passed"]


def test_a_video_clearly_like_its_picture_is_not_asked_about():
    def never(picture, frame):
        raise AssertionError("not asked")

    assert gate([video("strip-fire")], picture("strip"), same=never).candidates[0]["passed"]
