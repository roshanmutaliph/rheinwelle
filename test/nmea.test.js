import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NmeaParser } from '../src/nmea.js';
import { encodePosition, encodeStatic } from '../src/nmea-encode.js';

test('dekodiert veröffentlichtes Beispiel (Typ 1, pyais-Doku)', () => {
  const p = new NmeaParser();
  const m = p.push('!AIVDM,1,1,,B,15NG6V0P01G?cFhE`R2IU?wn28R>,0*05');
  assert.equal(m.type, 1);
  assert.equal(m.mmsi, '367380120');
  assert.equal(m.sogKnots, 0.1);
  assert.ok(Math.abs(m.lon - -122.404333) < 1e-5, String(m.lon));
  assert.ok(Math.abs(m.lat - 37.806948) < 1e-5, String(m.lat));
  assert.equal(m.cog, 245.2);
  assert.equal(m.heading, null);
});

test('Positionsbericht: Hin- und Rückweg', () => {
  const p = new NmeaParser();
  const [s] = encodePosition({ mmsi: '211591140', sogKnots: 5.4, lat: 50.985243, lon: 6.977217, cog: 159.3, heading: 160 });
  const m = p.push(s);
  assert.equal(m.mmsi, '211591140');
  assert.equal(m.sogKnots, 5.4);
  assert.ok(Math.abs(m.lat - 50.985243) < 2e-6);
  assert.ok(Math.abs(m.lon - 6.977217) < 2e-6);
  assert.equal(m.cog, 159.3);
  assert.equal(m.heading, 160);
});

test('Stammdaten (Typ 5, zweiteilig): Name, Maße, Tiefgang', () => {
  const p = new NmeaParser();
  const parts = encodeStatic({ mmsi: '211591140', name: 'RHEINPERLE', shipType: 79, toBow: 80, toStern: 30, toPort: 5, toStarboard: 6, draught: 2.8, destination: 'BASEL' });
  assert.equal(parts.length, 2);
  assert.equal(p.push(parts[0]), null);
  const m = p.push(parts[1]);
  assert.equal(m.kind, 'static');
  assert.equal(m.name, 'RHEINPERLE');
  assert.equal(m.shipType, 79);
  assert.equal(m.toBow + m.toStern, 110);
  assert.equal(m.toPort + m.toStarboard, 11);
  assert.equal(m.draught, 2.8);
  assert.equal(m.destination, 'BASEL');
});

test('falsche Prüfsumme wird verworfen', () => {
  const p = new NmeaParser();
  assert.equal(p.push('!AIVDM,1,1,,B,15NG6V0P01G?cFhE`R2IU?wn28R>,0*06'), null);
});
