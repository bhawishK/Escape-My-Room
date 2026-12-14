"""Speech to text on the server (#385). The Quest Browser has no speech recognition of its own, so
the headset records the microphone while Hold to speak is held and sends the recording here.
Every device does the same, so the words come out the same way wherever they were said."""

import io
import logging
import os
import threading
import time
from collections.abc import Callable
from typing import Any, Protocol


class TranscriptionFailed(Exception):
    """Why a recording couldn't be turned into words, in plain words."""


class Transcriber(Protocol):
    """Turns a recording into the words said in it."""

    def transcribe(self, audio: bytes, language: str | None) -> str:
        """`audio` is a whole recording as the browser made it (WebM/Opus, or MP4 on Safari);
        `language` is a two-letter code, or None to have it found. Raises TranscriptionFailed."""
        ...


# How a Whisper model is loaded: faster-whisper's WhisperModel(model, device=, compute_type=).
WhisperLoader = Callable[[str, str, str], Any]


def load_faster_whisper(model: str, device: str, compute_type: str) -> Any:
    # Only on the server that runs it (the `speech` extra).
    from faster_whisper import WhisperModel  # pyright: ignore

    # The model is public: a stale token on the machine would get a 401 (#393).
    return WhisperModel(  # pyright: ignore
        model, device=device, compute_type=compute_type, use_auth_token=False
    )


# After the card couldn't load Whisper, as while a splat trains, it is tried again this much later.
GPU_RETRY_SECONDS = 60.0


class WhisperTranscriber:
    """Whisper through faster-whisper, loaded on first use and kept."""

    def __init__(
        self,
        model: str = "small",
        load: WhisperLoader = load_faster_whisper,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.model = model
        self.load = load
        self.clock = clock
        self.gpu: Any = None
        self.cpu: Any = None
        # When the card last couldn't load the model: it isn't tried again for a while.
        self.gpu_refused_at: float | None = None
        # One recording at a time, so two don't load the model at once.
        self.lock = threading.Lock()

    def warm(self) -> None:
        """Loads Whisper now, downloading it if need be, so the first command doesn't wait for it.
        Doesn't raise."""
        with self.lock:
            try:
                if self.on_gpu() is None:
                    self.on_cpu()
            except RuntimeError:
                # The first command says why, plainly; here it is only logged.
                logging.getLogger(__name__).exception("Whisper couldn't be loaded")

    def transcribe(self, audio: bytes, language: str | None) -> str:
        with self.lock:
            return self.transcribe_now(audio, language)

    def transcribe_now(self, audio: bytes, language: str | None) -> str:
        gpu = self.on_gpu()
        if gpu is not None:
            try:
                return self.words(gpu, audio, language)
            except RuntimeError:
                # The card filled up meanwhile, as when a splat started training: it is let go, so
                # Whisper doesn't hold memory the splat needs, and left alone for a while.
                self.gpu = None
                self.gpu_refused_at = self.clock()
        try:
            return self.words(self.on_cpu(), audio, language)
        except RuntimeError as exc:
            raise TranscriptionFailed("Whisper couldn't run on this server") from exc

    @staticmethod
    def words(model: Any, audio: bytes, language: str | None) -> str:
        """The words `model` hears. A RuntimeError is the device's fault and is passed on;
        anything else is the recording's."""
        try:
            # The voice-activity filter drops the silence before and after the command.
            segments, _ = model.transcribe(io.BytesIO(audio), language=language, vad_filter=True)
            # The work is done as the segments are read.
            return "".join(segment.text for segment in segments).strip()
        except RuntimeError:
            raise
        except Exception as exc:
            raise TranscriptionFailed("the recording could not be read") from exc

    def on_gpu(self) -> Any:
        """The model on the graphics card, or None when it can't be loaded there."""
        if self.gpu is None:
            refused = self.gpu_refused_at
            if refused is not None and self.clock() - refused < GPU_RETRY_SECONDS:
                return None
            try:
                self.gpu = self.load(self.model, "cuda", "int8_float16")
            except Exception:  # No CUDA, no room, or a build without it: the processor does it.
                self.gpu_refused_at = self.clock()
                return None
        return self.gpu

    def on_cpu(self) -> Any:
        """The model on the processor, loaded the first time it's needed. A RuntimeError when it
        can't be, as when the model couldn't be downloaded."""
        if self.cpu is None:
            try:
                self.cpu = self.load(self.model, "cpu", "int8")
            except Exception as exc:
                raise RuntimeError(str(exc)) from exc
        return self.cpu


def transcriber_from_environment() -> Transcriber | None:
    """The server's transcriber, or None where speech to text isn't set up:
    `ESCAPE_ROOM_TRANSCRIBER=whisper`, with the model in `ESCAPE_ROOM_WHISPER_MODEL` (`small`)."""
    if os.environ.get("ESCAPE_ROOM_TRANSCRIBER") != "whisper":
        return None
    return WhisperTranscriber(os.environ.get("ESCAPE_ROOM_WHISPER_MODEL") or "small")
