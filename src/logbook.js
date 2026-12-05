// Wellen-Logbuch: Nach einer Welle trägst du ein, wie hoch sie wirklich war.
// Daraus lernt die App für deinen Spot einen Korrekturfaktor – getrennt nach
// Schiffsgruppe, Fahrtrichtung und Beladung.
//
// Statistik: Für jeden Eintrag wird r = ln(beobachtet / vorhergesagt)
// gebildet. Die Faktoren werden hierarchisch geschätzt (Shrinkage): Wenige
// Einträge in einer Untergruppe ziehen den Faktor nur ein Stück weg vom
// Faktor der übergeordneten Gruppe.
//     alle Wellen  →  Schiffsgruppe  →  + Richtung  →  + Beladung
//     μ_Ebene = (Σ r + k · μ_Eltern) / (n + k)          k = priorWeight

import { interpolateDistance } from './model.js';

const MIN_OBS = 0.03; // "praktisch keine Welle" – Logarithmus braucht > 0

export class Logbook {
  /**
   * @param storage  Speicher-Adapter mit read(key)/write(key, obj) – Datei (Server) oder localStorage (Browser)
   */
  constructor({ storage = null, key = 'logbuch', priorWeight = 3, defaultSigma = 0.45, maxAgeDays = 730 } = {}) {
    this.storage = storage;
    this.key = key;
    this.k = priorWeight;
    this.defaultSigma = defaultSigma;
    this.maxAgeDays = maxAgeDays;
    this.entries = [];
    this.cache = null;
    const j = storage?.read(key);
    if (j && Array.isArray(j.entries)) this.entries = j.entries;
  }

  save() {
    this.storage?.write(this.key, { version: 1, entries: this.entries });
  }

  /** Einträge aus einer Sicherung (z. B. von einem Freund) übernehmen; doppelte werden übersprungen. */
  importEntries(entries) {
    if (!Array.isArray(entries)) throw new Error('Keine Logbuch-Einträge in der Datei.');
    const have = new Set(this.entries.map((e) => e.id));
    let n = 0;
    for (const e of entries) {
      if (!e || typeof e.id !== 'string' || have.has(e.id)) continue;
      if (!(e.predictedRaw_m > 0) || !e.observedAt || !e.group) continue;
      if (e.observed_m != null && !(Number(e.observed_m) >= 0 && Number(e.observed_m) <= 3)) continue;
      this.entries.push(e);
      have.add(e.id);
      n++;
    }
    this.cache = null;
    if (n) this.save();
    return n;
  }

  /**
   * Neuer Eintrag.
   * @param forecast  die letzte Vorhersage für das Schiff (aus forecastVessel)
   * @param observed  beobachtete Wellenhöhe [m]
   */
  add(forecast, observed, { note = '', observedAt = new Date().toISOString(), gaugeCm = null, spot = null, distance_m = null, caught = null, rideSec = null } = {}) {
    const obs = observed == null || observed === '' ? null : Number(observed);
    if (obs != null && (!Number.isFinite(obs) || obs < 0 || obs > 3)) throw new Error('Wellenhöhe muss zwischen 0 und 3 m liegen.');
    if (obs == null && caught == null) throw new Error('Bitte Wellenhöhe oder „erwischt ja/nein“ angeben.');
    if (!forecast || !(forecast.rawHeight_m > 0)) throw new Error('Zu diesem Schiff gibt es keine Vorhersage.');
    const dist = distance_m == null || distance_m === '' ? null : Number(distance_m);
    if (dist != null && (!Number.isFinite(dist) || dist < 5 || dist > 400)) throw new Error('Abstand muss zwischen 5 und 400 m liegen.');
    // Mit Abstand zum Schiff: Vergleich mit der Revier-Vorhersage in genau diesem Abstand (Mitsurfen),
    // sonst mit der Vorhersage am Spot.
    const wakeRaw = dist != null && forecast.wake?.raw ? interpolateDistance(forecast.wake.raw, dist) : null;
    const predictedRaw = wakeRaw ?? forecast.rawHeight_m;
    const rs = rideSec == null || rideSec === '' ? null : Math.max(0, Math.min(3600, Math.round(Number(rideSec))));
    const entry = {
      id: globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      observedAt,
      loggedAt: new Date().toISOString(),
      mmsi: forecast.mmsi,
      name: forecast.name,
      group: forecast.category,
      direction: forecast.direction,
      load: forecast.loadClass,
      observed_m: obs,
      predictedRaw_m: Number(predictedRaw.toFixed(3)),
      mode: wakeRaw != null ? 'mitsurfen' : 'spot',
      distance_m: dist,
      caught: caught == null ? null : Boolean(caught),
      rideSec: Number.isFinite(rs) ? rs : null,
      cargoTonnes: forecast.cargoTonnes ?? null,
      loadRatio: forecast.loadRatio ?? null,
      wakeSpeed_kmh: forecast.wake?.heckSpeed_kmh ?? null,
      rideRating: forecast.wake?.rating ?? null,
      predictedShown_m: forecast.waveHeight_m,
      heck_m: forecast.heckWave_m,
      secondary_m: forecast.secondaryWave_m,
      sogKnots: forecast.sogKnots,
      stwKnots: forecast.speedThroughWaterKnots,
      lateralDistance_m: forecast.lateralDistance_m,
      shipOffset_m: forecast.shipOffset_m,
      draught: forecast.draught,
      length: forecast.length,
      beam: forecast.beam,
      critRatio: forecast.physics?.critRatio ?? null,
      gaugeCm,
      spot,
      note: String(note ?? '').slice(0, 300),
    };
    this.entries.push(entry);
    this.cache = null;
    this.save();
    return entry;
  }

  remove(id) {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    if (this.entries.length !== before) { this.cache = null; this.save(); return true; }
    return false;
  }

  usable(now = Date.now()) {
    const cutoff = now - this.maxAgeDays * 86400000;
    return this.entries.filter((e) => e.observed_m != null && e.predictedRaw_m > 0 && Date.parse(e.observedAt) >= cutoff);
  }

  /** Schätzt alle Faktoren neu (zwischengespeichert bis zum nächsten Eintrag). */
  fit() {
    if (this.cache) return this.cache;
    const rows = this.usable().map((e) => ({ ...e, r: Math.log(Math.max(MIN_OBS, e.observed_m) / e.predictedRaw_m) }));
    const k = this.k;
    const mean = (xs, prior) => (xs.reduce((s, x) => s + x.r, 0) + k * prior) / (xs.length + k);

    const globalMu = rows.length ? mean(rows, 0) : 0;
    const resid = rows.map((x) => x.r - globalMu);
    const sigmaGlobal = rows.length >= 3
      ? Math.max(0.15, Math.sqrt(resid.reduce((s, x) => s + x * x, 0) / (rows.length - 1)))
      : this.defaultSigma;

    const levels = new Map();
    const byGroup = groupBy(rows, (x) => x.group);
    for (const [g, gRows] of byGroup) {
      const muG = mean(gRows, globalMu);
      levels.set(g, { mu: muG, n: gRows.length });
      for (const [d, dRows] of groupBy(gRows, (x) => x.direction)) {
        const muD = mean(dRows, muG);
        levels.set(`${g}|${d}`, { mu: muD, n: dRows.length });
        for (const [l, lRows] of groupBy(dRows, (x) => x.load)) {
          levels.set(`${g}|${d}|${l}`, { mu: mean(lRows, muD), n: lRows.length });
        }
      }
    }
    this.cache = { globalMu, n: rows.length, sigma: sigmaGlobal, levels };
    return this.cache;
  }

  /** Korrekturfaktor für eine Kategorie. */
  factorFor({ group, direction, load }) {
    const f = this.fit();
    const candidates = [
      [`${group}|${direction}|${load}`, 'Gruppe, Richtung und Beladung'],
      [`${group}|${direction}`, 'Gruppe und Richtung'],
      [group, 'Schiffsgruppe'],
    ];
    for (const [key, level] of candidates) {
      const l = f.levels.get(key);
      if (l) return { factor: Math.exp(l.mu), n: l.n, sigma: f.sigma, level };
    }
    return { factor: Math.exp(f.globalMu), n: f.n, sigma: f.sigma, level: f.n ? 'alle Wellen' : 'keine' };
  }

  summary() {
    const f = this.fit();
    const rows = [];
    for (const [key, l] of f.levels) {
      const parts = key.split('|');
      rows.push({ key, group: parts[0], direction: parts[1] ?? null, load: parts[2] ?? null, depth: parts.length, n: l.n, factor: Number(Math.exp(l.mu).toFixed(2)) });
    }
    rows.sort((a, b) => a.key.localeCompare(b.key));
    const usable = this.usable();
    const errBefore = usable.length >= 5 ? rmsLog(usable.map((e) => e.observed_m / e.predictedRaw_m)) : null;
    const errAfter = usable.length >= 5 ? this.leaveOneOutError(usable) : null;
    const rides = this.entries.filter((e) => e.caught != null);
    return {
      rides: rides.length,
      caught: rides.filter((e) => e.caught).length,
      entries: this.entries.length,
      globalFactor: Number(Math.exp(f.globalMu).toFixed(2)),
      sigma: Number(f.sigma.toFixed(2)),
      typicalError: errAfter == null ? null : `±${Math.round((Math.exp(errAfter) - 1) * 100)} %`,
      typicalErrorUncalibrated: errBefore == null ? null : `±${Math.round((Math.exp(errBefore) - 1) * 100)} %`,
      categories: rows,
    };
  }

  /**
   * Ehrliche Fehlerschätzung: Jeder Eintrag wird mit Faktoren vorhergesagt,
   * die OHNE ihn gelernt wurden (Kreuzvalidierung).
   */
  leaveOneOutError(rows) {
    if (this.cache?.loo != null) return this.cache.loo;
    const ratios = rows.map((e, i) => {
      const lb = new Logbook({ priorWeight: this.k, defaultSigma: this.defaultSigma, maxAgeDays: this.maxAgeDays });
      lb.entries = rows.filter((_, j) => j !== i);
      return e.observed_m / (e.predictedRaw_m * lb.factorFor(e).factor);
    });
    const err = rmsLog(ratios);
    if (this.cache) this.cache.loo = err;
    return err;
  }

  recent(limit = 30) {
    return [...this.entries].sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt)).slice(0, limit);
  }

  toCSV() {
    const cols = ['observedAt', 'name', 'mmsi', 'group', 'direction', 'load', 'mode', 'distance_m', 'caught', 'rideSec', 'cargoTonnes', 'loadRatio', 'wakeSpeed_kmh', 'observed_m', 'predictedRaw_m', 'predictedShown_m', 'heck_m', 'secondary_m', 'sogKnots', 'stwKnots', 'lateralDistance_m', 'draught', 'length', 'beam', 'critRatio', 'gaugeCm', 'note'];
    const q = (v) => (v == null ? '' : /[;"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    return [cols.join(';'), ...this.entries.map((e) => cols.map((c) => q(e[c])).join(';'))].join('\n');
  }
}

function groupBy(xs, f) {
  const m = new Map();
  for (const x of xs) {
    const k = f(x);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  }
  return m;
}

function rmsLog(ratios) {
  const ls = ratios.map((r) => Math.log(Math.max(MIN_OBS, r)));
  return Math.sqrt(ls.reduce((s, x) => s + x * x, 0) / ls.length);
}
