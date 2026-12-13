// Typisches Tempo je Schiff: Wie schnell fährt DIESES Schiff üblicherweise durchs Wasser,
// wenn es flussauf durch unser Revier kommt? Quelle: die Google-Datenbank aller Durchfahrten
// (über die Web-App, ?action=schiffe) und die eigenen Fahrten der letzten 48 h.
//
// Wofür: Ein Schiff, das noch bei Düsseldorf ist, fährt dort anders als später vor Niehl
// (andere Strömung, Kurven, Überholen). Für die Welle im Revier ist sein übliches Tempo
// dort die bessere Schätzung – je öfter wir es gesehen haben, desto mehr.

const KEY = 'schiffstempo';
const KMH = 1.852;

export function median(xs) {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export class ShipSpeeds {
  constructor({ storage = null, url = null, passages = null, refreshHours = 6 } = {}) {
    this.storage = storage;
    this.url = url;
    this.passages = passages;
    this.refreshMs = refreshHours * 3600000;
    const saved = storage?.read(KEY);
    this.remote = saved?.ships ?? {}; // mmsi → { n, stwKmh, spreadKmh, draught, last }
    this.fetchedAt = saved?.fetchedAt ?? null;
    this.status = { state: 'idle', error: null, ships: Object.keys(this.remote).length };
  }

  /** Statistik für ein Schiff: Datenbank, ergänzt um eigene Fahrten, die dort noch fehlen. */
  get(mmsi) {
    const key = String(mmsi);
    const r = this.remote[key];
    const local = (this.passages?.items ?? [])
      .filter((p) => String(p.mmsi) === key && p.direction === 'upstream' && p.stwKnots != null)
      .filter((p) => !r?.last || Date.parse(p.passedAt) > Date.parse(r.last) + 3 * 3600000)
      .map((p) => p.stwKnots);
    const remoteN = r?.n ?? 0;
    const n = remoteN + local.length;
    if (!n) return null;
    // Median der Datenbank und der neuen eigenen Fahrten, nach Anzahl gewichtet
    const localMed = median(local);
    const remoteKn = r?.stwKmh != null ? r.stwKmh / KMH : null;
    const stwKnots = remoteKn == null ? localMed : localMed == null ? remoteKn : (remoteKn * remoteN + localMed * local.length) / n;
    const localHours = (this.passages?.items ?? []).filter((p) => String(p.mmsi) === key && p.hoursPerDay != null).map((p) => p.hoursPerDay);
    const hoursPerDay = r?.hoursPerDay ?? median(localHours);
    return { n, stwKnots, spreadKnots: r?.spreadKmh != null ? r.spreadKmh / KMH : null, hoursPerDay };
  }

  async refresh(force = false) {
    if (!this.url) return;
    if (!force && this.fetchedAt && Date.now() - Date.parse(this.fetchedAt) < this.refreshMs) return;
    try {
      const res = await fetch(`${this.url}?action=schiffe&t=${Date.now()}`);
      const j = await res.json();
      if (!j || typeof j.ships !== 'object') throw new Error(j?.error || 'keine Schiffsdaten');
      this.remote = j.ships;
      this.fetchedAt = new Date().toISOString();
      this.storage?.write(KEY, { fetchedAt: this.fetchedAt, ships: this.remote });
      this.status = { state: 'ok', error: null, ships: Object.keys(this.remote).length };
    } catch (e) {
      this.status = { ...this.status, state: 'error', error: String(e.message ?? e) };
    }
  }

  start() {
    this.refresh();
    setInterval(() => this.refresh(), this.refreshMs).unref?.();
  }
}
