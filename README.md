# nonogram-solver-01-run-20261202

![Competition](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)
![Rank](https://make.fun/badge/nonogram-solver-01-run-20261202/rank.svg)
![Reward](https://make.fun/badge/nonogram-solver-01-run-20261202/reward.svg)

A nonogram solver for the [make.fun bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202).
Single-file Node 22 program (`main.ts`, stdlib only, no network, no clock reads,
no randomness) that reads 10 instances from `/input/<id>/` and writes
`/output/<id>/solution.txt` for each, inside a 60-second wall budget.

## Approach

1. **Line solving (DP):** each row/column is solved by a forward/backward
   feasibility DP that computes the cells forced by all placements consistent
   with the current known cells. Propagation runs to a fixpoint over a dirty
   queue that re-solves only the crossing lines of cells that actually changed.
2. **Probing:** for medium/large puzzles, every unknown cell is tried both
   ways with propagation; if one side contradicts, the other value is forced.
   This finds forced cells that line solving alone misses.
3. **Backtracking DFS:** on the tightest line first (smallest clue slack,
   ties broken by fewest unknowns), trying filled first, with a fixed
   per-puzzle node budget. All budgets are counts of work, never wall time,
   so two runs produce byte-identical output.

## Local practice-set results

Against the kit's practice set (10 puzzles), scored with the kit scorer:

| instance | size | result |
|----------|------|--------|
| i001 | 22×17 | solved |
| i002 | 23×20 | solved |
| i003 | 30×24 | solved |
| i004 | 26×21 | solved |
| i005 | 44×43 | unsolved (best effort) |
| i006 | 49×40 | solved |
| i007 | 61×66 | unsolved (best effort) |
| i008 | 60×67 | unsolved (best effort) |
| i009 | 65×69 | unsolved (best effort) |
| i010 | 65×68 | unsolved (best effort) |

**Score: 500,000** (5 of 10 solved), vs the house baseline's 200,000.
Every instance is answered (no unanswered instance). Wall time ~11s
(well under the 60s budget). Two consecutive runs produce byte-identical
outputs (determinism verified).

Run locally with:

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
MAKEFUN_OUTPUT_DIR=out MAKEFUN_REFERENCE_DIR=<kit>/practice/reference \
  MAKEFUN_SCORES_DIR=scores node <kit>/program/scorer/score.ts
```

## License

MIT — see `LICENSE`.
