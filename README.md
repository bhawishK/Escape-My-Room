<div align="center">

<h1>Escape My Room: Browser-Based Cross-Device Drills with Generated 4D Hazards<br><sub> Submission For 3DUI Contest in IEEE VR 2027 </sub></h1>

<hr>

<p>
  <strong>Bhawish Kumar, Ayman Jashim</strong>
</p>
<p>
   Hong Kong Baptist University
</p>

<p>
  AI emergency drills in <strong>your own room</strong>. A phone video of a room becomes a life-size
  <strong>Gaussian-splat copy</strong> that a phone and a Quest headset share live. Then a spoken prompt
  (<em>"the sofa catches fire"</em>) turns the room's <strong>own furniture</strong> into a
  <strong>generated 4D hazard</strong>: the object is cut from the splat, set on fire by an image-to-video model,
  lifted to an animated 3D splat, and played back exactly where the real one stands. The person on site sees it
  over the real room on their phone, while a remote responder sees the same drill in VR, at life size or from
  above as a dollhouse. Everything runs in the browser on both devices, with the AI on a server.
</p>

<p>
  <a href="docs/escape-my-room-paper.pdf"><img src="https://img.shields.io/badge/Paper-PDF-B31B1B?style=flat&logo=readthedocs&logoColor=white" alt="Paper PDF"></a>
  <a href="docs/emergency-drill-concept.pdf"><img src="https://img.shields.io/badge/Concept-PDF-B31B1B?style=flat&logo=readthedocs&logoColor=white" alt="Concept PDF"></a>
  <a href="#results"><img src="https://img.shields.io/badge/Venue-IEEE%20VR%202027%203DUI%20Contest-00629B?style=flat&logo=ieee&logoColor=white" alt="IEEE VR 2027 3DUI Contest"></a>
  <a href="#overview"><img src="https://img.shields.io/badge/Clients-Browser%20only%20(WebXR)-2E7D32?style=flat" alt="Browser only"></a>
  <a href="#overview"><img src="https://img.shields.io/badge/Devices-Phone%20%2B%20Quest-1C1E21?style=flat&logo=meta&logoColor=white" alt="Phone and Quest"></a>
  <a href="https://github.com/users/bhawishK/projects/2"><img src="https://img.shields.io/badge/Tracker-Project%20board-6E40C9?style=flat&logo=github&logoColor=white" alt="Project board"></a>
</p>

</div>

- **Paper:** *Escape My Room: Browser-Based Cross-Device Drills with Generated 4D Hazards* ([Read PDF](docs/escape-my-room-paper.pdf), 2 pages)
- **Concept:** *AI emergency drills in your own room* ([Read PDF](docs/emergency-drill-concept.pdf), with mock-ups in room 10)
- **Contest:** IEEE VR 2027 3DUI Contest, theme *Beyond Shared Reality* (submission 16 December 2026)
- **Tracker:** [Issues](https://github.com/bhawishK/Escape-My-Room/issues) · [Project board](https://github.com/users/bhawishK/projects/2) · start from [#221](https://github.com/bhawishK/Escape-My-Room/issues/221)

<p align="center">
  <img src="docs/images/emergency-drill/sofa-fire.jpg" alt="A newly filmed office lounge's own sofa, found by Qwen and set on fire live in a drill, burning in place" width="98%">
  <br>
  <em><strong>Figure 1.</strong> The live pipeline, end to end, on room v17 (an office lounge filmed on a phone). Qwen found the sofa in the filmed frames; starting a drill set it on fire in real time. The real sofa is hidden while its generated 4D copy burns in its place. Rendered with Spark, the devices' own splat renderer, from a filmed viewpoint.</em>
</p>

<p align="center">
  <img src="docs/images/emergency-drill/bed-fire.jpg" alt="The room's own bed, cut from its splat reconstruction, set on fire from a prompt and burning in place" width="98%">
  <br>
  <em><strong>Figure 2.</strong> Spike #220 on room 10: the bed is cut from the room's Gaussian splat, set on fire by Wan 2.2, turned into an animated 3D splat by L4GM, and put back in its place.</em>
</p>

---

## Overview

A drill should happen in the room people will actually have to escape from, with the objects that are really there. The system turns a one-minute phone video into that room and lets a prompt set its own objects on fire, shared between a person on site and a remote responder.

1. **Filming (`frontend/src`, #100):** On the phone's **Room photos** page, **Film with coach** records the room in the browser. It gives one prompt at a time (*"Slow down"*, *"Step back"*, *"Show the floor"*) and a ring of which directions have been filmed.
2. **Reconstruction (`backend/reconstruction/`, #134–#139):** On a GPU desktop, COLMAP and gsplat turn the video into a Gaussian-splat room in metres, with its floor levelled and a visual positioning map (#135). Optional extra steps: depth guidance and a needle penalty (#209), and Difix3D+ repair rounds (#215).
3. **Furniture found in the filmed frames (`backend/filmed_layout.py`, #317):** **Qwen 3.8 Flash** boxes the furniture in 24 frames. Each box is lifted into the room through the reconstruction's cameras and checked against the other frames' boxes. Its height is measured from a floor fitted under it. Each piece found becomes an object the drill can set on fire.
4. **One shared room (`backend/`, `physics/`, `frontend/quest/`):**
   - **The phone** shows the room at 1:1 as the person walks, with 8th Wall tracking corrected by the server's visual positioning (#133).
   - **The Quest** (Immersive Web SDK) uses hands: grab, throw, scale the whole room to a dollhouse and back, a wrist menu, and voice.
   - **Physics:** one Havok simulation runs on the server for both devices (#159).
5. **A generated 4D hazard (`backend/hazard*`, #221–#235):** For the chosen object:
   - its picture is cut from the room's own splat;
   - **Wan 2.2** sets it on fire in a video, which a quality gate checks for the same object, still camera and white background;
   - **ImageDream + L4GM** lift the video to a 4D splat;
   - the 4D splat is placed back where the real object stands, which is hidden by a splat edit while it plays.

   New objects (*"a heater next to the sofa"*) start from a generated picture instead (Z-Image), with a Hunyuan3D mesh as their physics body.

---

## Results

Measured on **room v17**, an office lounge filmed on a phone (3 December 2026).

### From video to drill

| Step | Time | Output |
| :--- | :---: | :--- |
| Reconstruction (240 frames: COLMAP 35 s, splat 158 s, positioning map 7 s) | **4 min 4 s** | 41.6 MB splat room, levelled, in metres |
| Furniture layout (Qwen 3.8 Flash, 24 frames, 8 at a time) | ≈ 1 min, ≈ 1.5 ¢ | 14 objects that can be set on fire |
| Hazard: object picture cut from the splat | 35 s | the room's own sofa, checked to be in place (0.98) and alike (0.97) |
| Hazard: fire video (Wan 2.2) and quality gate | 40 s | 73 frames, trimmed to 49 (3.1 s at 16 fps) |
| Hazard: 4D splat (ImageDream + L4GM) | 53 s | 49 splat frames, 9.3 MB, placed and scaled over the real sofa |
| **Prompt to fire playing on both devices** | **≈ 2 min 8 s** | |

### Furniture found in room v17

| Found | Pieces |
| :--- | :--- |
| Correct and usable | kitchen counter · TV cabinet · coffee table · long window table · 3 sofas · 3 chairs · side table |
| Doubtful | a 1.66 m "chair" (probably a row of stools) · a "refrigerator" and a "cabinet" that may be tall cupboards |

The layout replaced SpatialLM (#317), which read room v16's two beds, desk and two wardrobes as one 4.2 × 2.7 m "sofa", leaving the drill nothing real to set on fire.

### What works today

| Area | State |
| :--- | :--- |
| Room from a phone video: splat, level floor, positioning map, furniture, made live with one tap | Built (#134–#139, #209, #215, #317) |
| Filming coach on the phone | Built (#100); device checks still open |
| Phone: 1:1 view of the room as you walk; select, carry and place objects | Built (#6, #19, #133) |
| Quest: hands, grab and throw, dollhouse scaling, wrist menu, voice call, presence | Built (#156–#163, #180–#188, #204, #277) |
| Shared physics, objects kept inside the room | Built (#159–#163, #213) |
| Furniture generated from words or a photo, placed true to size | Built (#186, #187) |
| **Generated 4D hazards on the room's own objects, live in the shared drill** | **Built** (#222–#235, #313), shown in Figure 1; phone playback checks still open (#231) |
| Room floor matched to the real floor on the Quest | In progress (#218) |
| Phone drops and throws with physics | Planned (#219) |

Tests: 588 Python tests pass, plus the Playwright suite in `frontend/tests` for both pages.

---

## Demo

The drill as the devices draw it, rendered from the live hazard on room v17: the sofa catching fire at 1.0 s, flames spreading across the top at 2.0 s, and smoke building at 3.0 s (Figure 1). The concept PDF shows the planned drill flow, exit routes and dollhouse command view in mock-ups.

---

## Quick Start

### Local server (Windows)

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.lock
.\.venv\Scripts\python.exe -m pip install -e . --no-deps
npm --prefix frontend ci
npm --prefix frontend run build
.\.venv\Scripts\python.exe -m uvicorn backend.app:app --host 127.0.0.1 --port 8000 --workers 1 --ws-max-size 16384
```

Open `http://localhost:8000`. For the phone and the Quest, expose it over HTTPS, for example with `cloudflared tunnel --url http://127.0.0.1:8000`. See **[docs/diagnostic-startup.md](docs/diagnostic-startup.md)**.

### GPU desktop (Linux, the full pipeline)

Run `bash setup-wizard.sh` once (**[docs/gpu-server.md](docs/gpu-server.md)**), then deploy the latest `main` with `scripts/gpu-server/update.sh`. The AI models are reached through `OPENROUTER_API_KEY` and a Hugging Face token in the server's `.env`.

### Tests

```powershell
.\.venv\Scripts\python.exe -m ruff check backend tests
.\.venv\Scripts\python.exe -m pytest
npm --prefix frontend run typecheck
npm --prefix frontend test
```

---

## Repository Structure

```text
Escape-My-Room/
├── backend/               # FastAPI server: shared session, rooms, layout, hazards, AI model calls
│   └── reconstruction/    # Video → COLMAP → gsplat room, levelling, positioning map, layout stage
├── frontend/              # Phone page (three.js + Spark + 8th Wall) and Quest page (Immersive Web SDK)
├── physics/               # Shared Havok simulation, a Node worker
├── scripts/               # GPU desktop setup and update, L4GM install
├── experiments/           # Room refinement and 4D fire spike tools (#206, #220)
├── spikes/                # Early COLMAP and splat spike
├── tests/                 # Python test suite (pytest)
└── docs/                  # How each part works, concept PDF and figures
```

---

## Documents

- **Running it:** [the GPU desktop as the server](docs/gpu-server.md) · [starting the server](docs/diagnostic-startup.md)
- **The parts:** [room video captures](docs/room-video.md) · [reconstruction pipeline](docs/reconstruction.md) · [hazards](docs/hazards.md) · [exit guidance](docs/exit-guidance.md) · [Quest page](docs/quest-headset-page.md) · [shared physics](docs/physics.md) · [voice](docs/voice.md) · [phone view and tracking](docs/phone-tracking.md) · [landmark localisation](docs/landmark-localisation.md) · [connection and pose contract](docs/diagnostic-protocol.md) · [prepared rooms](docs/prepared-room.md)
- **Background:** [emergency drill concept](docs/emergency-drill-concept.pdf) · [related research](<Escape My Room Related Research.md>) · [original prototype specification](<Escape My Room Prototype Spec.md>) (the October scope, when an escape room was the first demo)

---

## Citation

```bibtex
@misc{kumar2027crossdevice,
  title  = {Browser-Based Cross-Device Drills with Generated 4D Hazards},
  author = {Kumar, Bhawish},
  note   = {IEEE VR 2027 3DUI Contest entry},
  year   = {2027},
  url    = {https://github.com/bhawishK/Escape-My-Room}
}
```

---

## License & Acknowledgements

- **License:** no license has been chosen for this repository yet. Each third-party model keeps its own license: L4GM and its weights are Apache 2.0; ImageDream is OpenRAIL; Difix3D+ is for research only and is an optional step.
- **Acknowledgements:** built on `three.js`, `Spark`, `8th Wall`, the `Immersive Web SDK`, `Havok`, `COLMAP`, `gsplat`, `Qwen` (through OpenRouter), `Wan 2.2`, `ImageDream`, `L4GM`, `Z-Image-Turbo`, `Hunyuan3D-2.1` and `Depth Anything V2`.
