"""Tables from eval_speaker.py's results (#375): speaker-relative accuracy, with and without the
server's own pick by side, asking back, and the earlier set again on the new code."""
import collections, json, statistics, sys

rows = json.load(open(sys.argv[1]))["results"]
if len(sys.argv) > 3 and sys.argv[2] == "--merge":
    # Speaker-relative trials run again (RELATIVE_ONLY=1) replace those of the full run.
    again = json.load(open(sys.argv[3]))["results"]
    rows = [r for r in rows if not r["category"].startswith("speaker-relative (")
            and r["category"] != "type only, with pose"] + again
NEW = ("speaker-relative (", "type only, with pose")
for r in rows:
    # Trials run again after a rate limit lost their set in the first runs of eval_speaker.py.
    if "set" not in r and not r["category"].startswith(NEW):
        r["set"] = "earlier, with pose" if r.get("speaker") else "earlier, no pose"
for r in rows:
    # No place was said: any new object is right, wherever it is put (as in the first evaluation).
    if r["category"] == "new object, no place" and r["got"].startswith("new:"):
        r["want"] = r["got"]


def pct(x):
    return "-" if x is None else f"{100 * x:.0f}%"


def summary(rs, key="got"):
    cases = collections.defaultdict(list)
    for r in rs:
        cases[(r["room"], r["said"], json.dumps(r.get("speaker")))].append(r)
    right = sum(r[key] == r["want"] for r in rs) / len(rs)
    same = sum(len({r[key] for r in v}) == 1 for v in cases.values()) / len(cases)
    return len(cases), len(rs), right, same


print("## Speaker-relative commands, live room, with the commander's pose\n")
print("| Side | Example | Cases | Trials | Final pick | Qwen alone | Asked back | Consistent |")
print("|---|---|---|---|---|---|---|---|")
relative = [r for r in rows if r["category"].startswith("speaker-relative (")]
for side in ("front", "behind", "left", "right"):
    rs = [r for r in relative if r["category"] == f"speaker-relative ({side})"]
    if not rs:
        continue
    n, t, right, same = summary(rs)
    _, _, qwen, _ = summary(rs, "qwen")
    asked = sum(r["got"] == "ASK" for r in rs) / len(rs)
    print(f"| {side} | \"{rs[0]['said']}\" | {n} | {t} | {pct(right)} | {pct(qwen)} | {pct(asked)} | {pct(same)} |")
n, t, right, same = summary(relative)
_, _, qwen, _ = summary(relative, "qwen")
asked = sum(r["got"] == "ASK" for r in relative) / len(relative)
print(f"| **all** | | {n} | {t} | {pct(right)} | {pct(qwen)} | {pct(asked)} | {pct(same)} |")
side_named = sum(r["side_said"] is not None for r in relative) / len(relative)
print(f"\nA side was read from the words in {pct(side_named)} of speaker-relative trials.")

print("\n## By phrasing\n")
print("| Phrase | Trials | Final pick |")
print("|---|---|---|")
by_phrase = collections.defaultdict(list)
for r in relative:
    words = r["said"]
    for kind in ("sofa", "table", "chair"):
        words = words.replace(kind, "{n}")
    by_phrase[words].append(r)
for words, rs in sorted(by_phrase.items()):
    print(f"| {words} | {len(rs)} | {pct(sum(r['got'] == r['want'] for r in rs) / len(rs))} |")

print("\n## Asking back\n")
print("| Set | Command type | Cases | Trials | Asked |")
print("|---|---|---|---|---|")
for set_name, cat in (("new", "type only, with pose"), ("earlier, with pose", "ambiguous type only"),
                      ("earlier, no pose", "ambiguous type only"), ("earlier, no pose", "speaker-relative")):
    rs = [r for r in rows if r["category"] == cat and r.get("set", "new") == set_name]
    if rs:
        n, t, _, _ = summary(rs)
        print(f"| {set_name} | {cat} | {n} | {t} | {pct(sum(r['got'] == 'ASK' for r in rs) / len(rs))} |")

print("\n## Earlier commands on the new code (asked back counted wrong)\n")
order = ["unique name", "size word", "next to landmark", "nearest/furthest", "new object by landmark",
         "new object by sized duplicate", "new object, two-step", "new object, no place"]
print("| Command type | No pose: acc. (asked) | With pose, live room: acc. (asked) |")
print("|---|---|---|")
for cat in order:
    cells = []
    for set_name in ("earlier, no pose", "earlier, with pose"):
        rs = [r for r in rows if r["category"] == cat and r.get("set") == set_name]
        if not rs:
            cells.append("-")
            continue
        n, t, right, _ = summary(rs)
        asked = sum(r["got"] == "ASK" for r in rs) / len(rs)
        cells.append(f"{pct(right)} ({pct(asked)}, n={n})")
    print(f"| {cat} | " + " | ".join(cells) + " |")
for set_name in ("earlier, no pose", "earlier, with pose"):
    rs = [r for r in rows if r.get("set") == set_name and r["want"] != "ASK"]
    print(f"\n{set_name}: {len(rs)} trials, accuracy {pct(sum(r['got'] == r['want'] for r in rs) / len(rs))}, "
          f"asked {pct(sum(r['got'] == 'ASK' for r in rs) / len(rs))}")

ok = [r["seconds"] for r in rows if not r["got"].startswith("ERROR")]
ok.sort()
print(f"\ntrials {len(rows)}, errors {sum(r['got'].startswith('ERROR') for r in rows)}, "
      f"latency median {statistics.median(ok):.2f} s, p95 {ok[int(0.95 * len(ok))]:.2f} s")

print("\n## Speaker-relative failures\n")
seen = set()
for r in relative:
    k = (r["said"], json.dumps(r["speaker"]))
    if r["got"] != r["want"] and k not in seen:
        seen.add(k)
        gots = collections.Counter(x["got"] for x in relative if (x["said"], json.dumps(x["speaker"])) == k)
        qwens = collections.Counter(f"{x['qwen']}/{x['side_said']}" for x in relative if (x["said"], json.dumps(x["speaker"])) == k)
        print(f"- {r['said']} at {r['speaker']}: want {r['want']}, got {dict(gots)}, qwen/side {dict(qwens)}")
