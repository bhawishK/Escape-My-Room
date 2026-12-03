"""A hazard on an object pictured from its filmed frames and lined up through their cameras (#313):
synthetic cameras round a lopsided object, and fake models."""

import math
from pathlib import Path

import cv2
import numpy as np
import pytest

from backend.filmed_object import (
    CROP_SIDE,
    FilmedCamera,
    FilmedObject,
    aligner,
    box_of,
    film_object,
    fit,
    square_crop,
    tilted,
    video_picture,
    views_of,
)
from backend.furniture_generation import GenerationError
from backend.hazard_placement import turned_about_y
from backend.prepared_room import EntitySize, Position, Rotation, SceneEntity

SOFA = SceneEntity(
    id="layout_sofa_1",
    label="Sofa",
    asset_url="/a.glb",
    node="sofa",
    kind="static",
    selectable=False,
    size=EntitySize(width=1.6, height=0.9, depth=0.9),
    position=Position(x=0.3, y=0.0, z=-0.4),
    rotation=Rotation(),
)
WIDTH, HEIGHT = 640, 480


def camera(eye: tuple[float, float, float], name: str, folder: Path) -> FilmedCamera:
    """A camera at `eye` looking at the sofa, its frame on disk with the sofa drawn dark."""
    centre = np.array(eye)
    forward = np.array([0.3, 0.4, -0.4]) - centre
    forward /= np.linalg.norm(forward)
    right = np.cross(forward, [0.0, 1.0, 0.0])
    right /= np.linalg.norm(right)
    rotation = np.stack([right, -np.cross(right, forward), forward])
    K = np.array([[520.0, 0, WIDTH / 2], [0, 520.0, HEIGHT / 2], [0, 0, 1]])
    made = FilmedCamera(name, folder / name, WIDTH, HEIGHT, K, rotation, -rotation @ centre)
    frame = np.full((HEIGHT, WIDTH, 3), 255, np.uint8)
    frame[shape_in(made)] = (60, 80, 120)
    cv2.imwrite(str(folder / name), frame)
    return made


def sofa_points() -> np.ndarray:
    """A sofa in the room: a seat, a back along its far side, and one taller arm."""
    rng = np.random.default_rng(0)
    seat = rng.uniform([-0.8, 0.0, -0.45], [0.8, 0.45, 0.45], (5000, 3))
    back = rng.uniform([-0.8, 0.0, -0.45], [0.8, 0.9, -0.2], (4000, 3))
    arm = rng.uniform([0.6, 0.0, -0.45], [0.8, 0.65, 0.45], (2000, 3))
    return np.concatenate([seat, back, arm]) + [0.3, 0.0, -0.4]


def shape_in(seen: FilmedCamera) -> np.ndarray:
    uv, depth = seen.project(sofa_points())
    drawn = np.zeros((HEIGHT, WIDTH), np.uint8)
    at = uv[depth > 0].astype(int)
    ok = (at[:, 0] >= 0) & (at[:, 0] < WIDTH) & (at[:, 1] >= 0) & (at[:, 1] < HEIGHT)
    drawn[at[ok, 1], at[ok, 0]] = 1
    return cv2.morphologyEx(drawn, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8)) > 0


def bounds(mask: np.ndarray) -> tuple[float, float, float, float]:
    ys, xs = np.nonzero(mask)
    return float(xs.min()), float(ys.min()), float(xs.max() + 1), float(ys.max() + 1)


class FakePictures:
    """Finds the dark sofa; keeps the crop as it is (the frame is already on white)."""

    def __init__(self, moved: int = 0, blind: bool = False, mirrors: int = 0) -> None:
        self.moved, self.blind, self.mirrors, self.isolated = moved, blind, mirrors, 0

    def find(self, frame: bytes, name: str) -> list[tuple[float, float, float, float]]:
        assert name == "sofa"
        image = cv2.imdecode(np.frombuffer(frame, np.uint8), cv2.IMREAD_COLOR)
        x0, y0, x1, y1 = bounds(image.min(axis=2) < 200)
        h, w = image.shape[:2]
        return [] if self.blind else [(x0 / w, y0 / h, x1 / w, y1 / h)]

    def isolate(self, crop: bytes, name: str, box: tuple[float, float, float, float]) -> bytes:
        # The box is where the found object lies in the crop: in it, and the crop's middle.
        side = cv2.imdecode(np.frombuffer(crop, np.uint8), cv2.IMREAD_COLOR).shape[0]
        assert 0 <= box[0] < box[2] <= side and abs((box[0] + box[2]) / 2 - side / 2) < 2
        self.isolated += 1
        image = cv2.imdecode(np.frombuffer(crop, np.uint8), cv2.IMREAD_COLOR)
        image = np.roll(image, self.moved, axis=1)
        if self.isolated <= self.mirrors:
            image = image[:, ::-1]
        return cv2.imencode(".png", image)[1].tobytes()


@pytest.fixture
def cameras(tmp_path: Path) -> list[FilmedCamera]:
    eyes = [(2.6, 1.5, 1.8), (-1.8, 1.4, 2.0), (0.3, 1.5, 2.9)]
    # FRAME_GAP apart, with far, poor views between.
    made: list[FilmedCamera] = []
    for number, eye in enumerate(eyes):
        made.append(camera(eye, f"frame_{number}.png", tmp_path))
        made += [camera((14.0, 1.5, 14.0), f"far_{number}_{n}.png", tmp_path) for n in range(4)]
    return made


def l4gm_frame(seen: FilmedCamera, lean: float) -> dict[str, np.ndarray]:
    """The sofa as L4GM gives it: its front to the camera, leaning, at its own size and place."""
    towards = seen.centre - np.array([0.3, 0.0, -0.4])
    facing = math.atan2(towards[0], towards[2])
    xyz = turned_about_y(sofa_points() - [0.3, 0.45, -0.4], -facing)
    xyz = tilted({"xyz": xyz}, lean)["xyz"] * 0.4 + [0.05, -0.1, 0.02]
    n = len(xyz)
    return {
        "xyz": xyz,
        "opacity": np.full(n, 4.0),
        "rotation": np.tile([1.0, 0.0, 0.0, 0.0], (n, 1)),
    }


def placed(splats: dict[str, np.ndarray], placement) -> np.ndarray:
    """Where the devices draw the splats: scaled, turned, moved."""
    return turned_about_y(splats["xyz"] * placement.scale, placement.turn) + placement.position


def test_the_best_frames_show_the_object_whole_and_are_apart(cameras):
    assert [view[0].name for view in views_of(cameras, SOFA)][:3] != []
    assert {view[0].name for view in views_of(cameras, SOFA)[:3]} == {
        "frame_0.png",
        "frame_1.png",
        "frame_2.png",
    }


def test_the_object_is_found_isolated_and_pictured_with_room_for_flames(cameras):
    pictures = FakePictures()
    filmed = film_object(cameras, SOFA, "sofa", pictures)
    assert pictures.isolated == 1 and len(filmed.others) == 2
    picture = cv2.imdecode(np.frombuffer(filmed.png, np.uint8), cv2.IMREAD_COLOR)
    x0, y0, x1, y1 = bounds(picture.min(axis=2) < 200)
    # Over a third of the picture is free above it, and it is centred.
    assert y0 > 0.35 * picture.shape[0] and y1 < 0.95 * picture.shape[0]
    assert (x0 + x1) / 2 == pytest.approx(picture.shape[1] / 2, abs=5)


def test_an_object_no_frame_shows_is_refused_with_nothing_paid_for(cameras):
    pictures = FakePictures(blind=True)
    with pytest.raises(GenerationError, match="room_picture"):
        film_object(cameras, SOFA, "sofa", pictures)
    assert pictures.isolated == 0


def test_an_isolated_object_that_moved_is_tried_on_another_frame_then_refused(cameras):
    pictures = FakePictures(moved=CROP_SIDE // 2)
    with pytest.raises(GenerationError):
        film_object(cameras, SOFA, "sofa", pictures)
    assert pictures.isolated == 3


def test_a_mirrored_object_is_noticed_and_another_frame_used(cameras):
    """Seen live: the image model gave the sofa's mirror image, its outline in the same place."""
    pictures = FakePictures(mirrors=1)
    filmed = film_object(cameras, SOFA, "sofa", pictures)
    assert pictures.isolated == 2 and len(filmed.others) == 2


def test_the_frames_are_lined_up_with_the_object_tilt_and_all(cameras):
    filmed = film_object(cameras, SOFA, "sofa", FakePictures())
    first = l4gm_frame(filmed.camera, lean=0.45)
    frames, placement = aligner(filmed, "sofa", "layout_sofa_1")([first, first])
    assert placement.hide == "layout_sofa_1" and len(frames) == 2
    world = placed(frames[0], placement)
    low, high = np.quantile(world, [0.02, 0.98], axis=0)
    assert low[1] == pytest.approx(0.0, abs=0.08)
    assert (low + high)[[0, 2]] / 2 == pytest.approx([0.3, -0.4], abs=0.15)
    # A view it was not fitted on agrees.
    x0, y0, x1, y1 = bounds(shape_in(cameras[0]))
    uv, _ = cameras[0].project(world)
    seen = np.quantile(uv, [0.01, 0.99], axis=0)
    assert seen[0] == pytest.approx([x0, y0], abs=35)
    assert seen[1] == pytest.approx([x1, y1], abs=35)


def test_what_does_not_fit_the_object_is_refused(cameras):
    filmed = film_object(cameras, SOFA, "sofa", FakePictures())
    rng = np.random.default_rng(0)
    pole = rng.uniform([-0.02, -0.5, -0.02], [0.02, 0.5, 0.02], (3000, 3))
    frame = {"xyz": pole, "opacity": np.full(3000, 4.0)}
    with pytest.raises(GenerationError) as caught:
        aligner(filmed, "sofa", "layout_sofa_1")([frame])
    assert caught.value.reason == "animate" and "overlap" in caught.value.message


def test_a_faint_first_frame_is_refused(cameras):
    filmed = film_object(cameras, SOFA, "sofa", FakePictures())
    frame = {"xyz": np.zeros((100, 3)), "opacity": np.full(100, -4.0)}
    with pytest.raises(GenerationError, match="animate"):
        fit(frame, filmed, None)


def test_a_tilt_turns_the_splats_and_their_own_turns():
    splats = {"xyz": np.array([[0.0, 1.0, 0.0]]), "rotation": np.array([[1.0, 0.0, 0.0, 0.0]])}
    leant = tilted(splats, math.pi / 2)
    assert leant["xyz"][0] == pytest.approx([0, 0, 1], abs=1e-9)
    assert leant["rotation"][0] == pytest.approx([math.sqrt(0.5), math.sqrt(0.5), 0, 0])


def test_a_crop_past_the_frame_is_white_there_and_the_picture_is_square():
    image = np.zeros((100, 100, 3), np.uint8)
    crop, (x, y, side) = square_crop(image, (0.0, 0.0, 60.0, 40.0))
    assert crop.shape == (81, 81, 3) and (x, y, side) == (-10.0, -20.0, 81.0)
    assert crop[0, 0].tolist() == [255] * 3 and crop[40, 40].tolist() == [0] * 3
    mask = np.zeros((1024, 1024), bool)
    mask[400:600, 300:800] = True
    png = video_picture(np.full((1024, 1024, 3), 90, np.uint8), mask)
    assert cv2.imdecode(np.frombuffer(png, np.uint8), 1).shape == (768, 768, 3)
    assert box_of(SOFA).width == 1.6 and FilmedObject is not None


def test_every_picture_tried_is_kept_with_its_scores(cameras, tmp_path):
    film_object(cameras, SOFA, "sofa", FakePictures(mirrors=1), tmp_path / "tried")
    kept = sorted(path.name for path in (tmp_path / "tried").iterdir())
    assert len([name for name in kept if name.endswith("-picture.jpg")]) == 2
    assert "alike" in (tmp_path / "tried" / kept[0].replace("-crop.jpg", ".txt")).read_text()
