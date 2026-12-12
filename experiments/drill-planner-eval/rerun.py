"""One-off for the first evaluation (#232's baseline, 2026-12-12): runs again, one at a time, the
trials of /tmp/drill-eval/results.json on the GPU server that OpenRouter rate-limited, using
eval.py's loaders and cases."""
import json, sys, time
src = open("/tmp/drill-eval/eval.py").read(); src = src[:src.index("results = []")]
sys.argv = ["x", "/dev/null"]; g = {"__file__": "/tmp/drill-eval/eval.py", "__name__": "x"}; exec(src, g)
data = json.load(open("/tmp/drill-eval/results.json"))
rooms = {name: loader() for name, loader in g["ROOMS"].items()}
fixed = 0
for i, r in enumerate(data["results"]):
    if r["got"].startswith("ERROR"):
        for attempt in range(5):
            time.sleep(3)
            c = {k: r[k] for k in ("category", "said", "want")}
            new = g["one"]((r["room"], c, rooms[r["room"]], r["run"]))
            if not new["got"].startswith("ERROR"):
                break
        data["results"][i] = new; fixed += not new["got"].startswith("ERROR")
        print(r["room"], "|", r["said"], "->", new["got"], flush=True)
json.dump(data, open("/tmp/drill-eval/results.json", "w"), indent=1)
print("fixed", fixed)
