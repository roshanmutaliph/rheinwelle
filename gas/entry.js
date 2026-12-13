// Sammler für Google Apps Script: läuft alle paar Stunden auf Googles Servern,
// schlägt bei Open Waters die Bergfahrer der letzten 48 h nach und schreibt
// jede neue Durchfahrt durchs Revier als Zeile in die Google-Tabelle.
// Gebaut mit: node tools/build-gas.mjs  →  gas/Rheinwelle.gs

import { createCore } from '../src/core.js';
import { CSV_COLS } from '../src/table.js';
import { compassName } from '../src/wind.js';
import config from '../config.json';
import riverData from '../data/rhein.json';
import profilesData from '../data/querprofile.json';

const PEGEL = 'https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations';

/** Wert einer Messreihe am nächsten zum Zeitpunkt t (ms). */
function nearest(series, t) {
  let best = null, bd = Infinity;
  for (const m of series) {
    const d = Math.abs(Date.parse(m.timestamp) - t);
    if (d < bd) { bd = d; best = m.value; }
  }
  return bd < 3 * 3600000 ? best : null;
}

const r1 = (x, d = 1) => (x == null || !Number.isFinite(Number(x)) ? '' : Number(Number(x).toFixed(d)));

/** Zeile für die Google-Tabelle – echte Zahlen und Datum, keine Texte. */
export function sheetRow(p) {
  const t = new Date(p.passedAt);
  let points = '', by = '';
  if (p.ratedN) { points = p.ratedAvg; by = `eure Bewertung (${p.ratedN})`; }
  else if (p.expected) {
    points = p.expected.points;
    by = p.expected.basis === 'dieses Schiff' ? 'App (Schiff schon bewertet)' : p.expected.basis === 'ähnliche Schiffe' ? 'App (ähnliche Schiffe bewertet)' : 'App (Rechnung)';
  }
  const local = new Date(t.toLocaleString('en-US', { timeZone: 'Europe/Berlin' }));
  return [
    new Date(local.getFullYear(), local.getMonth(), local.getDate()),
    `${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}`,
    p.name, String(p.mmsi), p.direction === 'upstream' ? 'Berg' : p.direction === 'downstream' ? 'Tal' : '', p.category ?? '', p.loadClass ?? '',
    r1(p.length, 0), r1(p.beam, 1), r1(p.draught, 1), r1(p.cargoTonnes, 0), p.loadRatio == null ? '' : Math.round(p.loadRatio * 100),
    r1(p.sogKnots != null ? p.sogKnots * 1.852 : null), r1(p.stwKnots != null ? p.stwKnots * 1.852 : null), r1(p.waveSpeed_kmh), r1(p.height30_m, 2),
    points, by, r1(p.gaugeCm, 0), r1(p.windKmh, 0), r1(p.gustsKmh, 0), p.windDirDeg == null ? '' : `${compassName(p.windDirDeg)} (${Math.round(p.windDirDeg)}°)`, p.source === 'live' ? 'live gesehen' : 'aus Fahrtspur nachgeladen',
    p.passedAt,
    p.destination ?? '',
    r1(p.hoursPerDay, 1), p.operatingMode == null ? '' : p.operatingMode === 24 ? 'rund um die Uhr' : p.operatingMode === 18 ? 'bis 18 h' : 'tagsüber (bis 14 h)',
  ];
}

const TAIL = ['Ziel (AIS)', 'Fahrstunden/Tag', 'Betrieb'];
export const COLUMNS = [...CSV_COLS.filter((c) => !TAIL.includes(c)), 'Zeitpunkt (UTC)', ...TAIL];

/**
 * Ein Durchgang. storage: { read(key), write(key, obj) }.
 * Gibt die neuen Durchfahrten zurück (noch nicht in der Tabelle).
 */
export async function collect({ storage, maxTracks = 150, budgetMs = 3.5 * 60000, now = Date.now() }) {
  const cfg = JSON.parse(JSON.stringify(config));
  const core = createCore(cfg, {
    riverData, profilesData, storage, offlineGauge: false,
    createProvider: () => ({ start() {}, stop() {}, pause() {}, resume() {}, status: {} }),
  });
  await core.gauge.refresh();
  await core.wind.refresh();

  // Pegel und Abfluss zum Zeitpunkt jeder Durchfahrt (PEGELONLINE hält 30 Tage vor)
  const series = {};
  for (const k of ['W', 'Q']) {
    try {
      const r = await fetch(`${PEGEL}/${cfg.gauge.stationUuid}/${k}/measurements.json?start=P3D`);
      series[k] = r.ok ? await r.json() : [];
    } catch { series[k] = []; }
  }
  const current = { ...core.gauge.state };
  const orig = core.passages.estimate;
  core.passages.estimate = (v, sog, km, t) => {
    core.gauge.state = { ...current, gaugeCm: nearest(series.W, t) ?? current.gaugeCm, dischargeM3s: nearest(series.Q, t) ?? current.dischargeM3s };
    const est = orig(v, sog, km, t);
    if (est) est.gaugeCm = core.gauge.state.gaugeCm;
    return est;
  };

  const before = new Set(core.passages.items.map((p) => p.mmsi + '|' + p.passedAt));
  await core.passages.loadHistory({ maxTracks, budgetMs, directions: cfg.directions ?? ['upstream'] });
  core.gauge.state = current;

  // Pegel zur Durchfahrt nachtragen
  for (const p of core.passages.items) {
    if (p.gaugeCm == null) p.gaugeCm = nearest(series.W, Date.parse(p.passedAt)) ?? null;
  }

  // schon in die Tabelle geschrieben? (gleiches Schiff, ±3 h)
  const logged = storage.read('eingetragen')?.items ?? [];
  const isLogged = (p) => logged.some((x) => x.mmsi === p.mmsi && Math.abs(Date.parse(x.passedAt) - Date.parse(p.passedAt)) < 3 * 3600000);
  // Nur fertige Durchfahrten (Heck vor über 10 min aus dem Revier)
  const fresh = core.passages.items
    .filter((p) => !isLogged(p) && Date.parse(p.exitAt ?? p.passedAt) < now - 10 * 60000)
    .sort((a, b) => Date.parse(a.passedAt) - Date.parse(b.passedAt));
  const rows = fresh.map((p) => sheetRow(core.enrichPassage(p)));
  const keep = logged.filter((x) => now - Date.parse(x.passedAt) < 4 * 86400000);
  for (const p of fresh) keep.push({ mmsi: p.mmsi, passedAt: p.passedAt });
  storage.write('eingetragen', { items: keep });
  core.persist(Date.now(), true);
  return { rows, status: core.passages.status, gaugeCm: current.gaugeCm, gaugeError: current.error, total: core.passages.items.length, newCount: rows.length, before: before.size };
}
