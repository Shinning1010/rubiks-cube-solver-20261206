// solver.mjs - this entry's own work: the probe-budgeted driver around the min2phase port (min2phase.mjs, MIT,
// Copyright (c) 2023 Chen Shuang), the replay check every answer has to pass, and the cubejs two-phase fallback
// (twophase.mjs, MIT, see NOTICE). Everything here is deterministic: the search is cut by counted probes only,
// never by the clock, and nothing reads the environment, the network or any file but the cube it is given.

import min2phase from './min2phase.mjs';
import { Cube, moveName, parseMoves } from './cube.mjs';
import { initTables, solve as twoPhaseSolve } from './twophase.mjs';

// ---------------------------------------------------------------- the budget (counts, never seconds)
// Round 1 gives every cube the same probe budget so that all ten are answered; round 2 hands the rest of the
// set's budget to the cubes that came out longest, longest first, in equal 5000-probe slices that loop round
// and round until the budget is spent or every cube is exhausted. A slice returns as soon as a shorter answer
// is found (probeMin = 1), so a cube that cannot improve stops burning its slice; the budget is charged only
// for the probes a slice really used (search.probe after the call), never for the whole slice. After every
// round the cubes are re-sorted by their current length, so a cube that just shortened drops behind the cubes
// still longest. A cube whose search is exhausted (a call that used zero probes) is never scheduled again.
// Both rounds depend on nothing but the cubes and these constants, so two executions write the same bytes.
export const MAX_DEPTH1 = 21; // round 1's depth bound, in half-turn metric moves
export const PROBE1 = 2000; // round 1: probes per cube
export const PROBE2_TOTAL = 110000; // round 2: probes for the whole set
export const STAGES = [5000]; // round 2's single slice size, in probes; the slices loop until the budget ends
export const STOP_AT = 17; // round 2 leaves a cube alone once it is this short (E4 A/B: 17 beat 16 by +712 mean)
export const MAX_MOVES = 22; // a longer answer is replaced by the fallback's

const TOKEN = /^[URFDLB][2']?$/;

/**
 * min2phase's answer (its move2str pads tokens, e.g. "U' L' B  R2 ") as single-space-separated tokens, or null
 * when it is an error ("Error 7", "Error 8", ...) or holds a token that is no move.
 */
export function normalize(raw) {
  if (typeof raw !== 'string') return null;
  const tokens = raw.trim().split(/\s+/).filter((t) => t.length > 0);
  for (const t of tokens) if (!TOKEN.test(t)) return null;
  return tokens.join(' ');
}

/** A solution's length in the half-turn metric (U2 counts one). */
export function moveCount(sol) {
  return sol === '' ? 0 : sol.split(' ').length;
}

/**
 * Replays the moves on the scrambled cube exactly as the checker does (cube.mjs is the kit's checker model,
 * byte for byte): true only when every token is a move and the cube ends solved.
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
let tablesReady = false;

/**
 * The house baseline's own solver: its first solution of at most 22 moves, which the baseline shows every cube of
 * a set has. Only a cube the main solver could not answer within 22 verified moves comes here; its answer is
 * replayed too, and a longer bound is tried only if 22 fails.
 */
export function fallback(facelets) {
  const cube = Cube.fromFacelets(facelets);
  if (cube === null) return null;
  if (!tablesReady) {
    initTables();
    tablesReady = true;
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
 * id -> solution string, every answer replayed before it is kept. `budget` only exists so the fault-injection
 * tests can starve the search on purpose; the graded run never passes it.
 */
export function solveSet(inputs, budget = {}) {
  const maxDepth1 = budget.maxDepth1 ?? MAX_DEPTH1;
  const probe1 = budget.probe1 ?? PROBE1;
  const probe2Total = budget.probe2Total ?? PROBE2_TOTAL;
  const stages = budget.stages ?? STAGES;
  const stopAt = budget.stopAt ?? STOP_AT;
  const maxMoves = budget.maxMoves ?? MAX_MOVES;

  min2phase.initFull(); // the pruning tables, built by BFS at startup: none ship in this repository

  // Round 1: every cube, same budget, in order. A cube keeps its answer only if it replays.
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

  // Round 2: the cubes still longer than stopAt, longest first (ties by id), share probe2Total in equal
  // slices of stages[0] probes, looping round and round until the budget is spent or every cube is done.
  // Each slice stops as soon as a shorter answer is found (probeMin = 1) and the budget is charged only for
  // the probes the slice really used (search.probe); a cube whose search is exhausted (zero probes used) is
  // never scheduled again. The order is rebuilt at the start of every round from the cubes' current lengths.
  // The loop always ends: each round either spends at least one probe or exhausts a cube (at most once each),
  // and the calls counter caps the rounds as a pure-count safety net, never by the clock.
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
      if (current === null || moveCount(current) <= stopAt) continue;
      const probes = Math.min(stages[0], remaining);
      const search = searches.get(id);
      let raw = null;
      let threw = false;
      try {
        raw = search.next(probes, 1, 0); // keep searching the same cube; stop at the first shorter answer
      } catch {
        raw = null;
        threw = true;
      }
      calls++;
      const used = search.probe; // the probes this call really used, never more than the slice
      remaining -= used;
      // A call that returns normally having used zero probes means this cube's enumeration is exhausted:
      // calling next() again would return the same answer for free, forever. Mark it and move on.
      if (used === 0 && !threw) {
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
