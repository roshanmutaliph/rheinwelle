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
    this.byShip = new Map(); // mmsi → [{ points, draught, load }]
    this.byCat = new Map();
    for (const e of this.entries) {
      push(this.byShip, e.mmsi, { points: e.points, draught: e.draught ?? null, load: e.load ?? null });
      push(this.byCat, catKey(e), e.points);
    }
    this.onIndex?.(this.entries);
  }

  /** Alle Bewertungen ersetzen (Abgleich mit der gemeinsamen Tabelle). */
  setAll(entries) {
    this.entries = entries.filter((e) => e && typeof e.id === 'string' && e.mmsi && Number.isInteger(e.points) && e.points >= 0 && e.points <= 10);
    this.index();
    this.save();
  }

  save() {
    this.storage?.write(this.key, { version: 1, entries: this.entries });
  }

  /**
   * Für Schiffe, die die App nicht berechnen kann (zu wenig Daten): eure Bewertung gilt,
   * höchstens ±1 Punkt angepasst – mehr Tiefgang oder schneller → etwas besser, weniger → etwas schlechter.
   * @param cur { draught, sogKnots } der jetzigen Fahrt
   */
  foilerBased(mmsi, cur = {}) {
    const xs = this.entries.filter((e) => e.mmsi === String(mmsi));
    if (!xs.length) return null;
    const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
    const avg = mean(xs.map((e) => e.points));
    const ds = xs.map((e) => e.draught).filter(Number.isFinite);
    const ss = xs.map((e) => e.sogKnots ?? e.stwKnots).filter(Number.isFinite);
    let adj = 0;
    if (Number.isFinite(cur.draught) && ds.length) adj += (cur.draught - mean(ds)) * 1.0; // +0,5 Punkte je 0,5 m mehr Tiefgang
    if (Number.isFinite(cur.sogKnots) && ss.length) adj += (cur.sogKnots - mean(ss)) * 0.5; // +0,5 Punkte je Knoten schneller
    adj = Math.max(-1, Math.min(1, adj));
    const value = Math.max(0, Math.min(10, avg + adj));
    return {
      points: Math.round(value), exact: Number(value.toFixed(1)), basis: 'dieses Schiff', foiler: true,
      shipAvg: Number(avg.toFixed(1)), shipN: xs.length, adjust: Number(adj.toFixed(1)),
      categoryAvg: null, categoryN: 0, shipWeight: xs.length,
    };
  }

  /** Hat dieses Schiff schon einmal von jemandem eine 10 bekommen (egal wann)? */
  starred(mmsi) {
    return (this.byShip.get(String(mmsi)) ?? []).some((e) => e.points === 10);
  }

  add(forecast, points, { ratedAt = new Date().toISOString(), extra = {} } = {}) {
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
      loadRatio: forecast.loadRatio ?? null,
      length: forecast.length ?? null,
      gaugeCm: forecast.gaugeCm ?? null,
      ...extra,
      updatedAt: ratedAt,
    };
    this.entries.push(entry);
    this.index();
    this.save();
    this.onChange?.('upsert', entry);
    return entry;
  }

  /** Bewertung derselben Vorbeifahrt (gleiches Schiff, ±3 h) – für „ändern“. */
  findFor(mmsi, passedAt, device = null) {
    const t = Date.parse(passedAt);
    return this.entries.find((e) => e.mmsi === mmsi && e.passedAt && Math.abs(Date.parse(e.passedAt) - t) < 3 * 3600000 && (!device || !e.device || e.device === device)) ?? null;
  }

  update(id, points) {
    const p = Number(points);
    if (!Number.isInteger(p) || p < 0 || p > 10) throw new Error('Bitte 0 bis 10 Punkte vergeben.');
    const e = this.entries.find((x) => x.id === id);
    if (!e) return null;
    e.points = p;
    e.ratedAt = new Date().toISOString();
    e.updatedAt = e.ratedAt;
    this.index();
    this.save();
    this.onChange?.('upsert', e);
    return e;
  }

  remove(id) {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    if (this.entries.length === before) return false;
    this.index();
    this.save();
    this.onChange?.('delete', { id });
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
    if (n) {
      this.index(); this.save();
      for (const e of this.entries.slice(-n)) this.onChange?.('upsert', e);
    }
    return n;
  }

  ship(mmsi) {
    return stats((this.byShip.get(mmsi) ?? []).map((x) => x.points));
  }

  /**
   * Bewertungen dieses Schiffs, gewichtet nach Ähnlichkeit der Beladung:
   * eine Bewertung bei gleichem Tiefgang zählt voll, bei ganz anderem nur noch wenig.
   */
  shipWeighted(mmsi, draught, loadClass) {
    const xs = this.byShip.get(mmsi) ?? [];
    let sum = 0, n = 0, raw = 0;
    for (const x of xs) {
      let w = 1;
      if (draught != null && x.draught != null) w = Math.max(0.15, Math.exp(-(((draught - x.draught) / 0.6) ** 2)));
      else if (loadClass && x.load && loadClass !== '–' && x.load !== '–' && loadClass !== 'unbekannt' && x.load !== 'unbekannt') w = loadClass === x.load ? 1 : 0.35;
      sum += w * x.points; n += w; raw += x.points;
    }
    return { sum, n, count: xs.length, avg: xs.length ? raw / xs.length : null };
  }

  /**
   * Erwartete Punkte für ein kommendes Schiff.
   * @param modelPoints Punkte aus der Rechnung (0–10)
   */
  expected({ mmsi, category, loadClass, draught }, modelPoints) {
    const cat = stats(this.byCat.get(catKey({ group: category, load: loadClass })));
    const ship = this.shipWeighted(mmsi, draught ?? null, loadClass);
    const catEstimate = cat.n ? (cat.sum + K_CATEGORY * modelPoints) / (cat.n + K_CATEGORY) : modelPoints;
    const value = ship.n ? (ship.sum + K_SHIP * catEstimate) / (ship.n + K_SHIP) : catEstimate;
    const basis = ship.count ? 'dieses Schiff' : cat.n ? 'ähnliche Schiffe' : 'Rechnung';
    return {
      points: Math.round(Math.max(0, Math.min(10, value))),
      exact: Number(value.toFixed(1)),
      basis,
      shipAvg: ship.count ? Number(ship.avg.toFixed(1)) : null,
      shipN: ship.count,
      shipWeight: Number(ship.n.toFixed(2)),
      categoryAvg: cat.n ? Number((cat.sum / cat.n).toFixed(1)) : null,
      categoryN: cat.n,
    };
  }

  summary() {
    const ships = new Set(this.entries.map((e) => e.mmsi)).size;
    const avg = this.entries.length ? this.entries.reduce((s, e) => s + e.points, 0) / this.entries.length : null;
    // Top-Schiffe (mind. 2 Bewertungen)
    const top = [...this.byShip.entries()]
      .map(([mmsi, xs]) => ({ mmsi, name: this.entries.findLast((e) => e.mmsi === mmsi)?.name ?? mmsi, n: xs.length, avg: xs.reduce((a, b) => a + b.points, 0) / xs.length }))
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
