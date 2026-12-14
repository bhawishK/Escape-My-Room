# The headset page on Immersive Web SDK (#156)

The Quest opens **`/quest/`**. It is the headset's page built on [Immersive Web SDK](https://iwsdk.dev/) (`@iwsdk/core` 1.0.1), so it can use hands as well as controllers. The phone keeps the main page, `/`, which this work does not change. The headset path on `/` still works as before, as a fallback.

## Opening it

1. Build: `npm run build` in `frontend/` builds the phone's page and then the headset's (`npm run build:quest` builds the headset's alone). Python serves both from `frontend/dist`.
2. On the Quest, open `https://<the shared address>/quest/`, press **Connect headset**, then **Enter VR**.
3. For development, `npm run dev:quest` serves the headset page on port 5174 against Python on port 8000.

## Why it has its own build

IWSDK brings its own three.js, `super-three` (0.181 in IWSDK 1.0.1), and the phone's page uses three.js 0.186. If both copies loaded, Spark's splat could not be added to IWSDK's scene: three.js refuses objects made by another copy. So `vite.quest.config.ts` points every `three` import on the headset page, Spark's and the shared modules' included, at IWSDK's copy. Spark accepts three.js from 0.180. The phone's build, `vite.config.ts`, is unchanged.

## What the headset page reuses

It joins the same session as the phone's page, as the headset (`vr_solver`), with the shared modules unchanged: `session.ts`, `protocol.ts`, `alignment.ts`, `room.ts`, `grab.ts`, `room-map.ts`, `dom.ts` and `style.css`. Its own code is in `frontend/src/quest/`:

| File | What it does |
| --- | --- |
| `main.ts` | Starts the IWSDK world (`local` reference space, hand tracking, no locomotion), joins, aligns, loads the room, and runs each XR frame |
| `room-view.ts` | The room's objects, the Spark splat, the phone user's figure, rays and outlines, in IWSDK's scene |
| `hands.ts` | Reads each XR frame's head, controllers and hands (joints, the system's pinch) |
| `gestures.ts` | Hand poses, a hold-and-cool-down gate, nods and head shakes, and the gaze dwell |
| `hud.ts` | The line of text in front of the eyes (IWSDK sessions have no DOM overlay) |
| `wrist-menu.ts` | The wrist menu's four tabs, Drill, Room, Voice and Guidance, where each button is and what a pinch is on (#204, #277, #377, #383) |
| `point-menu.ts` | The menu a tap opens at an object: Set on fire, or Move, Resize and Remove (#297) |
| `pinch-cue.ts` | The banner a mode shows, saying how to leave it (#298); the fingertip label went in #388 |

## Using it in VR

| Action | Controllers | Hands |
| --- | --- | --- |
| Line the room up | A or X | Pinch, before the room is lined up (each new VR session, and a reset, ask again) |
| Where the floor is | The real floor: the page asks for `local-floor`, whose y = 0 is the floor the Quest knows from its boundary, and puts the room's floor on it, so your eyes keep their real height, standing or sitting (#207). Where only `local` is given, the eyes are taken as 1.5 m up, as before. The page's report says which (`floor`) | The same |
| Move an object | Aim at it, squeeze the grip, let go to put it down | Aim the hand ray and pinch and hold. Only what the ray is on is taken: looking at an object and pinching was removed in #298 |
| Throw an object | Let go of the grip while swinging | Open the pinch while swinging: it flies at your hand's speed (capped at 8 m/s) |
| Show something | — | **Point** with the index finger: its ray outlines what it is on |
| Wrist menu | Always above the left controller | **Check the left wrist like a watch** (raise it in front, its back toward your eyes, held 0.2 s) to show it above the hand, from the start and at life size too (#337). It stays while the wrist stays roughly turned toward you, and hides once the wrist is turned away, lowered or out of sight for 0.4 s. Four tabs along its top, **Drill** (shown first), **Room**, **Voice** and **Guidance**; pinch one to turn to it (#383). Pinch a button anywhere on it (#204, #277) |
| Run a drill | The same, on the Drill tab | One big **fire button**: **Prepare fire** → **Making…** (a few minutes) → **Start fire** → **Stop fire**. **Call off** beside it takes the fire away. The line above says what is happening (#277) |
| Set an object on fire | Aim at it and press the trigger quickly | **Tap** it (pinch and let go within 0.35 s): a menu opens in line with it, near enough to pinch, with **Set on fire** and **Start drill** in one row. Set on fire prepares its fire; Start drill, or the Drill tab's fire button, starts it once ready, and otherwise says why not. Point first and then pinch: the pinch takes what the finger was on. Or pinch and hold **Hold to speak** on the Voice tab and say what happens (#297, #277, #383) |
| Guide the phone user out | Point at a door and press the trigger | Point at a door and pinch. While guiding, **Guiding · Stop** shows on the Guidance tab, under a line saying where they are going; pinch it to stop (#282, #277, #383) |
| Place a piece | The same, on the Room tab | Pinch a piece on the **Room** tab, carry it and let go where it goes (#184) |
| Make a new piece | The same, on the Room tab | On **Room**, pinch and hold **Hold to speak**, say the piece, let go, then pinch **Make it** (**Stop** while it is made). The recording is heard by Whisper on the server once you let go (#385): **Working out what you said…** shows meanwhile, and a recording with no words says **Nothing was heard** |
| Move, resize or remove a placed piece | — | **Tap** it: its menu opens with **Move**, **Resize**, **Remove** and **Start drill** (for a new object's fire, which stands as a placed piece). Move takes hold of it; after Resize, pinch with both hands and pull apart or together, from 0.25 to 3 times its catalogue size, and let go to finish. A tap on nothing closes the menu; it also closes by itself after 20 s (#202, #297) |
| Touch the floor | — | **Floor** on the Room tab, then rest a hand flat on the floor for a second; pinch **Floor** again to stop (#218) |
| Leave VR | The same | Pinch **Exit VR**, the button in its own row under every tab's buttons (#200, #277, #397) |
| Smoke | — | On the headset's web page, under the Drill card: **Hide smoke** / **Show smoke** hides or shows the room's smoke on the phone and the Quest together, while the fires burn on; **Clear smoke** puts out every fire burning, so their smoke goes for good (#401) |
| Start a topic | Look at an object for 1.5 s | The same |
| Yes / no | Nod twice / shake twice | The same |
| Mute or unmute the voice call | B or Y | Pinch **Mute** on the Voice tab; **Unmute** to unmute (#273, #383) |
| Lose the connection | The same | It connects again by itself after 2 s, and after the page has been hidden 10 s or more, so the drill's line catches up. Not after **Disconnect**, or when another tab has connected as the headset (#299) |

## Checking the wrist menu on the Quest (#277)

Issue #300. Built and tested on a laptop; write the result beside each line, with the date.

| Check | Result |
| --- | --- |
| The wrist menu opens on the Drill tab; Room is one pinch away, and back | |
| The buttons are easy to pinch first time, anywhere on them | |
| Tapping a room object opens its menu; **Set on fire** prepares it, and the fire button shows **Making…** | |
| When the fire is made, the fire button shows **Start fire**, then **Stop fire** while it runs; **Call off** takes it away | |
| Pointing at a door and pinching guides; **Guiding · Stop** shows and stops it | |
| On the headset's web page, **Hide smoke** clears the smoke on both devices and **Clear smoke** puts the fires out | |
| Tapping a placed piece opens **Move**, **Resize**, **Remove**, and each works | |
| Holding a pinch on a piece still grabs it, without opening the menu | |
| Resize and Floor show their banner, and the way out works | |
| Hold to speak, say a command, let go: the words appear within a few seconds (Whisper on the server, #385); with nothing said, "Nothing was heard" | |
| Taking the headset off for a minute and back: the drill's line is up to date | |
| **Exit VR**, under the buttons, leaves VR | |

## How the gestures work

- **Pinch** is the session's own: the hand's `selectstart` and `selectend`. They settle a wavering pinch better than a distance threshold.
- **Point** comes from the joints; a point draws its ray once held 0.2 s. A finger is straight when its tip is more than 1.4 times as far from the wrist as its knuckle. Pointing is the index straight with the others curled. A thumb tip within 2 cm of the index tip is a pinch, and wins over it.
- **Checking the left wrist like a watch** opens the wrist menu (#337): the back of the wrist, worked out from the wrist and the index and little-finger knuckles, turned within about 53° of the eyes, the wrist raised to chest height or above and within 75 cm of the eyes, held 0.2 s. It stays open down to about 70°, so the right hand can pinch its buttons with the left relaxed, and closes once the wrist has been turned away or out of sight for 0.4 s. It replaced the open palm and fist of #204, where a curled or relaxed hand closed the menu. Tuning: `OPEN_FACING`, `KEEP_FACING`, `WATCH_HOLD_MS` and `WATCH_LET_GO_MS` in `src/quest/wrist-menu.ts`, `WATCH_REACH_METRES` in `src/quest/gestures.ts`.
- The **fist** (#175) mutes and unmutes the [voice call](voice.md):
  - **A fist** is all four fingers curled. A finger the frame did not see is not counted as curled, and a pinch wins over a fist.
  - **Held up:** the wrist no more than 0.45 m below the head, about chest height. A relaxed hand at the side is curled too, and is well below that. The limit follows the head, so it works sitting down.
  - **A free hand:** one that is pinching or carrying an object is ignored.
  - **Held:** it goes through a gate: 0.8 s to fire, and again only after it is let go and 1.5 s have passed.
  - **Ignored** while voice is off.
  - **In the headset:** "Microphone muted (fist)" for two seconds, then "You are muted · hold up a fist to unmute", which stays. With controllers it says "press B or Y". Unmuting says "Microphone on".
- **Nods and shakes**: two turns back of the head's tilt (yes) or turn (no), of at least 8° each, within 1.2 s. One look down, or a slow look around, is neither; facing backwards, the turn does not wrap at 180°. After one, two new turns are needed.
- **Look to start**: the head's ray resting 1.5 s on one object, furniture included but not the floor. The object is outlined from then until the gaze leaves it.
- **Lining up again**: a new VR session or a reset of the reference space has a new `local` origin, so the page clears the headset's saved alignment (`clear_alignment`). A pinch, or A, then lines the room up again.

## The fist on the Quest: not yet checked

Issue #178. The fist was built and tested on a laptop with made-up joint positions; desktop browsers have no VR or hand tracking, so nothing here has run on a headset. On the Meta Quest 3, with hands and a voice call connected, write the result beside each line, with the date.

| Check | Result |
| --- | --- |
| A raised fist held about a second mutes: the headset says so, and the phone shows the headset is muted | |
| A second raised fist unmutes, and the phone shows it | |
| It works first time, for more than one person | |
| Hands at rest at the sides do not mute | |
| Walking about with the arms swinging does not mute | |
| Reaching for an object and pinching it does not mute | |
| Throwing an object does not mute | |
| An open palm and pointing do not mute | |
| A real fist is read as a fist, not as a pinch (the thumb resting on the curled index finger) | |
| The line in the headset is readable, and says "hold up a fist" with hands and "press B or Y" with controllers | |

The values to tune, in `frontend/src/quest/gestures.ts`. Write down each value tried and what it did:

| Value | Now | If it is wrong |
| --- | --- | --- |
| `FIST_HOLD_MS` | 800 | Fires by accident: raise it. Feels slow: lower it. |
| `FIST_COOLDOWN_MS` | 1500 | Mutes and straight away unmutes: raise it |
| `RAISED_BELOW_HEAD_METRES` | 0.45 | Fires with the hands low: lower it. Needs the fist held uncomfortably high: raise it. |
| `EXTENDED_RATIO` | 1.4 | A loose fist is not seen as one: raise it a little. It is shared with pointing, so check that again. |
| `PINCH_METRES` | 0.02 | A fist is read as a pinch: this is why. Lowering it also makes pinching to grab harder, so try the thumb outside the fist first. |

## Still to do

- The gestures and look to start only show in the headset and on its page. Telling the phone (for example "Mum is looking at the piano") needs a new message to Python and the phone: #157. This work does not change the phone.
- Phase 1's measurements on a real Quest: the splat's frame rate here against `/`, and hands working.
- Tuning the thresholds with people other than the developer.
