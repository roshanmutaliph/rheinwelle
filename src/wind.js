// Wind am Revier (Köln-Niehl) von Open-Meteo: jetzt, die nächsten Stunden und die
// letzten 2 Tage (damit nachgeladene Durchfahrten den Wind ihrer Zeit bekommen).
// Kein Schlüssel nötig. Daten: Wettermodelle (u. a. DWD ICON), 10 m über Grund.

const URL_BASE = 'https://api.open-meteo.com/v1/forecast';
const VARS = 'wind_speed_10m,wind_direction_10m,wind_gusts_10m';

export const COMPASS16 = ['N', 'NNO', 'NO', 'ONO', 'O', 'OSO', 'SO', 'SSO', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compassName = (deg) => (deg == null || !Number.isFinite(deg) ? '' : COMPASS16[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]);

/** Beaufort aus km/h */
export function beaufort(kmh) {
  if (kmh == null) return null;
  const lim = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118];
  let b = 0;
  while (b < lim.length && kmh >= lim[b]) b++;
  return b;
}

/**
 * Wind im Verhältnis zum Fluss. flowBearing = Richtung, in die der Rhein fließt (Grad).
 * Wind „gegen die Strömung“ (weht flussauf) macht kurze, steile Wellen.
 */
export function windVsRiver(dirDeg, flowBearing) {
  if (dirDeg == null || flowBearing == null) return null;
  const blowsTo = (dirDeg + 180) % 360;
  let d = Math.abs(blowsTo - flowBearing) % 360;
  if (d > 180) d = 360 - d;
  if (d <= 45) return 'mit der Strömung';
  if (d >= 135) return 'gegen die Strömung';
  return 'quer zum Fluss';
}

export class WindService {
  constructor({ lat, lon, intervalMin = 15, offline = false }) {
    this.lat = lat;
    this.lon = lon;
    this.intervalMs = intervalMin * 60000;
    this.offline = offline;
    this.series = []; // [{ t (ms), speed, gusts, dir }]
    this.state = offline
      ? { status: 'demo', source: 'Beispielwerte (Demo)', speed_kmh: 14, gusts_kmh: 26, dirDeg: 250, measuredAt: new Date().toISOString(), next: [], error: null }
      : { status: 'pending', source: 'Open-Meteo', speed_kmh: null, gusts_kmh: null, dirDeg: null, measuredAt: null, next: [], error: null };
  }

  async refresh() {
    if (this.offline) return;
    try {
      const url = `${URL_BASE}?latitude=${this.lat}&longitude=${this.lon}&current=${VARS}&hourly=${VARS}&past_days=2&forecast_days=2&wind_speed_unit=kmh&timezone=GMT`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      const h = j.hourly ?? {};
      const utc = (s) => Date.parse(/Z$/.test(s) ? s : s + 'Z');
      this.series = (h.time ?? []).map((s, i) => ({ t: utc(s), speed: h.wind_speed_10m?.[i] ?? null, gusts: h.wind_gusts_10m?.[i] ?? null, dir: h.wind_direction_10m?.[i] ?? null }))
        .filter((x) => x.speed != null);
      const c = j.current ?? {};
      const now = Date.now();
      this.state = {
        status: 'ok',
        source: 'Open-Meteo',
        speed_kmh: c.wind_speed_10m ?? null,
        gusts_kmh: c.wind_gusts_10m ?? null,
        dirDeg: c.wind_direction_10m ?? null,
        measuredAt: c.time ? new Date(utc(c.time)).toISOString() : null,
        next: this.series.filter((x) => x.t > now && x.t <= now + 9 * 3600000)
          .map((x) => ({ at: new Date(x.t).toISOString(), speed_kmh: x.speed, gusts_kmh: x.gusts, dirDeg: x.dir })),
        error: null,
      };
    } catch (e) {
      this.state = { ...this.state, status: 'error', error: String(e.message ?? e) };
    }
  }

  /** Wind zu einem Zeitpunkt (nächste volle Stunde der Reihe, höchstens 90 min daneben). */
  at(t) {
    if (this.offline) return { windKmh: this.state.speed_kmh, gustsKmh: this.state.gusts_kmh, windDirDeg: this.state.dirDeg };
    let best = null, bd = Infinity;
    for (const x of this.series) { const d = Math.abs(x.t - t); if (d < bd) { bd = d; best = x; } }
    if (!best || bd > 90 * 60000) {
      if (Math.abs(t - Date.now()) < 30 * 60000 && this.state.speed_kmh != null) return { windKmh: this.state.speed_kmh, gustsKmh: this.state.gusts_kmh, windDirDeg: this.state.dirDeg };
      return null;
    }
    return { windKmh: best.speed, gustsKmh: best.gusts, windDirDeg: best.dir };
  }

  start() {
    this.refresh();
    if (!this.offline) setInterval(() => this.refresh(), this.intervalMs).unref?.();
  }
}
