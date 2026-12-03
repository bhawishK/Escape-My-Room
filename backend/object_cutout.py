"""An object cut out of a filmed frame by segmentation, on this machine's GPU (#313).

The vision model's box round the object is the prompt; SAM (Segment Anything, ViT-B) marks the
object's own pixels, and the rest becomes white. The picture is the filmed object itself, so it
can't be mirrored, redesigned or swapped for another, as the image model's redrawings were (seen
live on 3 Dec: 3 of 5 sofas, and every TV cabinet). The model is loaded for each cut and let go
afterwards, so the GPU is free for the other jobs.
"""

# torch and transformers are only installed on the GPU desktop, and ship few type hints.
# pyright: basic
# pyright: reportMissingImports=false

import gc
import logging
import threading
from typing import Any

import cv2
import numpy as np

LOG = logging.getLogger(__name__)
SAM_MODEL = "facebook/sam-vit-base"
# The model's own estimate of its mask, below which the cut isn't used.
MIN_SCORE = 0.8
_LOCK = threading.Lock()


def cut_out(crop: bytes, box: tuple[float, float, float, float]) -> bytes:
    """The crop (JPEG) with only the object in `box` (pixels) kept, the rest white, as a PNG; or
    nothing when the cut is unsure."""
    import torch
    from transformers import SamModel, SamProcessor

    image = cv2.imdecode(np.frombuffer(crop, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        return b""
    device = "cuda" if torch.cuda.is_available() else "cpu"
    with _LOCK:
        processor: Any = SamProcessor.from_pretrained(SAM_MODEL, token=False)
        model: Any = SamModel.from_pretrained(SAM_MODEL, token=False).to(device).eval()
        try:
            given = processor(
                images=np.ascontiguousarray(image[..., ::-1]),
                input_boxes=[[list(box)]],
                return_tensors="pt",
            ).to(device)
            with torch.no_grad():
                found = model(**given, multimask_output=True)
            masks = processor.image_processor.post_process_masks(
                found.pred_masks.cpu(),
                given["original_sizes"].cpu(),
                given["reshaped_input_sizes"].cpu(),
            )[0][0].numpy()
            scores = found.iou_scores[0, 0].cpu().numpy()
        finally:
            del model
            gc.collect()
            if device == "cuda":
                torch.cuda.empty_cache()
    best = int(np.argmax(scores))
    if float(scores[best]) < MIN_SCORE:
        LOG.warning("The cut-out is unsure (%.2f)", float(scores[best]))
        return b""
    mask: np.ndarray = np.asarray(masks[best], dtype=bool)
    kept = np.where(mask[..., None], image, 255).astype(np.uint8)
    return cv2.imencode(".png", kept)[1].tobytes()
