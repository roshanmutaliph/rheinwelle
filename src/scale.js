// Punkteskala der Rechnung: relativ statt absolut.
//
// Die Rechnung liefert pro Schiff eine Kennzahl (Wellenhöhe bei 30–60 m ×
// Tempo-Faktor). Daraus werden Punkte 0–10 nach RANG vergeben, verglichen mit
// allen Schiffen der letzten 14 Tage:
//
//   10 = besser als 99 % (etwa 1 von 100 Schiffen, nicht jeden Tag)
//    9 = besser als 97 %     8 = besser als 92 %   7 = besser als 82 %
//    6 = besser als 67 %     5 = besser als die Hälfte …
//
// Zusätzlich: 10 nur für das beste Schiff des Tages, 9 nur für die 3 besten (siehe points()). Solange die App noch wenige Schiffe gesehen hat, ergänzt
// eine Startverteilung (Annahme) die eigenen Daten.

const KEEP_MS = 14 * 86400000;
const MIN_SAMPLES = 40;

// Startverteilung der Kennzahl: [Anteil der Schiffe darunter, Kennzahl]
const DEFAULT_QUANTILES = [
  [0, 0], [0.04, 0.09], [0.1, 0.14], [0.2, 0.19], [0.35, 0.25], [0.5, 0.3],
  [0.65, 0.35], [0.8, 0.4], [0.9, 0.45], [0.96, 0.5], [0.985, 0.56], [1, 0.8],
];
const THRESHOLDS = [[0.99, 10], [0.97, 9], [0.92, 8], [0.82, 7], [0.67, 6], [0.5, 5], [0.35, 4], [0.2, 3], [0.1, 2], [0.04, 1]];

/** Kennzahl der Rechnung: Wellenhöhe (Mittel 30/60 m) × Tempo-Faktor (ab 8 km/h, voll ab 13 km/h). */
export function rideScore(height, waveSpeedKmh) {
  const sf = Math.max(0, Math.min(1.15, (waveSpeedKmh - 8) / 5));
  return Math.max(0, height) * sf;
}

export function pointsFromPercentile(p) {
  for (const [q, pts] of THRESHOLDS) if (p >= q) return pts;
  return 0;
}

function defaultPercentile(s) {
  const Q = DEFAULT_QUANTILES;
  if (s <= 0) return 0;
  for (let i = 1; i < Q.length; i++) {
    if (s <= Q[i][1]) {
      const [p0, s0] = Q[i - 1], [p1, s1] = Q[i];
      return p0 + ((s - s0) / (s1 - s0)) * (p1 - p0);
    }
  }
  return 1;
}

const dayKey = (t) => new Date(t).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' });

export class PointScale {
  constructor({ storage = null, key = 'punkteskala' } = {}) {
    this.storage = storage;
    this.key = key;
    this.samples = storage?.read(key)?.samples ?? []; // { mmsi, t, s }
    this.sorted = null;
    this.prune();
  }

  prune(now = Date.now()) {
    const before = this.samples.length;
    this.samples = this.samples.filter((x) => now - x.t < KEEP_MS);
    if (this.samples.length !== before) this.sorted = null;
  }

  /** Kennzahl eines Schiffs im Revier merken (pro Schiff und Durchfahrt einmal, letzter Wert zählt). */
  add(mmsi, score, now = Date.now()) {
    if (!Number.isFinite(score)) return;
    const s = this.samples.find((x) => x.mmsi === mmsi && now - x.t < 6 * 3600000);
    if (s) { s.s = score; s.t = now; } else this.samples.push({ mmsi, t: now, s: score });
    this.sorted = null;
  }

  save() {
    this.prune();
    this.storage?.write(this.key, { samples: this.samples });
  }

  percentile(score) {
    const n = this.samples.length;
    const def = defaultPercentile(score);
    if (!n) return def;
    if (!this.sorted) this.sorted = this.samples.map((x) => x.s).sort((a, b) => a - b);
    const xs = this.sorted;
    let below = 0, equal = 0;
    for (const x of xs) { if (x < score) below++; else if (x === score) equal++; }
    const emp = (below + 0.5 * equal) / n;
    const w = Math.min(1, n / MIN_SAMPLES);
    return w * emp + (1 - w) * def;
  }

  /**
   * Punkte 0–10. 10 soll eine Besonderheit bleiben:
   *   10 = besser als 99 % aller Schiffe der letzten 14 Tage UND bestes Schiff des Tages,
   *    9 = besser als 97 % UND unter den 3 besten des Tages.
   *   Sonst höchstens 8 – auch wenn ein Schiff „nur“ das beste eines schwachen Tages ist.
   * @param t     Zeitpunkt der Durchfahrt (für „welcher Tag“)
   * @param mmsi  das Schiff selbst zählt beim Tagesvergleich nicht mit
   */
  points(score, t = Date.now(), mmsi = null) {
    const p = this.percentile(score);
    const base = Math.min(8, pointsFromPercentile(p));
    if (p < 0.97) return base;
    const day = dayKey(t);
    const better = this.samples.filter((x) => x.mmsi !== mmsi && dayKey(x.t) === day && x.s > score).length;
    if (better === 0 && p >= 0.99) return 10;
    if (better <= 2) return 9;
    return base;
  }

  /** Kennzahlen aus der gemeinsamen Datenbank übernehmen (alle Geräte rechnen dann mit derselben Rangliste). */
  merge(samples) {
    let added = 0;
    for (const x of samples ?? []) {
      if (!x || !Number.isFinite(x.s) || !Number.isFinite(x.t)) continue;
      if (this.samples.some((y) => y.mmsi === x.mmsi && Math.abs(y.t - x.t) < 6 * 3600000)) continue;
      this.samples.push({ mmsi: String(x.mmsi), t: x.t, s: x.s });
      added++;
    }
    if (added) { this.sorted = null; this.prune(); }
    return added;
  }

  get size() {
    return this.samples.length;
  }
}
