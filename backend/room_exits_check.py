"""Give an existing splat room its doors and windows from Qwen, and show the evidence (#287).

    python -m backend.room_exits_check ROOM_DIR
    python -m backend.room_exits_check ROOM_DIR --again

A room built since #287 asks Qwen by itself when its layout gives no exits. This does the same
for a room built before, or asks again: it renders level views round where the room was filmed,
asks Qwen for the doors and windows in each (about a cent a room), places them in the room, and
keeps the exits in the room's `exits.json`, where the server reads them the next time the room
loads. A room whose layout already has exits is left alone unless `--again` is given.

Every view is saved with what Qwen found drawn on, kept ones in green and refused ones in grey
with the reason, with a report, under `data/room-exits/<time>/`; the report contains no key.
"""

import argparse
import json
import os
import sys
from dataclasses import asdict
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw

from backend.env_file import load_env_file
from backend.openrouter import OpenRouterClient, OpenRouterConfig, ProviderFailure, Reply
from backend.room_exits import EXITS_FILE, layout_exits, write_exits
from backend.room_openings import Openings, find_openings
from backend.room_views import RenderFailure

KEPT, REFUSED = (48, 208, 128), (174, 174, 178)


def reports() -> Path:
    return Path(os.environ.get("ESCAPE_ROOM_DATA_DIR") or "data") / "room-exits"


def marked(openings: Openings, number: int) -> bytes:
    """View `number` with what Qwen found in it drawn on: numbered, kept or why it was refused."""
    with Image.open(BytesIO(openings.pngs[number - 1])) as source:
        image = source.convert("RGB")
    draw = ImageDraw.Draw(image)
    width, height = image.size
    for found_number, found in enumerate(openings.found, start=1):
        if found.view_number != number:
            continue
        left, top, right, bottom = found.box
        corners = (left * width, top * height, right * width, bottom * height)
        colour = REFUSED if found.refused else KEPT
        label = f"#{found_number} {found.kind}" + (f": {found.refused}" if found.refused else "")
        draw.rectangle(corners, outline=colour, width=3)
        draw.text((corners[0] + 4, corners[1] + 4), label, fill=colour)
    data = BytesIO()
    image.save(data, format="PNG")
    return data.getvalue()


def check(room: Path, again: bool = False) -> int:
    if layout_exits(room) and not again:
        print(f"{room} has its exits from its layout. Run with --again to ask Qwen anyway.")
        return 0
    load_env_file()
    config = OpenRouterConfig.from_environment()
    client = OpenRouterClient(config, os.environ.get("OPENROUTER_API_KEY"))
    calls: list[dict[str, object]] = []
    spent: list[float] = []

    def record(reply: Reply, problem: str | None) -> None:
        calls.append({**asdict(reply), "accepted": problem is None, "problem": problem})
        if reply.cost_usd is not None:
            spent.append(reply.cost_usd)

    try:
        openings = find_openings(room, client, record)
    except ProviderFailure as exc:
        print(f"Could not ask Qwen ({exc.kind}): {exc}")
        return 1
    except RenderFailure as exc:
        print(f"Could not render the room's views: {exc}")
        return 1
    found = [
        {
            "found": number,
            "image": f"view-{item.view_number}.png",
            "kind": item.kind,
            "box": item.box,
            "refused": item.refused,
            "placed": item.placed and asdict(item.placed),
        }
        for number, item in enumerate(openings.found, start=1)
    ]
    write_exits(room, openings.exits, {"source": "qwen", "model": config.model, "found": found})
    folder = reports() / datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    folder.mkdir(parents=True, exist_ok=True)
    for number in range(1, len(openings.pngs) + 1):
        (folder / f"view-{number}.png").write_bytes(marked(openings, number))
    report = {
        "checked_at": datetime.now(UTC).isoformat(),
        "room": str(room.resolve()),
        "model": config.model,
        "found": found,
        "exits": [exit_.model_dump() for exit_ in openings.exits],
        "calls": calls,
        "total_cost_usd": round(sum(spent), 6),
    }
    (folder / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    for exit_ in openings.exits:
        x, _, z = exit_.centre
        print(f"{exit_.id}: {exit_.width:.2f} m wide at x {x:.2f}, z {z:.2f}")
    print(f"\n{len(openings.exits)} exits kept in {room / EXITS_FILE}")
    print(f"Views and report saved in {folder}")
    print("Restart the server, or make the room live again, for the devices to get them.")
    return 0 if openings.exits else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Give a splat room its doors and windows from Qwen."
    )
    parser.add_argument("room", type=Path, help="the room's folder, with its manifest.json")
    parser.add_argument("--again", action="store_true", help="ask even if the layout has exits")
    arguments = parser.parse_args(argv)
    if not (arguments.room / "manifest.json").is_file():
        print(f"{arguments.room} is not a room folder: it has no manifest.json")
        return 2
    return check(arguments.room, arguments.again)


if __name__ == "__main__":
    sys.exit(main())
