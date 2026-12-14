"""Speaking on the Quest (#385): the headset records the microphone, and the server turns the
recording into words with Whisper. Here Whisper is a fake; what is tested is the endpoint."""

from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.transcribe import TranscriptionFailed

ROOT = Path(__file__).resolve().parents[1]
CLIP = b"\x1aE\xdf\xa3 a few seconds of webm"


class FakeTranscriber:
    """Hears `words` in whatever it is given, and remembers what that was."""

    def __init__(self, words: str = "put the sofa in front of me on fire") -> None:
        self.words = words
        self.heard: list[tuple[bytes, str | None]] = []

    def transcribe(self, audio: bytes, language: str | None) -> str:
        self.heard.append((audio, language))
        return self.words


def client(tmp_path: Path, transcriber: object) -> TestClient:
    return TestClient(
        create_app(ROOT / "assets" / "prepared-room", tmp_path, transcriber=transcriber)
    )


def test_a_recording_comes_back_as_the_words_said(tmp_path: Path) -> None:
    whisper = FakeTranscriber("  put the sofa in front of me on fire ")
    reply = client(tmp_path, whisper).post(
        "/api/transcribe?language=en", content=CLIP, headers={"Content-Type": "audio/webm"}
    )
    assert reply.status_code == 200
    assert reply.json() == {"text": "put the sofa in front of me on fire"}
    assert whisper.heard == [(CLIP, "en")]


def test_a_server_without_speech_to_text_says_so(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("ESCAPE_ROOM_TRANSCRIBER", raising=False)
    reply = client(tmp_path, None).post(
        "/api/transcribe", content=CLIP, headers={"Content-Type": "audio/webm"}
    )
    assert reply.status_code == 503
    assert reply.json() == {
        "detail": "Speech to text isn't set up on this server. Type it instead."
    }


def test_an_empty_or_too_long_recording_is_refused_without_listening_to_it(tmp_path: Path) -> None:
    whisper = FakeTranscriber()
    app = client(tmp_path, whisper)
    empty = app.post("/api/transcribe", content=b"", headers={"Content-Type": "audio/webm"})
    assert empty.status_code == 400
    assert empty.json() == {"detail": "Nothing was recorded. Hold to speak, then say it."}
    # 4 MB is minutes of speech in WebM/Opus; a command is seconds.
    huge = app.post(
        "/api/transcribe",
        content=b"x" * (4 * 1024 * 1024 + 1),
        headers={"Content-Type": "audio/webm"},
    )
    assert huge.status_code == 413
    assert huge.json() == {"detail": "The recording is too long. Say a shorter command."}
    assert whisper.heard == []


class BrokenTranscriber:
    def transcribe(self, audio: bytes, language: str | None) -> str:
        raise TranscriptionFailed("the recording could not be read")


def test_a_recording_whisper_cannot_read_says_why(tmp_path: Path) -> None:
    reply = client(tmp_path, BrokenTranscriber()).post(
        "/api/transcribe", content=CLIP, headers={"Content-Type": "audio/webm"}
    )
    assert reply.status_code == 502
    assert reply.json() == {
        "detail": "Speech to text failed: the recording could not be read. Try again, or type it."
    }


def test_the_language_is_a_short_code_or_left_out(tmp_path: Path) -> None:
    whisper = FakeTranscriber()
    app = client(tmp_path, whisper)
    assert app.post("/api/transcribe", content=CLIP).status_code == 200
    assert app.post("/api/transcribe?language=english!", content=CLIP).status_code == 422
    assert whisper.heard == [(CLIP, None)]
