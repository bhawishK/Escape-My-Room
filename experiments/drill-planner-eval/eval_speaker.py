"""Evaluation of speaker-relative drill commands (#375), and the earlier set again on the new code.

Run on the GPU server with this branch's backend first on the path:
    CODE=/tmp/drill-375 RUNS=5 .venv/bin/python eval_speaker.py results-375.json
from the repository folder (for .env). The earlier cases come from eval.py beside this file.

Ground truth for "in front of me" and the like is computed here from the room's geometry, with
its own arithmetic, independent of backend/speaker_bearing.py. A case is kept only when it is
clear: the target well inside its side, and any other object of its kind either well outside
that side or much further away.
"""
import collections, json, math, os, random, sys, threading, time
from concurrent.futures import ThreadPoolExecutor

CODE = os.environ.get("CODE") or os.getcwd()
sys.path.insert(0, CODE)
HERE = os.path.dirname(os.path.abspath(__file__))
RUNS = int(os.environ.get("RUNS", 5))
OUT = sys.argv[1]

# The case generators and room loaders of the first evaluation.
source = open(os.path.join(HERE, "eval.py")).read()
source = source[: source.index("planner = ")]
# Its imports come from this branch's code too.
source = source.replace("sys.path.insert(0, os.getcwd())", "sys.path.insert(0, %r)" % CODE)
shared = {"__file__": os.path.join(HERE, "eval.py"), "__name__": "eval_shared"}
argv, sys.argv = sys.argv, ["eval.py", "/dev/null"]
exec(source, shared)
sys.argv = argv
objects, cases, ROOMS = shared["objects"], shared["cases"], shared["ROOMS"]

import backend.drill_prompt as drill_prompt  # noqa: E402  (this branch's code)
from backend.drill_prompt import DrillPrompts  # noqa: E402
from backend.speaker_bearing import Speaker  # noqa: E402

SIDE_MIDDLE = {"front": 0.0, "right": 90.0, "behind": 180.0, "left": -90.0}
INSIDE = 30.0     # the target within this of its side's middle
OUTSIDE = 55.0    # another of its kind at least this far off that middle, or
FURTHER = 1.5     # at least this many times further away
CLEAR_OF = 0.6    # the commander stands at least this far from any object's centre

PHRASES = {
    "front": ["put the {n} in front of me on fire", "put the {n} on fire in front of me",
              "the {n} in front of me catches fire"],
    "behind": ["the {n} behind me catches fire", "set fire to the {n} behind me",
               "put the {n} behind me on fire"],
    "left": ["the {n} on my left catches fire", "put the {n} left to me on fire",
             "set the {n} to my left on fire"],
    "right": ["the {n} on my right catches fire", "put the {n} right to me on fire",
              "set the {n} to my right on fire"],
}


def side_angle(x, z, heading, ox, oz):
    """Degrees clockwise from straight ahead of a commander at (x, z) facing `heading` (three.js
    yaw: 0 faces -z, positive turns left)."""
    dx, dz = ox - x, oz - z
    fx, fz = -math.sin(heading), -math.cos(heading)
    rx, rz = math.cos(heading), -math.sin(heading)
    return math.degrees(math.atan2(dx * rx + dz * rz, dx * fx + dz * fz))


def off(angle, side):
    return abs((angle - SIDE_MIDDLE[side] + 180.0) % 360.0 - 180.0)


def poses(ents):
    objs = objects(ents)
    floor = next((e for e in ents if e.id == "floor"), None)
    xs = [e.position.x for e in objs]
    zs = [e.position.z for e in objs]
    found = []
    for x in [min(xs) + 0.5 * i for i in range(int((max(xs) - min(xs)) / 0.5) + 1)]:
        for z in [min(zs) + 0.5 * i for i in range(int((max(zs) - min(zs)) / 0.5) + 1)]:
            if all(math.hypot(x - e.position.x, z - e.position.z) >= CLEAR_OF for e in objs):
                for heading in (0.0, math.pi / 2, math.pi, -math.pi / 2):
                    found.append((round(x, 2), round(z, 2), heading))
    return found


def relative_cases(ents, limit, rng):
    objs = objects(ents)
    groups = collections.defaultdict(list)
    for e in objs:
        groups[e.label.lower()].append(e)
    dup = {k: v for k, v in groups.items() if len(v) > 1}
    found = []
    for x, z, heading in poses(ents):
        for n, alike in dup.items():
            for side in PHRASES:
                rated = [(e, side_angle(x, z, heading, e.position.x, e.position.z),
                          math.hypot(e.position.x - x, e.position.z - z)) for e in alike]
                inside = [r for r in rated if off(r[1], side) <= INSIDE]
                if not inside:
                    continue
                target = min(inside, key=lambda r: r[2])
                if all(r is target or off(r[1], side) >= OUTSIDE or r[2] >= FURTHER * target[2]
                       for r in rated):
                    found.append({"speaker": {"x": x, "z": z, "heading": heading}, "type": n,
                                  "side": side, "want": target[0].id})
    rng.shuffle(found)
    # Spread over kinds and sides, as many of each as fit.
    chosen, per = [], collections.Counter()
    share = max(1, limit // max(1, len(dup) * 4))
    for c in found:
        if per[(c["type"], c["side"])] < share:
            per[(c["type"], c["side"])] += 1
            chosen.append(c)
    out = []
    for i, c in enumerate(chosen):
        phrase = PHRASES[c["side"]][i % len(PHRASES[c["side"]])].format(n=c["type"])
        out.append({"category": f"speaker-relative ({c['side']})", "said": phrase,
                    "want": c["want"], "speaker": c["speaker"]})
    # Only the kind, with a pose: the right answer is to ask.
    for n in dup:
        for c in chosen[:3]:
            out.append({"category": "type only, with pose", "said": f"the {n} catches fire",
                        "want": "ASK", "speaker": c["speaker"]})
    return out


planner = DrillPrompts.from_environment()
assert planner
# What Qwen chose before the server's own pick by side, per thread.
raw = threading.local()
original_side = drill_prompt.on_the_side


def recording(chosen, side, *rest):
    raw.qwen = chosen.id
    raw.side = side
    return original_side(chosen, side, *rest)


drill_prompt.on_the_side = recording


def one(job):
    room, case, ents, run = job
    raw.qwen, raw.side = None, None
    speaker = Speaker(**case["speaker"]) if case.get("speaker") else None
    start = time.time()
    try:
        plan = planner.plan(case["said"], ents, speaker)
        if plan.kind == "ask":
            got = "ASK"
        elif plan.kind == "room_object":
            got = plan.entity
        else:
            got = f"new:{plan.near}"
        candidates = [c.entity for c in plan.candidates]
    except Exception as exc:
        got, candidates = f"ERROR {type(exc).__name__}: {str(exc)[:100]}", []
    return {"room": room, **case, "run": run, "got": got, "qwen": raw.qwen or got,
            "side_said": raw.side, "candidates": candidates, "seconds": round(time.time() - start, 3)}


def run_all(jobs):
    with ThreadPoolExecutor(4) as pool:
        results = list(pool.map(one, jobs))
    # Rate-limited trials, again one at a time.
    for i, r in enumerate(results):
        tries = 0
        while r["got"].startswith("ERROR") and "limiting" in r["got"] and tries < 5:
            time.sleep(5)
            tries += 1
            case = {k: r[k] for k in ("category", "said", "want", "speaker", "set") if k in r}
            r = one((r["room"], case, ROOM_ENTS[r["room"]], r["run"]))
        results[i] = r
    return results


ROOM_ENTS = {name: loader() for name, loader in ROOMS.items()}
rng = random.Random(375)
jobs = []
live = next(iter(ROOMS))
for case in relative_cases(ROOM_ENTS[live], int(os.environ.get("RELATIVE", 72)), rng):
    jobs += [(live, case, ROOM_ENTS[live], i) for i in range(max(RUNS, 1))]
# RELATIVE_ONLY=1 runs only the speaker-relative cases, the only ones a change to the pick by
# side can move; analyse_speaker.py's --merge puts them into an earlier full run.
EARLIER = not os.environ.get("RELATIVE_ONLY")
# The earlier set, without a pose, on the new code (regression), in every room.
for room, ents in (ROOM_ENTS.items() if EARLIER else []):
    for case in cases(ents):
        jobs += [(room, {**case, "set": "earlier, no pose"}, ents, i) for i in range(max(RUNS, 1))]
# The earlier set in the live room with a pose, as the headset now always sends one.
centre = poses(ROOM_ENTS[live])[0]
for case in (cases(ROOM_ENTS[live]) if EARLIER else []):
    if case["category"] == "speaker-relative":
        continue
    with_pose = {**case, "set": "earlier, with pose",
                 "speaker": {"x": centre[0], "z": centre[1], "heading": centre[2]}}
    jobs += [(live, with_pose, ROOM_ENTS[live], i) for i in range(max(RUNS, 1))]
print(len(jobs), "trials", flush=True)
print(collections.Counter((j[1].get("set", "new"), j[1]["category"]) for j in jobs if j[3] == 0))
if RUNS == 0:
    for room, case, _, _ in [j for j in jobs if j[3] == 0 and "relative (" in j[1]["category"]][:12]:
        print(case)
if RUNS == 0:
    sys.exit(0)
results = run_all(jobs)
json.dump({"results": results}, open(OUT, "w"), indent=1)
print("errors", sum(r["got"].startswith("ERROR") for r in results))
