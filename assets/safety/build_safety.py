"""Make the safety library (#345) once: python assets/safety/build_safety.py

It calls the Hugging Face Spaces the furniture generator uses (Z-Image, then Hunyuan3D) with the
server's HF_TOKEN from `.env`, and writes each item's GLB, the picture it was made from and
`catalogue.json` here. Look at every model before committing it; run again for another try.
"""

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend.env_file import load_env_file  # noqa: E402
from backend.furniture_generation import HuggingFaceGenerator  # noqa: E402
from backend.safety import build_library  # noqa: E402

if __name__ == "__main__":
    load_env_file()
    build_library(HuggingFaceGenerator(os.environ.get("HF_TOKEN")))
    print("Wrote the safety library to", Path(__file__).resolve().parent)
