// rubiks-cube-solver-01-run-20261206: answers every instance of a set in one run.
//
//   node main.ts                 reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
//   MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR   the local driver's stand-ins for those mounts
//
// The solving itself is solver.mjs: min2phase (MIT, Copyright (c) 2023 Chen Shuang) searched under a fixed budget
// of counted probes, every answer replayed on the cube before it is written, and the cubejs two-phase solver as
// the fallback. See README.md, LICENSE and NOTICE.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { solveSet } from './solver.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ids = readdirSync(I, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

const inputs = [];
for (const id of ids) {
  let facelets = '';
  try {
    facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  } catch {
    facelets = ''; // an instance with no cube gets an empty answer, never a crashed run
  }
  inputs.push({ id, facelets });
}

const answers = solveSet(inputs);

for (const { id } of inputs) {
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), `${answers.get(id) ?? ''}\n`);
}
