# Speaker-relative drill commands (#375): evaluation on the live room

Run 2026-12-12 on the GPU server against this branch's backend, model qwen/qwen3-vl-8b-instruct,
5 trials per command (`eval_speaker.py`, analysed by `analyse_speaker.py results-375.json --merge
results-375-relative.json`). Speaker-relative commands were generated at standing places 0.5 m
apart in the live room, facing four ways, and kept only when the answer is clear: the target
within 30 degrees of the side's middle, and any other object of its kind at least 55 degrees off
it or 1.5 times further away. So 100% here says the side is read and the object found on it
reliably in clear cases; it says nothing about objects near a side's edge, where the planner asks
back if two fit. "Qwen alone" is the object Qwen named before the server's pick by side.
`results-375-v1.json` is the first version (Qwen named the side and chose to ask), kept for the
comparison: it never asked and lowered the earlier commands' accuracy.

## Speaker-relative commands, live room, with the commander's pose

| Side | Example | Cases | Trials | Final pick | Qwen alone | Asked back | Consistent |
|---|---|---|---|---|---|---|---|
| front | "the sofa in front of me catches fire" | 18 | 90 | 100% | 72% | 0% | 100% |
| behind | "the chair behind me catches fire" | 18 | 90 | 100% | 83% | 0% | 100% |
| left | "the table on my left catches fire" | 18 | 90 | 100% | 90% | 0% | 100% |
| right | "put the chair right to me on fire" | 18 | 90 | 100% | 79% | 0% | 100% |
| **all** | | 72 | 360 | 100% | 81% | 0% | 100% |

A side was read from the words in 100% of speaker-relative trials.

## By phrasing

| Phrase | Trials | Final pick |
|---|---|---|
| put the {n} behind me on fire | 15 | 100% |
| put the {n} in front of me on fire | 30 | 100% |
| put the {n} left to me on fire | 20 | 100% |
| put the {n} on fire in front of me | 30 | 100% |
| put the {n} right to me on fire | 30 | 100% |
| set fire to the {n} behind me | 40 | 100% |
| set the {n} to my left on fire | 45 | 100% |
| set the {n} to my right on fire | 30 | 100% |
| the {n} behind me catches fire | 35 | 100% |
| the {n} in front of me catches fire | 30 | 100% |
| the {n} on my left catches fire | 25 | 100% |
| the {n} on my right catches fire | 30 | 100% |

## Asking back

| Set | Command type | Cases | Trials | Asked |
|---|---|---|---|---|
| new | type only, with pose | 9 | 45 | 100% |
| earlier, with pose | ambiguous type only | 3 | 15 | 100% |
| earlier, no pose | ambiguous type only | 5 | 25 | 100% |
| earlier, no pose | speaker-relative | 20 | 100 | 25% |

## Earlier commands on the new code (asked back counted wrong)

| Command type | No pose: acc. (asked) | With pose, live room: acc. (asked) |
|---|---|---|
| unique name | 100% (0%, n=36) | 100% (0%, n=12) |
| size word | 93% (0%, n=23) | 88% (0%, n=17) |
| next to landmark | 80% (0%, n=20) | 75% (0%, n=8) |
| nearest/furthest | 61% (0%, n=23) | 75% (0%, n=12) |
| new object by landmark | 100% (0%, n=36) | 100% (0%, n=12) |
| new object by sized duplicate | 71% (0%, n=7) | 60% (0%, n=5) |
| new object, two-step | 20% (0%, n=10) | 50% (0%, n=4) |
| new object, no place | 100% (0%, n=12) | 100% (0%, n=4) |

earlier, no pose: 835 trials, accuracy 85%, asked 0%

earlier, with pose: 370 trials, accuracy 85%, asked 0%

trials 1750, errors 0, latency median 0.97 s, p95 2.15 s

## Speaker-relative failures

