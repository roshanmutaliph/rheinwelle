// Google-Apps-Script-Sammler in einer nachgebauten Apps-Script-Umgebung testen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { River } from '../src/river.js';

const ROOT = new URL('..', import.meta.url).pathname;
const config = JSON.parse(readFileSync(ROOT + 'config.json', 'utf8'));
const riverData = JSON.parse(readFileSync(ROOT + 'data/rhein.json', 'utf8'));

for (const mode of ['direkt', 'starter']) test(`Apps-Script-Sammler schreibt Bergfahrer mit Punkten in die Tabelle (${mode})`, { skip: !existsSync(ROOT + 'gas/Rheinwelle.gs') }, async () => {
  const river = new River(riverData.coordinates, config.river.kmAnchor);
  const now = Date.now();
  // Bergfahrer: fährt km 700 → 688 (stromauf), passiert das Revier vor ~3 h
  const coords = [], times = [], sog = [];
  for (let i = 0; i <= 60; i++) {
    const km = 700 - i * 0.2;
    const p = river.pointAt(km * 1000 - river.kmOffset);
    coords.push([p.lon, p.lat]); times.push(new Date(now - 4 * 3600000 + i * 3 * 60000).toISOString()); sog.push(7.5);
  }
  const vessels = { features: [
    { properties: { mmsi: 211000001, name: 'TESTSCHIFF', length: 110, beam: 11.4, draught: 1.6, type: 79 }, geometry: { coordinates: [coords[60][0], 50.8] } },
    { properties: { mmsi: 211000002, name: 'KLEIN', length: 20 }, geometry: { coordinates: [7, 50.8] } },
  ] };
  const calls = [];
  const resp = (code, obj) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(obj) });
  const UrlFetchApp = { fetch: (url) => {
    calls.push(url);
    if (url.includes('raw.githubusercontent.com')) return { getResponseCode: () => 200, getContentText: () => readFileSync(ROOT + 'gas/Rheinwelle-komplett.gs', 'utf8') };
    if (url.includes('/v1/vessels?')) return resp(200, vessels);
    if (url.includes('/track')) return resp(200, { geometry: { type: 'LineString', coordinates: coords }, properties: { times, sog } });
    if (url.includes('/W/measurements')) return resp(200, [{ timestamp: new Date(now - 3 * 3600000).toISOString(), value: 150 }]);
    if (url.includes('/Q/measurements')) return resp(200, [{ timestamp: new Date(now - 3 * 3600000).toISOString(), value: 1500 }]);
    if (url.includes('open-meteo')) {
      const t0 = Math.floor((now - 48 * 3600000) / 3600000) * 3600000, time = [], ws = [], wd = [], wg = [];
      for (let i = 0; i < 96; i++) { time.push(new Date(t0 + i * 3600000).toISOString().slice(0, 16)); ws.push(18); wd.push(300); wg.push(30); }
      return resp(200, { current: { time: time[48], wind_speed_10m: 18, wind_direction_10m: 300, wind_gusts_10m: 30 }, hourly: { time, wind_speed_10m: ws, wind_direction_10m: wd, wind_gusts_10m: wg } });
    }
    if (url.includes('pegelonline')) return resp(200, { timeseries: [{ shortname: 'W', currentMeasurement: { value: 140, timestamp: new Date().toISOString() } }] });
    return resp(404, {});
  } };
  const rows = []; let file = '{}'; const triggers = [];
  const props = {}; const cacheStore = {}; let codeText = '';
  const codeFile = { getId: () => 'code', getBlob: () => ({ getDataAsString: () => codeText }), setContent: (s) => { codeText = s; } };
  const bwRows = [['ID']];
  const bwSheet = { getLastRow: () => bwRows.length, getRange: () => ({ getValues: () => [[]], setValues() {} }) };
  const sheet = {
    getLastRow: () => rows.length, getLastColumn: () => (rows[0] ?? []).length, appendRow: (r) => rows.push(r), setFrozenRows() {},
    getRange: (a, b, n, m) => ({ setFontWeight() {}, setNumberFormat() {}, sort() {}, setValues: (vals) => { assert.equal(a, rows.length + 1); rows.push(...vals); } }),
  };
  const afRows = [];
  const archRows = [];
  const archSheet = { setName() {}, appendRow: (r) => archRows.push(r), setFrozenRows() {}, getLastRow: () => archRows.length,
    getRange: () => ({ setNumberFormat() {}, setValues: (v) => archRows.push(...v) }) };
  const archSS = { getId: () => 'arch', getSheets: () => [archSheet], getSheetByName: () => archSheet };
  const afSheet = {
    getLastRow: () => afRows.length, appendRow: (r) => afRows.push(r), setFrozenRows() {}, deleteRows() {},
    getRange: () => ({ setFontWeight() {}, setNumberFormat() {}, getValues: () => [], setValues: (vals) => afRows.push(...vals) }),
  };
  const ctx = vm.createContext({
    console: { log() {}, warn() {} }, UrlFetchApp,
    CacheService: { getScriptCache: () => ({ get: () => null, put() {}, remove() {}, removeAll() {}, getAll: (keys) => Object.fromEntries(keys.filter((k) => k in cacheStore).map((k) => [k, cacheStore[k]])), putAll: (o) => Object.assign(cacheStore, o) }) },
    Utilities: { sleep() {} },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ setProperty: (k, v) => { props[k] = v; }, getProperty: (k) => props[k] ?? null }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getId: () => 'x', getSheetByName: (n) => (n === 'Durchfahrten' ? sheet : n === 'Bewertungen' ? bwSheet : n === 'Anfahrt' && afRows.length ? afSheet : null), insertSheet: (n) => (n === 'Anfahrt' ? afSheet : sheet), getSheets: () => [sheet], deleteSheet() {} }), create: () => archSS, openById: (id) => (id === 'arch' ? archSS : null) },
    DriveApp: { getFileById: (id) => (id === 'code' ? codeFile : { getParents: () => ({ hasNext: () => false }), moveTo() {} }), getRootFolder: () => ({ getId: () => 'root', getFilesByName: (n) => ({ hasNext: () => !String(n).startsWith('Rheinwelle Anfahrt-Archiv'), next: () => (n === 'rheinwelle-code.js' ? codeFile : fileObj) }), getFoldersByName: () => ({ hasNext: () => false }), createFolder: () => ({}) }) },
    ScriptApp: { getProjectTriggers: () => triggers, deleteTrigger() {}, newTrigger: (fn) => ({ timeBased: () => ({ everyHours: (h) => ({ create: () => triggers.push({ fn, h, getHandlerFunction: () => fn }) }), everyMinutes: (m) => ({ create: () => triggers.push({ fn, m, getHandlerFunction: () => fn }) }) }) }) },
  });
  const fileObj = { getBlob: () => ({ getDataAsString: () => file }), setContent: (s) => { file = s; } };
  if (mode === 'starter') {
    vm.runInContext(readFileSync(ROOT + 'gas/Starter.gs', 'utf8'), ctx);
  } else {
    vm.runInContext(readFileSync(ROOT + 'gas/Rheinwelle.gs', 'utf8'), ctx);
    vm.runInContext(readFileSync(ROOT + 'gas/Code.gs', 'utf8'), ctx);
  }
  const info = await vm.runInContext('einrichten()', ctx);
  assert.match(info, /neu eingetragen: 2/); // auch das kurze Boot (20 m) zählt
  assert.equal(rows.length, 3); // Kopfzeile + Testschiff + kurzes Boot
  const r = rows[1], col = (name) => r[rows[0].indexOf(name)];
  assert.equal(col('Schiff'), 'TESTSCHIFF');
  assert.equal(col('Richtung'), 'Berg');
  assert.ok(Number.isInteger(col('Punkte 0–10')) && col('Punkte 0–10') >= 0 && col('Punkte 0–10') <= 10, String(col('Punkte 0–10')));
  assert.equal(col('Pegel Köln cm'), 150);
  assert.equal(col('Wind km/h'), 18);
  assert.equal(col('Wind aus'), 'WNW (300°)');
  assert.ok(Object.prototype.toString.call(col('Datum')) === '[object Date]');
  assert.equal(triggers.length, 1);
  assert.ok(calls.some((u) => u.includes('211000002/track')), 'auch kurze Boote werden geprüft');
  // zweiter Lauf: nichts doppelt
  const info2 = await vm.runInContext('sammeln()', ctx);
  assert.match(info2, /neu eingetragen: 0/);
  assert.equal(rows.length, 3);
  assert.ok(JSON.parse(file).punkteskala, 'Punkteskala wird gespeichert');
  assert.equal(afRows[0]?.[4], 'Rhein-km', 'Blatt „Anfahrt“ mit Kopfzeile');
  if (mode === 'direkt') {
    // alte Anfahrt-Meldungen wandern ins Monats-Archiv statt gelöscht zu werden
    vm.runInContext("afArchivieren_([[new Date(), '08:00', 'ALT', '211000001', 700, 11, 2.5, '', '2026-11-30T07:00:00.000Z']])", ctx);
    assert.equal(archRows[0][4], 'Rhein-km', 'Archiv hat Kopfzeile');
    assert.equal(archRows[1][2], 'ALT', 'alte Meldung im Archiv');
  }
  if (mode === 'starter') {
    assert.ok(codeText.length > 50000, 'Code-Kopie in Drive');
    // Web-App läuft aus dem Zwischenspeicher
    const out = vm.runInContext("doGet({ parameter: { action: 'anfahrt' } })", ctx);
    assert.equal(JSON.parse(out.text).ok, true, 'doGet antwortet');
  }
});
