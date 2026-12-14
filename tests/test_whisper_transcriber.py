"""Whisper on the GPU server (#385): on the graphics card when it can, on the processor when the
card is busy or full, as when a splat is training. Whisper itself is a fake here."""

import sys
import types
from dataclasses import dataclass
from typing import Any

from backend.transcribe import TranscriptionFailed, WhisperTranscriber, load_faster_whisper

CLIP = b"a recording"


@dataclass
class Segment:
    text: str


class FakeWhisper:
    """A loaded model on `device` that hears `words`, or fails as `fails` says."""

    def __init__(self, device: str, words: list[str], fails: Exception | None = None) -> None:
        self.device = device
        self.words = words
        self.fails = fails
        self.calls: list[dict[str, Any]] = []

    def transcribe(self, audio: Any, **options: Any) -> tuple[Any, None]:
        self.calls.append({"audio": audio.read(), **options})

        def segments() -> Any:
            # As in faster-whisper, the work happens as the segments are read.
            if self.fails:
                raise self.fails
            yield from (Segment(text) for text in self.words)

        return segments(), None


class Loader:
    """Loads a FakeWhisper per device, or fails to on the devices in `cannot`."""

    def __init__(
        self, cannot: dict[str, Exception] | None = None, fails: dict[str, Exception] | None = None
    ) -> None:
        self.cannot = cannot or {}
        self.fails = fails or {}
        self.loaded: dict[str, FakeWhisper] = {}
        self.tries: list[str] = []

    def __call__(self, model: str, device: str, compute_type: str) -> FakeWhisper:
        self.tries.append(device)
        if device in self.cannot:
            raise self.cannot[device]
        whisper = FakeWhisper(
            device, [" Put the sofa", " in front of me on fire."], self.fails.get(device)
        )
        self.loaded[device] = whisper
        return whisper


def test_whisper_runs_on_the_graphics_card_when_it_can() -> None:
    load = Loader()
    words = WhisperTranscriber("small", load=load).transcribe(CLIP, "en")
    assert words == "Put the sofa in front of me on fire."
    assert list(load.loaded) == ["cuda"]
    (call,) = load.loaded["cuda"].calls
    assert call["audio"] == CLIP
    assert call["language"] == "en"


def test_with_no_room_on_the_graphics_card_the_processor_does_it() -> None:
    load = Loader(cannot={"cuda": RuntimeError("CUDA failed with error out of memory")})
    words = WhisperTranscriber("small", load=load).transcribe(CLIP, None)
    assert words == "Put the sofa in front of me on fire."
    assert list(load.loaded) == ["cpu"]


def test_a_card_that_fills_up_while_transcribing_hands_the_recording_to_the_processor() -> None:
    load = Loader(fails={"cuda": RuntimeError("CUDA failed with error out of memory")})
    words = WhisperTranscriber("small", load=load).transcribe(CLIP, "en")
    assert words == "Put the sofa in front of me on fire."
    assert list(load.loaded) == ["cuda", "cpu"]
    assert load.loaded["cpu"].calls[0]["audio"] == CLIP


def test_a_recording_that_cannot_be_read_fails_plainly_without_trying_the_processor() -> None:
    # PyAV's InvalidDataError is a ValueError: the recording, not the card, is at fault.
    load = Loader(fails={"cuda": ValueError("Invalid data found when processing input")})
    try:
        WhisperTranscriber("small", load=load).transcribe(CLIP, None)
    except TranscriptionFailed as failed:
        assert str(failed) == "the recording could not be read"
    else:
        raise AssertionError("no TranscriptionFailed")
    assert list(load.loaded) == ["cuda"]


def test_a_card_that_could_not_load_whisper_is_tried_again_after_a_minute_not_every_time() -> None:
    load = Loader(cannot={"cuda": RuntimeError("CUDA failed with error out of memory")})
    now = [1000.0]
    whisper = WhisperTranscriber("small", load=load, clock=lambda: now[0])
    whisper.transcribe(CLIP, None)
    now[0] += 30
    whisper.transcribe(CLIP, None)
    assert load.tries == ["cuda", "cpu"]
    # A minute on, the splat may be done: the card is tried again, and used once it loads.
    now[0] += 31
    del load.cannot["cuda"]
    whisper.transcribe(CLIP, None)
    assert load.tries == ["cuda", "cpu", "cuda"]
    assert len(load.loaded["cuda"].calls) == 1


def test_a_card_that_filled_up_is_let_go_and_left_alone_for_a_minute() -> None:
    load = Loader(fails={"cuda": RuntimeError("CUDA failed with error out of memory")})
    now = [1000.0]
    whisper = WhisperTranscriber("small", load=load, clock=lambda: now[0])
    whisper.transcribe(CLIP, None)
    now[0] += 10
    whisper.transcribe(CLIP, None)
    # The second command goes straight to the processor, and the card isn't held meanwhile.
    assert load.tries == ["cuda", "cpu"]
    assert len(load.loaded["cuda"].calls) == 1
    assert len(load.loaded["cpu"].calls) == 2
    assert whisper.gpu is None


def test_whisper_that_cannot_run_anywhere_fails_plainly() -> None:
    # A CTranslate2 built without CUDA raises ValueError; the processor cannot fetch the model.
    load = Loader(
        cannot={
            "cuda": ValueError("This CTranslate2 package was not compiled with CUDA support"),
            "cpu": RuntimeError("Unable to open file 'model.bin'"),
        }
    )
    try:
        WhisperTranscriber("small", load=load).transcribe(CLIP, None)
    except TranscriptionFailed as failed:
        assert str(failed) == "Whisper couldn't run on this server"
    else:
        raise AssertionError("no TranscriptionFailed")
    assert load.tries == ["cuda", "cpu"]


def test_warming_up_loads_whisper_before_the_first_command() -> None:
    load = Loader()
    whisper = WhisperTranscriber("small", load=load)
    whisper.warm()
    assert load.tries == ["cuda"]
    whisper.transcribe(CLIP, None)
    assert load.tries == ["cuda"]


def test_warming_up_with_no_card_loads_it_on_the_processor() -> None:
    load = Loader(cannot={"cuda": RuntimeError("no CUDA-capable device is detected")})
    WhisperTranscriber("small", load=load).warm()
    assert load.tries == ["cuda", "cpu"]


def test_the_public_model_is_fetched_without_a_hugging_face_token(monkeypatch) -> None:
    # A stale token on the machine gets a 401 even for a public model (#393).
    made: list[dict[str, Any]] = []

    class WhisperModel:
        def __init__(self, model: str, **options: Any) -> None:
            made.append({"model": model, **options})

    monkeypatch.setitem(
        sys.modules, "faster_whisper", types.SimpleNamespace(WhisperModel=WhisperModel)
    )
    load_faster_whisper("small", "cuda", "int8_float16")
    assert made == [
        {
            "model": "small",
            "device": "cuda",
            "compute_type": "int8_float16",
            "use_auth_token": False,
        }
    ]
