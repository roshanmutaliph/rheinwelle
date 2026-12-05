import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { River } from '../src/river.js';
import { VesselStore } from '../src/vessels.js';
import { NmeaParser } from '../src/nmea.js';
import { encodePosition } from '../src/nmea-encode.js';
import { mapOpenWatersFeature, mapAisstream, bboxAround } from '../src/providers.js';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url)));
const river = new River(JSON.parse(readFileSync(new URL('../data/rhein.json', import.meta.url))).coordinates, config.river.kmAnchor);

// Aufbau wie ein echtes Feature aus GET /v1/vessels (Felder am 04.12.2026 live geprüft)
const feature = {
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [6.9672, 50.93304] },
  properties: {
    beam: 12, callsign: 'PH6680', cog: 159.0, destination: 'GODORF  SHELL', draught: 2.6, flag: 'NL', kind: 'vessel',
    length: 110, mmsi: 244029556, msg_type: 'PositionReport', name: 'BLUE EMILY', nav_status: 0,
    seen: new Date(Date.now() - 120000).toISOString(), sog: 5.1, source: 'aisstream', to_bow: 90, to_port: 6, to_starboard: 6, to_stern: 20, type: 80,
  },
};

test('REST-Feature wird zu Stammdaten + Position mit echter Messzeit', () => {
  const store = new VesselStore(river);
  for (const m of mapOpenWatersFeature(feature)) store.ingest(m, m.t ?? Date.now());
  const v = store.get('244029556');
  assert.equal(v.name, 'BLUE EMILY');
  assert.equal(v.length, 110);
  assert.equal(v.beam, 12);
  assert.equal(v.draught, 2.6);
  assert.equal(v.position.sogKnots, 5.1);
  assert.ok(Math.abs(Date.now() - v.position.t - 120000) < 2000, 'Positionsalter bleibt erhalten');
});

test('Verspätete Meldung überschreibt keine neuere Position', () => {
  const store = new VesselStore(river);
  const p = new NmeaParser();
  const now = Date.now();
  store.ingest(p.push(encodePosition({ mmsi: '211000002', sogKnots: 5, lat: 50.95, lon: 6.97, cog: 160 })[0]), now - 10000);
  store.ingest(p.push(encodePosition({ mmsi: '211000002', sogKnots: 9, lat: 50.90, lon: 6.98, cog: 160 })[0]), now - 300000);
  assert.equal(store.get('211000002').position.sogKnots, 5);
});

test('Stream-Ereignis im aisstream-Format (Rückfallebene) wird verstanden', () => {
  const msg = mapAisstream({
    MessageType: 'PositionReport', MetaData: { MMSI: 211263920 },
    Message: { PositionReport: { UserID: 211263920, Sog: 6.2, Cog: 341.5, TrueHeading: 340, Latitude: 50.97, Longitude: 6.975, NavigationalStatus: 0 } },
  });
  assert.equal(msg.mmsi, '211263920');
  assert.equal(msg.sogKnots, 6.2);
  assert.equal(msg.cog, 341.5);
});

test('Abfragegebiet um den Spot ist klein genug für Zugriff ohne Token', () => {
  const [a, b, c, d] = bboxAround(config.spot, config.providers.openwaters.boxHalfSizeDeg);
  const area = (c - a) * (d - b);
  assert.ok(area < 100, `Fläche ${area} Quadratgrad`);
  assert.ok(a < config.spot.lat && c > config.spot.lat && b < config.spot.lon && d > config.spot.lon);
});
