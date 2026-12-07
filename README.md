# rubiks-cube-solver-01-run-20261206

A Rubik's Cube solver for a whole set of ten scrambled cubes in one run: `node main.ts` reads `/input/<id>/cube.txt`
and writes `/output/<id>/solution.txt`, one move string per instance, in the half-turn metric.

## How it answers

1. **Startup.** `min2phase.initFull()` builds the pruning tables by BFS (about half a second). No table ships in
   this repository, which keeps it small.
2. **Round 1 (every cube).** Each cube gets the same budget: `solution(facelets, 21, 2000, 2000)` - at most 21
   moves, 2000 probes. All ten are answered.
3. **Round 2 (the long ones).** The cubes still longer than 16 moves, longest first (ties by id), share 110,000
   probes in equal slices of 5000, looping round-robin until the budget is spent, each slice continuing that cube's own search with
   `next(probes, 1, 0)` and keeping a shorter answer only.
4. **Replay check.** Every answer is replayed on its cube with `cube.mjs` - the kit's checker model, byte for byte -
   before it is kept. A solution that does not leave the cube solved is never written.
5. **Fallback.** A cube the main solver could not answer within 22 verified moves is answered by the cubejs
   two-phase solver (`twophase.mjs`) at its first solution of at most 22 moves, replayed the same way.

The budget is counted in probes, never in seconds, and nothing reads the clock, the environment or the network:
two executions of the same set write the same bytes.

## Files

| file | what it is |
|---|---|
| `main.ts` | the entry point: read the set, solve it, write the answers |
| `solver.mjs` | this entry's driver: the budget, the two rounds, the replay check, the fallback |
| `min2phase.mjs` | Chen Shuang's min2phase, ported (MIT, Copyright (c) 2023 Chen Shuang) |
| `cube.mjs`, `twophase.mjs` | the kit's cubejs-derived cubie model and two-phase solver (MIT), see `NOTICE` |
| `LICENSE`, `NOTICE` | MIT licence and the attribution of every part |

## Local run

    mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

`node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process` grades it on the practice set.
