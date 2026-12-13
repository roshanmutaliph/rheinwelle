import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { River } from '../src/river.js';
import { Passages } from '../src/passages.js';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url)));
config.model.minPlausibleDraught_m = 0.8; config.model.maxPlausibleDraught_m = 4.5;
const river = new River(JSON.parse(readFileSync(new URL('../data/rhein.json', import.meta.url))).coordinates, config.river.kmAnchor);
const profiles = JSON.parse(readFileSync(new URL('../data/querprofile.json', import.meta.url)));
const revier = profiles.revier;
const kmToStation = (km) => km * 1000 - river.kmOffset;

function track(fromKm, toKm, startMs, kmh) {
  const coords = [], times = [];
  const step = fromKm < toKm ? 0.2 : -0.2;
  let t = startMs;
  for (let km = fromKm; step > 0 ? km <= toKm : km >= toKm; km += step) {
    const p = river.pointAt(kmToStation(km), 20);
    coords.push([p.lon, p.lat]);
    times.push(new Date(t).toISOString());
    t += (0.2 / kmh) * 3600000;
  }
  return { geometry: { type: 'LineString', coordinates: coords }, properties: { times } };
}

test('Spur eines Bergfahrers durchs Revier wird als Vorbeifahrt erkannt', () => {
  const ps = new Passages({ river, revier, config });
  const start = Date.now() - 20 * 3600000;
  const tr = track(700, 688, start, 10); // stromauf: km sinkt
  const p = ps.passageFromTrack({ mmsi: 211000001, name: 'TEST', length: 110, beam: 11.4, draught: 2.6, type: 70 }, tr, ['upstream']);
  assert.ok(p, 'Vorbeifahrt gefunden');
  assert.equal(p.direction, 'upstream');
  assert.equal(p.category, 'Güterschiff');
  const t = Date.parse(p.passedAt);
  // Mitte des Reviers (km ~693,85) wird nach ~(700-693,85)/10 h erreicht
  assert.ok(Math.abs(t - (start + ((700 - 693.85) / 10) * 3600000)) < 15 * 60000);
});

test('Talfahrer werden ausgefiltert, Spuren außerhalb des Reviers ignoriert', () => {
  const ps = new Passages({ river, revier, config });
  const down = track(688, 700, Date.now() - 5 * 3600000, 15);
  assert.equal(ps.passageFromTrack({ mmsi: 2 }, down, ['upstream']), null);
  const elsewhere = track(660, 670, Date.now() - 5 * 3600000, 10);
  assert.equal(ps.passageFromTrack({ mmsi: 3 }, elsewhere, ['upstream']), null);
});

test('Gleiche Fahrt wird nicht doppelt eingetragen, Live-Daten haben Vorrang, alles älter als 48 h fällt raus', () => {
  const ps = new Passages({ river, revier, config });
  const t = new Date(Date.now() - 3600000).toISOString();
  ps.upsert({ mmsi: '1', name: 'A', passedAt: t, source: 'live', modelPoints: 7 });
  ps.upsert({ mmsi: '1', name: 'A', passedAt: new Date(Date.parse(t) + 600000).toISOString(), source: 'nachgeladen', modelPoints: null });
  assert.equal(ps.items.length, 1);
  assert.equal(ps.items[0].modelPoints, 7);
  ps.upsert({ mmsi: '2', name: 'B', passedAt: new Date(Date.now() - 50 * 3600000).toISOString(), source: 'live' });
  assert.equal(ps.list(48).length, 1);
});

test('Fertige Durchfahrten werden genau einmal gemeldet, die Tabelle enthält Punkte 0–10', async () => {
  const { toCsv } = await import('../src/table.js');
  const ps = new Passages({ river, revier, config });
  const now = Date.now();
  ps.upsert({ mmsi: '1', name: 'LORELEI', category: 'Güterschiff', loadClass: 'beladen', length: 110, beam: 11.4, draught: 2.8, cargoTonnes: 1500, loadRatio: 0.8, direction: 'upstream', passedAt: new Date(now - 600000).toISOString(), exitAt: new Date(now - 300000).toISOString(), sogKnots: 4.9, stwKnots: 7.5, waveSpeed_kmh: 13.9, height30_m: 0.33, modelPoints: 7, gaugeCm: 170, source: 'live' });
  ps.upsert({ mmsi: '2', name: 'NOCH DRIN', passedAt: new Date(now).toISOString(), exitAt: new Date(now + 600000).toISOString(), source: 'live' });
  const done = [];
  assert.equal(ps.finalize(now, (p) => done.push(p)), 1);
  assert.equal(ps.finalize(now, (p) => done.push(p)), 0);
  const rated = { ...done[0], rating: { points: 9 }, expected: { points: 7, basis: 'Rechnung' } };
  const unrated = { ...done[0], expected: { points: 7, basis: 'Rechnung' } };
  const csv = toCsv([rated, unrated]);
  assert.match(csv, /Punkte 0–10;Punkte von/);
  assert.match(csv, /LORELEI;1;Berg;Güterschiff;beladen;110;11,4;2,8;1500;80;9,1;13,9;13,9;0,33;9;eure Bewertung;170;;;;live gesehen/);
  assert.match(csv, /;7;App \(Rechnung\);/);
});

test('Durchfahrt aus Fahrtspur bekommt eine Wellen-Schätzung', () => {
  const calls = [];
  const ps = new Passages({ river, revier, config, estimate: (v, sog, km) => { calls.push([v.mmsi, sog, km]); return { modelPoints: 6, height30_m: 0.3, waveSpeed_kmh: 13, stwKnots: 7 }; } });
  const tr = track(700, 688, Date.now() - 10 * 3600000, 10);
  tr.properties.sog = tr.geometry.coordinates.map(() => 5.4);
  const p = ps.passageFromTrack({ mmsi: 9, name: 'TEST', length: 110, beam: 11.4, draught: 2.5, type: 70 }, tr, ['upstream']);
  assert.equal(p.modelPoints, 6);
  assert.equal(calls[0][1], 5.4);
});
