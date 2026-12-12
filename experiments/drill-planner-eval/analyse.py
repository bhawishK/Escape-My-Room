import json, sys, statistics, collections

data = json.load(open(sys.argv[1]))
rows = data["results"]
# No place was said: any new object is right, wherever it is put.
for r in rows:
    if r["category"] == "new object, no place" and r["got"].startswith("new:"):
        r["want"] = r["got"]
ORDER = ["unique name", "size word", "next to landmark", "nearest/furthest",
         "new object by landmark", "new object by sized duplicate", "new object, two-step",
         "new object, no place", "ambiguous type only", "speaker-relative"]
ROOMS = list(dict.fromkeys(r["room"] for r in rows))

def stats(rs):
    cases = collections.defaultdict(list)
    for r in rs:
        cases[(r["room"], r["said"])].append(r)
    ask = rs[0]["want"] == "ASK"
    correct = sum(r["got"] == r["want"] for r in rs)
    consistent = sum(len({r["got"] for r in v}) == 1 for v in cases.values())
    errors = sum(r["got"].startswith("ERROR") for r in rs)
    case_ok = sum(all(r["got"] == r["want"] for r in v) for v in cases.values())
    return {"cases": len(cases), "trials": len(rs), "acc": None if ask else correct / len(rs),
            "case_ok": None if ask else case_ok, "consistent": consistent / len(cases),
            "errors": errors, "ask": ask,
            "silent": sum(not r["got"].startswith("ERROR") for r in rs) / len(rs)}

def pct(x):
    return "—" if x is None else f"{100 * x:.0f}%"

by_cat = collections.defaultdict(list)
for r in rows:
    by_cat[r["category"]].append(r)

print("| Command type | Example | Cases | Trials | Accuracy | Cases always right | Consistent |" )
print("|---|---|---|---|---|---|---|")
for cat in ORDER:
    rs = by_cat.get(cat)
    if not rs: continue
    s = stats(rs)
    ex = rs[0]["said"]
    acc = pct(s["acc"]) if not s["ask"] else f"n/a (picked one silently {pct(s['silent'])})"
    ok = "—" if s["ask"] else f"{s['case_ok']}/{s['cases']}"
    print(f"| {cat} | \"{ex}\" | {s['cases']} | {s['trials']} | {acc} | {ok} | {pct(s['consistent'])} |")

print("\nPer room accuracy (resolvable categories only):")
print("| Category | " + " | ".join(ROOMS) + " |")
print("|---|" + "---|" * len(ROOMS))
for cat in ORDER:
    cells = []
    for room in ROOMS:
        rs = [r for r in by_cat.get(cat, []) if r["room"] == room]
        if not rs: cells.append("—"); continue
        s = stats(rs)
        cells.append("asks? no" if s["ask"] else f"{pct(s['acc'])} (n={s['cases']})")
    print(f"| {cat} | " + " | ".join(cells) + " |")

secs = [r["seconds"] for r in rows if not r["got"].startswith("ERROR")]
secs.sort()
print(f"\ntrials {len(rows)}, errors {sum(r['got'].startswith('ERROR') for r in rows)}")
print(f"latency median {statistics.median(secs):.2f} s, p95 {secs[int(0.95 * len(secs))]:.2f} s")
res = [r for r in rows if r["want"] != "ASK"]
print(f"overall resolvable accuracy {pct(sum(r['got'] == r['want'] for r in res) / len(res))} over {len(res)} trials")

print("\nFailures (case: want -> got):")
seen = set()
for r in rows:
    if r["want"] != "ASK" and r["got"] != r["want"] and (r["room"], r["said"]) not in seen:
        seen.add((r["room"], r["said"]))
        gots = collections.Counter(x["got"] for x in rows if x["room"] == r["room"] and x["said"] == r["said"])
        print(f"  [{r['room']}] {r['said']}: {r['want']} -> {dict(gots)}")
print("\nSpeaker-relative / ambiguous picks:")
for r in rows:
    if r["want"] == "ASK" and r["run"] == 0:
        gots = collections.Counter(x["got"] for x in rows if x["room"] == r["room"] and x["said"] == r["said"])
        print(f"  [{r['room']}] {r['said']}: {dict(gots)}")
