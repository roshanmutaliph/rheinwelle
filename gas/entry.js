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
import { River } from '../src/river.js';
import { angleDiff } from '../src/geo.js';
import { mapOpenWatersFeature } from '../src/openwaters-map.js';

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
export async function collect({ storage, maxTracks = 35, budgetMs = 3.5 * 60000, now = Date.now(), snapshots = [], pauseMs = 6000 }) {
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
  // 1. Durchfahrten aus den eigenen 10-Minuten-Meldungen (Blatt „Anfahrt“) – ganz ohne Fahrtspur-Abfragen
  let fromSnapshots = 0;
  for (const s of snapshots) {
    const p = core.passages.passageFromTrack(s.v, null, cfg.directions ?? ['upstream'], { kmPoints: s.pts, strict: true });
    if (p) { core.passages.upsert(p); core.passages.checked[s.v.mmsi] = Date.now(); fromSnapshots++; }
  }
  // 2. Übrige Schiffe per Fahrtspur prüfen – gedrosselt (Open Waters erlaubt ohne Schlüssel 12 Spuren pro Minute)
  await core.passages.loadHistory({ maxTracks, budgetMs, pauseMs, directions: cfg.directions ?? ['upstream'] });
  core.passages.status.fromSnapshots = fromSnapshots;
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

// ---------------- Anfahrt: Bergfahrer zwischen Krefeld und Köln alle 10 Minuten mitschreiben.
// Daraus rechnet die App das Tempo jedes Schiffs über die letzte Stunde – auch wenn niemand
// die Seite offen hat. Eine Zeile je Schiff und Meldung.
export const APPROACH_BBOX = [50.93, 6.6, 51.34, 7.06];
export const APPROACH_COLUMNS = ['Datum', 'Uhrzeit', 'Schiff', 'MMSI', 'Rhein-km', 'Fahrt über Grund km/h', 'Tiefgang m', 'Ziel (AIS)', 'Zeitpunkt (UTC)'];

export async function approach({ now = Date.now() } = {}) {
  const river = new River(riverData.coordinates, config.river.kmAnchor);
  const revierKm = profilesData.revier?.vonKm ?? 693;
  const res = await fetch(`https://ais.openwaters.io/v1/vessels?bbox=${APPROACH_BBOX.join(',')}&max_age=1800`);
  if (!res.ok) throw new Error(`Open Waters antwortet mit ${res.status}`);
  const j = await res.json();
  const rows = [], vessels = {};
  for (const f of j.features ?? []) {
    const msgs = mapOpenWatersFeature(f);
    const st = msgs.find((m) => m.kind === 'static') ?? {};
    const pos = msgs.find((m) => m.kind === 'position');
    if (!pos || !Number.isFinite(pos.t) || now - pos.t > 30 * 60000) continue;
    if ((pos.sogKnots ?? 0) < 1 || [1, 5, 6].includes(pos.navStatus)) continue;
    const pr = river.project(pos.lat, pos.lon);
    if (Math.abs(pr.offset) > 250) continue; // Hafenbecken
    if (pr.km < revierKm - 4) continue; // weit oberhalb des Reviers (bis ~Mülheim/Deutz mitschreiben, damit Durchfahrten erkennbar sind)
    if (angleDiff(pos.cog ?? 0, pr.flowBearing) < 110) continue; // nur Bergfahrer (gegen die Strömung)
    const t = new Date(pos.t);
    const local = new Date(t.toLocaleString('en-US', { timeZone: 'Europe/Berlin' }));
    rows.push([
      new Date(local.getFullYear(), local.getMonth(), local.getDate()),
      `${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}`,
      st.name ?? '', pos.mmsi, r1(pr.km, 2), r1(pos.sogKnots * 1.852, 1), r1(st.draught, 1), st.destination ?? '', t.toISOString(),
    ]);
    const pp = f.properties ?? {};
    vessels[pos.mmsi] = { mmsi: pos.mmsi, name: st.name ?? pp.name ?? '', length: pp.length ?? null, beam: pp.beam ?? null, draught: st.draught ?? pp.draught ?? null, type: pp.type ?? null, destination: st.destination ?? pp.destination ?? null, cog: pos.cog ?? null };
  }
  return { rows, vessels };
}

/**
 * Kandidaten für Durchfahrten aus den gesammelten Meldungen: Schiff war in den letzten 2 Stunden
 * unterhalb des Reviers (km > bisKm) und ist jetzt oberhalb (km < vonKm).
 * @param history { mmsi: [{ t, km, sog (kn) }] }
 */
export function snapshotCandidates(history, vessels, now = Date.now()) {
  const rv = profilesData.revier ?? { vonKm: 693, bisKm: 695.8 };
  const out = [];
  for (const [mmsi, list] of Object.entries(history)) {
    const pts = list.filter((p) => now - p.t < 3 * 3600000).sort((a, b) => a.t - b.t);
    if (pts.length < 2) continue;
    const last = pts[pts.length - 1];
    if (!(last.km < rv.vonKm) || now - last.t > 3600000) continue;
    if (!pts.some((p) => p.km > rv.bisKm && last.t - p.t < 2 * 3600000)) continue;
    const v = vessels[mmsi] ?? { mmsi, name: list.name ?? '' };
    out.push({ v, pts });
  }
  return out;
}
