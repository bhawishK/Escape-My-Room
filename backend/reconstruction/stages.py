"""The reconstruction's six stages, from a room video to a package `build_room.py` accepts."""

import json
import shutil
from dataclasses import asdict
from pathlib import Path

import numpy as np

from backend.reconstruction.levelling import Camera
from backend.reconstruction.pipeline import Report, Stage, StageContext


def video_to_room(video: Path, out: Path) -> list[Stage]:
    """The stages, writing intermediates to `out/work/` and the package to `out/`."""

    def frames(context: StageContext) -> Report:
        from backend.reconstruction.frames import extract_frames

        s = context.settings
        count = extract_frames(
            video, context.work / "frames", s.frames_per_second, s.long_side, s.max_frames
        )
        return {"video": video.name, "frames": count}

    def colmap(context: StageContext) -> Report:
        from backend.reconstruction.colmap import reconstruct

        s = context.settings
        report = reconstruct(
            context.work / "frames",
            context.work / "colmap",
            s.sequential_overlap,
            s.mapper,
            s.exhaustive_up_to,
        )
        if report["frames_placed"] < 0.8 * report["frames"]:
            report["warning"] = "Fewer than 80% of frames were placed; the splat will have gaps."
        return report

    def level(context: StageContext) -> Report:
        from backend.reconstruction.colmap import load_scene
        from backend.reconstruction.levelling import level_room

        cameras, points, _ = load_scene(context.work / "colmap" / "undistorted")
        transform, report = level_room(points, cameras, context.settings.camera_height_m)
        return report | {"transform": transform.tolist()}

    def depth(context: StageContext) -> Report:
        s = context.settings
        target = context.work / "depth"
        if s.depth_weight <= 0:
            return {"skipped": "depth_weight is 0"}
        from backend.reconstruction.monodepth import write_depth_priors

        cameras, points, _ = levelled_scene(context)
        return write_depth_priors(cameras, points, target, s.long_side, context.step)

    def splat(context: StageContext) -> Report:
        from backend.reconstruction.splat import train_within_budget
        from backend.reconstruction.training import train_splat

        cameras, points, colours = levelled_scene(context)
        depths = context.work / "depth" if context.settings.depth_weight > 0 else None
        training, memory = train_within_budget(
            lambda settings: train_splat(
                cameras, points, colours, settings, out, context.step, depths, context.work / "fix"
            ),
            context.settings,
        )
        return training | {"memory": memory}

    def vps_map(context: StageContext) -> Report:
        from backend.reconstruction.colmap import write_levelled_model
        from backend.reconstruction.features import HuggingFaceExtractor
        from backend.reconstruction.training import depth_renderer
        from backend.reconstruction.vps_map import MapFrame, build_vps_map

        undistorted = context.work / "colmap" / "undistorted"
        target = out / "vps"
        shutil.rmtree(target, ignore_errors=True)
        cameras, _, _ = levelled_scene(context)
        # The levelled COLMAP model and its frames, kept for checks and other feature types.
        write_levelled_model(undistorted, transform_of(context), target / "sparse")
        shutil.copytree(undistorted / "images", target / "images")
        map_frames = [
            MapFrame(
                camera["name"],
                target / "images" / camera["name"],
                camera["K"],
                camera["camera_to_world"],
                camera["width"],
                camera["height"],
            )
            for camera in cameras
        ]
        return build_vps_map(
            map_frames,
            depth_renderer(out / "room.ply"),
            HuggingFaceExtractor(),
            target,
            context.step,
        )

    def package(context: StageContext) -> Report:
        cameras, _, _ = levelled_scene(context)
        reports = context.reports
        report = {
            "video": video.name,
            "settings": asdict(context.settings),
            "frames": reports["frames"]["frames"],
            "colmap": reports["colmap"],
            "levelling": {k: v for k, v in reports["level"].items() if k != "transform"},
            "levelling_transform": transform_of(context).tolist(),
            "training": reports["splat"],
            "vps": reports["vps_map"],
            "stage_seconds": dict(context.seconds),
            "ply_mb": round((out / "room.ply").stat().st_size / 1e6, 1),
            # Where each frame was filmed from and the way it faced, so the viewer can start there.
            "cameras": [
                {
                    "name": camera["name"],
                    "position": camera["camera_to_world"][:3, 3].round(4).tolist(),
                    "forward": camera["camera_to_world"][:3, 2].round(4).tolist(),
                }
                for camera in cameras
            ],
        }
        (out / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        return {"report": "report.json", "ply_mb": report["ply_mb"]}

    def layout(context: StageContext) -> Report:
        """The room's layout from SpatialLM (#270): walls, doors, windows and furniture boxes,
        in metres as the room builder will place the splat. Skipped where it isn't installed."""
        from backend.live_room import build_room
        from backend.reconstruction.splat import read_ply
        from backend.room_layout import (
            RETRY_REACH,
            LayoutUnavailable,
            filmed_room,
            placed_points,
            run_spatiallm,
            visible_points,
            write_points,
        )

        report = json.loads((out / "report.json").read_text(encoding="utf-8"))
        place = build_room().placement(out / "room.ply", report.get("cameras", []))
        where = (place["rotation"], place["scale"], (0.0, place["lift"], 0.0))
        visible, colours = visible_points(read_ply(out / "room.ply"), *where)
        cameras = np.array([c["position"] for c in report.get("cameras", [])], dtype=float)
        walk = placed_points(cameras.reshape(-1, 3), *where)
        cloud = context.work / "layout-points.ply"
        count = write_points(cloud, *filmed_room(visible, colours, walk))
        retried: str | None = None
        try:
            run_spatiallm(cloud, out / "layout.txt")
        except LayoutUnavailable as exc:
            if "isn't installed" in str(exc) or len(walk) == 0:
                return {"skipped": str(exc)}
            # Once more on less of the space round the walk (#305).
            retried = str(exc)
            count = write_points(cloud, *filmed_room(visible, colours, walk, RETRY_REACH))
            try:
                run_spatiallm(cloud, out / "layout.txt")
            except LayoutUnavailable as again:
                return {"skipped": str(again), "first_try": retried}
        lines = (out / "layout.txt").read_text(encoding="utf-8").splitlines()
        return {
            "layout": "layout.txt",
            **({"first_try": retried} if retried else {}),
            "points": count,
            "walls": sum("=Wall(" in line for line in lines),
            "objects": sum("=Bbox(" in line for line in lines),
        }

    return [
        Stage(
            "frames",
            frames,
            ("frames_per_second", "max_frames", "long_side"),
            (out / "work" / "frames",),
        ),
        Stage(
            "colmap",
            colmap,
            ("exhaustive_up_to", "sequential_overlap", "mapper"),
            (out / "work" / "colmap" / "undistorted",),
        ),
        Stage("level", level, ("camera_height_m",)),
        Stage("depth", depth, ("long_side", "depth_weight")),
        Stage(
            "splat",
            splat,
            (
                "long_side",
                "train_steps",
                "max_splats",
                "sh_degree",
                "holdout_every",
                "min_start_splats",
                "memory_budget_gb",
                "depth_weight",
                "anisotropy_weight",
                "max_anisotropy",
                "fix_rounds",
                "fix_views",
                "fix_weight",
                "fix_share",
                "fix_long_side",
            ),
            (out / "room.ply",),
        ),
        Stage("vps_map", vps_map, outputs=(out / "vps" / "map.json",)),
        Stage("package", package, outputs=(out / "report.json",)),
        Stage("layout", layout),
    ]


def transform_of(context: StageContext) -> np.ndarray:
    return np.array(context.reports["level"]["transform"])


def levelled_scene(context: StageContext) -> tuple[list[Camera], np.ndarray, np.ndarray]:
    """COLMAP's cameras and points, moved by the levelling stage's similarity."""
    from backend.reconstruction.colmap import load_scene
    from backend.reconstruction.levelling import apply_transform

    cameras, points, colours = load_scene(context.work / "colmap" / "undistorted")
    cameras, points = apply_transform(transform_of(context), cameras, points)
    return cameras, points, colours
