// Pegel Köln (Wasserstand, Abfluss, Wassertemperatur) von PEGELONLINE,
// dem offenen Dienst der Wasserstraßen- und Schifffahrtsverwaltung des Bundes.
// Kein Schlüssel nötig.

const BASE = 'https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations';

export class GaugeService {
  constructor({ stationUuid, fallback, intervalMin = 10, offline = false }) {
    this.stationUuid = stationUuid;
    this.intervalMs = intervalMin * 60 * 1000;
    this.offline = offline;
    this.state = {
      source: offline ? 'Beispielwerte (Demo)' : 'pegelonline',
      status: offline ? 'demo' : 'pending',
      station: 'Pegel Köln (Rhein-km 688,0)',
      gaugeCm: fallback.gaugeCm,
      dischargeM3s: fallback.dischargeM3s,
      waterTempC: fallback.waterTempC ?? null,
      measuredAt: null,
      fetchedAt: null,
      error: null,
    };
  }

  async refresh() {
    if (this.offline) return;
    try {
      const url = `${BASE}/${this.stationUuid}.json?includeTimeseries=true&includeCurrentMeasurement=true`;
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      const ts = Object.fromEntries((j.timeseries ?? []).map((t) => [t.shortname, t.currentMeasurement]));
      if (ts.W?.value == null) throw new Error('kein Wasserstand im Datensatz');
      this.state = {
        ...this.state,
        status: 'ok',
        gaugeCm: ts.W.value,
        dischargeM3s: ts.Q?.value ?? null,
        waterTempC: ts.WT?.value ?? null,
        measuredAt: ts.W.timestamp,
        fetchedAt: new Date().toISOString(),
        error: null,
      };
    } catch (e) {
      this.state = { ...this.state, status: 'error', error: String(e.message ?? e) };
      console.warn('[pegel] Abruf fehlgeschlagen, nutze letzte/Ersatzwerte:', this.state.error);
    }
  }

  start() {
    this.refresh();
    if (!this.offline) setInterval(() => this.refresh(), this.intervalMs).unref?.();
  }
}
