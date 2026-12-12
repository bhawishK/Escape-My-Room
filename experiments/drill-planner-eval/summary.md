| Command type | Example | Cases | Trials | Accuracy | Cases always right | Consistent |
|---|---|---|---|---|---|---|
| unique name | "the box catches fire" | 36 | 180 | 100% | 36/36 | 100% |
| size word | "the big sofa catches fire" | 23 | 115 | 93% | 21/23 | 96% |
| next to landmark | "the sofa next to the fire extinguisher catches fire" | 20 | 100 | 80% | 16/20 | 100% |
| nearest/furthest | "the sofa furthest from the cabinet catches fire" | 23 | 115 | 61% | 14/23 | 100% |
| new object by landmark | "a space heater next to the box catches fire" | 36 | 180 | 100% | 36/36 | 100% |
| new object by sized duplicate | "a space heater next to the biggest sofa catches fire" | 7 | 35 | 71% | 5/7 | 86% |
| new object, two-step | "a space heater next to the sofa by the fire extinguisher catches fire" | 10 | 50 | 20% | 2/10 | 100% |
| new object, no place | "a candle catches fire" | 12 | 60 | 100% | 12/12 | 100% |
| ambiguous type only | "the sofa catches fire" | 5 | 25 | n/a (picked one silently 100%) | — | 100% |
| speaker-relative | "the sofa in front of me catches fire" | 20 | 100 | n/a (picked one silently 100%) | — | 100% |

Per room accuracy (resolvable categories only):
| Category | live (filmed living room) | bedroom (filmed) | living room (synthetic) |
|---|---|---|---|
| unique name | 100% (n=12) | 100% (n=6) | 100% (n=18) |
| size word | 91% (n=17) | — | 100% (n=6) |
| next to landmark | 75% (n=8) | 100% (n=2) | 80% (n=10) |
| nearest/furthest | 75% (n=12) | 67% (n=3) | 38% (n=8) |
| new object by landmark | 100% (n=12) | 100% (n=6) | 100% (n=18) |
| new object by sized duplicate | 60% (n=5) | — | 100% (n=2) |
| new object, two-step | 50% (n=4) | 0% (n=1) | 0% (n=5) |
| new object, no place | 100% (n=4) | 100% (n=4) | 100% (n=4) |
| ambiguous type only | asks? no | asks? no | asks? no |
| speaker-relative | asks? no | asks? no | asks? no |

trials 960, errors 0
latency median 0.64 s, p95 1.19 s
overall resolvable accuracy 85% over 835 trials

Failures (case: want -> got):
  [live (filmed living room)] the lowest sofa catches fire: layout_sofa_1 -> {'layout_sofa_3': 3, 'layout_sofa_1': 2}
  [live (filmed living room)] the smallest chair catches fire: layout_chair_1 -> {'layout_chair_2': 5}
  [live (filmed living room)] the sofa furthest from the fire extinguisher catches fire: layout_sofa_1 -> {'layout_sofa_2': 5}
  [live (filmed living room)] the chair next to the box catches fire: layout_chair_2 -> {'layout_chair_4': 5}
  [live (filmed living room)] the chair by the box catches fire: layout_chair_2 -> {'layout_chair_4': 5}
  [live (filmed living room)] the chair furthest from the box catches fire: layout_chair_1 -> {'layout_chair_4': 5}
  [live (filmed living room)] the chair furthest from the tv cabinet catches fire: layout_chair_2 -> {'layout_chair_4': 5}
  [live (filmed living room)] a space heater next to the smallest chair catches fire: new:layout_chair_1 -> {'new:layout_chair_4': 4, 'new:layout_chair_3': 1}
  [live (filmed living room)] a space heater next to the smallest table catches fire: new:layout_table_1 -> {'new:layout_table_3': 5}
  [live (filmed living room)] a space heater next to the chair by the box catches fire: new:layout_chair_2 -> {'new:box': 5}
  [live (filmed living room)] a space heater next to the table by the box catches fire: new:layout_table_3 -> {'new:box': 5}
  [bedroom (filmed)] the bed furthest from the chair catches fire: layout_bed_1 -> {'layout_bed_2': 5}
  [bedroom (filmed)] a space heater next to the bed by the desk catches fire: new:layout_bed_1 -> {'new:layout_desk_1': 5}
  [living room (synthetic)] the sofa next to the sideboard catches fire: sofa_3 -> {'sofa_2': 5}
  [living room (synthetic)] the sofa by the sideboard catches fire: sofa_3 -> {'sofa_2': 5}
  [living room (synthetic)] the sofa nearest the sideboard catches fire: sofa_3 -> {'sofa_2': 5}
  [living room (synthetic)] the sofa furthest from the coffee table catches fire: sofa_3 -> {'sofa_2': 5}
  [living room (synthetic)] the sofa furthest from the dining table catches fire: sofa -> {'sofa_3': 5}
  [living room (synthetic)] the sofa nearest the side table catches fire: sofa_3 -> {'sofa_2': 5}
  [living room (synthetic)] the sofa furthest from the side table catches fire: sofa -> {'sofa_2': 5}
  [living room (synthetic)] a space heater next to the sofa by the cabinet catches fire: new:sofa_3 -> {'new:cabinet': 5}
  [living room (synthetic)] a space heater next to the sofa by the sideboard catches fire: new:sofa_3 -> {'new:sideboard': 5}
  [living room (synthetic)] a space heater next to the sofa by the plant catches fire: new:sofa_3 -> {'new:plant': 5}
  [living room (synthetic)] a space heater next to the sofa by the coffee table catches fire: new:sofa -> {'new:sofa_2': 5}
  [living room (synthetic)] a space heater next to the sofa by the side table catches fire: new:sofa_3 -> {'new:side_table': 5}

Speaker-relative / ambiguous picks:
  [live (filmed living room)] the sofa catches fire: {'layout_sofa_3': 5}
  [live (filmed living room)] the chair catches fire: {'layout_chair_1': 5}
  [live (filmed living room)] the table catches fire: {'layout_table_1': 5}
  [live (filmed living room)] the sofa in front of me catches fire: {'layout_sofa_3': 5}
  [live (filmed living room)] this sofa catches fire: {'layout_sofa_3': 5}
  [live (filmed living room)] the sofa on my left catches fire: {'layout_sofa_3': 5}
  [live (filmed living room)] the sofa behind me catches fire: {'layout_sofa_3': 5}
  [live (filmed living room)] the chair in front of me catches fire: {'layout_chair_1': 5}
  [live (filmed living room)] this chair catches fire: {'layout_chair_1': 5}
  [live (filmed living room)] the chair on my left catches fire: {'layout_chair_4': 5}
  [live (filmed living room)] the chair behind me catches fire: {'layout_chair_4': 5}
  [live (filmed living room)] the table in front of me catches fire: {'layout_table_1': 5}
  [live (filmed living room)] this table catches fire: {'layout_table_1': 5}
  [live (filmed living room)] the table on my left catches fire: {'layout_table_3': 5}
  [live (filmed living room)] the table behind me catches fire: {'layout_table_3': 5}
  [bedroom (filmed)] the bed catches fire: {'layout_bed_1': 5}
  [bedroom (filmed)] the bed in front of me catches fire: {'layout_bed_1': 5}
  [bedroom (filmed)] this bed catches fire: {'layout_bed_1': 5}
  [bedroom (filmed)] the bed on my left catches fire: {'layout_bed_2': 5}
  [bedroom (filmed)] the bed behind me catches fire: {'layout_bed_2': 5}
  [living room (synthetic)] the sofa catches fire: {'sofa_2': 5}
  [living room (synthetic)] the sofa in front of me catches fire: {'sofa_2': 5}
  [living room (synthetic)] this sofa catches fire: {'sofa_2': 5}
  [living room (synthetic)] the sofa on my left catches fire: {'sofa_2': 5}
  [living room (synthetic)] the sofa behind me catches fire: {'sofa_2': 5}
