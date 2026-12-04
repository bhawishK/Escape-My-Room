# Hazards: an object in the room, set on fire from a prompt

The core of the emergency drill (#221). A hazard is made for an object already in the room, or for a new one, and becomes an animated 3D Gaussian splat, played in place. Spike #220 proved the route; this is the built pipeline.

```
object in the room ─► picture cut from the room's splat ─┐                    (#223)
new object (words) ─► Z-Image picture ───────────────────┤
                                                          ▼
                     Wan 2.2 video, fixed template, 2 seeded candidates         (#224)
                                                          ▼
                     quality gate: trim, still camera, best candidate, on white (#225)
                                                          ▼
                     L4GM on the desktop GPU: one splat per frame               (#226)
                                                          ▼
                     4D check and compression (#227) · placement (#228) · playback (#229–#231)
```

## The steps built so far

- **Jobs** (#222): `POST /api/hazards/jobs` with `{"target": {"entity": "layout_bed_2"} | {"description": "a space heater"}, "hazard": "catches fire"}`.
  - A job goes `queued → image_ready → video_ready → ready`, and each step's output is served as it arrives (`/image`, `/video`, then the frames).
  - It keeps the gate's measures in `video_check`.
  - It can be cancelled at any step.
- **Picture of a room object** (#223): only the splats inside the object's box are rendered, on white, from its open side, 20° from above.
  - Objects the video barely showed are refused with the reason. The rule: less than twice the room's average splat density.
- **Video** (#224): Wan 2.2 I2V on a Hugging Face Space, 3 s at 16 fps.
  - The prompt is the hazard followed by fixed wording: still camera, the object unchanged, a plain white background.
  - A fire (#325) is asked for as *"catches fire at one end, small flames growing and spreading across it, thick dark smoke rising, glowing embers"*. Plain "catches fire" gave a thin fringe of flame along the top. The hazard keeps its short name, which the Quest shows. Each fire records the wording it was made with (`wording`), and only fires with today's wording are reused.
  - Two seeds per hazard.
  - Running out of quota says how long to wait.
- **Quality gate** (#225), in `backend/video_gate.py`:
  - trims the frames where Wan straightens the view;
  - rejects a moving camera by the object's footing (12% of the frame at most);
  - keeps the candidate most like the picture;
  - puts the object alone on white, square, 512 px.
- **4D** (#226): L4GM runs as two processes in its own env: ImageDream's views of the first frame, then the frames 8 at a time. It takes the GPU in turn with room reconstruction (`backend/gpu.py`).
  - Live on the desktop: about 40 frames in about 40 s.
- **4D check and SPZ** (#227), in `backend/splat_frames.py`: the frames seen from the front must look like their video (median likeness at least 0.3), then are pruned and written as SPZ, about 176 KB a frame instead of 1.4 MB.
- **Placement** (#228), in `backend/hazard_placement.py`: L4GM puts the picture's camera at +z, so the asset's +z front is turned to the side the object was pictured from.
  - Its long side, measured on the first frame's solid splats, is scaled to the box's.
  - It stands on the box's base, over its centre, and the real object is hidden (`hide`).
  - A new object gets a box of its true size, from its description as furniture does, on the floor at the request's `at`.
  - The asset records `placement`, `seconds`, and `loops` (false: a hazard plays once and holds its end).
  - L4GM makes objects thicker than they are (the live bed about twice as tall), so a placed object can stand taller than the real one.

## Setting up the GPU desktop

1. Install L4GM: `bash scripts/l4gm/install.sh` (into `~/l4gm`).
   - It installs torch 2.4.1, pins the versions that work, downloads the weights, and writes `infer_4d_ply.py`.
   - ImageDream's weights (about 5 GB) download on the first hazard.
2. The server's `.env` needs `ESCAPE_ROOM_FURNITURE_GENERATOR=huggingface` and `HF_TOKEN` (the video step uses the token's GPU allowance).
3. Restart the server (`scripts/gpu-server/update.sh`).

**Videos from OpenRouter (#307).** With `ESCAPE_ROOM_HAZARD_VIDEO=openrouter`, the videos are made on OpenRouter's video API with the server's `OPENROUTER_API_KEY`, not on the Space, so there is no daily GPU quota. Each video is 3 s at 480p, square, with the object's picture as its first frame; Wan 3.0 costs about $0.05 a second (about $0.30 a fire for two candidates). On 1 Dec 2026 one sofa video took 65 s and passed the gate. The candidates are made at the same time, so a fire waits for one video.

| Setting | Default | What it does |
|---|---|---|
| `ESCAPE_ROOM_L4GM_DIR` | `~/l4gm` | Where L4GM is installed |
| `ESCAPE_ROOM_L4GM_PYTHON` | `<dir>/.venv/bin/python` | L4GM's Python |
| `ESCAPE_ROOM_HAZARD_VIDEO_SPACE` | `zerogpu-aoti/wan2-2-fp8da-aoti-faster` | The Wan 2.2 Space |
| `ESCAPE_ROOM_HAZARD_VIDEO_CANDIDATES` | `2` | Videos per hazard (1–4); each uses quota |
| `ESCAPE_ROOM_HAZARD_VIDEO` | (the Space) | `openrouter` makes the videos on OpenRouter |
| `ESCAPE_ROOM_HAZARD_PICTURE` | (the splat) | `openrouter` pictures room objects from their filmed frames and lines fires up through the filming cameras (#313) |
| `ESCAPE_ROOM_OPENROUTER_VISION_MODEL` | `qwen/qwen3.8-flash` | Finds the object in the frames |
| `ESCAPE_ROOM_OBJECT_CUTOUT` | `sam` | `sam` cuts the object out of the frame on the GPU (Segment Anything); `model` has the image model redraw it, which can mirror or redesign it |
| `ESCAPE_ROOM_OPENROUTER_PICTURE_MODEL` | `qwen/qwen-image-3` | Redraws the object, with `ESCAPE_ROOM_OBJECT_CUTOUT=model` |
| `ESCAPE_ROOM_OPENROUTER_BUDGET_USD` | `1` | Stops paid hazard calls before they pass this in all; counted in `data/openrouter-spend.json`. The key's own credit limit is the hard stop |
| `ESCAPE_ROOM_OPENROUTER_VIDEO_MODEL` | `alibaba/wan-3.0` | OpenRouter's image-to-video model |
| `ESCAPE_ROOM_OPENROUTER_VIDEO_RESOLUTION` | `480p` | Its resolution |
| `ESCAPE_ROOM_OPENROUTER_VIDEO_SECONDS` | `3` | Its length |
| `ESCAPE_ROOM_FURNITURE_TIMEOUT_SECONDS` | `600` | The longest any one step may take |

## Licences

- Wan 2.2: Apache 2.0.
- L4GM, code and weights: Apache 2.0.
- ImageDream: OpenRAIL.
- Z-Image: Apache 2.0.

Nothing in the pipeline is research-only.

## Session logs (#259)

Each drill run is recorded for studies, as one JSON-lines file in `data/session-logs/`.

- **When:** a run starts when a drill's fire starts. It ends when the fire is stopped, removed or called off, the room changes, or the headset leaves.
- **What:**
  - each person's position and facing, at most 5 times a second each;
  - the exit the commander chose, each route to it, and when the occupant got out ([exit guidance](exit-guidance.md)). An exit chosen before the fire started is recorded at the run's start, so `out_seconds` then counts from the start (#295);
  - the giant hand (#185);
  - the fire's events.

  Each line is timed in milliseconds from the run's start. Positions and guidance only: no pictures, sound or video.
- **Reading them:**
  - `GET /api/session-logs` lists the runs, newest first. Each comes with its length, object and hazard, how it ended, how far the occupant walked, how much of the run they were being guided, which exit, and how many seconds after it was chosen they got out (`out_seconds`).
  - `GET /api/session-logs/{id}` downloads one.
- **Turning it off:** set `ESCAPE_ROOM_SESSION_LOGS=0`.

## Fire sound (#329)

While a fire plays, both devices hear it: `frontend/public/sounds/fire.mp3`, a 12 s loop of furniture burning (roaring flames, crackling, pops), made with Magnific's sound effects (ElevenLabs) on 4 December 2026. Of two takes, it is the one with even loudness (−22 to −25 dB each second), no clipping and a smooth loop join.

- `FireSound` (`frontend/src/fire-sound.ts`) plays it as a 3D sound from the burning object's middle in the room. It is at full loudness within 1.5 m, quieter further away, and heard from the phone's view or the headset's head.
- It fades in over 1.5 s as the fire starts and out over 0.4 s when the fire is stopped or taken away. Each fire has its own sound, started at a random point so that two fires don't crackle in step.
- Browsers play sound only after a tap or click on the page. The first one (Connect phone, Connect headset) allows it.
- An iPhone with its ring/silent switch on silent may play no web page sound.
- The pages report the fires they are sounding in `data-hazard-sound`.

## Room smoke (#331)

A generated fire smokes only inside its own 4D splat, a small box round its object. While a fire plays, the devices also fill the room with smoke, made in the browser as splats among the room's own (`frontend/src/smoke.ts`, drawn by `HazardFrames`). It behaves the way smoke from a real room fire does:

1. It rises from the top of the burning object in a plume, at 1.1 m/s.
2. It spreads out under the ceiling at about 0.3 m/s, staying within the room's floor.
3. It builds a layer whose lowest edge comes down from just under the ceiling to about 1.2 m over 90 s. The air near the floor stays clearest, hence "stay low".

- **The same on every device:** each splat is worked out from the time since its fire started (the server clock) and from numbers drawn from the fire's id. Nothing is sent between devices.
- **Each fire is unsteady in its own way:**
  - it flares up and dies down, putting out more, darker smoke, and its sound swells with it;
  - its plume sways;
  - its smoke spreads further one way than the others;
  - a slow draught moves it;
  - its layer hangs lower in some places than others.
- **It lasts the drill:** smoke is drawn in puffs of 48 splats that live 45 s and then start again at the fire. The smoke is thin at first and full after 45 s.
- **Ceiling:** the height of the room's walls when its layout has walls, otherwise 2.5 m. New rooms have no walls (#317).
- **On the phone:** held up in the layer, the view hazes over, and well inside it says *"Smoke above you · stay low"*. Lower down, it clears. The page reports the depth in `data-smoke-depth`.
- **Splats:** 20,000 on the headset, 12,000 on a phone, 5,000 on a low-end phone, shared between the fires. They are worked out again at most 15 times a second. The pages report the fires smoking in `data-hazard-smoke`.
- **Not yet measured:** the frame rate on the iPhone and the Quest. In headless software rendering, the phone page drew 6 to 10 frames a second with the smoke; that says nothing about a real phone.

### One smoke, not two (#333)

A generated fire's own smoke used to end in a flat edge at the top of its 4D splat's box, lighter than the darker room smoke above it, so they looked like two separate things. Now the room smoke carries on from the fire's own:

1. **Measured when a fire loads.** The devices look at every fourth of its frames, which both a phone and the headset load, so both get the same numbers. From those frames they find:
   - how high its flames reach: bright orange to yellow splats, the highest 3% ignored, so a tan or wooden object doesn't count;
   - the middle, width and grey of its smoke in the half metre above the flames.
2. **The fire's own smoke fades out** above its flames over 0.4 m: a Spark plane edit on the fire's frames only.
3. **The room smoke starts there:** above the flames, as wide as the fire's smoke and as grey. It fades in as the other fades out, and darkens a little as it rises and collects under the ceiling (to 0.7 of the fire's grey). A fire with no flames to measure falls back to the top of its object and a mid grey.

The rising column is one column, not a string of puffs: a puff's splats fill the column's width and 30 cm of its height.

Measured on room v17:

| Fire | Flames reach | Smoke width | Smoke grey |
|---|---|---|---|
| Sofa | 1.05 m | 0.34 m | 0.69 |
| Chair 3 | 0.76 m | 0.18 m | 0.69 |
| Chair 4 | 0.85 m | 0.15 m | 0.52 |

Measuring takes under 10 ms per fire.

