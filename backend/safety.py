"""The safety library (#345): equipment the commander places and the occupant can use in a drill.

Each item is made once with the furniture generator (Z-Image, then Hunyuan3D), from a fixed
picture prompt, scaled to its true height and committed under `assets/safety/` with the picture it
was made from. Nothing here is generated while the server runs.
"""

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

import numpy as np

from backend.furniture import SAFETY_DIR
from backend.furniture_generation import PIECE_NODE, Generator, true_to_size
from backend.gltf import split_glb, write_glb


@dataclass(frozen=True)
class SafetyItem:
    id: str
    name: str
    # What Z-Image draws: the item alone, upright, on plain white, so Hunyuan3D models only it.
    prompt: str
    # Its true height, which sets its scale.
    height_cm: int


ITEMS = [
    SafetyItem(
        "fire_extinguisher",
        "Fire extinguisher",
        "a red household fire extinguisher with a black hose, standing upright, "
        "product photo, plain white background",
        50,
    ),
    SafetyItem(
        "fire_blanket",
        "Fire blanket",
        "a red fire blanket in a soft quick-release pouch with two white pull tabs, "
        "standing upright, product photo, plain white background",
        35,
    ),
    SafetyItem(
        "torch",
        "Torch",
        "a black emergency flashlight torch standing upright on its base, lens facing up, "
        "product photo, plain white background",
        25,
    ),
]


# A face lying this close to a mesh's lowest point, as a share of its height, is floor: the
# plates seen so far are slabs about 1% of the object's height thick (#345).
FLOOR_SHARE = 0.03
# Bytes per component, by glTF componentType; and components per element, by type.
COMPONENT_BYTES = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
INDEX_TYPES = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32}
COMPONENTS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def _rows(document: dict[str, Any], binary: bytes, accessor: dict[str, Any]) -> np.ndarray:
    """An accessor's elements, one row of raw bytes each, whatever the view's stride."""
    view = document["bufferViews"][accessor["bufferView"]]
    width = COMPONENT_BYTES[accessor["componentType"]] * COMPONENTS[accessor["type"]]
    stride = view.get("byteStride", width)
    start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
    count = accessor["count"]
    data = np.frombuffer(binary, np.uint8, (count - 1) * stride + width, start)
    return np.lib.stride_tricks.as_strided(data, (count, width), (stride, 1)).copy()


def without_floor(model: bytes) -> bytes:
    """The model without the flat faces at its very bottom. Hunyuan3D sometimes models the
    floor or shadow under an object as a plate as wide as its whole space, which would set the
    object's size; the object's own base goes too, unseen from where it stands."""
    document, binary = split_glb("generated model", model)
    if not isinstance(document, dict) or binary is None:
        return model
    doc = cast(dict[str, Any], document)
    data = bytearray(binary)

    def append(raw: bytes, accessor: dict[str, Any]) -> int:
        data.extend(b"\x00" * (-len(data) % 4))
        doc["bufferViews"].append({"buffer": 0, "byteOffset": len(data), "byteLength": len(raw)})
        data.extend(raw)
        doc["accessors"].append(accessor | {"bufferView": len(doc["bufferViews"]) - 1})
        return len(doc["accessors"]) - 1

    for mesh in doc.get("meshes", []):
        for primitive in mesh.get("primitives", []):
            attributes = primitive.get("attributes", {})
            if (
                primitive.get("mode", 4) != 4
                or "indices" not in primitive
                or "POSITION" not in attributes
            ):
                continue
            index_accessor = doc["accessors"][primitive["indices"]]
            faces = (
                _rows(doc, binary, index_accessor)
                .view(INDEX_TYPES[index_accessor["componentType"]])
                .reshape(-1, 3)
                .astype(np.int64)
            )
            positions = _rows(doc, binary, doc["accessors"][attributes["POSITION"]])
            heights = positions.view(np.float32)[:, 1]
            low, high = float(heights.min()), float(heights.max())
            floor = (heights[faces] < low + FLOOR_SHARE * (high - low)).all(axis=1)
            if not floor.any():
                continue
            kept = faces[~floor]
            used = np.unique(kept)
            renumber = np.full(len(heights), -1, np.int64)
            renumber[used] = np.arange(len(used))
            for name, index in list(attributes.items()):
                accessor = doc["accessors"][index]
                rows = _rows(doc, binary, accessor)[used]
                fresh = {k: v for k, v in accessor.items() if k not in ("bufferView", "byteOffset")}
                fresh["count"] = len(used)
                if name == "POSITION":
                    points = rows.view(np.float32).reshape(-1, 3)
                    fresh["min"] = points.min(axis=0).tolist()
                    fresh["max"] = points.max(axis=0).tolist()
                attributes[name] = append(rows.tobytes(), fresh)
            primitive["indices"] = append(
                renumber[kept].astype(np.uint32).tobytes(),
                {"componentType": 5125, "count": int(kept.size), "type": "SCALAR"},
            )
    doc["buffers"][0]["byteLength"] = len(data)
    return write_glb(doc, bytes(data))


def build_library(generator: Generator, directory: Path = SAFETY_DIR) -> None:
    """Make every item not yet in the catalogue, true to size, and write its model, its picture
    and the catalogue after each one. A run cut short (a Space's daily GPU quota, say) keeps what
    it made, and the next run makes only the rest. To remake an item, take it out of the
    catalogue first."""
    directory.mkdir(parents=True, exist_ok=True)
    catalogue = directory / "catalogue.json"
    made: dict[str, dict[str, object]] = {}
    if catalogue.is_file():
        made = {
            entry["id"]: entry
            for entry in json.loads(catalogue.read_text(encoding="utf-8"))["items"]
        }
    for item in ITEMS:
        if item.id in made:
            continue
        picture = generator.image(item.prompt)
        model = without_floor(generator.model(picture))
        model, size = true_to_size(model, f"{item.height_cm} cm tall")
        (directory / f"{item.id}.png").write_bytes(picture)
        (directory / f"{item.id}.glb").write_bytes(model)
        made[item.id] = {
            "id": item.id,
            "name": item.name,
            "node": PIECE_NODE,
            "size": size.model_dump(),
            "asset": f"{item.id}.glb",
            "role": "safety",
        }
        # In the library's order, whatever order they were made in.
        entries = [made[known.id] for known in ITEMS if known.id in made]
        catalogue.write_text(json.dumps({"items": entries}, indent=2) + "\n", encoding="utf-8")
