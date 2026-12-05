import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logbook } from '../src/logbook.js';
import { fileStorage } from '../src/storage-node.js';

const fc = (over = {}) => ({
  mmsi: '211000001', name: 'TEST', category: 'Güterschiff', direction: 'upstream', loadClass: 'beladen',
  rawHeight_m: 0.3, waveHeight_m: 0.3, heckWave_m: 0.2, secondaryWave_m: 0.15, sogKnots: 5.4,
  speedThroughWaterKnots: 8, lateralDistance_m: 60, physics: { critRatio: 0.8 }, ...over,
});

test('Ohne Einträge: Faktor 1', () => {
  const lb = new Logbook();
  const f = lb.factorFor({ group: 'Güterschiff', direction: 'upstream', load: 'beladen' });
  assert.equal(f.factor, 1);
  assert.equal(f.n, 0);
});

test('Faktor nähert sich dem beobachteten Verhältnis mit wachsender Zahl an Einträgen', () => {
  const lb = new Logbook({ priorWeight: 3 });
  lb.add(fc(), 0.45);
  const f1 = lb.factorFor({ group: 'Güterschiff', direction: 'upstream', load: 'beladen' }).factor;
  for (let i = 0; i < 15; i++) lb.add(fc(), 0.45);
  const f16 = lb.factorFor({ group: 'Güterschiff', direction: 'upstream', load: 'beladen' }).factor;
  assert.ok(f1 > 1 && f1 < 1.5, String(f1));
  assert.ok(f16 > f1 && f16 < 1.5 + 1e-9 && f16 > 1.35, String(f16));
});

test('Untergruppen lernen getrennt, unbekannte Kategorien erben vom Elternknoten', () => {
  const lb = new Logbook({ priorWeight: 2 });
  for (let i = 0; i < 10; i++) lb.add(fc({ direction: 'upstream' }), 0.6); // Berg: doppelt so hoch
  for (let i = 0; i < 10; i++) lb.add(fc({ direction: 'downstream' }), 0.15); // Tal: halb so hoch
  const up = lb.factorFor({ group: 'Güterschiff', direction: 'upstream', load: 'beladen' }).factor;
  const down = lb.factorFor({ group: 'Güterschiff', direction: 'downstream', load: 'beladen' }).factor;
  assert.ok(up > 1.6 && down < 0.65, `${up} / ${down}`);
  const tanker = lb.factorFor({ group: 'Tankschiff', direction: 'upstream', load: 'leer' });
  assert.equal(tanker.level, 'alle Wellen');
  assert.ok(Math.abs(tanker.factor - 1) < 0.2);
});

test('Speichern, Laden, Löschen, CSV', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rw-'));
  const file = join(dir, 'logbuch.json');
  const lb = new Logbook({ storage: fileStorage({ logbuch: file }) });
  const e = lb.add(fc(), 0.25, { note: 'gut surfbar; kurz' });
  assert.ok(existsSync(file));
  const lb2 = new Logbook({ storage: fileStorage({ logbuch: file }) });
  assert.equal(lb2.entries.length, 1);
  assert.match(lb2.toCSV(), /"gut surfbar; kurz"/);
  assert.ok(lb2.remove(e.id));
  assert.equal(new Logbook({ storage: fileStorage({ logbuch: file }) }).entries.length, 0);
  // Import (z. B. Logbuch eines Freundes): doppelte Einträge werden übersprungen
  const lb3 = new Logbook();
  assert.equal(lb3.importEntries([e, e, { id: 'x' }]), 1);
});

test('Ungültige Eingaben werden abgelehnt', () => {
  const lb = new Logbook();
  assert.throws(() => lb.add(fc(), -1));
  assert.throws(() => lb.add(fc(), 'abc'));
  assert.throws(() => lb.add(null, 0.3));
  lb.add(fc(), 0); // "keine Welle" ist erlaubt
  assert.ok(lb.factorFor({ group: 'Güterschiff', direction: 'upstream', load: 'beladen' }).factor < 1);
});
