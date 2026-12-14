// Anfahrt aus der Datenbank: Das Tempo über die letzte Stunde zählt, nicht nur die letzte Meldung.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCore } from '../src/core.js';
import { River } from '../src/river.js';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (f) => JSON.parse(readFileSync(ROOT + f, 'utf8'));

test('Meldungen aus dem Google-Sammler glätten das Tempo weit vor dem Revier', async () => {
  const config = read('config.json');
  const riverData = read('data/rhein.json');
  const river = new River(riverData.coordinates, config.river.kmAnchor);
  const now = Date.parse('2026-12-13T09:00:00Z');
  const at = (km) => river.pointAt(km * 1000 - river.kmOffset);
  const p1 = at(720), p0 = at(720.3);
  const cog = (Math.atan2((p1.lon - p0.lon) * Math.cos(p1.lat * Math.PI / 180), p1.lat - p0.lat) * 180 / Math.PI + 360) % 360;
  // letzte Meldung: kurz schnell (13 kn) – in der letzten Stunde fuhr das Schiff aber nur ~10 km/h
  const feats = [{ properties: { mmsi: 211000020, name: 'BERGFAHRER', length: 110, beam: 11.4, draught: 2.5, sog: 13, cog, seen: new Date(now - 60000).toISOString() }, geometry: { coordinates: [p1.lon, p1.lat] } }];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ features: feats }) });
  try {
    const core = createCore(structuredClone(config), {
      riverData, profilesData: read('data/querprofile.json'), storage: null, offlineGauge: true,
      createProvider: () => ({ start() {}, status: {} }),
    });
    await core.refreshFar(true);
    const before = core.aheadList(now).list.find((v) => v.mmsi === '211000020');
    assert.ok(before, 'Schiff fehlt');
    // Datenbank: alle 10 min eine Meldung, 10 km/h (≈ 5,4 kn), km nimmt ab
    core.approach.ships = { '211000020': [60, 50, 40, 30, 20, 10].map((m) => [now - 60000 - m * 60000, 720 + (m / 60) * 10, 5.4]) };
    const after = core.aheadList(now).list.find((v) => v.mmsi === '211000020');
    assert.ok(after.speedSmoothing.samples >= 7);
    assert.ok(after.speedSmoothing.spanMin >= 55);
    assert.ok(after.sogKnots < 6.5, `geglättet ${after.sogKnots} kn`);
    assert.ok(before.sogKnots > 10);
    assert.ok(Date.parse(after.revier.entryAt) > Date.parse(before.revier.entryAt), 'langsamer → kommt später');
  } finally {
    globalThis.fetch = realFetch;
  }
});
