// solver.mjs - this entry's own work: the probe-budgeted driver around the min2phase port (min2phase.mjs, MIT,
// Copyright (c) 2023 Chen Shuang), the replay check every answer has to pass, and the cubejs two-phase fallback
// (twophase.mjs, MIT, see NOTICE).
//
// Nothing in here reads the clock, the environment, the network or a random source: the search is cut by counted
// probes only, so two executions of the same set write the same bytes.

import min2phase from './min2phase.mjs';
import { Cube, moveName, parseMoves } from './cube.mjs';
import { initTables, solve as twoPhaseSolve } from './twophase.mjs';

// ---------------------------------------------------------------- the budget (probes, never seconds)
export const MAX_DEPTH1 = 21; // round 1's depth bound, in half-turn metric moves
export const PROBE1 = 2000; // round 1: the same probe budget for every cube of the set
export const PROBE2_TOTAL = 110000; // round 2: the probes the whole set shares
export const STAGES = [5000]; // round 2's one slice size, in probes; the slices loop until the budget is gone
export const STOP_AT = 17; // round 2 leaves a cube alone once its answer is this short or shorter
export const MAX_MOVES = 22; // a longer answer is replaced by the fallback's

const TOKEN = /^[URFDLB][2']?$/;

/**
 * min2phase answers with a padded move string ("U' L' B  R2 "); this is the same answer as single-space-separated
 * tokens, or null when it is an error ("Error 7", "Error 8", ...) or holds a token that is no move.
 */
export function normalize(raw) {
  if (typeof raw !== 'string') return null;
  const tokens = raw.trim().split(/\s+/).filter((t) => t !== '');
  for (const t of tokens) if (!TOKEN.test(t)) return null;
  return tokens.join(' ');
}

/** A solution's length in the half-turn metric (U2 counts one move, like U and U'). */
export function moveCount(sol) {
  return sol === '' ? 0 : sol.split(' ').length;
}

/**
 * Replays the moves on the scrambled cube exactly as the checker does (cube.mjs is the kit's checker model, byte for
 * byte): true only when every token is a move and the cube ends solved.
 */
export function verify(facelets, sol) {
  if (typeof sol !== 'string') return false;
  const moves = parseMoves(sol);
  if (moves === null) return false;
  const cube = Cube.fromFacelets(facelets);
  if (cube === null) return false;
  return cube.apply(moves).isSolved();
}

// ---------------------------------------------------------------- fallback (cubejs two-phase, first solution)
let tablesBuilt = false;

/**
 * The house baseline's own solver: its first solution of at most 22 moves, which the baseline shows every cube of a
 * set has. Only a cube the main solver could not answer within MAX_MOVES verified moves comes here; its answer is
 * replayed too, and a longer bound is tried only if 22 fails.
 */
export function fallback(facelets) {
  const cube = Cube.fromFacelets(facelets);
  if (cube === null) return null;
  if (!tablesBuilt) {
    initTables();
    tablesBuilt = true;
  }
  for (const maxLength of [22, 25, 30]) {
    let moves = null;
    try {
      moves = twoPhaseSolve(cube, { maxLength, first: true }).moves;
    } catch {
      moves = null;
    }
    if (!moves) continue;
    const sol = moves.map(moveName).join(' ');
    if (verify(facelets, sol)) return sol;
  }
  return null;
}

// ---------------------------------------------------------------- the set
/**
 * Solves a whole set: inputs is [{id, facelets}] in the order they are answered (i001 ... i010). Returns a Map
 * id -> solution string; every answer was replayed on its cube before it was kept.
 *
 * `budget` exists only so the fault-injection tests can starve the search on purpose; the graded run never passes it.
 */
export function solveSet(inputs, budget = {}) {
  const maxDepth1 = budget.maxDepth1 ?? MAX_DEPTH1;
  const probe1 = budget.probe1 ?? PROBE1;
  const probe2Total = budget.probe2Total ?? PROBE2_TOTAL;
  const stages = budget.stages ?? STAGES;
  const stopAt = budget.stopAt ?? STOP_AT;
  const maxMoves = budget.maxMoves ?? MAX_MOVES;

  min2phase.initFull(); // the pruning tables, built by BFS at startup: none ship in this repository

  // Round 1: every cube, in order, with the same budget and no early exit (probeMin = probeMax), so each one burns
  // its whole slice looking for the shortest first answer. A cube keeps that answer only if it replays.
  const best = new Map();
  const searches = new Map();
  for (const { id, facelets } of inputs) {
    const search = new min2phase.Search();
    searches.set(id, search);
    let sol = null;
    try {
      sol = normalize(search.solution(facelets, maxDepth1, probe1, probe1));
    } catch {
      sol = null;
    }
    best.set(id, sol !== null && verify(facelets, sol) ? sol : null);
  }

  // Round 2: the cubes still longer than stopAt share probe2Total in slices of stages[0] probes, longest first
  // (ties by id), looping round after round until the budget is spent or no cube is left to schedule. The order is
  // rebuilt at the top of every round from the cubes' current lengths, so a cube that just got shorter drops behind
  // the ones still long. Each slice continues that cube's own search and returns as soon as it finds a shorter
  // answer (probeMin = 1); the budget is charged for the probes the slice really used (search.probe after the call),
  // never for the whole slice. A call that used no probe at all means the cube's enumeration is exhausted - calling
  // next() again would hand back the same answer for free, forever - so that cube is never scheduled again.
  //
  // The loop always ends: every call either uses at least one probe (remaining strictly decreases) or exhausts a
  // cube (which can happen once per cube), and `calls` caps the number of calls as a pure-count safety net. No clock.
  const exhausted = new Set();
  let remaining = probe2Total;
  let calls = 0;
  while (remaining > 0 && calls < 10000) {
    const order = inputs
      .filter(({ id }) => best.get(id) !== null && moveCount(best.get(id)) > stopAt && !exhausted.has(id))
      .sort((a, b) => moveCount(best.get(b.id)) - moveCount(best.get(a.id)) || (a.id < b.id ? -1 : 1));
    if (order.length === 0) break;
    for (const { id, facelets } of order) {
      if (remaining <= 0) break;
      const current = best.get(id);
      const search = searches.get(id);
      const probes = Math.min(stages[0], remaining);
      let raw = null;
      try {
        raw = search.next(probes, 1, 0); // same cube, same enumeration: stop at the first shorter answer
      } catch {
        raw = null;
      }
      calls++;
      const used = search.probe; // what this call really spent, never more than the slice
      remaining -= used;
      if (used === 0) {
        exhausted.add(id);
        continue;
      }
      const sol = normalize(raw);
      if (sol !== null && moveCount(sol) < moveCount(current) && verify(facelets, sol)) best.set(id, sol);
    }
  }

  // The fallback answers whatever is still missing or too long; no cube is ever left without an answer.
  const answers = new Map();
  for (const { id, facelets } of inputs) {
    let sol = best.get(id);
    if (sol === null || moveCount(sol) > maxMoves) {
      const alt = fallback(facelets);
      if (alt !== null) sol = alt;
    }
    answers.set(id, sol ?? '');
  }
  return answers;
}
