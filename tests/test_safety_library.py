"""The safety library (#345): extinguisher, fire blanket and torch, made once, at true size."""

import json
import struct

import httpx

from backend.furniture_generation import FixtureGenerator
from backend.gltf import write_glb
from backend.safety import ITEMS, build_library

# The fixture generator's model is a box 4 m wide, 2 m tall and 1 m deep. Scaled to each item's
# true height, it comes out at these sizes (width, height, depth), in metres.
FIXTURE_SIZES = {
    "fire_extinguisher": (1.0, 0.5, 0.25),
    "fire_blanket": (0.7, 0.35, 0.175),
    "torch": (0.5, 0.25, 0.125),
}


def test_the_server_lists_the_safety_items_apart_from_furniture_with_models_to_draw(service_url):
    safety = httpx.get(f"{service_url}/api/furniture?role=safety", timeout=5).json()["items"]
    furniture = httpx.get(f"{service_url}/api/furniture", timeout=5).json()["items"]

    # The items made so far, each at its true height: the extinguisher is; the fire blanket and
    # torch join it once the Space's GPU quota lets them be made.
    heights = {item.id: item.height_cm / 100 for item in ITEMS}
    listed = {item["id"]: item["size"]["height"] for item in safety}
    assert "fire_extinguisher" in listed
    assert listed == {name: heights[name] for name in listed}
    assert all(item["role"] == "safety" for item in safety)
    assert not {item["id"] for item in safety} & {item["id"] for item in furniture}
    for item in safety:
        model = httpx.get(f"{service_url}{item['model_url']}", timeout=5)
        assert model.status_code == 200
        assert model.content[:4] == b"glTF"


class Counting(FixtureGenerator):
    def __init__(self, fail_after: int | None = None):
        super().__init__(seconds=0)
        self.models = 0
        self.fail_after = fail_after

    def model(self, picture):
        if self.fail_after is not None and self.models == self.fail_after:
            raise RuntimeError("You have exceeded your free ZeroGPU quota.")
        self.models += 1
        return super().model(picture)


def test_a_build_cut_short_keeps_what_it_made_and_the_next_build_makes_only_the_rest(tmp_path):
    try:
        build_library(Counting(fail_after=1), tmp_path)
    except RuntimeError:
        pass
    kept = json.loads((tmp_path / "catalogue.json").read_text(encoding="utf-8"))
    assert [item["id"] for item in kept["items"]] == ["fire_extinguisher"]

    again = Counting()
    build_library(again, tmp_path)

    assert again.models == 2
    catalogue = json.loads((tmp_path / "catalogue.json").read_text(encoding="utf-8"))
    assert [item["id"] for item in catalogue["items"]] == [
        "fire_extinguisher",
        "fire_blanket",
        "torch",
    ]


def plated_box() -> bytes:
    """The fixture's box, 4 × 2 × 1 m from (1, 1, 1), standing on a flat 12 × 9 m plate at its
    foot, as Hunyuan3D sometimes models a picture's floor under the object."""
    corners = [(x, y, z) for x in (1.0, 5.0) for y in (1.0, 3.0) for z in (1.0, 2.0)]
    plate = [(-3.0, 1.0, -3.0), (9.0, 1.0, -3.0), (9.0, 1.0, 6.0), (-3.0, 1.0, 6.0)]
    points = corners + plate
    faces = [int(index) for index in "013032467475045051237276026064157173"]
    faces += [8, 9, 10, 8, 10, 11]
    binary = struct.pack(f"<{len(points) * 3}f", *[v for point in points for v in point])
    binary += struct.pack(f"<{len(faces)}I", *faces)
    document = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "textured_mesh", "mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1, "mode": 4}]}],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": len(points),
                "type": "VEC3",
                "min": [-3.0, 1.0, -3.0],
                "max": [9.0, 3.0, 6.0],
            },
            {"bufferView": 1, "componentType": 5125, "count": len(faces), "type": "SCALAR"},
        ],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(points) * 12},
            {"buffer": 0, "byteOffset": len(points) * 12, "byteLength": len(faces) * 4},
        ],
        "buffers": [{"byteLength": len(binary)}],
    }
    return write_glb(document, binary)


class Plated(FixtureGenerator):
    def model(self, picture):
        return plated_box()


def test_a_floor_modelled_under_an_item_is_left_out_so_the_item_keeps_its_own_size(tmp_path):
    build_library(Plated(seconds=0), tmp_path)

    catalogue = json.loads((tmp_path / "catalogue.json").read_text(encoding="utf-8"))
    sizes = {
        item["id"]: (item["size"]["width"], item["size"]["height"], item["size"]["depth"])
        for item in catalogue["items"]
    }
    assert sizes == FIXTURE_SIZES


def test_building_the_library_writes_each_item_at_its_true_height_with_its_picture(tmp_path):
    build_library(FixtureGenerator(seconds=0), tmp_path)

    catalogue = json.loads((tmp_path / "catalogue.json").read_text(encoding="utf-8"))
    sizes = {
        item["id"]: (item["size"]["width"], item["size"]["height"], item["size"]["depth"])
        for item in catalogue["items"]
    }
    assert sizes == FIXTURE_SIZES
    for item in catalogue["items"]:
        assert item["role"] == "safety"
        assert item["name"]
        assert (tmp_path / item["asset"]).read_bytes()[:4] == b"glTF"
        assert (tmp_path / f"{item['id']}.png").read_bytes()[:4] == b"\x89PNG"
