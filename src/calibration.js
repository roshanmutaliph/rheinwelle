// Die Rechnung lernt aus euren Bewertungen.
//
// Für jede Bewertung kennen wir, was die Rechnung damals gesagt hat, und die Umstände:
// Tempo durchs Wasser, Tiefgang, Pegel und Wind gegen die Strömung. Eine Ridge-Regression
// schätzt daraus, wo die Rechnung systematisch daneben liegt („leere, schnelle Schiffe
// überschätzt sie um 2 Punkte“). Mit wenigen Bewertungen bleibt die Korrektur nahe 0,
// mit vielen greift sie voll. So profitieren auch Schiffe, die noch nie bewertet wurden.

export const MIN_RATINGS = 10; // vorher keine Korrektur
const LAMBDA = 8; // Zurückhaltung: bei n ≈ 8 Bewertungen etwa halbe Wirkung
const MAX_CORRECTION = 3; // Punkte

/** Wind, der flussauf weht (gegen die Strömung), in km/h; negativ = mit der Strömung. */
export function windAgainstFlow(windKmh, windDirDeg, flowBearing) {
  if (windKmh == null || windDirDeg == null || flowBearing == null) return null;
  const blowsTo = (windDirDeg + 180) % 360;
  return -windKmh * Math.cos(((blowsTo - flowBearing) * Math.PI) / 180);
}

/** Merkmale, auf die gleiche Größenordnung gebracht; fehlend → 0 (= Durchschnitt). */
export function features({ modelPoints, stwKnots, draught, gaugeCm, windAgainstKmh, length }) {
  const z = (v, mean, sd) => (v == null || !Number.isFinite(Number(v)) ? 0 : Math.max(-3, Math.min(3, (Number(v) - mean) / sd)));
  return [
    1,
    z(modelPoints, 5, 2.5), // Rechnung allgemein zu steil/zu flach?
    z(stwKnots, 9, 2), // Tempo durchs Wasser
    z(draught, 2, 0.7), // Tiefgang / Beladung
    z(gaugeCm, 300, 150), // Pegel Köln
    z(windAgainstKmh, 0, 15), // Wind gegen die Strömung
    z(draught != null && length ? (100 * draught) / length : null, 2.4, 0.8), // Form: Tiefgang ÷ Länge (kurz + tief)
  ];
}
export const FEATURE_NAMES = ['allgemein', 'Rechnung', 'Tempo', 'Tiefgang', 'Pegel', 'Wind', 'Form'];

function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

export class Calibration {
  constructor() {
    this.weights = null;
    this.n = 0;
  }

  /** @param entries Bewertungen mit points, modelPointsRaw|modelPoints und Umständen */
  fit(entries) {
    const rows = entries.filter((e) => Number.isInteger(e.points) && (e.modelPointsRaw ?? e.modelPoints) != null);
    this.n = rows.length;
    if (rows.length < MIN_RATINGS) { this.weights = null; return this; }
    const d = 7, A = Array.from({ length: d }, () => new Array(d).fill(0)), b = new Array(d).fill(0);
    for (const e of rows) {
      const mp = e.modelPointsRaw ?? e.modelPoints;
      const x = features({ modelPoints: mp, stwKnots: e.stwKnots, draught: e.draught, gaugeCm: e.gaugeCm, windAgainstKmh: e.windAgainstKmh, length: e.length });
      const y = e.points - mp;
      for (let i = 0; i < d; i++) { b[i] += x[i] * y; for (let j = 0; j < d; j++) A[i][j] += x[i] * x[j]; }
    }
    for (let i = 0; i < d; i++) A[i][i] += LAMBDA;
    this.weights = solve(A, b);
    return this;
  }

  get active() { return !!this.weights; }

  /** Korrektur in Punkten für ein Schiff unter diesen Umständen. */
  correction(f) {
    if (!this.weights) return 0;
    const x = features(f);
    const c = x.reduce((s, v, i) => s + v * this.weights[i], 0);
    return Math.max(-MAX_CORRECTION, Math.min(MAX_CORRECTION, c));
  }

  apply(modelPoints, f) {
    if (modelPoints == null) return modelPoints;
    return Math.round(Math.max(0, Math.min(10, modelPoints + this.correction({ ...f, modelPoints }))));
  }

  toJSON() {
    return { n: this.n, active: this.active, minRatings: MIN_RATINGS, weights: this.weights && Object.fromEntries(FEATURE_NAMES.map((k, i) => [k, Number(this.weights[i].toFixed(2))])) };
  }
}
