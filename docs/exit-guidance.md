# Exit guidance

Issue #275. In a drill, the commander gets the occupant out of the room with one point and one pinch. The system then guides the phone user there with arrows, along a walkable route round the furniture and the fire.

It was built in five parts on one branch:

| Part | Issue | What |
| --- | --- | --- |
| Exits from the room's layout | #280 | Each door and window is an exit, anchored on the floor just inside it |
| The route | #281 | Python works out the walkable route to the chosen exit and shares it with both devices |
| Point and confirm | #282 | The headset points at a door and pinches "Exit · guide here" |
| The phone's arrows | #283 | Chevrons, an edge arrow, the distance left, and "You're out" |
| The commander's view and the log | #284 | The route and the occupant's progress on the headset, logged for the pilot |

## Using it

1. **Line the room up** on both devices, as for a drill.
2. **Point at a door** on the headset, with the index finger or a controller. This works in the dollhouse or at life size.
   - Pointing at the opening counts, and so does pointing at the floor just inside it.
   - The exit's outline turns yellow, and **Exit · guide here** floats over it.
3. **Pinch** to confirm. This must be while the offer shows, or within 0.8 s of the ray leaving it, so the pinch that ends the pointing still counts.
   - The outline turns green.
   - The headset says "Guiding the phone user to the door".
4. **The phone guides its user.** They see:
   - green chevrons on the floor along the route;
   - "Exit 3.2 m · follow the arrows";
   - an arrow at the screen's edge when the way on is out of sight.

   All of it updates as they walk.
5. **Arrival.** Within 0.5 m of the exit, the phone says **You're out** and the headset says "The phone user is out".
6. **To stop:** pinch **Guiding · Stop** on the wrist menu's Drill tab, shown only while guiding (#277). Pointing at another exit and pinching guides to that one instead.

The phone sees nothing before the commander confirms an exit. The old pinch-a-spot guide and its straight strip (#248, #273) are gone.

| The phone says | Meaning |
| --- | --- |
| Finding your way out… | An exit is chosen, but the phone's position isn't known yet |
| Exit 3.2 m · follow the arrows | Following the route; the distance is what's left of it |
| No clear way to the exit · listen to the commander | Furniture or the fire leaves no walkable way. The commander guides by voice |
| You're out | Within 0.5 m of the exit |

## How it works

- **Exits** (`backend/room_exits.py`) come from AI, from one of two sources ([where exits come from](#where-exits-come-from)).
  - Each door and window is put on its wall, with its anchor 0.4 m inside it, on the floor, and at least 0.3 m from a corner.
  - They go to both pages with the room, as `room.exits`.
- **The route** (`backend/route.py`, `backend/guidance.py`) is worked out by Python:
  - on a 10 cm grid of the floor;
  - keeping 0.25 m from furniture and the walls, and 0.6 m from anything on fire;
  - by A*, then straightened into a few legs.

  It is recomputed when the phone moves 10 cm or more, furniture moves, or a fire starts or stops, but no more than twice a second, except a fire change, which reroutes at once. It is shared state, `room.guidance`, so both devices draw the same route.
- **The headset** (`frontend/src/quest/exits.ts`) tests its ray against each opening (with a 0.25 m margin) and against the floor within 0.6 m of each anchor. It sends `guide_exit`; only the headset may, and only an exit the room has.
- **The phone** (`frontend/src/exit-route.ts`) draws the route from where it stands now, since Python's starting point is up to half a second old. It places a chevron every 0.5 m and points the edge arrow 1.5 m along the route.
- **Logged for the pilot:**
  - each exit chosen or cleared (`guide`);
  - each new route and its status (`route`).

  A run's summary says which exit and `out_seconds`, the time from the choice to the arrival. See [session logs](hazards.md#session-logs-259).

## Where exits come from

Issue #276. Exits must come from AI, never by hand.

1. **An older room's layout** (#270, #280): its doors and windows, each with its centre, width and the wall it is on, from the room's `layout.json`. Room 10's layout, made with the #206 tools, gives its door and two windows. Layouts found in the filmed frames (#317) give no openings.
2. **Qwen, for every other room** (#286, #287, `backend/room_openings.py`):
   - **Views:** level views are rendered from inside the room's splat, 8 round each of up to 3 places it was filmed from, as room scale does (#33, #98).
   - **Qwen** is asked for a box round each door and window, in a fixed JSON format.
   - **Placed from the splat:**
     - where it is: the depth of the nearest of the splat's points inside its box;
     - its width and height: its box's edges at that depth;
     - which way it faces: square to the line its points make on the floor, away from the camera.
   - **Refused** with the reason when:
     - it is more than 0.3 m off the filmed floor;
     - a door isn't 0.6–1.8 m wide and 1.6–2.6 m tall, or doesn't reach within 0.3 m of the floor;
     - a window isn't 0.4–3 m wide and 0.3–2.5 m tall.
   - **Seen twice:** the same kind within 0.6 m of another is one opening, keeping the sighting with more splat points.

   What is left is kept in the room's `exits.json`, with what Qwen found and why anything was refused. The layout's exits always come first.

**When it runs:**
- **Making a room live** asks Qwen by itself when the room's layout gives no exits. It is about 24 questions and a cent or so. The room is live at once; Qwen looks after, a minute or two, and the devices get the exits when it is done (#292).
  - It needs the server's OpenRouter key. `ESCAPE_ROOM_EXITS_FROM_QWEN=0` turns it off.
  - If Qwen or the rendering fails, the room is still made live, without exits, and the server's log says why.
- **For a room built before, or to ask again:**

  ```bash
  python -m backend.room_exits_check ROOM_DIR
  ```

  It keeps the exits in the room's `exits.json`, and saves every view with what Qwen found drawn on (kept in green, refused in grey with the reason) and a report under `data/room-exits/<time>/`. A room whose layout has exits is left alone unless `--again` is given. Restart the server, or make the room live again, for the devices to get the new exits.

### Values to tune on the devices

| Value | Where | Now | Change it if |
| --- | --- | --- | --- |
| `INSET` | `backend/room_exits.py` | 0.4 m | The route ends too far from or too close to the door |
| `CLEARANCE`, `FIRE_CLEARANCE` | `backend/route.py` | 0.25 m, 0.6 m | Routes squeeze past furniture, or find no way in a small room |
| `ARRIVED_METRES` | `backend/guidance.py` | 0.5 m | "You're out" comes too early or never |
| `EXIT_MARGIN_METRES`, `EXIT_FLOOR_METRES` | `frontend/src/quest/exits.ts` | 0.25 m, 0.6 m | The door is hard to point at, or pointing near it offers it by mistake |
| `OFFER_GRACE_MS` | `frontend/src/quest/exits.ts` | 800 ms | The confirming pinch misses, or a later pinch confirms by mistake |
| `CHEVRON_SPACING_METRES` | `frontend/src/exit-route.ts` | 0.5 m | Chevrons are too dense or too sparse on the phone |
| `Limits` | `backend/room_openings.py` | as above | Qwen's real doors or windows are refused for their size, or things that aren't openings are kept |
| `SAME_METRES` | `backend/room_openings.py` | 0.6 m | One door becomes two exits, or two doors side by side become one |

## The device check

Run on 28 November 2026 with the iPhone and the Quest 3, in the test room (`assets/splat-room`). Its door is written by hand for the tests, so this checked the flow, not a real door's position. The rest was checked in a newly filmed room on 29–30 November (below).

| Check | Result |
| --- | --- |
| The door shows as an exit outline in the dollhouse | Works (28 Nov, test room) |
| Pointing at the door in the dollhouse offers "Exit · guide here"; a pinch confirms it | Works (28 Nov, test room) |
| The same at life size | Works (28 Nov, test room) |
| The offer goes when the ray leaves the door | Works (28 Nov, test room) |
| The phone shows nothing before the confirm | Works (28 Nov, test room) |
| The phone's chevrons go round the furniture to the door | Works (28 Nov, test room) |
| The edge arrow shows when the phone faces away, and points the right way | Works (28 Nov, test room) |
| The distance goes down as the phone user walks | Works (28 Nov, test room) |
| "You're out" at the door, on the phone and the headset | Works (28 Nov, test room) |
| Guide on the wrist menu stops it on both devices | Works (28 Nov, test room) |
| Pointing at other walls or furniture, or moving the box, chooses no exit | Works (28 Nov, test room) |
| With a fire started, the route keeps clear of it | Works (30 Nov, [filmed room](#exits-from-ai-on-a-newly-filmed-room)) |
| The session log has the exit, the routes and `out_seconds` | Not checked: skipped (30 Nov); covered by tests only |
| All of it in a filmed room with a real door | Works, except walking out (30 Nov, filmed room) |

## Exits from AI on a newly filmed room

Issue #288. On the GPU desktop, with the iPhone and the Quest, run on 29–30 November 2026 in a room with a glass double door (room version 13). This also finishes #275's last checks, since they need a real door and a fire.

1. **Update the GPU desktop** to the latest `main` with `scripts/gpu-server/update.sh`.
2. **Film a room** with a real door on the phone ([room video](room-video.md)), then press **Reconstruct room** on `/photos.html`, and wait until it is awaiting review.
3. **Make it live.** If Qwen is asked, the exits come a minute or two after the room.
4. **See where its exits came from:** the room's folder, `data/rooms/<job>-v<version>/`, has a `layout.json` with openings (older rooms) or an `exits.json` (Qwen). If it has neither, or the door is missing, run `python -m backend.room_exits_check` on that folder and look at its drawn views.
5. **On the Quest,** shrink the room. The real door should have an outline in the right place.
6. **Run a drill:** prepare a fire on an object near the way out, start it, point at the door and pinch.

| Check | Result |
| --- | --- |
| The new room gets its exits from its layout or from Qwen; which one: | Qwen: the layout gave no openings, Qwen found one door (`door_0`, 1.41 m wide) |
| The real door's outline is where the door is | Works: on the glass door, drawn too tall (3.50 m; #293) |
| The phone's chevrons lead out through the real door, and "You're out" comes there | Chevrons lead to it; "You're out" not walked in this room |
| With the fire started, the route keeps clear of it (#275) | Works: a new object (a space heater beside the box) on fire, the route went round it |
| The session log has the exit, the routes and `out_seconds` (#275) | Skipped. The run had `exit: null`, as the door was chosen before Start (#295) |
| Windows found, and anything wrongly found or refused | No windows found; nothing wrongly found |

Problems seen, fixed in #290: the phone's exit line hidden by the tracking message and left after Close (#291); Make live timing out (HTTP 524) while Qwen looks for exits (#292); the 3.50 m door kept (#293); Qwen being rate limited shown only as HTTP 502 (#294); the run's log missing the exit chosen before Start (#295). Voice not heard on the Quest, and the Drill line not updating while the fire was made, are for the wrist menu redesign (#277).
