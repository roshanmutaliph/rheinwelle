import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { River } from '../src/river.js';
import { VesselStore } from '../src/vessels.js';
import { RiverProfiles } from '../src/profile.js';
import { ShipMemory } from '../src/shipmemory.js';
import {
  forecastVessel, classify, criticalSpeed, drawdown, fCrit, sternFactor, influenceWidth,
  waveAtSpot, shipCenterOffset, shoaling, rideRating, interpolateDistance,
} from '../src/model.js';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url)));
const m = config.model;
const river = new River(JSON.parse(readFileSync(new URL('../data/rhein.json', import.meta.url))).coordinates, config.river.kmAnchor);
const profiles = new RiverProfiles(JSON.parse(readFileSync(new URL('../data/querprofile.json', import.meta.url))));
const profile = profiles.at(695.2);
m.minPlausibleDraught_m = 0.8; m.maxPlausibleDraught_m = 4.5;
const spot = river.project(config.spot.lat, config.spot.lon);
const env = { gaugeCm: 174, dischargeM3s: 1140 };
const ctx = { profiles, revier: profiles.revier, wake: config.wake, calibrate: () => ({ factor: 1, n: 0, sigma: m.defaultSigma, level: 'keine' }) };

// Simuliert ein Schiff, das 5 Minuten lang gleichmäßig fährt.
function simulate({ dir, kmh, startOffset_m, lane = 50, length = 105, draught = 2.8, beam = 11.4, shipType = 70, spotAt = spot, toPort, toStarboard }) {
  const store = new VesselStore(river);
  const v = (kmh / 3.6) * (dir === 'downstream' ? 1 : -1);
  const now = Date.now();
  let s = spotAt.station + startOffset_m - v * 300;
  for (let t = 300; t >= 0; t -= 10) {
    const p = river.pointAt(s, lane);
    const cog = v > 0 ? p.flowBearing : (p.flowBearing + 180) % 360;
    store.ingest({ kind: 'position', mmsi: '211000001', lat: p.lat, lon: p.lon, sogKnots: Math.abs(v) / 0.514444, cog, navStatus: 0 }, now - t * 1000);
    s += v * 10;
  }
  store.ingest({ kind: 'static', mmsi: '211000001', name: 'TEST', shipType, toBow: length - 20, toStern: 20, toPort: toPort ?? beam / 2, toStarboard: toStarboard ?? beam / 2, draught });
  return forecastVessel(store.get('211000001'), spotAt, env, ctx, m, now);
}

test('Spot liegt am Rhein bei Köln-Niehl (km ~695)', () => {
  assert.ok(spot.km > 694 && spot.km < 696.5, String(spot.km));
  assert.ok(Math.abs(spot.offset) < 250);
});

test('Rhein-km stimmen an Bonn und Düsseldorf auf < 0,5 km', () => {
  assert.ok(Math.abs(river.project(50.7369, 7.1092).km - 654.8) < 0.5);
  assert.ok(Math.abs(river.project(51.2254, 6.7703).km - 744.2) < 0.5);
});

test('Querprofil: Breite ~365 m, Fahrrinne tiefer als Ufer, Pegel wirkt auf die Tiefe', () => {
  const full = profile.full(139);
  assert.ok(full.width > 340 && full.width < 380, String(full.width));
  assert.ok(profile.depthAt(0, 139) > profile.depthAt(140, 139));
  assert.ok(Math.abs(profile.depthAt(0, 239) - profile.depthAt(0, 139) - 1) < 1e-9);
  assert.equal(profile.zoneAt(0), 'Fahrrinne');
  assert.equal(profile.zoneAt(300), 'an Land');
});

test('Kritische Geschwindigkeit (Schijf): Grenzfälle', () => {
  // Sehr großer Querschnitt → v_krit nähert sich √(g·h)
  assert.ok(Math.abs(criticalSpeed(1e6, 4) / Math.sqrt(9.81 * 4) - 1) < 0.01);
  // n = 20 → bekannter Wert ≈ 0,73 · √(g·h)
  assert.ok(Math.abs(criticalSpeed(20, 4) / Math.sqrt(9.81 * 4) - 0.731) < 0.005);
  // enger Kanal → kleiner
  assert.ok(criticalSpeed(5, 4) < criticalSpeed(20, 4));
});

test('Absunk: Kontinuität erfüllt, wächst mit der Geschwindigkeit', () => {
  const A = 700, AM = 32, b = 200;
  const vk = criticalSpeed(A / AM, 3.5);
  const d1 = drawdown(2.5, A, AM, b, vk);
  const d2 = drawdown(3.5, A, AM, b, vk);
  assert.ok(d1.converged && d2.converged);
  assert.ok(d2.dh > d1.dh && d1.dh > 0);
  const lhs = 2.5 * A, rhs = (2.5 + d1.vr) * (A - AM - b * d1.dh);
  assert.ok(Math.abs(lhs - rhs) / lhs < 1e-3);
});

test('GBB-Beiwerte', () => {
  assert.equal(fCrit(0.5), 1);
  assert.ok(Math.abs(fCrit(1.2) - 1.7) < 1e-9);
  assert.ok(fCrit(0.95) > 1 && fCrit(0.95) < 1.7);
  assert.equal(sternFactor(2.8, 3.8), 1.3);
  assert.equal(sternFactor(1.2, 3.8), 1.5);
  assert.ok(Math.abs(influenceWidth(110, 11.4) - 1.6 * (110 + 1.75 * 11.4)) < 1e-9);
  assert.equal(classify({ length: 105, beam: 11.4, draught: 2.8 }, m).aw, 0.25);
  assert.equal(classify({ length: 185, beam: 22.8, draught: 1.4 }, m).aw, 0.35);
  assert.equal(classify({ length: 185, beam: 22.8, draught: 3.6 }, m).aw, 0.8);
  assert.equal(classify({ length: 185, beam: 22.8, draught: 3.3 }, m).group, 'Schubverband');
  assert.equal(classify({ length: 105, draught: 3.0 }, m).loadClass, 'beladen');
  assert.equal(classify({ length: 105, draught: 1.3 }, m).loadClass, 'leer');
  assert.equal(classify({ length: 135, shipType: 60 }, m).group, 'Fahrgastschiff');
  assert.equal(classify({ name: 'VIKING KARA', length: 135, beam: 11.4, draught: 1.7, shipType: 90 }, m).group, 'Fahrgastschiff');
});

test('Antennenversatz: Schiffsmitte liegt Richtung Steuerbord, wenn die Antenne backbords sitzt', () => {
  const dims = { toBow: 90, toStern: 20, toPort: 2, toStarboard: 9.4 };
  assert.ok(Math.abs(shipCenterOffset(50, 'downstream', dims) - 53.7) < 1e-9); // Steuerbord = rechts
  assert.ok(Math.abs(shipCenterOffset(50, 'upstream', dims) - 46.3) < 1e-9); // Steuerbord = links
  assert.equal(shipCenterOffset(50, 'upstream', null), 50);
});

test('Shoaling: Welle wird im flachen Wasser höher', () => {
  assert.ok(shoaling(4, 4, 0.5) > 1.1); // lange Welle steilt auf
  assert.ok(shoaling(2.5, 4, 1.0) < 1); // kurze Welle wird im Übergangsbereich erst etwas flacher
  assert.equal(shoaling(2.5, 1, 4), 1);
});

test('Ankunftszeit: 3 km bei 10 km/h ≈ 18 min bis der Bug da ist', () => {
  const r = simulate({ dir: 'upstream', kmh: 10, startOffset_m: 3000 });
  assert.equal(r.excluded, null);
  assert.equal(r.direction, 'upstream');
  // Antenne 85 m hinter dem Bug → Bug ist 85 m näher
  const passMin = (Date.parse(r.passAt) - Date.now()) / 60000;
  assert.ok(Math.abs(passMin - (3000 - 85) / (10 / 3.6) / 60) < 0.6, `Vorbeifahrt nach ${passMin.toFixed(2)} min`);
  assert.ok(Date.parse(r.sternPassAt) > Date.parse(r.passAt));
  assert.ok(Date.parse(r.waveAt) >= Date.parse(r.passAt));
});

test('Bergfahrer macht bei gleicher Fahrt über Grund größere Wellen als Talfahrer', () => {
  const up = simulate({ dir: 'upstream', kmh: 10, startOffset_m: 3000 });
  const down = simulate({ dir: 'downstream', kmh: 10, startOffset_m: -3000, lane: -50 });
  assert.ok(up.waveHeight_m > down.waveHeight_m, `${up.waveHeight_m} vs ${down.waveHeight_m}`);
});

test('Beladenes Schiff macht größere Wellen als leeres', () => {
  const loaded = simulate({ dir: 'upstream', kmh: 9, startOffset_m: 3000, draught: 2.8 });
  const empty = simulate({ dir: 'upstream', kmh: 9, startOffset_m: 3000, draught: 1.3 });
  assert.ok(loaded.waveHeight_m > empty.waveHeight_m * 1.5, `${loaded.waveHeight_m} vs ${empty.waveHeight_m}`);
  assert.ok(loaded.heckWave_m > empty.heckWave_m);
});

test('Wellenhöhe plausibel (0,15–0,8 m) für beladenen Bergfahrer, Primärwelle dominiert', () => {
  const r = simulate({ dir: 'upstream', kmh: 10, startOffset_m: 3000 });
  assert.ok(r.waveHeight_m > 0.15 && r.waveHeight_m < 0.8, String(r.waveHeight_m));
  assert.equal(r.mainComponent, 'heck');
  assert.ok(r.physics.critRatio > 0.6 && r.physics.critRatio < 1.2);
});

test('Näher am Schiff → größere Sekundärwelle', () => {
  const near = simulate({ dir: 'upstream', kmh: 10, startOffset_m: 3000, lane: 30 });
  const far = simulate({ dir: 'upstream', kmh: 10, startOffset_m: 3000, lane: -60 });
  assert.ok(near.secondaryWave_m > far.secondaryWave_m, `${near.secondaryWave_m} vs ${far.secondaryWave_m}`);
});

test('Schiff, das schon vorbei ist, wird ausgeblendet', () => {
  // Spot liegt am Nordende des Reviers: ein Bergfahrer 5 km weiter oben ist aus Spot UND Revier raus
  const r = simulate({ dir: 'upstream', kmh: 10, startOffset_m: -5000 });
  assert.equal(r.excluded, 'schon vorbei');
  // knapp am Spot vorbei, aber noch im Revier → bleibt in der Liste
  const r2 = simulate({ dir: 'upstream', kmh: 10, startOffset_m: -1500 });
  assert.equal(r2.excluded, null);
  assert.equal(r2.spotPassed, true);
  assert.equal(r2.revier.inside, true);
});

test('Kalibrierfaktor wirkt auf die Höhe, nicht auf die Rohrechnung', () => {
  const base = simulate({ dir: 'upstream', kmh: 10, startOffset_m: 3000 });
  const store = new VesselStore(river);
  const ctx2 = { ...ctx, calibrate: () => ({ factor: 1.5, n: 5, sigma: 0.2, level: 'Test' }) };
  // gleiche Simulation, aber mit Faktor
  const now = Date.now();
  const v = -10 / 3.6;
  let s = spot.station + 3000 - v * 300;
  for (let t = 300; t >= 0; t -= 10) {
    const p = river.pointAt(s, 50);
    store.ingest({ kind: 'position', mmsi: '1', lat: p.lat, lon: p.lon, sogKnots: 10 / 3.6 / 0.514444, cog: (p.flowBearing + 180) % 360, navStatus: 0 }, now - t * 1000);
    s += v * 10;
  }
  store.ingest({ kind: 'static', mmsi: '1', shipType: 70, toBow: 85, toStern: 20, toPort: 5.7, toStarboard: 5.7, draught: 2.8 });
  const r = forecastVessel(store.get('1'), spot, env, ctx2, m, now);
  assert.ok(Math.abs(r.rawHeight_m - base.rawHeight_m) < 0.01);
  assert.ok(Math.abs(r.waveHeight_m / base.waveHeight_m - 1.5) < 0.05);
});

test('Spot am flachen Ufer: Welle wird höchstens 0,78 × Wassertiefe', () => {
  const shallow = river.pointAt(spot.station, 158); // ~0,3 m tief
  const sp = river.project(shallow.lat, shallow.lon);
  const w = waveAtSpot({ vS: 4.2, shipCenter: 60, spotOffset: sp.offset, L: 185, B: 22.8, T: 3.2, aw: 0.8 }, profile, 139, m);
  assert.ok(w.total <= 0.78 * w.dSpot + 1e-9);
});

test('Ladung: Tonnen und % aus dem Tiefgang, unmögliche Tiefgänge werden verworfen', () => {
  const c = classify({ length: 110, beam: 11.4, draught: 2.8, shipType: 70 }, m);
  assert.ok(c.cargoTonnes > 1400 && c.cargoTonnes < 1800, String(c.cargoTonnes));
  assert.ok(c.load > 0.6 && c.load < 0.9);
  const bad = classify({ length: 110, beam: 11.4, draught: 13, shipType: 70 }, m);
  assert.equal(bad.draughtKnown, false);
  assert.equal(bad.draughtRejected, true);
  assert.equal(bad.loadClass, 'unbekannt');
  assert.equal(classify({ length: 135, beam: 11.4, draught: 1.7, shipType: 69 }, m).cargoTonnes, null);
});

test('Schiffsgedächtnis: eigene Leer-/Volltiefgänge des Schiffs werden genutzt', () => {
  const mem = new ShipMemory();
  const v = { mmsi: '211000009', length: 110, beam: 11.4, shipType: 70 };
  for (const d of [1.1, 2.6, 2.4]) mem.observe({ ...v, draught: d });
  mem.observe({ ...v, draught: 17 }); // Unsinn wird ignoriert
  assert.equal(mem.get('211000009').max, 2.6);
  const c = classify({ ...v, draught: 2.6 }, m, mem);
  assert.equal(c.draughtFromMemory, true);
  assert.equal(c.draughtEmpty, 1.1);
  // Ohne Gedächtnis gilt 2,6 m beim 110-m-Schiff als teilbeladen, mit Gedächtnis als (fast) voll
  assert.ok(c.load > classify({ ...v, draught: 2.6 }, m).load);
});

test('Mitsurfen: Heckwelle läuft mit Fahrt durchs Wasser, Bugwellen mit 82 %', () => {
  const up = simulate({ dir: 'upstream', kmh: 10, startOffset_m: 3000 });
  assert.ok(up.wake, 'Revier-Vorhersage vorhanden');
  assert.ok(Math.abs(up.wake.bugSpeed_kmh / up.wake.heckSpeed_kmh - 0.816) < 0.01);
  assert.equal(up.wake.stations.length, 4); // Querprofile km 693,3 – 695,2
  const h = up.wake.heights;
  assert.ok(h[0].h >= h[2].h, 'näher am Schiff ist die Welle höher');
  const down = simulate({ dir: 'downstream', kmh: 10, startOffset_m: -3000, lane: -50 });
  assert.ok(up.wake.heckSpeed_kmh > down.wake.heckSpeed_kmh + 5, 'Talfahrer-Welle ist gegenüber dem Wasser langsamer');
  assert.ok(up.wake.ratingLevel >= down.wake.ratingLevel);
});

test('Surf-Bewertung: zu langsame Welle trägt den Foil nicht', () => {
  const w = config.wake;
  assert.ok(rideRating(0.4, 7, w).level <= 1);
  assert.ok(rideRating(0.4, 15, w).level >= 3);
  assert.ok(rideRating(0.05, 15, w).level === 0);
  assert.ok(Math.abs(interpolateDistance([{ d: 20, total: 0.4 }, { d: 40, total: 0.2 }], 30) - 0.3) < 1e-9);
});
