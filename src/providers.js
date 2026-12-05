// Datenquellen für AIS-Schiffsdaten. Alle liefern Nachrichten im selben
// Format an den VesselStore, damit die Berechnung nicht von der Quelle abhängt.
//
//   openwaters Open Waters AIS (openwaters.io) – frei für private Nutzung, Live-Stream
//   demo       simulierte Schiffe auf dem echten Rheinverlauf (zum Ausprobieren)
//   udp        eigener AIS-Empfänger, der NMEA per UDP schickt (AIS-catcher, rtl-ais …)
//   tcp        eigener Empfänger/Dienst, der NMEA über TCP bereitstellt
//   aisstream  aisstream.io (WebSocket) – laut Anbieter nur bis 31.12.2026

const IS_BROWSER = typeof window !== 'undefined' && typeof document !== 'undefined';
import dgram from 'node:dgram';
import net from 'node:net';
import { NmeaParser } from './nmea.js';
import { encodePosition, encodeStatic } from './nmea-encode.js';

export function createProvider(name, ctx) {
  switch (name) {
    case 'openwaters': return new OpenWatersProvider(ctx);
    case 'demo': return new DemoProvider(ctx);
    case 'udp': return new UdpProvider(ctx);
    case 'tcp': return new TcpProvider(ctx);
    case 'aisstream': return new AisstreamProvider(ctx);
    default: throw new Error(`Unbekannte Datenquelle "${name}" (erlaubt: openwaters, demo, udp, tcp, aisstream)`);
  }
}

class BaseProvider {
  constructor({ store, config }) {
    this.store = store;
    this.config = config;
    this.status = { name: this.constructor.label, state: 'starting', detail: null };
  }
  feedLine(parser, line) {
    const msg = parser.push(line);
    if (msg) this.store.ingest(msg);
  }
}

// ---------------------------------------------------------------- UDP
class UdpProvider extends BaseProvider {
  static label = 'Eigener AIS-Empfänger (UDP)';
  start() {
    const port = this.config.providers.udp.port;
    const parser = new NmeaParser();
    const sock = dgram.createSocket('udp4');
    sock.on('message', (buf) => {
      for (const line of buf.toString('latin1').split(/\r?\n/)) if (line) this.feedLine(parser, line);
    });
    sock.on('error', (e) => {
      this.status = { ...this.status, state: 'error', detail: e.message };
      console.error('[udp]', e.message);
    });
    sock.bind(port, () => {
      this.status = { ...this.status, state: 'listening', detail: `UDP-Port ${port}` };
      console.log(`[udp] warte auf NMEA-Daten auf UDP-Port ${port}`);
    });
  }
}

// ---------------------------------------------------------------- TCP
class TcpProvider extends BaseProvider {
  static label = 'AIS-Daten über TCP';
  start() {
    const { host, port } = this.config.providers.tcp;
    const parser = new NmeaParser();
    let backoff = 2000;
    const connect = () => {
      let buffer = '';
      const sock = net.connect({ host, port }, () => {
        backoff = 2000;
        this.status = { ...this.status, state: 'connected', detail: `${host}:${port}` };
        console.log(`[tcp] verbunden mit ${host}:${port}`);
      });
      sock.on('data', (d) => {
        buffer += d.toString('latin1');
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop();
        for (const line of lines) if (line) this.feedLine(parser, line);
      });
      sock.on('error', (e) => {
        this.status = { ...this.status, state: 'error', detail: e.message };
      });
      sock.on('close', () => {
        this.status = { ...this.status, state: 'reconnecting', detail: `neuer Versuch in ${backoff / 1000} s` };
        setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 60000);
      });
    };
    connect();
  }
}

// ---------------------------------------------------------------- Open Waters AIS
// Offenes AIS-Netz (openwaters.io). Live-Stream per WebSocket, dazu alle
// 10 Minuten ein Abruf des Gesamtbilds per REST, damit Name, Länge und
// Tiefgang sofort bekannt sind (Stammdaten werden nur alle ~6 min gefunkt).
// Ohne Token nutzbar; ein kostenloser persönlicher Token hebt die Limits.
// Laut Anbieter: private Nutzung frei, gewerbliche Nutzung nur mit Plan.

export function bboxAround(spot, halfLat) {
  const halfLon = halfLat * 1.6;
  return [spot.lat - halfLat, spot.lon - halfLon, spot.lat + halfLat, spot.lon + halfLon].map((x) => Number(x.toFixed(4)));
}

/** GeoJSON-Feature aus /v1/vessels -> Nachrichten für den VesselStore. */
export function mapOpenWatersFeature(f) {
  const p = f.properties ?? {};
  const mmsi = String(p.mmsi ?? '').padStart(9, '0');
  if (!p.mmsi) return [];
  const out = [{
    kind: 'static', mmsi,
    name: p.name?.trim() || undefined,
    shipType: p.type ?? undefined,
    toBow: p.to_bow, toStern: p.to_stern, toPort: p.to_port, toStarboard: p.to_starboard,
    draught: p.draught,
    destination: p.destination?.trim() || undefined,
  }];
  if (out[0].toBow == null && p.length) { out[0].toBow = p.length; out[0].toStern = 0; }
  if (out[0].toPort == null && p.beam) { out[0].toPort = p.beam; out[0].toStarboard = 0; }
  const [lon, lat] = f.geometry?.coordinates ?? [];
  if (lat != null && lon != null && p.seen) {
    out.push({
      kind: 'position', mmsi, lat, lon,
      sogKnots: p.sog ?? null, cog: p.cog ?? null, heading: p.heading ?? null,
      navStatus: p.nav_status ?? null,
      t: Date.parse(p.seen),
    });
  }
  return out;
}

class OpenWatersProvider extends BaseProvider {
  static label = 'Open Waters AIS';
  constructor(ctx) {
    super(ctx);
    this.parser = new NmeaParser();
  }

  get ua() {
    return 'Rheinwelle/1.1 (privates Foil-Projekt; Schiffswellen-Vorhersage)';
  }

  async snapshot() {
    const c = this.config.providers.openwaters;
    const bbox = bboxAround(this.config.spot, c.boxHalfSizeDeg).join(',');
    const key = c.token ? `&key=${encodeURIComponent(c.token)}` : '';
    try {
      const res = await fetch(`https://ais.openwaters.io/v1/vessels?bbox=${bbox}&max_age=1800${key}`, {
        // Im Browser darf man keinen eigenen User-Agent setzen (und er würde eine CORS-Vorabfrage auslösen)
        headers: IS_BROWSER ? {} : { 'User-Agent': this.ua, Accept: 'application/json' },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      for (const f of j.features ?? []) {
        for (const m of mapOpenWatersFeature(f)) this.store.ingest(m, m.t ?? Date.now());
      }
      this.lastSnapshot = { at: new Date().toISOString(), vessels: (j.features ?? []).length };
    } catch (e) {
      console.warn('[openwaters] Abruf Gesamtbild fehlgeschlagen:', e.message);
    }
  }

  /**
   * Live-Stream mit Rückfallebene:
   * - Open Waters erlaubt nur wenige gleichzeitige Streams pro Internetanschluss.
   *   Ist der Platz belegt (z. B. zweites Handy im selben WLAN), holt die App das
   *   Gesamtbild jede Minute per Abruf und versucht den Stream alle 5 Minuten neu.
   * - Im Browser wird der Stream geschlossen, solange die Seite im Hintergrund ist,
   *   damit kein gesperrtes Handy den Platz blockiert.
   */
  start() {
    const c = this.config.providers.openwaters;
    const [minLat, minLon, maxLat, maxLon] = bboxAround(this.config.spot, c.boxHalfSizeDeg);
    let backoff = 3000;
    let pending = null; // geplanter Neuversuch
    let pollTimer = null;
    this.paused = false;
    this.streamRetryAt = 0;

    const schedule = (ms) => {
      clearTimeout(pending);
      pending = setTimeout(connect, ms);
    };
    const startPolling = () => {
      if (pollTimer) return;
      this.snapshot();
      pollTimer = setInterval(() => { if (!this.paused) this.snapshot(); }, 60000);
    };
    const stopPolling = () => { clearInterval(pollTimer); pollTimer = null; };

    this.snapshot();
    setInterval(() => { if (!this.paused && !pollTimer) this.snapshot(); }, 10 * 60 * 1000).unref?.();

    const connect = () => {
      if (this.paused) return;
      if (this.ws && this.ws.readyState <= 1) return;
      const url = 'wss://ais.openwaters.io/v1/stream' + (c.token ? `?key=${encodeURIComponent(c.token)}` : '');
      let ws;
      try {
        ws = IS_BROWSER ? new WebSocket(url) : new WebSocket(url, { headers: { 'User-Agent': this.ua } });
        this.ws = ws;
      } catch (e) {
        this.status = { ...this.status, state: 'error', detail: e.message };
        startPolling();
        schedule(300000);
        return;
      }
      let lastEvent = Date.now();
      let refused = false;
      const watchdog = setInterval(() => {
        // Kein Lebenszeichen seit 3 Minuten -> neu verbinden
        if (Date.now() - lastEvent > 180000) ws.close();
      }, 30000);
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'subscribe', bbox: [[minLat, minLon, maxLat, maxLon]], snapshot: true }));
      };
      ws.onmessage = (ev) => {
        lastEvent = Date.now();
        let m;
        try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString()); } catch { return; }
        if (m.type === 'welcome') {
          backoff = 3000;
          stopPolling();
          this.status = { ...this.status, state: 'connected', detail: c.token ? 'verbunden (persönlicher Token)' : 'verbunden (ohne Token)' };
          return;
        }
        if (m.type === 'error') {
          const text = String(m.message ?? m.error ?? 'Fehler vom Server');
          if (/concurrent|too many|limit/i.test(text)) {
            // Platz belegt: auf minütlichen Abruf umschalten
            refused = true;
            this.status = { ...this.status, state: 'polling', detail: 'Live-Stream belegt (anderes Gerät im selben Netz?) – Abruf jede Minute' };
            startPolling();
          } else {
            this.status = { ...this.status, state: 'error', detail: text.slice(0, 160) };
          }
          console.warn('[openwaters] Fehler:', m);
          return;
        }
        if (m.type !== 'event') return;
        const t = Date.parse(m.time) || Date.now();
        const lines = Array.isArray(m.nmea) ? m.nmea : m.nmea ? [m.nmea] : [];
        let handled = false;
        for (const line of lines) {
          const msg = this.parser.push(line);
          if (msg) { this.store.ingest(msg, t); handled = true; }
        }
        // Rückfallebene: bereits dekodierte Nachricht im aisstream-Format
        if (!handled && m.message && m.msg_type) {
          const mapped = mapAisstream({ MessageType: m.msg_type, MetaData: { MMSI: m.mmsi }, Message: { [m.msg_type]: m.message } });
          if (mapped) this.store.ingest(mapped, t);
        }
      };
      ws.onerror = () => {};
      ws.onclose = (e) => {
        clearInterval(watchdog);
        if (this.ws === ws) this.ws = null;
        if (this.paused) return;
        if (refused) { schedule(300000); return; }
        this.status = { ...this.status, state: 'reconnecting', detail: `getrennt (${e.code ?? '–'}) – neuer Versuch in ${Math.round(backoff / 1000)} s` };
        // nach mehreren Fehlversuchen zusätzlich abrufen, damit die Daten frisch bleiben
        if (backoff >= 24000) startPolling();
        schedule(backoff);
        backoff = Math.min(backoff * 2, 120000);
      };
    };

    /** Seite im Hintergrund: Stream schließen (Platz freigeben). */
    this.pause = () => {
      this.paused = true;
      clearTimeout(pending);
      try { this.ws?.close(); } catch {}
    };
    /** Seite wieder sichtbar: Gesamtbild holen, Stream neu aufbauen. */
    this.resume = () => {
      const wasPaused = this.paused;
      this.paused = false;
      this.snapshot();
      if (wasPaused || !this.ws) { backoff = 3000; schedule(200); }
    };

    connect();
  }
}

// ---------------------------------------------------------------- aisstream.io
class AisstreamProvider extends BaseProvider {
  static label = 'aisstream.io';
  start() {
    const key = this.config.providers.aisstream.apiKey;
    if (!key) {
      this.status = { ...this.status, state: 'error', detail: 'Kein API-Schlüssel (AISSTREAM_API_KEY) gesetzt' };
      console.error('[aisstream] Kein API-Schlüssel gesetzt.');
      return;
    }
    if (typeof WebSocket === 'undefined') {
      this.status = { ...this.status, state: 'error', detail: 'Node.js 22 oder neuer nötig (WebSocket)' };
      return;
    }
    const { lat, lon } = this.config.spot;
    const dLat = this.config.providers.aisstream.boxHalfSizeDeg;
    const dLon = dLat * 1.6;
    let backoff = 3000;
    const connect = () => {
      const ws = new WebSocket('wss://stream.aisstream.io/v0/stream');
      ws.onopen = () => {
        backoff = 3000;
        ws.send(JSON.stringify({
          APIKey: key,
          BoundingBoxes: [[[lat - dLat, lon - dLon], [lat + dLat, lon + dLon]]],
          FilterMessageTypes: ['PositionReport', 'ShipStaticData', 'StandardClassBPositionReport', 'StaticDataReport'],
        }));
        this.status = { ...this.status, state: 'connected', detail: 'verbunden' };
        console.log('[aisstream] verbunden');
      };
      ws.onmessage = async (ev) => {
        try {
          const raw = typeof ev.data === 'string' ? ev.data : Buffer.from(await ev.data.arrayBuffer?.() ?? ev.data).toString();
          const msg = mapAisstream(JSON.parse(raw));
          if (msg) this.store.ingest(msg);
        } catch (e) {
          /* einzelne kaputte Nachricht ignorieren */
        }
      };
      ws.onerror = (e) => {
        this.status = { ...this.status, state: 'error', detail: e.message ?? 'Verbindungsfehler' };
      };
      ws.onclose = (e) => {
        this.status = { ...this.status, state: 'reconnecting', detail: `getrennt (${e.code}) – neuer Versuch in ${backoff / 1000} s` };
        setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 120000);
      };
    };
    connect();
  }
}

export function mapAisstream(j) {
  const type = j.MessageType;
  const meta = j.MetaData ?? {};
  const body = j.Message?.[type];
  if (!body) return null;
  const mmsi = String(body.UserID ?? meta.MMSI ?? '').padStart(9, '0');
  if (type === 'PositionReport' || type === 'StandardClassBPositionReport') {
    return {
      kind: 'position',
      mmsi,
      name: meta.ShipName?.trim() || undefined,
      navStatus: body.NavigationalStatus ?? null,
      sogKnots: body.Sog >= 102.3 ? null : body.Sog,
      cog: body.Cog >= 360 ? null : body.Cog,
      heading: body.TrueHeading === 511 ? null : body.TrueHeading,
      lat: body.Latitude,
      lon: body.Longitude,
      classB: type !== 'PositionReport',
    };
  }
  if (type === 'ShipStaticData') {
    const d = body.Dimension ?? {};
    return {
      kind: 'static',
      mmsi,
      name: body.Name?.trim(),
      shipType: body.Type,
      toBow: d.A, toStern: d.B, toPort: d.C, toStarboard: d.D,
      draught: body.MaximumStaticDraught,
      destination: body.Destination?.trim(),
    };
  }
  if (type === 'StaticDataReport') {
    const a = body.ReportA ?? {};
    const b = body.ReportB ?? {};
    const d = b.Dimension ?? {};
    return {
      kind: 'static',
      mmsi,
      name: a.Valid ? a.Name?.trim() : undefined,
      shipType: b.Valid ? b.ShipType : undefined,
      toBow: d.A, toStern: d.B, toPort: d.C, toStarboard: d.D,
    };
  }
  return null;
}

// ---------------------------------------------------------------- Demo
const DEMO_NAMES = ['LORELEI II', 'HELIOS', 'DE HOOP', 'WALDSTEIN', 'NORDSTERN', 'ANNA-MARIA', 'CORNELIA', 'STOLZENFELS',
  'VIKTORIA', 'RHEINGOLD', 'MARGARETHA', 'AQUILA', 'JOHANNA K', 'ZEELAND', 'BERGFALKE', 'SIEBENGEBIRGE', 'NIEDERRHEIN',
  'PRIMUS', 'ELISA', 'DRACHENFELS', 'MOSELLA', 'CATHARINA', 'TRITON', 'HENRIETTE'];

const PROFILES = [
  // [Anteil, Bezeichnung, AIS-Typ, Länge, Breite, Tiefgang leer, Tiefgang beladen]
  [0.45, 'Motorgüterschiff', 79, [80, 110], 9.5, 1.3, 2.9],
  [0.22, 'Tankschiff', 80, [86, 110], 11.4, 1.5, 3.0],
  [0.13, 'Containerschiff', 79, [105, 135], 11.4, 1.6, 2.8],
  [0.12, 'Schubverband', 79, [172, 193], 11.4, 1.4, 2.8],
  [0.08, 'Kabinenschiff', 60, [110, 135], 11.4, 1.6, 1.7],
];

class DemoProvider extends BaseProvider {
  static label = 'Demo (simulierte Schiffe)';
  constructor(ctx) {
    super(ctx);
    this.river = ctx.river;
    this.spot = ctx.spotProjection;
    this.ships = [];
    this.parser = new NmeaParser();
    this.nextMmsi = 0;
  }

  rand(a, b) { return a + Math.random() * (b - a); }

  spawn(initial = false) {
    const r = Math.random();
    let acc = 0;
    let p = PROFILES[0];
    for (const prof of PROFILES) { acc += prof[0]; if (r <= acc) { p = prof; break; } }
    const [, label, type, [lMin, lMax], beam, tEmpty, tLoaded] = p;
    const loaded = Math.random() < 0.6;
    const dir = Math.random() < 0.55 ? 'upstream' : 'downstream';
    const length = Math.round(this.rand(lMin, lMax));
    const draught = Number((loaded ? this.rand(tLoaded - 0.4, tLoaded) : this.rand(tEmpty, tEmpty + 0.3)).toFixed(1));
    // Geschwindigkeit über Grund (km/h): Bergfahrt beladen langsam, Talfahrt schnell
    const kmh = dir === 'upstream' ? (loaded ? this.rand(7, 10) : this.rand(9.5, 13)) : this.rand(14, 20);
    const span = 16000;
    const start = initial
      ? this.spot.station + this.rand(-span, span)
      : this.spot.station + (dir === 'upstream' ? span : -span);
    const lane = (dir === 'upstream' ? 1 : -1) * this.rand(35, 85);
    const mmsi = String((Math.random() < 0.6 ? 211 : 244) * 1e6 + 100000 + (this.nextMmsi * 7919) % 899999);
    const name = DEMO_NAMES[(this.nextMmsi * 7) % DEMO_NAMES.length];
    this.nextMmsi++;
    this.ships.push({
      mmsi, label, name, type, length, beam, draught,
      dir, v: (kmh / 3.6) * (dir === 'upstream' ? -1 : 1), station: start, lane, lastStatic: 0,
      destination: dir === 'upstream' ? ['BASEL', 'MANNHEIM', 'KOBLENZ', 'FRANKFURT'][Math.floor(Math.random() * 4)]
        : ['ROTTERDAM', 'DUISBURG', 'ANTWERPEN', 'AMSTERDAM'][Math.floor(Math.random() * 4)],
    });
  }

  tick(dtSec) {
    const now = Date.now();
    for (const s of this.ships) {
      s.station += s.v * dtSec;
      const p = this.river.pointAt(s.station, s.lane + Math.sin(now / 90000 + s.lane) * 6);
      const cog = s.v > 0 ? p.flowBearing : (p.flowBearing + 180) % 360;
      for (const line of encodePosition({ mmsi: s.mmsi, sogKnots: Math.abs(s.v) / 0.514444, lat: p.lat, lon: p.lon, cog, heading: Math.round(cog) % 360 })) {
        this.feedLine(this.parser, line);
      }
      if (now - s.lastStatic > 180000) {
        s.lastStatic = now;
        for (const line of encodeStatic({ mmsi: s.mmsi, name: s.name, shipType: s.type, toBow: Math.round(s.length * 0.75), toStern: s.length - Math.round(s.length * 0.75), toPort: Math.floor(s.beam / 2), toStarboard: Math.ceil(s.beam / 2), draught: s.draught, destination: s.destination })) {
          this.feedLine(this.parser, line);
        }
      }
    }
    this.ships = this.ships.filter((s) => s.station > 0 && s.station < this.river.length && Math.abs(s.station - this.spot.station) < 20000);
    if (Math.random() < dtSec / (60 * this.config.providers.demo.avgMinutesBetweenShips)) this.spawn();
  }

  start() {
    for (let i = 0; i < this.config.providers.demo.initialShips; i++) this.spawn(true);
    // Verlauf der letzten Minuten vorab simulieren, damit Geschwindigkeiten sofort stabil sind
    const step = 10;
    const ships = this.ships;
    for (const s of ships) s.station -= s.v * 300;
    let t = Date.now() - 300000;
    for (let i = 0; i < 300; i += step) {
      t += step * 1000;
      for (const s of ships) {
        s.station += s.v * step;
        const p = this.river.pointAt(s.station, s.lane);
        const cog = s.v > 0 ? p.flowBearing : (p.flowBearing + 180) % 360;
        const [line] = encodePosition({ mmsi: s.mmsi, sogKnots: Math.abs(s.v) / 0.514444, lat: p.lat, lon: p.lon, cog, heading: Math.round(cog) % 360 });
        const msg = this.parser.push(line);
        if (msg) this.store.ingest(msg, t);
      }
    }
    for (const s of ships) s.lastStatic = 0;
    this.tick(0);
    setInterval(() => this.tick(10), 10000).unref?.();
    this.status = { ...this.status, state: 'running', detail: `${this.ships.length} simulierte Schiffe` };
    setInterval(() => { this.status.detail = `${this.ships.length} simulierte Schiffe`; }, 10000).unref?.();
  }
}
