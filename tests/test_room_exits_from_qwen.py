"""A room built without exits in its layout gets those Qwen finds (#287): kept in its `exits.json`,
read with the room and sent to both devices, and found again for an existing room by command.

The committed test room's red block (`assets/splat-room`) stands in for a door; the fake
OpenRouter answers for Qwen, so nothing is spent."""

import json
import shutil
import time
from pathlib import Path

import httpx
import pytest
from conftest import StartService
from test_live_room import activate, next_state, reconstructed, room
from test_reconstruction_jobs import settings
from test_room_scale import TEST_ROOM, client_for, red_box, thousandths
from test_room_walls import ROOM_10
from websockets.sync.client import connect

from backend import room_exits_check
from backend.prepared_room import load_prepared_room
from backend.room_exits import EXITS_FILE, found_exits, room_exits
from backend.room_openings import Limits, ensure_exits, exits_finder_from_environment
from backend.room_views import View, render_views
from tests.fake_openrouter import fake_openrouter

FRONT = View(position=(0.0, 1.2, 1.0), look_at=(-0.06, 0.36, -1.0))
# The block is smaller than a door: limits scaled to it.
BLOCK = Limits(door_width=(0.6, 1.2), door_height=(0.5, 1.0))


@pytest.fixture
def bare_room(tmp_path: Path) -> Path:
    """The test room without its layout, as most newly filmed rooms are."""
    room = tmp_path / "room"
    shutil.copytree(TEST_ROOM, room)
    (room / "layout.json").unlink()
    return room


def block_answer() -> str:
    [shot] = render_views(TEST_ROOM, [FRONT])
    return f'[{{"label": "door", "bbox_2d": {thousandths(red_box(shot.png))}}}]'


def test_a_room_without_layout_exits_gets_qwen_s_kept_and_read_with_the_room(
    bare_room: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert room_exits(bare_room) == []
    with fake_openrouter() as fake:
        fake.answer(block_answer())
        openings = ensure_exits(
            bare_room, client_for(fake, monkeypatch), limits=BLOCK, views=[FRONT]
        )
    assert openings is not None and [e.id for e in openings.exits] == ["door_0"]
    kept = json.loads((bare_room / EXITS_FILE).read_text(encoding="utf-8"))
    assert kept["source"] == "qwen" and kept["found"][0]["refused"] is None
    assert "sk-or" not in json.dumps(kept)
    # The room carries them to the devices as it would a layout's.
    assert [e.id for e in load_prepared_room(bare_room).exits] == ["door_0"]
    assert room_exits(bare_room) == openings.exits


def test_a_room_with_layout_exits_keeps_them_and_asks_qwen_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    room = tmp_path / "room"
    shutil.copytree(TEST_ROOM, room)
    with fake_openrouter() as fake:
        assert ensure_exits(room, client_for(fake, monkeypatch), views=[FRONT]) is None
        assert fake.received == []
    assert not (room / EXITS_FILE).exists()
    assert [e.id for e in room_exits(room)] == ["door_0"]


def test_the_layout_s_exits_come_before_any_qwen_found(bare_room: Path) -> None:
    (bare_room / EXITS_FILE).write_text(
        json.dumps(
            {
                "source": "qwen",
                "exits": [
                    {
                        "id": "door_0",
                        "kind": "door",
                        "centre": [0.0, 1.0, -1.3],
                        "width": 0.9,
                        "height": 2.0,
                        "outward": [0.0, -1.0],
                        "anchor": [0.0, -0.9],
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    assert [e.centre for e in room_exits(bare_room)] == [(0.0, 1.0, -1.3)]
    (bare_room / "layout.json").write_text(json.dumps(ROOM_10), encoding="utf-8")
    assert [e.id for e in room_exits(bare_room)] == ["door_0", "window_0", "window_1"]


@pytest.mark.parametrize("kept", ["not json", '{"exits": [{"id": "door_0"}]}', "[]", "{}"])
def test_an_exits_file_that_can_t_be_read_gives_no_exits(bare_room: Path, kept: str) -> None:
    (bare_room / EXITS_FILE).write_text(kept, encoding="utf-8")
    assert found_exits(bare_room) == []


def test_without_a_key_or_when_turned_off_no_room_asks_qwen(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    assert exits_finder_from_environment() is None
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-test-key-never-shown")
    monkeypatch.setenv("ESCAPE_ROOM_EXITS_FROM_QWEN", "0")
    assert exits_finder_from_environment() is None
    monkeypatch.delenv("ESCAPE_ROOM_EXITS_FROM_QWEN")
    assert exits_finder_from_environment() is not None


def test_a_qwen_failure_leaves_the_room_without_exits_and_says_why(
    bare_room: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    with fake_openrouter() as fake:
        monkeypatch.setenv("ESCAPE_ROOM_OPENROUTER_URL", fake.url)
        monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-test-key-never-shown")
        monkeypatch.setenv("ESCAPE_ROOM_OPENROUTER_MAX_REPAIRS", "0")
        fake.fail(402, "Insufficient credits")
        find = exits_finder_from_environment()
        assert find is not None
        with caplog.at_level("WARNING"):
            find(bare_room)
    assert not (bare_room / EXITS_FILE).exists()
    assert room_exits(bare_room) == []
    assert "Qwen found no exits for room" in caplog.text


def test_the_command_gives_an_existing_room_its_exits_with_the_views_drawn(
    bare_room: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    monkeypatch.setenv("ESCAPE_ROOM_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("ESCAPE_ROOM_ENV_FILE", "")
    with fake_openrouter() as fake:
        monkeypatch.setenv("ESCAPE_ROOM_OPENROUTER_URL", fake.url)
        monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-test-key-never-shown")
        for _ in range(8):
            fake.answer('[{"label": "window", "bbox_2d": [0, 0, 60, 60]}]')
        code = room_exits_check.main([str(bare_room)])
    # Qwen's only answers were refused: no exits, said so, and the evidence kept.
    assert code == 1
    kept = json.loads((bare_room / EXITS_FILE).read_text(encoding="utf-8"))
    assert kept["exits"] == [] and len(kept["found"]) == 8
    (report_folder,) = (tmp_path / "data" / "room-exits").iterdir()
    assert len(list(report_folder.glob("view-*.png"))) == 8
    report = json.loads((report_folder / "report.json").read_text(encoding="utf-8"))
    assert "sk-or-test-key-never-shown" not in json.dumps(report)
    assert "0 exits kept" in capsys.readouterr().out


def test_the_command_leaves_a_room_with_layout_exits_alone(tmp_path: Path, capsys) -> None:
    room = tmp_path / "room"
    shutil.copytree(TEST_ROOM, room)
    assert room_exits_check.main([str(room)]) == 0
    assert not (room / EXITS_FILE).exists()
    assert "--again" in capsys.readouterr().out


def test_a_room_made_live_is_live_at_once_and_gets_qwen_s_exits_after(
    start_service: StartService, tmp_path: Path
) -> None:
    """Making it live doesn't wait for Qwen (#292): the room is live, on both the server and the
    devices, while Qwen is still answering; what it finds is kept with the room after."""
    with fake_openrouter() as fake:
        fake.open.clear()
        for _ in range(24):
            fake.answer("[]")
        with start_service(
            tmp_path,
            **settings(),
            OPENROUTER_API_KEY="sk-or-test-key-never-shown",
            ESCAPE_ROOM_OPENROUTER_URL=fake.url,
        ) as url:
            job = reconstructed(url)
            with connect(f"{url.replace('http://', 'ws://')}/api/ws?role=vr_solver") as headset:
                before = room(url)["room_version"]
                response = activate(url, job)
                assert response.status_code == 200, response.text
                assert next_state(headset, before + 1)["room"]["exits"] == []
            (built,) = (tmp_path / "rooms").iterdir()
            assert not (built / EXITS_FILE).exists()
            fake.open.set()
            for _ in range(100):
                if (built / EXITS_FILE).exists():
                    break
                time.sleep(0.1)
        assert len(fake.received) > 0
    assert json.loads((built / EXITS_FILE).read_text(encoding="utf-8"))["source"] == "qwen"


def test_a_room_made_live_stays_live_without_exits_when_qwen_fails(
    start_service: StartService, tmp_path: Path
) -> None:
    with fake_openrouter() as fake:
        fake.fail(402, "Insufficient credits")
        with start_service(
            tmp_path,
            **settings(),
            OPENROUTER_API_KEY="sk-or-test-key-never-shown",
            ESCAPE_ROOM_OPENROUTER_URL=fake.url,
            ESCAPE_ROOM_OPENROUTER_MAX_REPAIRS="0",
        ) as url:
            response = activate(url, reconstructed(url))
            assert response.status_code == 200, response.text
            for _ in range(50):
                if fake.received:
                    break
                time.sleep(0.1)
            time.sleep(0.5)
            assert room(url)["exits"] == []
            assert httpx.get(f"{url}/api/health", timeout=5).status_code == 200
