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

test('9 und 10 nur für die 3 besten Schiffe des Tages', () => {
  const sc = new PointScale();
  const t = Date.now();
  // 10 sehr gute Schiffe an einem Tag
  for (let i = 0; i < 60; i++) sc.add('n' + i, 0.2 + (i % 10) * 0.02, t - 3 * 86400000 + i); // normale Schiffe an anderen Tagen
  const scores = [0.70, 0.68, 0.66, 0.64, 0.62, 0.60, 0.58, 0.56, 0.55, 0.54];
  scores.forEach((s, i) => sc.add(String(i), s, t));
  const pts = scores.map((s, i) => sc.points(s, t, String(i)));
  assert.equal(pts[0], 10);
  assert.equal(pts[1], 9);
  assert.ok(pts.slice(1, 3).every((p) => p >= 8 && p <= 9), String(pts));
  assert.ok(pts.slice(3).every((p) => p <= 8), String(pts));
  // anderer Tag: eigene Rangliste
  assert.equal(sc.points(0.75, t - 2 * 86400000, 'x'), 10);
});

test('10 bleibt besonders: bestes Schiff eines mittelmäßigen Tages bekommt keine 10', () => {
  const sc = new PointScale();
  const t = Date.now();
  for (let i = 0; i < 200; i++) sc.add('a' + i, 0.1 + (i / 200) * 0.6, t - 5 * 86400000 + i * 1000); // 14-Tage-Rangliste
  sc.add('heute1', 0.4, t);
  sc.add('heute2', 0.45, t);
  assert.ok(sc.points(0.5, t, 'x') <= 8, 'bestes des Tages, aber nur ~ Top 30 % → höchstens 8');
  assert.ok(sc.points(0.75, t, 'y') === 10, 'wirklich außergewöhnlich → 10');
});

test('Ohne eigene Daten gilt die Startverteilung', () => {
  const sc = new PointScale();
  assert.equal(sc.points(0.3), 5);
  assert.ok(sc.points(0.6) >= 9);
  assert.ok(sc.points(0.1) <= 2);
  assert.equal(pointsFromPercentile(0.99), 10);
});
