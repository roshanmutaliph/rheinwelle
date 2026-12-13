import { test } from 'node:test';
import assert from 'node:assert/strict';
import { operatingHours, arrivalWindow } from '../src/operating.js';

function track(fn, hours = 48, now = Date.parse('2026-12-14T12:00:00Z')) {
  const times = [], sog = [];
  for (let t = now - hours * 3600000; t <= now; t += 5 * 60000) { times.push(new Date(t).toISOString()); sog.push(fn(t)); }
  return { times, sog, now };
}
const hourBerlin = (t) => (new Date(t).getUTCHours() + 1) % 24; // Winter: UTC+1

test('Betriebsform aus der Spur', () => {
  const day = track((t) => (hourBerlin(t) >= 6 && hourBerlin(t) < 20 ? 6 : 0));
  const a = operatingHours(day.times, day.sog, { now: day.now });
  assert.equal(a.mode, 14);
  assert.ok(a.hoursPerDay > 13 && a.hoursPerDay < 15, String(a.hoursPerDay));
  const always = track(() => 6.5);
  assert.equal(operatingHours(always.times, always.sog, { now: always.now }).mode, 24);
  assert.equal(operatingHours([], []), null);
});

test('Ankunftsfenster: Nachtpause verschiebt die späteste Ankunft', () => {
  const now = Date.parse('2026-12-14T17:00:00Z'); // 18 Uhr in Köln
  const w = arrivalWindow(120, 12, null, now); // 10 h Fahrt
  assert.ok(w.earliest < w.likely && w.likely <= w.latest);
  assert.ok((w.earliest - now) / 3600000 < 10);
  assert.ok((w.latest - now) / 3600000 > 18, 'nur tagsüber: erst morgen Mittag');
  const known = arrivalWindow(120, 12, 24, now);
  assert.ok((known.latest - known.earliest) / 3600000 < 3);
});
