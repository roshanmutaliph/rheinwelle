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
    assert.equal(core.todayList(Date.parse('2026-12-13T17:00:00Z')).afterSunset, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});
