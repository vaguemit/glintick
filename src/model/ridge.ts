// Ridge regression, small enough to read: the model is y ≈ b0 + Σ w_k x_k, fitted by least squares
// with a penalty λ·Σw² that pulls weak weights toward zero. With 13 features the normal equations
// are a 14×14 system, solved here by Gaussian elimination with partial pivoting.

export type RidgeModel = { intercept: number; weights: number[] };

/** Accumulated X'X and X'y, so the trainer can add rows as it walks forward without keeping them. */
export class RidgeAccumulator {
  readonly p: number;
  readonly xtx: number[][];
  readonly xty: number[];
  n = 0;
  constructor(p: number) {
    this.p = p;
    this.xtx = Array.from({ length: p + 1 }, () => new Array(p + 1).fill(0));
    this.xty = new Array(p + 1).fill(0);
  }
  add(x: number[], y: number) {
    const v = [1, ...x];
    for (let a = 0; a <= this.p; a++) {
      this.xty[a] += v[a] * y;
      for (let b = a; b <= this.p; b++) this.xtx[a][b] += v[a] * v[b];
    }
    this.n++;
  }
  /** Solve for the weights. λ is scaled by the row count so it means the same at any sample size. */
  fit(lambda: number): RidgeModel {
    const m = this.p + 1;
    const A = Array.from({ length: m }, (_, a) => Array.from({ length: m }, (_, b) => (a <= b ? this.xtx[a][b] : this.xtx[b][a])));
    for (let a = 1; a < m; a++) A[a][a] += lambda * this.n; // the intercept is not penalised
    const w = solve(A, [...this.xty]);
    return { intercept: w[0], weights: w.slice(1) };
  }
}

export function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12) continue; // singular direction: leave that weight at 0
    [M[col], M[piv]] = [M[piv], M[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col] / M[col][col];
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row, i) => (Math.abs(row[i]) < 1e-12 ? 0 : row[n] / row[i]));
}

export const predict = (m: RidgeModel, x: number[]) => m.intercept + m.weights.reduce((s, w, k) => s + w * x[k], 0);

export function fitRidge(X: number[][], y: number[], lambda: number): RidgeModel {
  const acc = new RidgeAccumulator(X[0]?.length ?? 0);
  X.forEach((x, i) => acc.add(x, y[i]));
  return acc.fit(lambda);
}
