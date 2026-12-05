import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ratings } from '../src/ratings.js';
import { fileStorage } from '../src/storage-node.js';

const fc = (over = {}) => ({ mmsi: '211000001', name: 'TEST', category: 'Güterschiff', direction: 'upstream', loadClass: 'beladen', wake: { modelPoints: 6, heights: [{ d: 30, h: 0.3 }], heckSpeed_kmh: 13 }, ...over });

test('Ohne Bewertungen zählt die Rechnung', () => {
  const r = new Ratings();
  const e = r.expected(fc(), 6.4);
  assert.equal(e.points, 6);
  assert.equal(e.basis, 'Rechnung');
});

test('Bewertungen genau dieses Schiffs zählen am meisten', () => {
  const r = new Ratings();
  r.add(fc(), 10);
  r.add(fc(), 10);
  const e = r.expected(fc(), 4);
  assert.equal(e.basis, 'dieses Schiff');
  assert.equal(e.shipN, 2);
  assert.ok(e.exact > 7.5, String(e.exact));
  // anderes Schiff gleicher Art: zieht nur etwas Richtung 10
  const other = r.expected(fc({ mmsi: '211000002' }), 4);
  assert.equal(other.basis, 'ähnliche Schiffe');
  assert.ok(other.exact > 4 && other.exact < 8, String(other.exact));
});

test('Nur ganze Punkte 0–10, Rückgängig, Speichern und Import', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rw-'));
  const storage = fileStorage({ bewertungen: join(dir, 'b.json') });
  const r = new Ratings({ storage });
  assert.throws(() => r.add(fc(), 11));
  assert.throws(() => r.add(fc(), 7.5));
  const e = r.add(fc(), 0);
  assert.equal(new Ratings({ storage }).entries.length, 1);
  assert.ok(r.remove(e.id));
  assert.equal(new Ratings({ storage }).entries.length, 0);
  const friend = new Ratings();
  const f1 = friend.add(fc(), 8);
  assert.equal(r.importEntries([f1, f1, { id: 'x', mmsi: '1', points: 99 }]), 1);
  assert.match(r.toCSV(), /points/);
});

test('Top-Schiffe brauchen mindestens 2 Bewertungen', () => {
  const r = new Ratings();
  r.add(fc(), 9); r.add(fc(), 7);
  r.add(fc({ mmsi: '2', name: 'EINMAL' }), 10);
  const s = r.summary();
  assert.equal(s.top.length, 1);
  assert.equal(s.top[0].avg, 8);
});
