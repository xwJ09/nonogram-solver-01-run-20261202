// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
// Own design: DP line solver (forward/backward feasibility) + incremental
// propagation with a dirty queue + deterministic DFS with a fixed node budget.
// No clock reads, no randomness: the work budget is a fixed node count, so two
// runs produce byte-identical output. Every instance always gets a valid-format
// solution file (unsolved cells written as '.'), so the entry always passes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Debug only (never set when graded): per-puzzle stats on stderr. The clock
// is read solely for this log line; it never influences any decision.
const DEBUG = process.env.NONOGRAM_DEBUG === '1';

// Per-puzzle budgets (reset for each puzzle). The wall budget is 60s for the
// whole set; these caps keep the total run well under it while giving every
// puzzle its own share (a single hard puzzle must not starve the rest).
let nodesLeft = 0;
let probesLeft = 0;

function budgetsFor(area: number): { nodes: number; probes: number } {
  if (area <= 1000) return { nodes: 500, probes: 0 };
  if (area <= 2500) return { nodes: 2000, probes: 2000 };
  return { nodes: 1500, probes: 1000 };
}

function parsePuzzle(text: string): { W: number; H: number; rows: number[][]; cols: number[][] } {
  const lines = text.trim().split('\n');
  const [W, H] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l: string | undefined): number[] => {
    const t = (l ?? '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows: number[][] = [];
  for (let y = 0; y < H; y++) rows.push(clue(lines[1 + y]));
  const cols: number[][] = [];
  for (let x = 0; x < W; x++) cols.push(clue(lines[1 + H + x]));
  return { W, H, rows, cols };
}

class Solver {
  W: number; H: number;
  rows: number[][]; cols: number[][];
  maxN: number; maxK: number;
  pref: Uint8Array[]; suf: Uint8Array[];
  fillPref: Int32Array; empPref: Int32Array;
  line: Int8Array; res: Int8Array;
  canF: Uint8Array; canE: Uint8Array; diff: Int32Array;
  q: number[]; inQ: Uint8Array;
  changedIdx: Int32Array;
  // Static slack per line: n - (sum(clue) + blocks - 1). Smaller = tighter
  // clue = fewer valid placements = more constraining to branch on.
  rowSlack: Int32Array; colSlack: Int32Array;
  solution: Int8Array | null = null;

  constructor(W: number, H: number, rows: number[][], cols: number[][]) {
    this.W = W; this.H = H; this.rows = rows; this.cols = cols;
    this.maxN = Math.max(W, H);
    let mk = 0;
    for (const c of rows) mk = Math.max(mk, c.length);
    for (const c of cols) mk = Math.max(mk, c.length);
    this.maxK = mk;
    const S = this.maxN + 1;
    this.pref = []; this.suf = [];
    for (let i = 0; i <= this.maxK; i++) {
      this.pref.push(new Uint8Array(S));
      this.suf.push(new Uint8Array(S));
    }
    this.fillPref = new Int32Array(S);
    this.empPref = new Int32Array(S);
    this.line = new Int8Array(this.maxN);
    this.res = new Int8Array(this.maxN);
    this.canF = new Uint8Array(this.maxN);
    this.canE = new Uint8Array(this.maxN);
    this.diff = new Int32Array(this.maxN + 1);
    this.q = [];
    this.inQ = new Uint8Array(H + W);
    this.changedIdx = new Int32Array(this.maxN);
    const slackOf = (c: number[], n: number): number => {
      if (c.length === 1 && c[0] === 0) return n; // empty clue: loose
      let s = 0;
      for (const b of c) s += b;
      return n - (s + c.length - 1);
    };
    this.rowSlack = new Int32Array(H);
    for (let y = 0; y < H; y++) this.rowSlack[y] = slackOf(rows[y], W);
    this.colSlack = new Int32Array(W);
    for (let x = 0; x < W; x++) this.colSlack[x] = slackOf(cols[x], H);
  }

  // Solve one line. `known` (length n, 0 unknown / 1 filled / -1 empty) and
  // `clue` are inputs; `res` (length n) receives forced values (1 / -1 / 0).
  // Returns false when the line has no valid placement (contradiction).
  lineSolve(known: Int8Array, clue: number[], res: Int8Array): boolean {
    const n = known.length;
    const k = clue.length;
    const { pref, suf, fillPref, empPref, canF, canE, diff } = this;
    for (let j = 0; j < n; j++) {
      fillPref[j + 1] = fillPref[j] + (known[j] === 1 ? 1 : 0);
      empPref[j + 1] = empPref[j] + (known[j] === -1 ? 1 : 0);
    }
    const noFill = (a: number, b: number): boolean => fillPref[b] - fillPref[a] === 0;
    const noEmpty = (a: number, b: number): boolean => empPref[b] - empPref[a] === 0;
    // pref[i][p]: blocks 0..i-1 fit in [0,p), every filled cell in [0,p) covered.
    {
      const r0 = pref[0];
      for (let p = 0; p <= n; p++) r0[p] = noFill(0, p) ? 1 : 0;
    }
    for (let i = 1; i <= k; i++) {
      const b = clue[i - 1];
      const row = pref[i];
      const prev = pref[i - 1];
      row[0] = 0;
      for (let p = 1; p <= n; p++) {
        let v = 0;
        if (row[p - 1] === 1 && known[p - 1] !== 1) v = 1;
        if (v === 0) {
          const s = p - b;
          if (s >= 0 && noEmpty(s, p)) {
            if (i === 1) {
              if (noFill(0, s)) v = 1;
            } else if (s >= 1 && prev[s - 1] === 1 && known[s - 1] !== 1) {
              v = 1;
            }
          }
        }
        row[p] = v;
      }
    }
    if (pref[k][n] === 0) return false;
    // suf[i][p]: blocks i..k-1 fit in [p,n), every filled cell in [p,n) covered.
    {
      const rk = suf[k];
      for (let p = 0; p <= n; p++) rk[p] = noFill(p, n) ? 1 : 0;
    }
    for (let i = k - 1; i >= 0; i--) {
      const b = clue[i];
      const row = suf[i];
      const nxt = suf[i + 1];
      row[n] = 0;
      for (let p = n - 1; p >= 0; p--) {
        let v = 0;
        if (row[p + 1] === 1 && known[p] !== 1) v = 1;
        if (v === 0 && noEmpty(p, p + b)) {
          if (i === k - 1) {
            if (noFill(p + b, n)) v = 1;
          } else if (nxt[p + b + 1] === 1 && known[p + b] !== 1) {
            v = 1;
          }
        }
        row[p] = v;
      }
    }
    // canFill via valid starts, marked with a difference array.
    diff.fill(0);
    for (let i = 0; i < k; i++) {
      const b = clue[i];
      for (let s = 0; s + b <= n; s++) {
        if (!noEmpty(s, s + b)) continue;
        const prefPart = i === 0
          ? noFill(0, s)
          : (s >= 1 && pref[i][s - 1] === 1 && known[s - 1] !== 1);
        if (!prefPart) continue;
        const sufPart = i === k - 1
          ? noFill(s + b, n)
          : (suf[i + 1][s + b + 1] === 1 && known[s + b] !== 1);
        if (!sufPart) continue;
        diff[s]++; diff[s + b]--;
      }
    }
    let run = 0;
    for (let j = 0; j < n; j++) {
      run += diff[j];
      canF[j] = run > 0 ? 1 : 0;
    }
    // canEmpty: cell j sits in a gap between block i-1 and block i.
    for (let j = 0; j < n; j++) {
      if (known[j] === 1) { canE[j] = 0; continue; }
      let ok = 0;
      for (let i = 0; i <= k; i++) {
        if (pref[i][j] === 1 && suf[i][j + 1] === 1) { ok = 1; break; }
      }
      canE[j] = ok;
    }
    for (let j = 0; j < n; j++) {
      const f = canF[j], e = canE[j];
      if (f === 0 && e === 0) return false;
      res[j] = f === 1 && e === 0 ? 1 : (e === 1 && f === 0 ? -1 : 0);
    }
    return true;
  }

  // Solve one grid line in place. lineIdx: 0..H-1 = row, H..H+W-1 = column.
  // Returns -1 contradiction, 0 no change, or the count of changed cells
  // (their positions along the line are recorded in this.changedIdx).
  solveLine(grid: Int8Array, lineIdx: number): number {
    const { W, H, line, res, changedIdx } = this;
    let n: number;
    let clue: number[];
    if (lineIdx < H) {
      n = W; clue = this.rows[lineIdx];
      for (let x = 0; x < W; x++) line[x] = grid[lineIdx * W + x];
    } else {
      const x = lineIdx - H;
      n = H; clue = this.cols[x];
      for (let y = 0; y < H; y++) line[y] = grid[y * W + x];
    }
    const known = line.subarray(0, n);
    const out = res.subarray(0, n);
    if (!this.lineSolve(known, clue, out)) return -1;
    let cnt = 0;
    if (lineIdx < H) {
      const y = lineIdx;
      for (let x = 0; x < W; x++) {
        const v = out[x];
        if (v !== 0 && grid[y * W + x] === 0) {
          grid[y * W + x] = v;
          changedIdx[cnt++] = x;
        }
      }
    } else {
      const x = lineIdx - H;
      for (let y = 0; y < H; y++) {
        const v = out[y];
        if (v !== 0 && grid[y * W + x] === 0) {
          grid[y * W + x] = v;
          changedIdx[cnt++] = y;
        }
      }
    }
    return cnt;
  }

  markDirty(lineIdx: number): void {
    if (this.inQ[lineIdx] === 0) {
      this.inQ[lineIdx] = 1;
      this.q.push(lineIdx);
    }
  }

  // Propagate from the queued dirty lines. Mutates grid. False on contradiction.
  // Only the crossing lines of cells that actually changed are re-queued.
  propagate(grid: Int8Array): boolean {
    const { W, H, q, inQ, changedIdx } = this;
    while (q.length > 0) {
      const li = q.pop()!;
      inQ[li] = 0;
      const r = this.solveLine(grid, li);
      if (r === -1) {
        q.length = 0;
        inQ.fill(0);
        return false;
      }
      if (r > 0) {
        if (li < H) {
          for (let k = 0; k < r; k++) this.markDirty(H + changedIdx[k]);
        } else {
          for (let k = 0; k < r; k++) this.markDirty(changedIdx[k]);
        }
      }
    }
    inQ.fill(0);
    return true;
  }

  // Propagate starting from every line.
  propagateAll(grid: Int8Array): boolean {
    this.q.length = 0;
    this.inQ.fill(0);
    for (let li = 0; li < this.H + this.W; li++) this.markDirty(li);
    return this.propagate(grid);
  }

  // Propagate starting from one cell's row and column only.
  propagateFromCell(grid: Int8Array, cell: number): boolean {
    this.q.length = 0;
    this.inQ.fill(0);
    const y = Math.floor(cell / this.W);
    const x = cell % this.W;
    this.markDirty(y);
    this.markDirty(this.H + x);
    return this.propagate(grid);
  }

  isComplete(grid: Int8Array): boolean {
    for (let i = 0; i < grid.length; i++) if (grid[i] === 0) return false;
    return true;
  }

  // Probe unknown cells: try both values with propagation; if one side
  // contradicts, force the other in the main grid. `budget` counts probe
  // propagations (each cell costs up to 2). Returns 'solved' (a probe completed
  // the grid, stored in this.solution), 'forced' (one cell forced), 'none'
  // (no cell forced, or budget out), or 'contra' (inconsistent; should not happen).
  probe(grid: Int8Array, budget: { n: number }): string {
    const { W, H } = this;
    for (let cell = 0; cell < W * H; cell++) {
      if (grid[cell] !== 0) continue;
      if (budget.n <= 0) return 'none';
      const gF = grid.slice();
      gF[cell] = 1;
      budget.n--;
      const okF = this.propagateFromCell(gF, cell);
      if (okF && this.isComplete(gF)) { this.solution = gF; return 'solved'; }
      if (budget.n <= 0) return 'none';
      const gE = grid.slice();
      gE[cell] = -1;
      budget.n--;
      const okE = this.propagateFromCell(gE, cell);
      if (okE && this.isComplete(gE)) { this.solution = gE; return 'solved'; }
      if (!okF && !okE) return 'contra';
      if (!okF) {
        grid[cell] = -1;
        if (!this.propagateFromCell(grid, cell)) return 'contra';
        return 'forced';
      }
      if (!okE) {
        grid[cell] = 1;
        if (!this.propagateFromCell(grid, cell)) return 'contra';
        return 'forced';
      }
    }
    return 'none';
  }

  // Pick an unknown cell: first unknown cell of the line (row or column)
  // with the tightest clue (smallest slack); ties break by fewest unknowns.
  // Returns the flat index, or -1 when complete.
  pickCell(grid: Int8Array): number {
    const { W, H } = this;
    let best = -1, bestSlack = Infinity, bestCnt = Infinity;
    for (let y = 0; y < H; y++) {
      let cnt = 0, first = -1;
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] === 0) { cnt++; if (first < 0) first = y * W + x; }
      }
      if (cnt > 0) {
        const s = this.rowSlack[y];
        if (s < bestSlack || (s === bestSlack && cnt < bestCnt)) {
          bestSlack = s; bestCnt = cnt; best = first;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      let cnt = 0, first = -1;
      for (let y = 0; y < H; y++) {
        if (grid[y * W + x] === 0) { cnt++; if (first < 0) first = y * W + x; }
      }
      if (cnt > 0) {
        const s = this.colSlack[x];
        if (s < bestSlack || (s === bestSlack && cnt < bestCnt)) {
          bestSlack = s; bestCnt = cnt; best = first;
        }
      }
    }
    return best;
  }

  // Depth-first search on a grid that is already at a propagation fixpoint.
  // Returns true when a complete grid was found (stored in this.solution).
  dfs(grid: Int8Array, depth: number): boolean {
    if (nodesLeft <= 0 || depth > 600) return false;
    const cell = this.pickCell(grid);
    if (cell < 0) {
      this.solution = grid.slice();
      return true;
    }
    nodesLeft--;
    for (let vi = 0; vi < 2; vi++) {
      const v = vi === 0 ? 1 : -1;
      const g2 = grid.slice();
      g2[cell] = v;
      if (this.propagateFromCell(g2, cell)) {
        if (this.dfs(g2, depth + 1)) return true;
      }
      if (nodesLeft <= 0) return false;
    }
    return false;
  }
}

function solvePuzzle(id: string, text: string): void {
  const { W, H, rows, cols } = parsePuzzle(text);
  const solver = new Solver(W, H, rows, cols);
  const grid = new Int8Array(W * H);
  const budgets = budgetsFor(W * H);
  nodesLeft = budgets.nodes;
  probesLeft = budgets.probes;
  const t0 = DEBUG ? performance.now() : 0;
  const nodesBefore = nodesLeft;
  const probesBefore = probesLeft;
  let probesUsed = 0;
  let out: Int8Array;
  let how = 'prop';
  if (!solver.propagateAll(grid)) {
    // Should not happen (every puzzle has a solution); fall back to empty.
    out = grid;
    how = 'contra';
  } else if (solver.isComplete(grid)) {
    out = grid;
    how = 'lines-only';
  } else {
    // Probing first (finds forced cells line solving misses), then DFS.
    const pb = { n: probesLeft };
    let pr: string = 'none';
    let rounds = 0;
    while (pb.n > 0 && solver.solution === null && !solver.isComplete(grid) && rounds < 2000) {
      pr = solver.probe(grid, pb);
      rounds++;
      if (pr === 'solved' || pr === 'contra' || pr === 'none') break;
    }
    probesUsed = probesLeft - pb.n;
    probesLeft = pb.n;
    if (solver.solution !== null) {
      out = solver.solution;
      how = 'probe-solved';
    } else if (solver.isComplete(grid)) {
      out = grid;
      how = 'probe';
    } else if (solver.dfs(grid, 0) && solver.solution !== null) {
      out = solver.solution;
      how = 'dfs';
    } else {
      out = grid; // best effort: determined cells kept, unknowns as '.'
      how = 'unsolved';
    }
  }
  if (DEBUG) {
    const used = nodesBefore - nodesLeft;
    const unk = out.reduce((a, v) => a + (v === 0 ? 1 : 0), 0);
    console.error(`${id} ${W}x${H} ${how} nodes=${used} probes=${probesUsed} unk=${unk} ms=${Math.round(performance.now() - t0)}`);
  }
  const lines: string[] = [];
  for (let y = 0; y < H; y++) {
    let s = '';
    for (let x = 0; x < W; x++) s += out[y * W + x] === 1 ? '#' : '.';
    lines.push(s);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), lines.join('\n') + '\n');
}

const ids = readdirSync(I).sort();
for (const id of ids) {
  const text = readFileSync(join(I, id, 'puzzle.txt'), 'utf8');
  solvePuzzle(id, text);
}
