import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, createApp } from '../server.js';

test('Demo: Board, Logbuch-Eintrag und Kalibrierung über die API', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rw-'));
  const config = loadConfig();
  config.provider = 'demo';
  config.spot = { ...config.spot, lat: 50.985243, lon: 6.977217 };
  const app = createApp(config, { logbookFile: join(dir, 'logbuch.json'), settingsFile: join(dir, 'einstellungen.json'), memoryFile: join(dir, 'schiffe.json') });
  app.provider.start();
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const b = await (await fetch(`${base}/api/board`)).json();
    assert.ok(b.vessels.length > 0, 'Demo liefert Schiffe');
    const v = b.vessels[0];
    assert.ok(v.heckWave_m >= 0 && v.secondaryWave_m >= 0 && v.physics.vKrit_kmh > 5);
    assert.equal(b.spot.inFairway, true);
    assert.ok(b.vessels.every((x) => x.direction === 'upstream') && b.revierVessels.every((x) => x.direction === 'upstream'), 'nur Bergfahrer');

    // Bewertung 0–10 für ein Schiff im Revier
    const rv = b.revierVessels[0];
    assert.ok(rv && rv.wake && rv.points, 'Revierliste mit Punkten');
    const res = await fetch(`${base}/api/bewertung`, { method: 'POST', body: JSON.stringify({ mmsi: rv.mmsi, points: 9 }) });
    assert.equal(res.status, 201);
    // erneut bewerten = ändern, nicht doppelt
    const res2 = await fetch(`${base}/api/bewertung`, { method: 'POST', body: JSON.stringify({ mmsi: rv.mmsi, points: 7 }) });
    assert.equal((await res2.json()).entry.points, 7);
    // Unterseite: Vorbeifahrten der letzten 48 h
    const pas = await (await fetch(`${base}/api/passagen?hours=48`)).json();
    assert.ok(Array.isArray(pas.items));
    const nl = await (await fetch(`${base}/api/passagen/nachladen`, { method: 'POST' })).json();
    assert.match(nl.status.error, /Demo/);
    const b2 = await (await fetch(`${base}/api/board`)).json();
    const same = b2.revierVessels.find((x) => x.mmsi === rv.mmsi);
    if (same) assert.equal(same.points.basis, 'dieses Schiff');
    assert.equal(b2.ratings.entries, 1);
    for (const c of b2.ratings.candidates.filter((c) => c.mmsi === rv.mmsi)) assert.equal(c.rating.points, 7, 'bewertetes Schiff zeigt seine Punkte');
    const bad = await fetch(`${base}/api/bewertung`, { method: 'POST', body: JSON.stringify({ mmsi: '1', points: 5 }) });
    assert.equal(bad.status, 400);

    // Spot verschieben: ans Stammheimer Ufer ok, an Land nicht
    const bank = app.river.pointAt(app.spotProjection.station, 130);
    const ok = await fetch(`${base}/api/spot`, { method: 'POST', body: JSON.stringify(bank) });
    assert.equal(ok.status, 200);
    const land = app.river.pointAt(app.spotProjection.station, 320);
    const no = await fetch(`${base}/api/spot`, { method: 'POST', body: JSON.stringify(land) });
    assert.equal(no.status, 400);
    const b3 = await (await fetch(`${base}/api/board`)).json();
    assert.equal(b3.spot.inFairway, false);
    assert.ok(b3.spot.depth_m < 2);

    const csv = await (await fetch(`${base}/api/bewertungen.csv`)).text();
    assert.match(csv, /points/);
  } finally {
    app.provider.stop?.();
    app.server.close();
  }
});
