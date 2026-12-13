// Tabelle der Durchfahrten (CSV für Excel / Google Sheets) – mit Punkten 0–10.
// Wird vom Mac-Server in Google Drive geschrieben (durchfahrten-JJJJ.csv) und
// steht in der App als Download bereit (Unterseite „Schiffe bewerten“).

export const CSV_COLS = [
  'Datum', 'Uhrzeit', 'Schiff', 'MMSI', 'Richtung', 'Typ', 'Beladung', 'Länge m', 'Breite m', 'Tiefgang m',
  'Ladung t (geschätzt)', 'Auslastung %', 'Fahrt über Grund km/h', 'Fahrt durchs Wasser km/h', 'Wellentempo km/h', 'Welle 30 m',
  'Punkte 0–10', 'Punkte von', 'Pegel Köln cm', 'Wind km/h', 'Böen km/h', 'Wind aus', 'Quelle', 'Ziel (AIS)', 'Fahrstunden/Tag', 'Betrieb',
];

import { compassName } from './wind.js';

const num = (x, d = 1) => (x == null || x === '' || !Number.isFinite(Number(x)) ? '' : Number(x).toFixed(d).replace('.', ','));
const q = (v) => (v == null ? '' : /[;"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

/** Eine Zeile. p = Durchfahrt mit p.rating (eure Bewertung) und p.expected (Punkte der App). */
export function passageRow(p) {
  const t = new Date(p.passedAt);
  let points = '', by = '';
  if (p.ratedN) { points = p.ratedAvg; by = `eure Bewertung (${p.ratedN})`; }
  else if (p.rating) { points = p.rating.points; by = 'eure Bewertung'; }
  else if (p.expected) {
    points = p.expected.points;
    by = p.expected.basis === 'dieses Schiff' ? 'App (Schiff schon bewertet)' : p.expected.basis === 'ähnliche Schiffe' ? 'App (ähnliche Schiffe bewertet)' : 'App (Rechnung)';
  }
  return [
    t.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' }),
    t.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }),
    p.name, p.mmsi, p.direction === 'upstream' ? 'Berg' : p.direction === 'downstream' ? 'Tal' : '', p.category, p.loadClass,
    num(p.length, 0), num(p.beam, 1), num(p.draught, 1), num(p.cargoTonnes, 0), p.loadRatio == null ? '' : Math.round(p.loadRatio * 100),
    num(p.sogKnots != null ? p.sogKnots * 1.852 : null), num(p.stwKnots != null ? p.stwKnots * 1.852 : null), num(p.waveSpeed_kmh), num(p.height30_m, 2),
    points, by, num(p.gaugeCm, 0), num(p.windKmh, 0), num(p.gustsKmh, 0), p.windDirDeg == null ? '' : `${compassName(p.windDirDeg)} (${Math.round(p.windDirDeg)}°)`, p.source === 'live' ? 'live gesehen' : 'aus Fahrtspur nachgeladen',
    p.destination ?? '',
    num(p.hoursPerDay, 1), p.operatingMode == null ? '' : p.operatingMode === 24 ? 'rund um die Uhr' : p.operatingMode === 18 ? 'bis 18 h' : 'tagsüber (bis 14 h)',
  ];
}

export function toCsv(items) {
  return '\ufeff' + [CSV_COLS.join(';'), ...items.map((p) => passageRow(p).map(q).join(';'))].join('\n') + '\n';
}
