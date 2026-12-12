"""Evaluation of the spoken drill planner (backend/drill_prompt.py) on real rooms.

Ground truth is computed from each room's geometry; a case is kept only when its answer is clear
(the winner beats the runner-up by a margin). Each case is run RUNS times through DrillPrompts.plan,
the same call /api/drill/plan makes. Runs on the GPU server, from the repository folder.
"""
import json, math, os, sys, time, urllib.request, itertools, collections
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from backend.prepared_room import SceneEntity
from backend.drill_prompt import DrillPrompts, SURFACES

RUNS = int(os.environ.get("RUNS", 5))
OUT = sys.argv[1]
HERE = os.path.dirname(os.path.abspath(__file__))
SIZE_MARGIN = 1.15   # winner's footprint/height at least 15% beyond the runner-up
NEAR_MARGIN = 1.5    # nearest at most 1/1.5 of the runner-up's distance
FAR_MARGIN = 1.25

def load_live():
    room = json.load(urllib.request.urlopen("http://127.0.0.1:8000/api/room"))
    room = room.get("room", room)
    return [SceneEntity.model_validate(e) for e in room["entities"]]

def load_file(name):
    return [SceneEntity.model_validate(e) for e in json.load(open(os.path.join(HERE, name)))]

def sofa_room():
    big = load_file("large-room.json")
    sofa = next(e for e in big if e.id == "sofa")
    def clone(id, w, d, h, x, z):
        return sofa.model_copy(update={"id": id, "label": "Sofa",
            "size": sofa.size.model_copy(update={"width": w, "depth": d, "height": h}),
            "position": sofa.position.model_copy(update={"x": x, "z": z})})
    out = [e.model_copy(update={"label": e.label.replace("_", " ").capitalize()}) for e in big]
    out = [e.model_copy(update={"label": "Sofa"}) if e.id == "sofa" else e for e in out]
    return out + [clone("sofa_2", 2.40, 0.95, 0.85, 0.0, 2.6), clone("sofa_3", 1.30, 0.80, 0.80, 2.4, -1.5)]

def objects(ents):
    return [e for e in ents if not SURFACES.match(e.id)]

def dist(a, b):
    return math.hypot(a.position.x - b.position.x, a.position.z - b.position.z)

def area(e):
    return e.size.width * e.size.depth

def best(items, key, margin, high=True):
    """The clear winner of items by key, or None when the runner-up is too close."""
    ranked = sorted(items, key=key, reverse=high)
    if len(ranked) < 2:
        return None
    a, b = key(ranked[0]), key(ranked[1])
    ok = (a >= b * margin) if high else (a * margin <= b)
    return ranked[0] if ok else None

def cases(ents):
    objs = objects(ents)
    groups = collections.defaultdict(list)
    for e in objs:
        groups[e.label.lower()].append(e)
    dup = {k: v for k, v in groups.items() if len(v) > 1}
    uniq = [v[0] for k, v in groups.items() if len(v) == 1]
    out = []
    def add(cat, said, want):
        out.append({"category": cat, "said": said, "want": want})
    # 1. A unique object by name.
    for e in uniq:
        n = e.label.lower()
        add("unique name", f"the {n} catches fire", e.id)
        add("unique name", f"set the {n} on fire", e.id)
    # 2. Duplicates told apart by size.
    for n, v in dup.items():
        for word in ("big", "biggest", "largest"):
            w = best(v, area, SIZE_MARGIN)
            if w: add("size word", f"the {word} {n} catches fire", w.id)
        for word in ("small", "smallest", "little"):
            w = best(v, area, SIZE_MARGIN, high=False)
            if w: add("size word", f"the {word} {n} catches fire", w.id)
        w = best(v, lambda e: e.size.height, SIZE_MARGIN)
        if w: add("size word", f"the tallest {n} catches fire", w.id)
        w = best(v, lambda e: e.size.height, SIZE_MARGIN, high=False)
        if w: add("size word", f"the lowest {n} catches fire", w.id)
    # 3. Duplicates told apart by a unique landmark beside them.
    for n, v in dup.items():
        for lm in uniq:
            w = best(v, lambda e: dist(e, lm), NEAR_MARGIN, high=False)
            if w:
                l = lm.label.lower()
                add("next to landmark", f"the {n} next to the {l} catches fire", w.id)
                add("next to landmark", f"the {n} by the {l} catches fire", w.id)
                add("nearest/furthest", f"the {n} nearest the {l} catches fire", w.id)
            f = best(v, lambda e: dist(e, lm), FAR_MARGIN)
            if f:
                add("nearest/furthest", f"the {n} furthest from the {lm.label.lower()} catches fire", f.id)
    # 4. A new object placed by a unique landmark.
    for lm in uniq:
        l = lm.label.lower()
        add("new object by landmark", f"a space heater next to the {l} catches fire", "new:" + lm.id)
        add("new object by landmark", f"a candle on the {l} catches fire", "new:" + lm.id)
    # 5. A new object placed by a duplicate named by size.
    for n, v in dup.items():
        w = best(v, area, SIZE_MARGIN)
        if w: add("new object by sized duplicate", f"a space heater next to the biggest {n} catches fire", "new:" + w.id)
        w = best(v, area, SIZE_MARGIN, high=False)
        if w: add("new object by sized duplicate", f"a space heater next to the smallest {n} catches fire", "new:" + w.id)
    # 6. A new object placed by a duplicate named by its landmark (two steps).
    for n, v in dup.items():
        for lm in uniq:
            w = best(v, lambda e: dist(e, lm), NEAR_MARGIN, high=False)
            if w:
                add("new object, two-step", f"a space heater next to the {n} by the {lm.label.lower()} catches fire", "new:" + w.id)
    # 7. A new object with no place.
    for thing in ("a candle", "a space heater", "a frying pan", "a power strip"):
        add("new object, no place", f"{thing} catches fire", "new:None")
    # 8. Only the type, though several are in the room: the right answer is to ask.
    for n in dup:
        add("ambiguous type only", f"the {n} catches fire", "ASK")
    # 9. Words about the speaker or pointing: no pose is sent, so it can't be known.
    for n in dup:
        for p in ("the {n} in front of me", "this {n}", "the {n} on my left", "the {n} behind me"):
            add("speaker-relative", p.format(n=n) + " catches fire", "ASK")
    return out

ROOMS = {"live (filmed living room)": load_live, "bedroom (filmed)": lambda: load_file("bedroom.json"),
         "living room (synthetic)": sofa_room}

planner = DrillPrompts.from_environment()
assert planner

def credit():
    k = os.environ["OPENROUTER_API_KEY"]
    d = json.load(urllib.request.urlopen(urllib.request.Request(
        "https://openrouter.ai/api/v1/key", headers={"Authorization": "Bearer " + k})))["data"]
    return d.get("limit_remaining")

def one(job):
    room, c, ents, i = job
    t = time.time()
    try:
        p = planner.plan(c["said"], ents)
        got = p.entity if p.kind == "room_object" else f"new:{p.near}"
    except Exception as exc:
        got = f"ERROR {type(exc).__name__}: {str(exc)[:100]}"
    return {"room": room, **c, "run": i, "got": got, "seconds": round(time.time() - t, 3)}

results = []
start_credit = credit()
print("credit at start", start_credit, flush=True)
for room, loader in ROOMS.items():
    ents = loader()
    cs = cases(ents)
    print(f"{room}: {len(objects(ents))} objects, {len(cs)} cases x {RUNS} runs", flush=True)
    left = credit()
    if left is not None and left < 0.005:
        print("stopping: credit nearly gone", left); break
    jobs = [(room, c, ents, i) for c in cs for i in range(RUNS)]
    with ThreadPoolExecutor(4) as pool:
        results += list(pool.map(one, jobs))
    json.dump({"start_credit": start_credit, "results": results}, open(OUT, "w"), indent=1)
time.sleep(10)
print("credit at end", credit())
print("done", len(results))
