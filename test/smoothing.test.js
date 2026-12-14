import { test } from 'node:test';
import assert from 'node:assert/strict';
import { smoothedMotion, smoothingWindowSec } from '../src/vessels.js';

test('Glättungsfenster wächst mit der Entfernung (15–60 min)', () => {
  assert.equal(smoothingWindowSec(2000), 15 * 60);
  assert.equal(smoothingWindowSec(10000), 30 * 60);
  assert.equal(smoothingWindowSec(40000), 60 * 60);
});

test('kurzes Bremsen senkt das geglättete Tempo kaum', () => {
  const t0 = Date.parse('2026-12-14T07:00:00Z');
  // 30 min lang alle 2 min eine Meldung, 6,5 kn ≈ 3,34 m/s flussauf; die letzte Meldung: kurz gebremst auf 3 kn
  const h = [];
  for (let i = 0; i <= 15; i++) h.push({ t: t0 + i * 120000, station: 10000 - i * 120 * 3.34, sog: i === 15 ? 3 : 6.5 });
  const sm = smoothedMotion(h, 30 * 60);
  assert.equal(sm.sogMedianKnots, 6.5);
  assert.ok(Math.abs(Math.abs(sm.track.v) - 3.34) < 0.05);
  assert.equal(sm.samples, 16);
});
