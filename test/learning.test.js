import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Calibration, windAgainstFlow, MIN_RATINGS } from '../src/calibration.js';
import { Ratings } from '../src/ratings.js';
import { SharedRatings } from '../src/shared.js';

test('Rechnung lernt: schnelle Schiffe werden systematisch höher bewertet', () => {
  const entries = [];
  for (let i = 0; i < 40; i++) {
    const stw = 6 + (i % 8); // 6–13 kn
    entries.push({ id: String(i), mmsi: 'x' + i, points: Math.max(0, Math.min(10, 5 + (stw > 10 ? 3 : -1))), modelPointsRaw: 5, stwKnots: stw, draught: 2, gaugeCm: 300 });
  }
  const c = new Calibration().fit(entries);
  assert.equal(c.active, true);
  assert.ok(c.apply(5, { stwKnots: 13, draught: 2, gaugeCm: 300 }) >= 7);
  assert.ok(c.apply(5, { stwKnots: 6, draught: 2, gaugeCm: 300 }) <= 4);
  // zu wenige Bewertungen → keine Korrektur
  const few = new Calibration().fit(entries.slice(0, MIN_RATINGS - 1));
  assert.equal(few.active, false);
  assert.equal(few.apply(5, { stwKnots: 13 }), 5);
});

test('Wind gegen die Strömung', () => {
  // Rhein fließt nach Norden (0°); Nordwind (aus 0°) weht nach Süden = flussauf = gegen die Strömung
  assert.ok(windAgainstFlow(20, 0, 0) > 19);
  assert.ok(windAgainstFlow(20, 180, 0) < -19);
  assert.ok(Math.abs(windAgainstFlow(20, 90, 0)) < 1);
});

test('Bewertungen nach Beladung: leere Fahrt zählt für leere Fahrt', () => {
  const r = new Ratings();
  r.setAll([
    { id: 'a', mmsi: '1', points: 9, draught: 1.4, load: 'leer', group: 'Tankschiff' },
    { id: 'b', mmsi: '1', points: 3, draught: 3.4, load: 'beladen', group: 'Tankschiff' },
  ]);
  const empty = r.expected({ mmsi: '1', category: 'Tankschiff', loadClass: 'leer', draught: 1.5 }, 5);
  const full = r.expected({ mmsi: '1', category: 'Tankschiff', loadClass: 'beladen', draught: 3.3 }, 5);
  assert.ok(empty.exact > 6.5, String(empty.exact));
  assert.ok(full.exact < 4.5, String(full.exact));
  assert.equal(empty.shipN, 2);
});

test('Gemeinsame Bewertungen: hochladen, Bewertungen der anderen übernehmen', async () => {
  const store = new Map();
  const storage = { read: (k) => store.get(k) ?? null, write: (k, v) => store.set(k, JSON.parse(JSON.stringify(v))) };
  const server = new Map([['fremd', { id: 'fremd', mmsi: '7', points: 8, device: 'anderes' }]]);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (opts?.method === 'POST') {
      const b = JSON.parse(opts.body);
      for (const o of b.ops) o.op === 'upsert' ? server.set(o.entry.id, o.entry) : server.delete(o.id);
      return { json: async () => ({ ok: true }) };
    }
    return { json: async () => ({ entries: [...server.values()], devices: 2 }) };
  };
  try {
    const ratings = new Ratings({ storage });
    ratings.setAll([{ id: 'alt', mmsi: '5', points: 6 }]); // von vor dem Abgleich
    const sh = new SharedRatings({ url: 'https://x', ratings, storage });
    await sh.sync();
    assert.ok(server.has('alt'), 'alte Bewertung hochgeladen');
    assert.deepEqual(ratings.entries.map((e) => e.id).sort(), ['alt', 'fremd']);
    ratings.add({ mmsi: '9', name: 'NEU', passedAt: new Date().toISOString() }, 7);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal([...server.values()].filter((e) => e.mmsi === '9').length, 1);
    assert.equal(sh.pending.length, 0);
    assert.equal(sh.status.devices, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

import { Ratings as RatingsStar } from '../src/ratings.js';
test('★ für Schiffe, die von jemandem schon eine 10 bekommen haben', () => {
  const r = new RatingsStar({ storage: null });
  r.setAll([
    { id: 'a', mmsi: '211000001', points: 10, passedAt: '2026-09-01T10:00:00Z', ratedAt: '2026-09-01T11:00:00Z', category: 'Güterschiff' },
    { id: 'b', mmsi: '211000002', points: 9, passedAt: '2026-12-01T10:00:00Z', ratedAt: '2026-12-01T11:00:00Z', category: 'Güterschiff' },
  ]);
  assert.equal(r.starred('211000001'), true);
  assert.equal(r.starred('211000002'), false);
  assert.equal(r.starred('999'), false);
});

test('Zu wenig Daten: eure Bewertung gilt, höchstens ±1 je nach Tiefgang und Tempo', () => {
  const r = new RatingsStar({ storage: null });
  r.setAll([{ id: 'x', mmsi: '211741770', points: 9, draught: 1.4, sogKnots: 5.2, passedAt: '2026-12-16T09:31:00Z', ratedAt: '2026-12-16T10:00:00Z', category: 'Güterschiff' }]);
  assert.equal(r.foilerBased('211741770', { draught: 1.4, sogKnots: 5.2 }).points, 9);
  assert.equal(r.foilerBased('211741770', { draught: 2.6, sogKnots: 8 }).points, 10); // viel schneller + tiefer → höchstens +1
  assert.equal(r.foilerBased('211741770', { draught: 0.8, sogKnots: 3 }).points, 8); // höchstens −1
  assert.equal(r.foilerBased('999', {}), null);
});

import { formFactor } from '../src/model.js';
test('Formfaktor: kurz und tief → mehr Heckwelle, lang und schlank → weniger', () => {
  assert.equal(formFactor(2.42, 110).toFixed(2), '1.00');
  assert.ok(formFactor(3, 70) > 1.25);       // 70 m × 3 m
  assert.ok(formFactor(3, 170) < 0.9);       // 170 m × 3 m
  assert.equal(formFactor(1.8, 135), 0.8);   // Flusskreuzfahrt: Untergrenze
  assert.equal(formFactor(null, 110), 1);
});
