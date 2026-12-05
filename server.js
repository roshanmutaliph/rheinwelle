// Rheinwelle – Vorhersage von Schiffswellen am Rhein (Köln).
// Start:  node server.js            (Einstellungen in config.json)
// Ohne Abhängigkeiten, benötigt Node.js 22 oder neuer.
// Es gibt auch eine Version ohne Server für GitHub Pages: siehe web/ und README.

import { createServer } from 'node:http';
import { readFileSync, existsSync, appendFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, extname, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCore } from './src/core.js';
import { createProvider } from './src/providers.js';
import { fileStorage } from './src/storage-node.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
export function loadConfig(path = join(ROOT, 'config.json')) {
  const config = JSON.parse(readFileSync(path, 'utf8'));
  const env = process.env;
  if (env.AIS_PROVIDER) config.provider = env.AIS_PROVIDER;
  if (env.AISSTREAM_API_KEY) config.providers.aisstream.apiKey = env.AISSTREAM_API_KEY;
  if (env.OPENWATERS_TOKEN) config.providers.openwaters.token = env.OPENWATERS_TOKEN;
  if (env.PORT) config.server.port = Number(env.PORT);
  if (env.UDP_PORT) config.providers.udp.port = Number(env.UDP_PORT);
  if (env.TCP_HOST) config.providers.tcp.host = env.TCP_HOST;
  if (env.TCP_PORT) config.providers.tcp.port = Number(env.TCP_PORT);
  // In der App gesetzter Spot (Karte → „Spot hier setzen“) hat Vorrang vor config.json
  const settingsPath = join(ROOT, config.settingsFile ?? 'data/einstellungen.json');
  if (existsSync(settingsPath)) {
    try {
      const s = JSON.parse(readFileSync(settingsPath, 'utf8'));
      if (s.spot && Number.isFinite(s.spot.lat) && Number.isFinite(s.spot.lon)) config.spot = { ...config.spot, ...s.spot };
    } catch (e) { console.error('einstellungen.json nicht lesbar:', e.message); }
  }
  if (env.SPOT_LAT) config.spot.lat = Number(env.SPOT_LAT);
  if (env.SPOT_LON) config.spot.lon = Number(env.SPOT_LON);
  return config;
}

/**
 * @param files  optionale Pfade für Tests: { logbookFile, settingsFile, memoryFile, forecastFile }
 */
export function createApp(config, { logbookFile, settingsFile, memoryFile, forecastFile } = {}) {
  // Ablage der gesammelten Daten. Auf dem Mac-Server zeigt DATA_DIR in den
  // Google-Drive-Ordner (siehe mac/einrichten.sh); sonst der Ordner data/.
  let dataDir = process.env.DATA_DIR || (logbookFile ? dirname(logbookFile) : join(ROOT, 'data'));
  let dataWarning = null;
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, '.schreibtest'), new Date().toISOString());
  } catch (e) {
    // z. B. macOS verweigert dem Hintergrunddienst den Zugriff auf Google Drive
    if (!process.env.FALLBACK_DATA_DIR) throw e;
    dataWarning = `Kein Zugriff auf ${dataDir} (${e.code ?? e.message}) – Daten liegen vorübergehend in ${process.env.FALLBACK_DATA_DIR}`;
    console.error(dataWarning);
    dataDir = process.env.FALLBACK_DATA_DIR;
    mkdirSync(dataDir, { recursive: true });
  }
  const storage = fileStorage({
    bewertungen: logbookFile ?? join(dataDir, 'bewertungen.json'),
    schiffe: memoryFile ?? join(dataDir, 'schiffe.json'),
    einstellungen: settingsFile ?? join(dataDir, 'einstellungen.json'),
    passagen: join(dataDir, 'passagen.json'),
    spurpruefung: join(dataDir, 'spurpruefung.json'),
    punkteskala: join(dataDir, 'punkteskala.json'),
    vorhersagen: forecastFile ?? join(dataDir, 'vorhersagen.json'),
  });
  const logPassage = (p) => appendCsv(join(dataDir, `durchfahrten-${p.passedAt.slice(0, 4)}.csv`), passageRow(p));
  const writeRatingsCsv = () => { try { writeFileSync(join(dataDir, 'bewertungen.csv'), '\ufeff' + core.ratings.toCSV()); } catch (e) { console.error(e.message); } };
  const core = createCore(config, {
    riverData: JSON.parse(readFileSync(join(ROOT, config.river.file), 'utf8')),
    profilesData: JSON.parse(readFileSync(join(ROOT, config.river.profilesFile), 'utf8')),
    storage,
    offlineGauge: config.provider === 'demo' && process.env.DEMO_LIVE_GAUGE !== '1',
    createProvider,
    onPassage: config.provider === 'demo' ? null : logPassage,
  });

  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

  const json = (res, code, obj, cache = 'no-store') => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache });
    res.end(JSON.stringify(obj));
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    try {
      if (path.startsWith('/api/')) {
        const body = req.method === 'POST' ? await readBody(req) : {};
        const r = core.handleApi(req.method, path, Object.fromEntries(url.searchParams), body);
        if (!r) { res.writeHead(404); return res.end(); }
        if (path.startsWith('/api/bewertung') && req.method !== 'GET' && r.status < 300) writeRatingsCsv();
        if (path === '/api/health') r.json = { ...r.json, dataDir, dataWarning, version: JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version };
        if (r.text != null) {
          res.writeHead(r.status, { 'Content-Type': r.type, 'Content-Disposition': path.endsWith('.csv') ? 'attachment; filename="schiffsbewertungen.csv"' : 'inline' });
          return res.end(r.text);
        }
        return json(res, r.status, r.json);
      }
      const rel = normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, '');
      const file = join(ROOT, 'public', rel);
      if (!file.startsWith(join(ROOT, 'public')) || !existsSync(file)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Nicht gefunden');
      }
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
      res.end(await readFile(file));
    } catch (e) {
      console.error(e);
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Interner Fehler');
    }
  });

  return { ...core, server, dataDir, get spotProjection() { return core.spotProjection; } };
}

// ---- Protokoll aller Durchfahrten (eine CSV-Datei pro Jahr, für Excel/Google Sheets)
const CSV_COLS = ['Datum', 'Uhrzeit', 'Schiff', 'MMSI', 'Richtung', 'Typ', 'Beladung', 'Länge m', 'Breite m', 'Tiefgang m', 'Ladung t (geschätzt)', 'Auslastung %', 'Fahrt durchs Wasser km/h', 'Wellentempo km/h', 'Welle 30 m', 'Punkte (Rechnung)', 'Pegel Köln cm'];
const num = (x, d = 1) => (x == null || !Number.isFinite(Number(x)) ? '' : Number(x).toFixed(d).replace('.', ','));
export function passageRow(p) {
  const t = new Date(p.passedAt);
  return [
    t.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' }),
    t.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }),
    p.name, p.mmsi, p.direction === 'upstream' ? 'Berg' : p.direction === 'downstream' ? 'Tal' : '', p.category, p.loadClass,
    num(p.length, 0), num(p.beam, 1), num(p.draught, 1), num(p.cargoTonnes, 0), p.loadRatio == null ? '' : Math.round(p.loadRatio * 100),
    num(p.stwKnots != null ? p.stwKnots * 1.852 : null), num(p.waveSpeed_kmh), num(p.height30_m, 2), num(p.modelPoints), num(p.gaugeCm, 0),
  ];
}
export function appendCsv(file, row) {
  const q = (v) => (v == null ? '' : /[;"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  if (!existsSync(file)) appendFileSync(file, '\ufeff' + CSV_COLS.join(';') + '\n');
  appendFileSync(file, row.map(q).join(';') + '\n');
}
function readBody(req, limit = 10000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > limit) { reject(new Error('zu groß')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
    req.on('error', reject);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  const app = createApp(config);
  app.gauge.start();
  app.provider.start();
  setInterval(() => app.board(), 20000); // hält die Vorhersagen fürs Logbuch aktuell, auch ohne offene Seite
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { app.persist(Date.now(), true); process.exit(0); });
  app.server.listen(config.server.port, () => {
    console.log(`Rheinwelle läuft: http://localhost:${config.server.port}`);
    const rv = app.profiles.revier;
    if (rv) console.log(`Revier: ${rv.name} (Rhein-km ${rv.vonKm}–${rv.bisKm})`);
    console.log(`Datenquelle: ${config.provider}`);
    console.log(`Daten-Ordner: ${app.dataDir}`);
  });
}
