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

    // Eintrag für ein Schiff mit Vorhersage
    const res = await fetch(`${base}/api/logbuch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mmsi: v.mmsi, observed_m: v.rawHeight_m * 2, note: 'Test' }) });
    assert.equal(res.status, 201);
    const j = await res.json();
    assert.equal(j.summary.entries, 1);

    const b2 = await (await fetch(`${base}/api/board`)).json();
    const same = b2.vessels.find((x) => x.mmsi === v.mmsi);
    if (same) assert.ok(same.calibration.factor > 1.1, `Faktor ${same.calibration.factor}`);

    // Unbekanntes Schiff
    const bad = await fetch(`${base}/api/logbuch`, { method: 'POST', body: JSON.stringify({ mmsi: '1', observed_m: 0.3 }) });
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

    // Mitsurfen-Eintrag mit Abstand, erwischt und Fahrtdauer
    const rv = b.revierVessels[0];
    assert.ok(rv && rv.wake, 'Revierliste gefüllt');
    const res2 = await fetch(`${base}/api/logbuch`, { method: 'POST', body: JSON.stringify({ mmsi: rv.mmsi, observed_m: 0.3, distance_m: 40, caught: true, rideSec: 45 }) });
    const j2 = await res2.json();
    assert.equal(res2.status, 201, j2.error);
    assert.equal(j2.entry.mode, 'mitsurfen');
    assert.equal(j2.summary.caught, 1);

    const csv = await (await fetch(`${base}/api/logbuch.csv`)).text();
    assert.match(csv, /observed_m/);
  } finally {
    app.provider.stop?.();
    app.server.close();
  }
});
