// „Schiffe heute“: Bergfahrer weit flussab werden bis Sonnenuntergang angekündigt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCore } from '../src/core.js';
import { River } from '../src/river.js';
import { sunTimes } from '../src/sun.js';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (f) => JSON.parse(readFileSync(ROOT + f, 'utf8'));

test('Sonnenuntergang Köln', () => {
  const s = sunTimes(new Date('2026-12-13T12:00:00Z'), 50.98, 6.98);
  assert.equal(s.sunset.toISOString().slice(11, 16), '15:26'); // 16:26 Uhr MEZ
  const j = sunTimes(new Date('2026-06-21T12:00:00Z'), 50.98, 6.98);
  assert.equal(j.sunset.toISOString().slice(11, 13), '19'); // ~21:51 Uhr MESZ
});

test('Schiffe heute: Bergfahrer bei Düsseldorf kommt vor Sonnenuntergang, Talfahrer nicht', async () => {
  const config = read('config.json');
  const riverData = read('data/rhein.json');
  const river = new River(riverData.coordinates, config.river.kmAnchor);
  const now = Date.parse('2026-12-13T10:00:00Z'); // 11:00 Uhr, Sonnenuntergang 16:26
  const at = (km) => river.pointAt(km * 1000 - river.kmOffset);
  const p1 = at(730), p0 = at(730.3); // fährt stromauf (km nimmt ab)
  const cog = (Math.atan2((p1.lon - p0.lon) * Math.cos(p1.lat * Math.PI / 180), p1.lat - p0.lat) * 180 / Math.PI + 360) % 360;
  const p2 = at(712);
  const feats = [
    { properties: { mmsi: 211000010, name: 'BERGFAHRER', length: 110, beam: 11.4, draught: 2.5, sog: 6.5, cog, seen: new Date(now - 60000).toISOString() }, geometry: { coordinates: [p1.lon, p1.lat] } },
    { properties: { mmsi: 211000011, name: 'TALFAHRER', length: 110, beam: 11.4, draught: 2.5, sog: 9, cog: (cog + 180) % 360, seen: new Date(now - 60000).toISOString() }, geometry: { coordinates: [p2.lon, p2.lat] } },
  ];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ features: feats }) });
  try {
    const core = createCore(structuredClone(config), {
      riverData, profilesData: read('data/querprofile.json'), storage: null, offlineGauge: true,
      createProvider: () => ({ start() {}, status: {} }),
    });
    await core.refreshFar(true);
    const d = core.todayList(now);
    assert.equal(d.afterSunset, false);
    const names = d.list.map((v) => v.name);
    assert.deepEqual(names, ['BERGFAHRER']);
    const v = d.list[0];
    const eta = (Date.parse(v.revier.entryAt) - now) / 3600000;
    assert.ok(eta > 2 && eta < 5, `Ankunft nach ${eta.toFixed(1)} h`);
    assert.ok(v.points.points >= 0 && v.points.points <= 10);
    assert.ok(v.distanceKm > 30 && v.distanceKm < 40, String(v.distanceKm));
    // nach Sonnenuntergang
    assert.equal(core.todayList(Date.parse('2026-12-13T17:00:00Z')).afterSunset, false); // Liste läuft bis Mitternacht weiter
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Zeitslot des Tages: höchstens 2 Stunden, die meisten guten Schiffe', async () => {
  const config = read('config.json');
  const core = createCore(structuredClone(config), {
    riverData: read('data/rhein.json'), profilesData: read('data/querprofile.json'), storage: null, offlineGauge: true,
    createProvider: () => ({ start() {}, status: {} }),
  });
  // todayList mit künstlicher Liste prüfen: bestSlot ist intern – über todayList-Ergebnis mit gefälschten Schiffen
  const now = Date.parse('2026-12-13T09:00:00Z');
  const mk = (min, pts) => ({ name: 'S' + min, mmsi: String(min), points: { points: pts, exact: pts }, revier: { entryAt: new Date(now + min * 60000).toISOString(), exitAt: new Date(now + (min + 20) * 60000).toISOString() } });
  const list = [mk(10, 8), mk(200, 7), mk(230, 9), mk(260, 8), mk(300, 3), mk(330, 7)];
  const slot = core.bestSlot(list, now);
  assert.equal(slot.threshold, 7);
  assert.deepEqual(slot.good.map((s) => s.name), ['S200', 'S230', 'S260']);
  assert.ok(Date.parse(slot.to) - Date.parse(slot.from) <= 120 * 60000);
  // keine guten Schiffe → ab 5 Punkten; gar keine → null
  assert.equal(core.bestSlot([mk(10, 5), mk(50, 6)], now).threshold, 5);
  assert.equal(core.bestSlot([mk(10, 2)], now), null);
  // Schiffe, die vor dem Revier halten, zählen nicht
  const stops = { ...mk(20, 10), endsBefore: { state: 'vorher', text: 'Ziel Leverkusen' } };
  assert.equal(core.bestSlot([stops], now)?.threshold ?? null, null);
});

test('Frühe Prognose nutzt das übliche Tempo des Schiffs im Revier', async () => {
  const config = read('config.json');
  const riverData = read('data/rhein.json');
  const river = new River(riverData.coordinates, config.river.kmAnchor);
  const now = Date.parse('2026-12-13T10:00:00Z');
  const p1 = river.pointAt(730 * 1000 - river.kmOffset), p0 = river.pointAt(730.3 * 1000 - river.kmOffset);
  const cog = (Math.atan2((p1.lon - p0.lon) * Math.cos(p1.lat * Math.PI / 180), p1.lat - p0.lat) * 180 / Math.PI + 360) % 360;
  const feats = [{ properties: { mmsi: 211000020, name: 'SCHNELL', length: 110, beam: 11.4, draught: 1.6, sog: 5.5, cog, seen: new Date(now - 60000).toISOString() }, geometry: { coordinates: [p1.lon, p1.lat] } }];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ features: feats }) });
  try {
    const mk = () => createCore(structuredClone(config), { riverData, profilesData: read('data/querprofile.json'), storage: null, offlineGauge: true, createProvider: () => ({ start() {}, status: {} }) });
    const plain = mk(); await plain.refreshFar(true);
    const known = mk(); await known.refreshFar(true);
    known.speeds.remote = { 211000020: { n: 3, stwKmh: 12 * 1.852 } };
    const a = plain.todayList(now).list[0], b = known.todayList(now).list[0];
    assert.equal(a.stwSource, 'jetzt');
    assert.equal(b.stwSource.n, 3);
    assert.ok(b.speedThroughWaterKnots > a.speedThroughWaterKnots + 1, `${a.speedThroughWaterKnots} → ${b.speedThroughWaterKnots}`);
  } finally {
    globalThis.fetch = realFetch;
  }
});
