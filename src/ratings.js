// Schiffsbewertungen: 0–10 Punkte pro Schiff, ein Tipp nach der Welle.
//
// Daraus entsteht die Punkte-Erwartung für kommende Schiffe:
//   1. Wurde genau dieses Schiff schon bewertet → sein Durchschnitt zählt am meisten.
//   2. Sonst ähnliche Schiffe (gleiche Gruppe und Beladung).
//   3. Sonst die Rechnung (Wellenhöhe und Wellentempo, umgerechnet in Punkte).
// Wenige Bewertungen ziehen den Wert nur ein Stück von der Rechnung weg.

const K_CATEGORY = 3; // so viel „zählt“ die Rechnung gegenüber Bewertungen ähnlicher Schiffe
const K_SHIP = 1; // so viel zählt die Kategorie-Schätzung gegenüber Bewertungen genau dieses Schiffs

export class Ratings {
  constructor({ storage = null, key = 'bewertungen' } = {}) {
    this.storage = storage;
    this.key = key;
    this.entries = [];
    const j = storage?.read(key);
    if (j && Array.isArray(j.entries)) this.entries = j.entries;
    this.index();
  }

  index() {
    this.byShip = new Map();
    this.byCat = new Map();
    for (const e of this.entries) {
      push(this.byShip, e.mmsi, e.points);
      push(this.byCat, catKey(e), e.points);
    }
  }

  save() {
    this.storage?.write(this.key, { version: 1, entries: this.entries });
  }

  add(forecast, points, { ratedAt = new Date().toISOString() } = {}) {
    const p = Number(points);
    if (!Number.isInteger(p) || p < 0 || p > 10) throw new Error('Bitte 0 bis 10 Punkte vergeben.');
    if (!forecast?.mmsi) throw new Error('Zu diesem Schiff gibt es keine Daten.');
    const entry = {
      id: globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      ratedAt,
      passedAt: forecast.passedAt ?? forecast.revier?.exitAt ?? forecast.waveAt ?? null,
      mmsi: forecast.mmsi,
      name: forecast.name,
      group: forecast.category,
      direction: forecast.direction,
      load: forecast.loadClass,
      points: p,
      modelPoints: forecast.wake?.modelPoints ?? null,
      height30_m: forecast.wake?.heights?.[0]?.h ?? null,
      waveSpeed_kmh: forecast.wake?.heckSpeed_kmh ?? null,
      stwKnots: forecast.speedThroughWaterKnots ?? null,
      draught: forecast.draught ?? null,
      cargoTonnes: forecast.cargoTonnes ?? null,
      length: forecast.length ?? null,
      gaugeCm: forecast.gaugeCm ?? null,
    };
    this.entries.push(entry);
    this.index();
    this.save();
    return entry;
  }

  /** Bewertung derselben Vorbeifahrt (gleiches Schiff, ±3 h) – für „ändern“. */
  findFor(mmsi, passedAt) {
    const t = Date.parse(passedAt);
    return this.entries.find((e) => e.mmsi === mmsi && e.passedAt && Math.abs(Date.parse(e.passedAt) - t) < 3 * 3600000) ?? null;
  }

  update(id, points) {
    const p = Number(points);
    if (!Number.isInteger(p) || p < 0 || p > 10) throw new Error('Bitte 0 bis 10 Punkte vergeben.');
    const e = this.entries.find((x) => x.id === id);
    if (!e) return null;
    e.points = p;
    e.ratedAt = new Date().toISOString();
    this.index();
    this.save();
    return e;
  }

  remove(id) {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    if (this.entries.length === before) return false;
    this.index();
    this.save();
    return true;
  }

  /** Bewertungen eines Freundes übernehmen; doppelte werden übersprungen. */
  importEntries(entries) {
    if (!Array.isArray(entries)) throw new Error('Keine Bewertungen in der Datei.');
    const have = new Set(this.entries.map((e) => e.id));
    let n = 0;
    for (const e of entries) {
      if (!e || typeof e.id !== 'string' || have.has(e.id) || !e.mmsi) continue;
      if (!Number.isInteger(e.points) || e.points < 0 || e.points > 10) continue;
      this.entries.push(e);
      have.add(e.id);
      n++;
    }
    if (n) { this.index(); this.save(); }
    return n;
  }

  ship(mmsi) {
    return stats(this.byShip.get(mmsi));
  }

  /**
   * Erwartete Punkte für ein kommendes Schiff.
   * @param modelPoints Punkte aus der Rechnung (0–10)
   */
  expected({ mmsi, category, loadClass }, modelPoints) {
    const cat = stats(this.byCat.get(catKey({ group: category, load: loadClass })));
    const ship = stats(this.byShip.get(mmsi));
    const catEstimate = cat.n ? (cat.sum + K_CATEGORY * modelPoints) / (cat.n + K_CATEGORY) : modelPoints;
    const value = ship.n ? (ship.sum + K_SHIP * catEstimate) / (ship.n + K_SHIP) : catEstimate;
    const basis = ship.n ? 'dieses Schiff' : cat.n ? 'ähnliche Schiffe' : 'Rechnung';
    return {
      points: Math.round(Math.max(0, Math.min(10, value))),
      exact: Number(value.toFixed(1)),
      basis,
      shipAvg: ship.n ? Number((ship.sum / ship.n).toFixed(1)) : null,
      shipN: ship.n,
      categoryAvg: cat.n ? Number((cat.sum / cat.n).toFixed(1)) : null,
      categoryN: cat.n,
    };
  }

  summary() {
    const ships = new Set(this.entries.map((e) => e.mmsi)).size;
    const avg = this.entries.length ? this.entries.reduce((s, e) => s + e.points, 0) / this.entries.length : null;
    // Top-Schiffe (mind. 2 Bewertungen)
    const top = [...this.byShip.entries()]
      .map(([mmsi, xs]) => ({ mmsi, name: this.entries.findLast((e) => e.mmsi === mmsi)?.name ?? mmsi, n: xs.length, avg: xs.reduce((a, b) => a + b, 0) / xs.length }))
      .filter((x) => x.n >= 2)
      .sort((a, b) => b.avg - a.avg || b.n - a.n)
      .slice(0, 5)
      .map((x) => ({ ...x, avg: Number(x.avg.toFixed(1)) }));
    return { entries: this.entries.length, ships, average: avg == null ? null : Number(avg.toFixed(1)), top };
  }

  recent(limit = 500) {
    return [...this.entries].sort((a, b) => Date.parse(b.ratedAt) - Date.parse(a.ratedAt)).slice(0, limit);
  }

  toCSV() {
    const cols = ['ratedAt', 'name', 'mmsi', 'points', 'group', 'load', 'direction', 'modelPoints', 'height30_m', 'waveSpeed_kmh', 'stwKnots', 'draught', 'cargoTonnes', 'length', 'gaugeCm'];
    const q = (v) => (v == null ? '' : /[;"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    return [cols.join(';'), ...this.entries.map((e) => cols.map((c) => q(e[c])).join(';'))].join('\n');
  }
}

function catKey(e) {
  return `${e.group}|${e.load}`;
}
function push(map, k, v) {
  if (!map.has(k)) map.set(k, []);
  map.get(k).push(v);
}
function stats(xs) {
  return { n: xs?.length ?? 0, sum: xs?.reduce((a, b) => a + b, 0) ?? 0 };
}
