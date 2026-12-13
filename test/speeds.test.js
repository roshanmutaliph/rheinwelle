import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ShipSpeeds, median } from '../src/shipspeeds.js';

test('Übliches Tempo: Datenbank plus neue eigene Fahrten', () => {
  const passages = { items: [
    { mmsi: '1', direction: 'upstream', stwKnots: 10, passedAt: '2026-12-13T10:00:00Z' },
    { mmsi: '1', direction: 'upstream', stwKnots: 12, passedAt: '2026-12-01T10:00:00Z' }, // schon in der Datenbank
    { mmsi: '2', direction: 'upstream', stwKnots: 8, passedAt: '2026-12-13T10:00:00Z' },
  ] };
  const s = new ShipSpeeds({ passages });
  s.remote = { 1: { n: 3, stwKmh: 9 * 1.852, last: '2026-12-05T10:00:00Z' } };
  const a = s.get('1');
  assert.equal(a.n, 4); // 3 aus der Datenbank + 1 neue
  assert.ok(Math.abs(a.stwKnots - (9 * 3 + 10) / 4) < 1e-9);
  assert.equal(s.get('2').n, 1);
  assert.equal(s.get('3'), null);
  assert.equal(median([3, 1, 2]), 2);
});
