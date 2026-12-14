// Speicher für alle empfangenen Schiffe: letzte Position, Stammdaten und eine
// kurze Spur, aus der die Geschwindigkeit entlang des Flusses geschätzt wird.

export class VesselStore {
  constructor(river, { historySec = 3900, forgetAfterSec = 1800 } = {}) {
    this.river = river;
    this.historySec = historySec;
    this.forgetAfterSec = forgetAfterSec;
    this.vessels = new Map();
    this.messageCount = 0;
    this.lastMessageAt = null;
  }

  get(mmsi) {
    let v = this.vessels.get(mmsi);
    if (!v) {
      v = { mmsi, history: [] };
      this.vessels.set(mmsi, v);
    }
    return v;
  }

  /** Nimmt eine dekodierte Nachricht (Format aus nmea.js) entgegen. */
  ingest(msg, t = Date.now()) {
    if (!msg || !msg.mmsi) return;
    this.messageCount++;
    // neueste Meldung merken (ältere Positionen aus dem Gesamtbild dürfen das nicht zurücksetzen)
    if (t <= Date.now() + 5000 && (this.lastMessageAt == null || t > this.lastMessageAt)) this.lastMessageAt = t;
    const v = this.get(msg.mmsi);
    if (msg.name) v.name = msg.name;
    if (msg.shipType != null && msg.shipType !== 0) v.shipType = msg.shipType;
    if (msg.toBow != null && msg.toStern != null && msg.toBow + msg.toStern > 0) {
      v.length = msg.toBow + msg.toStern;
    }
    if (msg.toPort != null && msg.toStarboard != null && msg.toPort + msg.toStarboard > 0) {
      v.beam = msg.toPort + msg.toStarboard;
    }
    if (msg.toBow != null && msg.toStern != null && msg.toPort != null && msg.toStarboard != null && msg.toBow + msg.toStern > 0) {
      // Antennenposition im Schiff – für den genauen Abstand Schiffswand → Spot
      v.dims = { toBow: msg.toBow, toStern: msg.toStern, toPort: msg.toPort, toStarboard: msg.toStarboard };
    }
    if (msg.draught != null && msg.draught > 0) v.draught = msg.draught;
    if (msg.destination) v.destination = msg.destination;
    if (msg.classB) v.classB = true;

    if (msg.kind === 'position' && msg.lat != null && msg.lon != null) {
      // Verspätete oder doppelte Meldungen (z. B. aus AISHub-Schnappschüssen)
      // dürfen eine neuere Position nicht überschreiben.
      if (v.position && t <= v.position.t) return;
      if (t > Date.now() + 60000) return; // Zeitstempel aus der Zukunft
      const p = this.river.project(msg.lat, msg.lon);
      v.position = {
        t,
        lat: msg.lat,
        lon: msg.lon,
        sogKnots: msg.sogKnots,
        cog: msg.cog,
        heading: msg.heading,
        navStatus: msg.navStatus,
        station: p.station,
        km: p.km,
        offset: p.offset,
        flowBearing: p.flowBearing,
      };
      v.history.push({ t, station: p.station, sog: msg.sogKnots ?? null });
      const cutoff = t - this.historySec * 1000;
      while (v.history.length && v.history[0].t < cutoff) v.history.shift();
      v.alongTrackSpeed = regressionSpeed(v.history.filter((h) => h.t >= t - 900000));
    }
  }

  prune(now = Date.now()) {
    for (const [k, v] of this.vessels) {
      const last = v.position?.t ?? 0;
      if (now - last > this.forgetAfterSec * 1000 && v.position) this.vessels.delete(k);
    }
  }

  list() {
    return [...this.vessels.values()];
  }
}

/** Lineare Regression Station über Zeit -> Geschwindigkeit entlang des Flusses. */
export function regressionSpeed(history) {
  if (history.length < 3) return null;
  const t0 = history[0].t;
  const n = history.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const h of history) {
    const x = (h.t - t0) / 1000;
    sx += x; sy += h.station; sxx += x * x; sxy += x * h.station;
  }
  const den = n * sxx - sx * sx;
  if (den === 0) return null;
  const v = (n * sxy - sx * sy) / den;
  const spanSec = (history[n - 1].t - t0) / 1000;
  return { v, spanSec, samples: n };
}

/**
 * Geglättete Fahrt über ein Zeitfenster (Sekunden, gezählt ab der letzten Meldung):
 * Tempo entlang des Flusses aus der Spur (Regression) und Median der gemeldeten Fahrt über Grund.
 * Ein kurzes Bremsen oder ein Ausreißer in einer einzelnen Meldung zählt so kaum.
 */
export function smoothedMotion(history, windowSec) {
  if (!history?.length) return null;
  const last = history[history.length - 1].t;
  const win = history.filter((h) => h.t >= last - windowSec * 1000);
  const track = regressionSpeed(win);
  const sogs = win.map((h) => h.sog).filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  const sogMedianKnots = sogs.length >= 3 ? (sogs.length % 2 ? sogs[(sogs.length - 1) / 2] : (sogs[sogs.length / 2 - 1] + sogs[sogs.length / 2]) / 2) : null;
  return { track, sogMedianKnots, samples: win.length, spanSec: (last - win[0].t) / 1000 };
}

/** Glättungsfenster je nach Entfernung zum Revier: nah 15 min, ab ~20 km 60 min. */
export function smoothingWindowSec(distanceM) {
  const km = Math.max(0, distanceM / 1000);
  return Math.round(Math.min(60, Math.max(15, 15 + (km - 5) * 3)) * 60);
}
