[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/gy-builds/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/gy-builds/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

# Rubik's Cube solver

A from-scratch implementation of Herbert Kociemba's two-phase algorithm for
[make.fun's Rubik's Cube solver bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129).

One program, `main.ts`, answers all 10 instances of a set in a single run: it reads
`/input/<id>/cube.txt` (a 54-letter facelet string) and writes
`/output/<id>/solution.txt` (a move string in the half-turn metric).

## How it works

A cube is tracked in three coordinates per phase. Phase 1 drives corner twist, edge
flip and the slice edges into the subgroup `<U, D, R2, F2, L2, B2>`; phase 2 finishes
inside that subgroup. Each phase is an iterative-deepening depth-first search guided by
admissible pruning tables (exact distances on two coordinates at once), and the driver
keeps searching for shorter solutions until its node budget is spent. The search is
bounded by a count of nodes, never by the wall clock, and every table is built by a
fixed breadth-first search, so two executions write the same bytes.

## Local result (practice set)

Score **658,015** out of 1,000,000, against the house baseline's **564,967**.
Solutions: 16, 21, 20, 21, 19, 20, 20, 19, 20, 20 moves. Runs in about 11 s on this
machine, inside the 60 s budget for the whole set.

Run it locally on the practice set:

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```
