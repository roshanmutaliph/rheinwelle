import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PointScale, rideScore, pointsFromPercentile } from '../src/scale.js';

test('Tempo zählt: zu langsame Welle bringt nichts', () => {
  assert.equal(rideScore(0.4, 8), 0);
  assert.ok(rideScore(0.4, 14) > rideScore(0.4, 11));
});

test('9 und 10 nur für die Besten: bei 75 Schiffen am Tag etwa die Top 3', () => {
  const sc = new PointScale();
  const now = Date.now();
  // 14 Tage × 75 Schiffe mit gestreuten Kennzahlen
  let seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let d = 0; d < 14; d++) for (let i = 0; i < 75; i++) sc.add(`${d}-${i}`, Math.exp(Math.log(0.3) + 0.35 * (rnd() + rnd() + rnd() - 1.5) * 2), now - d * 86400000 + i);
  const today = Array.from({ length: 75 }, () => Math.exp(Math.log(0.3) + 0.35 * (rnd() + rnd() + rnd() - 1.5) * 2));
  const top = today.map((s) => sc.points(s)).filter((p) => p >= 9).length;
  assert.ok(top >= 1 && top <= 6, `Top-Schiffe heute: ${top}`);
  const median = today.map((s) => sc.points(s)).sort((a, b) => a - b)[37];
  assert.ok(median >= 4 && median <= 6, `Median ${median}`);
});

test('Ohne eigene Daten gilt die Startverteilung', () => {
  const sc = new PointScale();
  assert.equal(sc.points(0.3), 5);
  assert.ok(sc.points(0.6) >= 9);
  assert.ok(sc.points(0.1) <= 2);
  assert.equal(pointsFromPercentile(0.99), 10);
});
