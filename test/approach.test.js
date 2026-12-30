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

import { crossingFromGap } from '../src/passages.js';
test('AIS-Lücke im Revier: Durchfahrt aus Punkt davor und danach (MUDARA, 14.12.)', () => {
  const revier = { vonKm: 693.0, bisKm: 695.8 };
  const t1 = Date.parse('2026-12-14T07:36:00Z'), t2 = Date.parse('2026-12-14T08:21:00Z');
  const r = crossingFromGap([{ km: 698.3, t: t1 }, { km: 689.6, t: t2 }], revier);
  assert.equal(r.length, 2);
  assert.ok(r[0].t > t1 && r[1].t < t2 && r[0].t < r[1].t);
  assert.ok(r[0].sog > 5 && r[0].sog < 7.5); // ~11,6 km/h
  // zu große Lücke oder Schiff lag still → keine Durchfahrt
  assert.equal(crossingFromGap([{ km: 698, t: t1 }, { km: 689, t: t1 + 3 * 3600000 }], revier).length, 0);
});

test('Bewerten-Liste übernimmt die Durchfahrten aus der Datenbank', async () => {
  const config = read('config.json');
  config.provider = 'openwaters';
  const now = Date.now();
  const items = Array.from({ length: 30 }, (_, i) => ({ mmsi: String(211000100 + i), name: 'S' + i, direction: 'upstream', passedAt: new Date(now - (i + 1) * 3600000).toISOString(), modelPoints: 5, source: 'nachgeladen' }));
  items.push({ mmsi: '211000999', name: 'TAL', direction: 'downstream', passedAt: new Date(now - 3600000).toISOString() });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => ({ ok: true, status: 200, json: async () => (String(u).includes('durchfahrten') ? { ok: true, items } : { ok: true, ships: {} }) });
  try {
    const core = createCore(structuredClone(config), {
      riverData: read('data/rhein.json'), profilesData: read('data/querprofile.json'), storage: null, offlineGauge: false,
      createProvider: () => ({ start() {}, status: {} }),
    });
    await core.dbPassages.refresh();
    const r = await core.handleApi('GET', '/api/passagen', { hours: '48' });
    assert.equal(r.json.items.length, 30);
  } finally {
    globalThis.fetch = realFetch;
  }
});

import { edgeFromTrack } from '../src/passages.js';
test('Schiff taucht erst kurz hinter dem Revier auf (BUNKER SERVICE 15, 16.12.)', () => {
  const revier = { vonKm: 693.0, bisKm: 695.8 };
  const t1 = Date.parse('2026-12-16T09:31:00Z'), t2 = Date.parse('2026-12-16T09:35:00Z');
  const r = edgeFromTrack([{ km: 692.6, t: t1, sog: 5.3 }, { km: 691.9, t: t2, sog: 5.0 }], revier);
  assert.equal(r.length, 2);
  assert.ok(r[1].t < t1 && r[0].t < r[1].t, 'Durchfahrt vor der ersten Meldung');
  // zu weit weg (z. B. schon in Köln-Deutz) → nichts erfinden
  assert.equal(edgeFromTrack([{ km: 689, t: t1, sog: 5 }, { km: 688.4, t: t2, sog: 5 }], revier).length, 0);
  // fährt aufs Revier zu (noch nicht da) → keine Durchfahrt
  assert.equal(edgeFromTrack([{ km: 697.5, t: t1, sog: 5 }, { km: 696.9, t: t2, sog: 5 }], revier).length, 0);
});

import { nearFromTrack } from '../src/passages.js';
test('Nur einzelne Meldungen nahe dem Revier → als „grob bekannt“ bewertbar', () => {
  const revier = { vonKm: 693.0, bisKm: 695.8 };
  const now = Date.parse('2026-12-16T12:00:00Z');
  const t = (m) => now - m * 60000;
  // eine Meldung bei km 698 (kommt), dann verstummt (> 1 h) und eine oberhalb bei km 690
  assert.equal(nearFromTrack([{ km: 698, t: t(150), sog: 5 }, { km: 690.5, t: t(80), sog: 5 }], revier, 4, now)[0].uncertain, true);
  // rollt gerade erst an (letzte Meldung frisch, noch unterhalb) → noch keine Durchfahrt
  assert.equal(nearFromTrack([{ km: 698, t: t(10), sog: 5 }], revier, 4, now).length, 0);
  // liegt still → nichts
  assert.equal(nearFromTrack([{ km: 691, t: t(200), sog: 0 }], revier, 4, now).length, 0);
});

test('Durchfahrt aus 10-Minuten-Meldungen erkennen (ohne Fahrtspur)', async () => {
  const config = read('config.json');
  const core = createCore(structuredClone(config), {
    riverData: read('data/rhein.json'), profilesData: read('data/querprofile.json'), storage: null, offlineGauge: true,
    createProvider: () => ({ start() {}, status: {} }),
  });
  const t0 = Date.parse('2026-12-30T10:00:00Z');
  // Bergfahrer mit ~11 km/h: alle 10 min ~1,8 km weiter flussauf
  const pts = [699.5, 697.7, 695.9, 694.1, 692.3, 690.5].map((km, i) => ({ t: t0 + i * 600000, km, sog: 6 }));
  const v = { mmsi: '211000555', name: 'SNAPSHOT', length: 86, beam: 9.5, draught: 2.4, type: 79 };
  const p = core.passages.passageFromTrack(v, null, ['upstream'], { kmPoints: pts, strict: true });
  assert.ok(p, 'Durchfahrt erkannt');
  assert.equal(p.direction, 'upstream');
  assert.ok(Date.parse(p.passedAt) > t0 + 1200000 && Date.parse(p.passedAt) < t0 + 2400000);
  // nur unterhalb des Reviers gesehen → keine Durchfahrt
  assert.equal(core.passages.passageFromTrack(v, null, ['upstream'], { kmPoints: pts.slice(0, 2), strict: true }), null);
});
