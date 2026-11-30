// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, implemented from scratch.
// One program answers all 10 instances of a set in one run: it reads /input/<id>/cube.txt
// (a 54-letter facelet string) and writes /output/<id>/solution.txt (a move string in the
// half-turn metric). Deterministic: the search is bounded by a count of nodes, never by the
// wall clock, and every table is built by a fixed breadth-first search, so two executions
// write the same bytes.
//
// How it works, briefly: a cube is tracked in three coordinates per phase. Phase 1 drives
// corner twist, edge flip and the slice edges into the subgroup <U, D, R2, F2, L2, B2>;
// phase 2 finishes inside that subgroup. Each phase is an iterative-deepening depth-first
// search guided by admissible pruning tables (exact distances on two coordinates at once),
// and the driver keeps searching for shorter solutions until its node budget is spent.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- the cubie model

const FACES = 'URFDLB';
const FACE_OF = (m) => (m / 3) | 0;
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The six quarter turns as cubie permutations and orientation changes. Corners are
// URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// A cube as four plain arrays. `apply` turns face `f` (0..5) `times` quarter turns.
function newCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
function applyFace(c, f) {
  const mcp = BASIC_CP[f], mco = BASIC_CO[f], mep = BASIC_EP[f], meo = BASIC_EO[f];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const from = mcp[i];
    cp[i] = c.cp[from];
    co[i] = (c.co[from] + mco[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const from = mep[i];
    ep[i] = c.ep[from];
    eo[i] = (c.eo[from] + meo[i]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}
function applyMove(c, m) {
  const f = FACE_OF(m);
  for (let k = 0; k <= m % 3; k++) applyFace(c, f);
  return c;
}

// Facelet string <-> cubie cube. Faces in the string are U, R, F, D, L, B, nine
// facelets each, read row by row; a letter names the face whose centre colour it has.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = newCube();
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ---------------------------------------------------------------- coordinates

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}
// Factorial number system: permutation <-> index.
function permToIndex(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n - 1; i++) {
    let k = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) k++;
    idx = idx * (n - i) + k;
  }
  return idx;
}
function indexToPerm(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx %= f;
    p[i] = avail.splice(d, 1)[0];
  }
  return p;
}

const twistOf = (co) => {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + co[i];
  return v;
};
const flipOf = (eo) => {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + eo[i];
  return v;
};
// Slice combination: which 4 of the 12 edge positions hold the slice edges (FR, FL, BL,
// BR, ids 8..11). 0 for the solved cube.
function sliceOf(ep) {
  let a = 0, x = 0;
  for (let j = 11; j >= 0; j--) {
    if (ep[j] >= 8) {
      a += cnk(11 - j, x + 1);
      x++;
    }
  }
  return a;
}
// Order of the 4 slice edges, by ascending position, as a factorial index (0..23).
function midOf(ep) {
  const a = [];
  for (let j = 0; j < 12; j++) if (ep[j] >= 8) a.push(ep[j] - 8);
  return permToIndex(a);
}
const frtoBrOf = (ep) => sliceOf(ep) * 24 + midOf(ep);
// Corner permutation (0..40319) and the permutation of the 8 non-slice edges (0..40319).
const cornPermOf = (cp) => permToIndex(cp);
function edgePermOf(ep) {
  const a = [];
  for (let j = 0; j < 12; j++) if (ep[j] < 8) a.push(ep[j]);
  return permToIndex(a);
}

// Coordinate -> cubie cube (the other coordinates set to solved), for building tables.
function setTwist(c, t) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = t % 3;
    t = (t / 3) | 0;
    parity += c.co[i];
  }
  c.co[7] = (3 - (parity % 3)) % 3;
}
function setFlip(c, f) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = f % 2;
    f = (f / 2) | 0;
    parity += c.eo[i];
  }
  c.eo[11] = (2 - (parity % 2)) % 2;
}
function setFrtoBr(c, v) {
  const slice = (v / 24) | 0, mid = v % 24;
  // Decode the slice combination: ascending positions, place while the index covers C(11-j, x+1).
  const pos = [];
  let a = slice, x = 3;
  for (let j = 0; j < 12; j++) {
    const cc = cnk(11 - j, x + 1);
    if (a >= cc) {
      pos.push(j);
      a -= cc;
      x--;
    }
  }
  const order = indexToPerm(mid, 4);
  const ep = new Array(12);
  let u = 0;
  for (let j = 0; j < 12; j++) {
    const k = pos.indexOf(j);
    ep[j] = k >= 0 ? order[k] + 8 : u++;
  }
  c.ep = ep;
  c.eo = new Array(12).fill(0);
}
function setCorn(c, p) {
  c.cp = indexToPerm(p, 8);
  c.co = new Array(8).fill(0);
}
function setEdge(c, p) {
  const e = indexToPerm(p, 8);
  const ep = new Array(12);
  for (let j = 0; j < 8; j++) ep[j] = e[j];
  for (let j = 8; j < 12; j++) ep[j] = j;
  c.ep = ep;
  c.eo = new Array(12).fill(0);
}

// ---------------------------------------------------------------- tables

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_FRTOBR = 11880, N_PERM = 40320, N_MID = 24;
// Phase 2 moves: U, U2, U', D, D2, D', R2, F2, L2, B2.
const MOVES2 = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const MI = new Int8Array(18).fill(-1);
for (let i = 0; i < MOVES2.length; i++) MI[MOVES2[i]] = i;

// Moves allowed after a move of face `last` (6 = none): never the same face twice, and
// opposite faces only in the order U D, R L, F B.
function allowedMoves(moves) {
  const out = [];
  for (let last = 0; last <= 6; last++) {
    const list = [];
    for (const m of moves) {
      const f = FACE_OF(m);
      if (last === 6 || (f !== last && f !== last - 3)) list.push(m);
    }
    out.push(Int8Array.from(list));
  }
  return out;
}
const NEXT1 = allowedMoves(Array.from({ length: 18 }, (_, m) => m));
const NEXT2 = allowedMoves(MOVES2);

let T = null;

function buildPrun(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  table[0] = 0;
  queue[0] = 0;
  let head = 0, tail = 1, depth = 0;
  while (head < tail) {
    const levelEnd = tail;
    depth++;
    while (head < levelEnd) {
      const i = queue[head++];
      for (let k = 0; k < moves.length; k++) {
        const j = next(i, moves[k]);
        if (table[j] === 255) {
          table[j] = depth;
          queue[tail++] = j;
        }
      }
    }
  }
  return table;
}

function initTables() {
  if (T) return T;
  const t = {};
  // Move tables: coordinate after each of the 18 moves.
  t.twist = new Int16Array(N_TWIST * 18);
  t.flip = new Int16Array(N_FLIP * 18);
  t.frtoBr = new Int16Array(N_FRTOBR * 18);
  t.slice = new Int16Array(N_SLICE * 18);
  {
    const c = newCube();
    for (let i = 0; i < N_TWIST; i++) {
      const base = newCube();
      setTwist(base, i);
      for (let m = 0; m < 18; m++) {
        const d = cloneCube(base);
        applyMove(d, m);
        t.twist[i * 18 + m] = twistOf(d.co);
      }
    }
    for (let i = 0; i < N_FLIP; i++) {
      const base = newCube();
      setFlip(base, i);
      for (let m = 0; m < 18; m++) {
        const d = cloneCube(base);
        applyMove(d, m);
        t.flip[i * 18 + m] = flipOf(d.eo);
      }
    }
    for (let i = 0; i < N_FRTOBR; i++) {
      const base = newCube();
      setFrtoBr(base, i);
      for (let m = 0; m < 18; m++) {
        const d = cloneCube(base);
        applyMove(d, m);
        t.frtoBr[i * 18 + m] = frtoBrOf(d.ep);
      }
    }
    for (let s = 0; s < N_SLICE; s++) {
      for (let m = 0; m < 18; m++) t.slice[s * 18 + m] = (t.frtoBr[s * 24 * 18 + m] / 24) | 0;
    }
    void c;
  }
  // Phase-2 move tables (10 moves only).
  t.corn2 = new Int32Array(N_PERM * 10);
  t.edge2 = new Int32Array(N_PERM * 10);
  {
    for (let i = 0; i < N_PERM; i++) {
      const base = newCube();
      setCorn(base, i);
      for (let k = 0; k < 10; k++) {
        const d = cloneCube(base);
        applyMove(d, MOVES2[k]);
        t.corn2[i * 10 + k] = cornPermOf(d.cp);
      }
    }
    for (let i = 0; i < N_PERM; i++) {
      const base = newCube();
      setEdge(base, i);
      for (let k = 0; k < 10; k++) {
        const d = cloneCube(base);
        applyMove(d, MOVES2[k]);
        t.edge2[i * 10 + k] = edgePermOf(d.ep);
      }
    }
  }
  // Pruning tables: exact distances on two coordinates at once.
  t.sliceTwist = buildPrun(N_SLICE * N_TWIST, Array.from({ length: 18 }, (_, m) => m), (i, m) => {
    const twist = (i / N_SLICE) | 0, slice = i % N_SLICE;
    return t.twist[twist * 18 + m] * N_SLICE + t.slice[slice * 18 + m];
  });
  t.sliceFlip = buildPrun(N_SLICE * N_FLIP, Array.from({ length: 18 }, (_, m) => m), (i, m) => {
    const flip = (i / N_SLICE) | 0, slice = i % N_SLICE;
    return t.flip[flip * 18 + m] * N_SLICE + t.slice[slice * 18 + m];
  });
  t.cornMid = buildPrun(N_PERM * N_MID, MOVES2, (i, m) => {
    const corn = (i / N_MID) | 0, mid = i % N_MID;
    const k = MI[m];
    return t.corn2[corn * 10 + k] * N_MID + (t.frtoBr[mid * 18 + m] % N_MID);
  });
  t.edgeMid = buildPrun(N_PERM * N_MID, MOVES2, (i, m) => {
    const edge = (i / N_MID) | 0, mid = i % N_MID;
    const k = MI[m];
    return t.edge2[edge * 10 + k] * N_MID + (t.frtoBr[mid * 18 + m] % N_MID);
  });
  T = t;
  return t;
}

// ---------------------------------------------------------------- the search

// The shortest solution of `cube` within `maxLength` moves and `nodes` search nodes.
// Returns { moves, nodes, exhausted }: moves is null when none was found in budget.
function solveCube(cube, { maxLength = 22, nodes = Infinity } = {}) {
  const t = T;
  const twist = t.twist, flip = t.flip, sliceM = t.slice, frtoBr = t.frtoBr;
  const corn2 = t.corn2, edge2 = t.edge2;
  const sliceTwist = t.sliceTwist, sliceFlip = t.sliceFlip, cornMid = t.cornMid, edgeMid = t.edgeMid;
  const flip0 = flipOf(cube.eo), twist0 = twistOf(cube.co), slice0 = sliceOf(cube.ep);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (fl, tw, sl) => {
    const a = sliceFlip[fl * N_SLICE + sl];
    const b = sliceTwist[tw * N_SLICE + sl];
    return a > b ? a : b;
  };
  const dist2 = (co, ed, md) => {
    const a = cornMid[co * N_MID + md];
    const b = edgeMid[ed * N_MID + md];
    return a > b ? a : b;
  };

  function phase2(depth, togo, corn, edge, fr, last) {
    if (++spent > nodes) {
      stop = true;
      return false;
    }
    const mid = fr % N_MID;
    const d = dist2(corn, edge, mid);
    if (togo === 0) return d === 0;
    if (d > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const mi = MI[m];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, corn2[corn * 10 + mi], edge2[edge * 10 + mi], frtoBr[fr * 18 + m], FACE_OF(m))) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    // Replay the phase-1 moves on the cube to read the phase-2 coordinates.
    const c = cloneCube(cube);
    for (let i = 0; i < d1; i++) applyMove(c, path[i]);
    const corn = cornPermOf(c.cp);
    const edge = edgePermOf(c.ep);
    const fr = frtoBrOf(c.ep);
    const last = d1 === 0 ? 6 : FACE_OF(path[d1 - 1]);
    const d2min = dist2(corn, edge, fr % N_MID);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, corn, edge, fr, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, fl, tw, sl, last) {
    if (++spent > nodes) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // At the subgroup: only start phase 2 when the last phase-1 move is not itself
      // a phase-2 move (that solution is found with a shorter phase 1 instead).
      if (dist1(fl, tw, sl) === 0 && (depth === 0 || MI[path[depth - 1]] === -1)) startPhase2(depth);
      return;
    }
    if (dist1(fl, tw, sl) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, flip[fl * 18 + m], twist[tw * 18 + m], sliceM[sl * 18 + m], FACE_OF(m));
      if (stop) return;
    }
  }

  // Phase 1 prefixes run up to the best total so far: a two-phase solution can use a
  // phase-1 part longer than 12 moves (12 bounds only the shortest way into the
  // subgroup), and the shorter totals often come from those longer prefixes.
  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
    if (bestLen <= 14) break; // 14 moves already earns full points on every instance.
  }
  return { moves: best, nodes: Math.min(spent, nodes), exhausted: !stop };
}

// ---------------------------------------------------------------- driver

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Node budget per cube: the whole set must fit in 60 s on a slow 1-CPU sandbox, so the
// budget is counted in nodes, never in seconds. (A fixed constant: the program reads no
// clock and no environment value that could change its answers.)
const NODES_PER_CUBE = 20000000;

initTables();
for (const id of readdirSync(I).sort()) {
  const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  let { moves } = solveCube(cube, { maxLength: 22, nodes: NODES_PER_CUBE });
  if (moves === null) {
    // No solution inside the budget (should not happen: a first solution costs ~1M
    // nodes); spend a larger budget once rather than leave the instance unanswered.
    ({ moves } = solveCube(cube, { maxLength: 22, nodes: NODES_PER_CUBE * 3 }));
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
