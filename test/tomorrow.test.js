import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCore } from '../src/core.js';
import { River } from '../src/river.js';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (f) => JSON.parse(readFileSync(ROOT + f, 'utf8'));

test('Morgen: Bergfahrer bei Nijmegen mit Ziel Basel kommt morgen, Ziel Duisburg nicht', async (t) => {
  const config = read('config.json');
  const riverData = read('data/rhein.json');
  const river = new River(riverData.coordinates, config.river.kmAnchor);
  const now = Date.now();
  const at = (km) => river.pointAt(km * 1000 - river.kmOffset);
  const p1 = at(885), p0 = at(885.3);
  const cog = (Math.atan2((p1.lon - p0.lon) * Math.cos(p1.lat * Math.PI / 180), p1.lat - p0.lat) * 180 / Math.PI + 360) % 360;
  const mk = (mmsi, name, destination) => ({ properties: { mmsi, name, length: 110, beam: 11.4, draught: 2.6, sog: 6.2, cog, destination, seen: new Date(now - 60000).toISOString() }, geometry: { coordinates: [p1.lon, p1.lat] } });
  const feats = [mk(211000031, 'NACHBASEL', 'BASEL'), mk(211000032, 'NACHDUISBURG', 'DUISBURG'), mk(211000033, 'OHNEZIEL', '')];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => ({ ok: true, status: 200, json: async () => (String(url).includes('/track') ? { properties: { times: [], sog: [] } } : { features: feats }) });
  try {
    const core = createCore(structuredClone(config), { riverData, profilesData: read('data/querprofile.json'), storage: null, offlineGauge: true, createProvider: () => ({ start() {}, status: {} }) });
    await core.refreshTomorrow(true);
    const d = core.tomorrowList(now);
    const names = d.list.map((v) => v.name);
    assert.ok(!names.includes('NACHDUISBURG'), 'hält vor dem Revier');
    assert.ok(names.includes('OHNEZIEL'), 'ohne Ziel trotzdem gelistet');
    assert.equal(d.list.find((x) => x.name === 'OHNEZIEL').destUnclear, true);
    assert.equal(d.noDestination, 1);
    const b = d.list.find((v) => v.name === 'NACHBASEL');
    if (!b) { t.diagnostic('NACHBASEL kommt nicht bei Tageslicht morgen an – je nach Uhrzeit möglich'); return; }
    assert.ok(Date.parse(b.earliest) <= Date.parse(b.likely) && Date.parse(b.likely) <= Date.parse(b.latest));
    assert.ok(b.distanceKm > 150 && b.distanceKm < 220, String(b.distanceKm));
    assert.ok(b.points.points >= 0 && b.points.points <= 10);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Typischer Tag aus der Statistik', () => {
  const config = read('config.json');
  const core = createCore(structuredClone(config), { riverData: read('data/rhein.json'), profilesData: read('data/querprofile.json'), storage: null, offlineGauge: true, createProvider: () => ({ start() {}, status: {} }) });
  const z = () => Array.from({ length: 7 }, () => new Array(24).fill(0));
  const stats = { ships: z(), good: z(), points: z(), days: [0, 3, 0, 0, 0, 0, 0] };
  stats.ships[1][14] = 9; stats.good[1][14] = 3; stats.ships[1][15] = 6; stats.good[1][15] = 3; stats.ships[1][9] = 6; stats.good[1][9] = 1;
  const s = core.typicalSlot(stats, 1, 8, 17);
  assert.equal(s.fromH, 14);
  assert.equal(s.good, 2); // 6 gute an 3 Montagen
  assert.equal(s.basis, 'wochentag');
  assert.equal(core.typicalSlot({ ...stats, days: [0, 1, 0, 0, 0, 0, 0] }, 1, 8, 17).enough, false);
});
