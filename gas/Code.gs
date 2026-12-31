/**
 * Rheinwelle Köln Nord – Sammler für die Schiffsdatenbank.
 *
 * Läuft auf Googles Servern. Alle 10 Minuten schreibt er ins Blatt „Anfahrt“, wo die
 * Bergfahrer zwischen Krefeld und Köln gerade sind (für das Tempo über die letzte Stunde).
 * Außerdem fragt er bei Open Waters nach,
 * welche Bergfahrer in den letzten 48 Stunden durchs Revier Niehler Hafen –
 * Rhein-km 693 gefahren sind, berechnet Welle und Punkte und schreibt jede
 * neue Durchfahrt als Zeile in das Blatt „Durchfahrten“.
 *
 * Einrichten: einmal die Funktion  einrichten  ausführen.
 * Von Hand sammeln: Funktion  sammeln  ausführen.
 */

var BLATT = 'Durchfahrten';
var ZUSTAND_DATEI = 'rheinwelle-zustand.json';

// --- Browser-Funktionen nachbilden, die der App-Kern erwartet -------------------
// kurze Pausen weglassen (ein Abruf dauert ohnehin ~1–2 s), lange Pausen (Open Waters bremst) kürzen
var setTimeout = function (fn, ms) { if (ms >= 1000) Utilities.sleep(Math.min(ms, 8000)); fn(); return 0; };
var AbortSignal = { timeout: function () { return undefined; } };
var KONTAKT_ = null;
function kontakt_() {
  if (KONTAKT_ == null) {
    try { KONTAKT_ = PropertiesService.getScriptProperties().getProperty('kontakt') || ''; } catch (e) { KONTAKT_ = ''; }
    if (!KONTAKT_) KONTAKT_ = 'https://github.com/roshanmutaliph/rheinwelle';
  }
  return KONTAKT_;
}
var TOKEN_ = null;
/** Persönlicher Open-Waters-Schlüssel (Skripteigenschaft „openwaters_token“) – hebt die Abfragegrenzen. */
function owToken_() {
  if (TOKEN_ == null) {
    try { TOKEN_ = (PropertiesService.getScriptProperties().getProperty('openwaters_token') || '').trim(); } catch (e) { TOKEN_ = ''; }
  }
  return TOKEN_;
}
var fetch = function (url, opts) {
  try {
    var kopf = { 'User-Agent': 'rheinwelle-koeln-nord/3 (' + kontakt_() + ')' };
    // Schlüssel nur an Open Waters schicken, an niemanden sonst
    if (owToken_() && /^https:\/\/ais\.openwaters\.io\//.test(url)) kopf['Authorization'] = 'Bearer ' + owToken_();
    var r = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      followRedirects: true,
      // Open Waters verlangt ab 1.2.2027: App-Name, Version und Kontakt (URL oder E-Mail).
      // Den Kontakt tragt ihr selbst als Skripteigenschaft „kontakt“ ein (Projekteinstellungen → Skripteigenschaften).
      headers: kopf,
    });
    var code = r.getResponseCode(), text = r.getContentText();
    return Promise.resolve({
      ok: code >= 200 && code < 300, status: code,
      json: function () { return Promise.resolve(JSON.parse(text)); },
      text: function () { return Promise.resolve(text); },
    });
  } catch (e) {
    return Promise.reject(e);
  }
};

// --- Speicher: eine JSON-Datei neben der Tabelle ---------------------------------
function zustandsDatei_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var parents = DriveApp.getFileById(ss.getId()).getParents();
  var ordner = parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
  var it = ordner.getFilesByName(ZUSTAND_DATEI);
  return it.hasNext() ? it.next() : ordner.createFile(ZUSTAND_DATEI, '{}', 'application/json');
}

function speicher_() {
  var datei = zustandsDatei_();
  var daten = {};
  try { daten = JSON.parse(datei.getBlob().getDataAsString() || '{}'); } catch (e) { daten = {}; }
  return {
    read: function (k) { return daten[k] == null ? null : JSON.parse(JSON.stringify(daten[k])); },
    write: function (k, v) { daten[k] = v; },
    sichern: function () { datei.setContent(JSON.stringify(daten)); },
  };
}

function blatt_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(BLATT) || ss.insertSheet(BLATT, 0);
  var leer = ss.getSheetByName('Tabellenblatt1');
  if (leer && leer.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(leer);
  if (sh.getLastRow() === 0) {
    sh.appendRow(Rheinwelle.COLUMNS);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, Rheinwelle.COLUMNS.length).setFontWeight('bold');
    sh.getRange('A:A').setNumberFormat('dd.MM.yyyy');
  } else if (sh.getLastColumn() < Rheinwelle.COLUMNS.length) {
    // neue Spalten (z. B. „Ziel (AIS)“) hinten anfügen – vorhandene Zeilen bleiben, wie sie sind
    sh.getRange(1, 1, 1, Rheinwelle.COLUMNS.length).setValues([Rheinwelle.COLUMNS]).setFontWeight('bold');
  }
  return sh;
}

/** Ein Sammel-Durchgang (auch zum Testen von Hand). */
async function sammeln() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) { console.log('Läuft schon.'); return 'Läuft schon.'; }
  try {
    // einmal täglich (gegen 3 Uhr nachts) das Wochenmuster aus allen Daten neu rechnen
    var statInfo = '';
    try {
      var jetzt = new Date();
      var std = Number(Utilities.formatDate(jetzt, 'Europe/Berlin', 'H')), min = Number(Utilities.formatDate(jetzt, 'Europe/Berlin', 'm'));
      if (std === 3 && min < 10) { statistikNeuBerechnen_(); statInfo = ', Wochenmuster neu berechnet'; }
    } catch (err) { statInfo = ', Wochenmuster-Fehler: ' + err; }
    var anfahrtInfo = '', snapshots = [];
    try { var af = await anfahrtSammeln_(); anfahrtInfo = af.info; snapshots = af.snapshots; } catch (err) { anfahrtInfo = 'Anfahrt-Fehler: ' + err; }
    var sp = speicher_();
    sp.write('bewertungen', { version: 1, entries: bwLesen_() }); // eure Bewertungen fließen in die Punkte ein
    // Mit Schlüssel dürfen Fahrtspuren schneller abgefragt werden (zählen dann zu den 120 pro Minute)
    var tempo = owToken_() ? { maxTracks: 100, pauseMs: 1500 } : {};
    var ergebnis = await Rheinwelle.collect(Object.assign({ storage: sp, snapshots: snapshots }, tempo));
    sp.write('bewertungen', undefined);
    var sh = blatt_();
    if (ergebnis.rows.length) {
      sh.getRange(sh.getLastRow() + 1, 1, ergebnis.rows.length, ergebnis.rows[0].length).setValues(ergebnis.rows);
      // zeitlich sortieren (nachgeladene Fahrten können älter sein als schon eingetragene)
      var n = Rheinwelle.COLUMNS.length;
      var cT = Rheinwelle.COLUMNS.indexOf('Zeitpunkt (UTC)') + 1;
      if (sh.getLastRow() > 2) sh.getRange(2, 1, sh.getLastRow() - 1, n).sort({ column: cT, ascending: true });
    }
    sp.sichern();
    var info = 'Geprüft: ' + ergebnis.status.checked + ' von ' + ergebnis.status.total + ' Fahrtspuren, neu eingetragen: ' + ergebnis.newCount +
      ', Pegel Köln: ' + ergebnis.gaugeCm + ' cm, ' + anfahrtInfo + statInfo + (ergebnis.status.error ? ', Fehler: ' + ergebnis.status.error : '');
    console.log(info);
    PropertiesService.getScriptProperties().setProperty('letzterLauf', new Date().toISOString() + ' – ' + info);
    return info;
  } finally {
    lock.releaseLock();
  }
}

/** Einmal ausführen: Blatt anlegen, Zeitplan (alle 10 Minuten) setzen, ersten Durchgang starten. */
async function einrichten() {
  // Tabelle in einen eigenen Ordner „Rheinwelle“ legen
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var datei = DriveApp.getFileById(ss.getId());
  var eltern = datei.getParents();
  var imHauptordner = !eltern.hasNext() || eltern.next().getId() === DriveApp.getRootFolder().getId();
  if (imHauptordner) {
    var it = DriveApp.getRootFolder().getFoldersByName('Rheinwelle');
    var ordner = it.hasNext() ? it.next() : DriveApp.getRootFolder().createFolder('Rheinwelle');
    datei.moveTo(ordner);
  }
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sammeln') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sammeln').timeBased().everyMinutes(10).create();
  blatt_();
  return await sammeln();
}

/** Alles neu: Blatt leeren und Zustand vergessen, dann die letzten 48 Stunden neu sammeln. */
async function neuAufbauen() {
  var sh = blatt_();
  sh.clear();
  zustandsDatei_().setContent('{}');
  blatt_();
  return await sammeln();
}

// =====================================================================================
// Gemeinsame Bewertungen: die Webseite schreibt jede Bewertung hierher (Web-App, POST)
// und holt sich alle Bewertungen ab (GET ?action=bewertungen).
// Bereitstellen: „Bereitstellen → Neue Bereitstellung → Web-App“,
// ausführen als: ich, Zugriff: Jeder.
// =====================================================================================

var BW_BLATT = 'Bewertungen';
var BW_SPALTEN = [
  ['id', 'ID'], ['ratedAt', 'Bewertet am (UTC)'], ['passedAt', 'Durchfahrt (UTC)'], ['name', 'Schiff'], ['mmsi', 'MMSI'],
  ['points', 'Punkte'], ['group', 'Typ'], ['load', 'Beladung'], ['direction', 'Richtung'],
  ['modelPoints', 'Rechnung (Punkte)'], ['modelPointsRaw', 'Rechnung roh'], ['rawScore', 'Rohwert'],
  ['height30_m', 'Welle 30 m'], ['waveSpeed_kmh', 'Wellentempo km/h'], ['stwKnots', 'Fahrt durchs Wasser kn'], ['sogKnots', 'Fahrt über Grund kn'],
  ['draught', 'Tiefgang m'], ['cargoTonnes', 'Ladung t'], ['length', 'Länge m'], ['gaugeCm', 'Pegel cm'],
  ['windKmh', 'Wind km/h'], ['windDirDeg', 'Wind aus °'], ['windAgainstKmh', 'Wind gegen Strömung km/h'],
  ['device', 'Gerät'], ['updatedAt', 'geändert am (UTC)'],
];
var BW_TEXT = ['id', 'ratedAt', 'passedAt', 'name', 'mmsi', 'group', 'load', 'direction', 'device', 'updatedAt'];
var BW_MAX = 50000;

function bwBlatt_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(BW_BLATT);
  if (!sh) {
    sh = ss.insertSheet(BW_BLATT);
    sh.appendRow(BW_SPALTEN.map(function (c) { return c[1]; }));
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, BW_SPALTEN.length).setFontWeight('bold');
    BW_SPALTEN.forEach(function (c, i) {
      if (BW_TEXT.indexOf(c[0]) >= 0) sh.getRange(1, i + 1, sh.getMaxRows(), 1).setNumberFormat('@');
    });
  } else {
    // Spaltennamen aktuell halten (gleiche Reihenfolge)
    var kopf = BW_SPALTEN.map(function (c) { return c[1]; });
    var ist = sh.getRange(1, 1, 1, kopf.length).getValues()[0];
    if (ist.join('|') !== kopf.join('|')) sh.getRange(1, 1, 1, kopf.length).setValues([kopf]);
  }
  return sh;
}

function bwLesen_() {
  var sh = bwBlatt_();
  var n = sh.getLastRow() - 1;
  if (n <= 0) return [];
  var vals = sh.getRange(2, 1, n, BW_SPALTEN.length).getValues();
  return vals.map(function (row) {
    var e = {};
    BW_SPALTEN.forEach(function (c, i) {
      var v = row[i];
      if (v === '' || v === null) return;
      e[c[0]] = BW_TEXT.indexOf(c[0]) >= 0 ? String(v) : Number(v);
    });
    return e;
  }).filter(function (e) { return e.id && e.mmsi && e.points >= 0; });
}

function bwZeile_(e) {
  return BW_SPALTEN.map(function (c) {
    var v = e[c[0]];
    if (v === undefined || v === null || (typeof v === 'number' && !isFinite(v))) return '';
    if (BW_TEXT.indexOf(c[0]) >= 0) return String(v).slice(0, 80);
    return typeof v === 'number' ? v : (isFinite(Number(v)) ? Number(v) : '');
  });
}

function bwGueltig_(e) {
  return e && typeof e.id === 'string' && e.id.length <= 64 && /^\d{6,10}$/.test(String(e.mmsi)) &&
    typeof e.points === 'number' && e.points % 1 === 0 && e.points >= 0 && e.points <= 10;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Übliches Tempo durchs Wasser je Schiff (nur Bergfahrten) aus der Durchfahrten-Tabelle. */
function schiffeStatistik_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(BLATT);
  if (!sh || sh.getLastRow() < 2) return {};
  var kopf = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var cM = kopf.indexOf('MMSI'), cS = kopf.indexOf('Fahrt durchs Wasser km/h'), cR = kopf.indexOf('Richtung'),
    cD = kopf.indexOf('Tiefgang m'), cT = kopf.indexOf('Zeitpunkt (UTC)'), cN = kopf.indexOf('Schiff'),
    cH = kopf.indexOf('Fahrstunden/Tag');
  if (cM < 0 || cS < 0) return {};
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, kopf.length).getValues();
  var je = {};
  vals.forEach(function (r) {
    var v = Number(r[cS]);
    if (!isFinite(v) || v <= 2 || (cR >= 0 && r[cR] !== 'Berg')) return;
    var m = String(r[cM]);
    var x = je[m] || (je[m] = { s: [], d: [], h: [], last: null, name: '' });
    x.s.push(v);
    if (cH >= 0 && r[cH] !== '' && isFinite(Number(r[cH]))) x.h.push(Number(r[cH]));
    if (cD >= 0 && r[cD] !== '' && isFinite(Number(r[cD]))) x.d.push(Number(r[cD]));
    var t = cT >= 0 ? (r[cT] instanceof Date ? r[cT].toISOString() : String(r[cT])) : null;
    if (t && (!x.last || t > x.last)) x.last = t;
    if (cN >= 0) x.name = String(r[cN]);
  });
  var med = function (a) { a = a.slice().sort(function (p, q) { return p - q; }); var k = Math.floor(a.length / 2); return a.length % 2 ? a[k] : (a[k - 1] + a[k]) / 2; };
  var out = {};
  Object.keys(je).forEach(function (m) {
    var x = je[m], md = med(x.s);
    out[m] = {
      n: x.s.length,
      stwKmh: Math.round(md * 10) / 10,
      spreadKmh: x.s.length > 1 ? Math.round(med(x.s.map(function (v) { return Math.abs(v - md); })) * 10) / 10 : null,
      draught: x.d.length ? Math.round(med(x.d) * 10) / 10 : null,
      hoursPerDay: x.h.length ? Math.round(med(x.h) * 10) / 10 : null,
      last: x.last,
      name: x.name,
    };
  });
  return out;
}

/** Typischer Tag: Bergfahrer je Wochentag × Stunde (Ortszeit) und wie viele davon gut (ab 7 Punkten). */
/**
 * Wochenmuster aus ALLEN gesammelten Durchfahrten. Weil das mit der Zeit viele Zeilen werden,
 * rechnet der Sammler es einmal täglich (nachts) neu und legt das Ergebnis als kleine Datei
 * „rheinwelle-statistik.json“ im Drive-Ordner ab. Die App liest nur diese Datei → schnell.
 */
var STAT_DATEI = 'rheinwelle-statistik.json';
function statistikDatei_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('statDateiId');
  if (id) { try { return DriveApp.getFileById(id); } catch (e) { /* neu anlegen */ } }
  var eltern = DriveApp.getFileById(SpreadsheetApp.getActiveSpreadsheet().getId()).getParents();
  var ordner = eltern.hasNext() ? eltern.next() : DriveApp.getRootFolder();
  var it = ordner.getFilesByName(STAT_DATEI);
  var datei = it.hasNext() ? it.next() : ordner.createFile(STAT_DATEI, '{}', 'application/json');
  props.setProperty('statDateiId', datei.getId());
  return datei;
}
function statistikNeuBerechnen_() {
  var stats = tagesStatistik_();
  stats.berechnetAm = new Date().toISOString();
  statistikDatei_().setContent(JSON.stringify(stats));
  CacheService.getScriptCache().remove('statistik');
  return stats;
}
/** Gespeichertes Wochenmuster; ist es älter als 26 h (oder fehlt), wird es jetzt neu gerechnet. */
function statistikGespeichert_() {
  var c = CacheService.getScriptCache();
  var hit = c.get('statistik');
  if (hit) return JSON.parse(hit);
  var stats = null;
  try { stats = JSON.parse(statistikDatei_().getBlob().getDataAsString() || '{}'); } catch (e) { stats = null; }
  if (!stats || !stats.berechnetAm || !stats.covered || Date.now() - Date.parse(stats.berechnetAm) > 26 * 3600000) stats = statistikNeuBerechnen_();
  var txt = JSON.stringify(stats);
  if (txt.length < 95000) c.put('statistik', txt, 1800);
  return stats;
}

function tagesStatistik_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(BLATT);
  var leer = function () { return Array.from({ length: 7 }, function () { return new Array(24).fill(0); }); };
  var out = { ships: leer(), good: leer(), points: leer(), days: new Array(7).fill(0),
    basis: { first: null, last: null, passages: 0, shipsDistinct: 0, rowsAll: 0, anfahrtRows: 0, anfahrtFirst: null } };
  if (!sh || sh.getLastRow() < 2) return out;
  var kopf = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var cT = kopf.indexOf('Zeitpunkt (UTC)'), cR = kopf.indexOf('Richtung'), cP = kopf.indexOf('Punkte 0–10'), cM = kopf.indexOf('MMSI');
  var mmsis = {};
  if (cT < 0) return out;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, kopf.length).getValues();
  var tage = {}, offs = {};
  vals.forEach(function (r) {
    if (cR >= 0 && r[cR] !== 'Berg') return;
    var t = r[cT] instanceof Date ? r[cT] : new Date(r[cT]);
    if (isNaN(t.getTime())) return;
    // Ortszeit Berlin: Zeitverschiebung je Kalendertag nur einmal bestimmen (schnell auch bei vielen Zeilen)
    var tag = t.toISOString().slice(0, 10);
    var off = offs[tag];
    if (off == null) off = offs[tag] = Number(Utilities.formatDate(new Date(tag + 'T12:00:00Z'), 'Europe/Berlin', 'H')) - 12;
    var lt = new Date(t.getTime() + off * 3600000);
    var wd = lt.getUTCDay(); // 0 = Sonntag
    var h = lt.getUTCHours();
    tage[lt.toISOString().slice(0, 10)] = wd;
    var iso = t.toISOString();
    if (!out.basis.first || iso < out.basis.first) out.basis.first = iso;
    if (!out.basis.last || iso > out.basis.last) out.basis.last = iso;
    out.basis.passages++;
    if (cM >= 0) mmsis[r[cM]] = 1;
    out.ships[wd][h]++;
    var p = Number(r[cP]);
    if (isFinite(p)) { out.points[wd][h] += p; if (p >= 7) out.good[wd][h]++; }
  });
  Object.keys(tage).forEach(function (k) { out.days[tage[k]]++; });
  // Wie oft war jede Wochentag-Stunde wirklich abgedeckt (vom ersten Datensatz bis jetzt)?
  // So zählen angefangene Tage (Start der Sammlung, heute) nur mit den Stunden, die es schon gab.
  out.covered = leer();
  if (out.basis.first) {
    var start = Math.floor(Date.parse(out.basis.first) / 3600000) * 3600000;
    for (var tt = start; tt <= Date.now(); tt += 3600000) {
      var dd = new Date(tt), tg = dd.toISOString().slice(0, 10);
      var o = offs[tg];
      if (o == null) o = offs[tg] = Number(Utilities.formatDate(new Date(tg + 'T12:00:00Z'), 'Europe/Berlin', 'H')) - 12;
      var l = new Date(tt + o * 3600000);
      out.covered[l.getUTCDay()][l.getUTCHours()]++;
    }
  }
  out.basis.shipsDistinct = Object.keys(mmsis).length;
  out.basis.rowsAll = vals.length;
  var af = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Anfahrt');
  if (af && af.getLastRow() > 1) {
    out.basis.anfahrtRows = af.getLastRow() - 1;
    var f = af.getRange(2, 9).getValue();
    out.basis.anfahrtFirst = f instanceof Date ? f.toISOString() : String(f);
  }
  return out;
}

// ---------------- Anfahrt: Tempo der Bergfahrer auf dem Weg zum Revier --------------------
var AF_BLATT = 'Anfahrt';
var AF_TAGE = 7; // so lange bleiben die Meldungen im Blatt „Anfahrt“ – ältere wandern ins Monats-Archiv (nichts wird gelöscht)

function afBlatt_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(AF_BLATT);
  if (!sh) {
    sh = ss.insertSheet(AF_BLATT);
    sh.appendRow(Rheinwelle.APPROACH_COLUMNS);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, Rheinwelle.APPROACH_COLUMNS.length).setFontWeight('bold');
    sh.getRange('A:A').setNumberFormat('dd.MM.yyyy');
    sh.getRange('I:I').setNumberFormat('@'); // Zeitpunkt als Text lassen
  }
  return sh;
}
function afZeit_(v) { return v instanceof Date ? v.toISOString() : String(v); }

/** Neue Meldungen anhängen (doppelte weglassen), Zeilen älter als AF_TAGE ins Monats-Archiv verschieben. */
async function anfahrtSammeln_() {
  var res = await Rheinwelle.approach({});
  var rows = res.rows;
  var sh = afBlatt_();
  var n = Rheinwelle.APPROACH_COLUMNS.length;
  var last = sh.getLastRow();
  var schon = {}, verlauf = {};
  var merke = function (r) {
    var t = Date.parse(afZeit_(r[8])), mmsi = String(r[3]).padStart(9, '0');
    if (!(t > 0)) return;
    (verlauf[mmsi] = verlauf[mmsi] || []).push({ t: t, km: Number(r[4]), sog: Number(r[5]) / 1.852 });
  };
  if (last > 1) {
    var von = Math.max(2, last - 800);
    sh.getRange(von, 1, last - von + 1, n).getValues().forEach(function (r) { schon[r[3] + '|' + afZeit_(r[8])] = 1; merke(r); });
  }
  var neu = rows.filter(function (r) { return !schon[r[3] + '|' + r[8]]; });
  neu.forEach(merke);
  if (neu.length) sh.getRange(last + 1, 1, neu.length, n).setValues(neu);
  // alte Zeilen oben entfernen
  var grenze = new Date(Date.now() - AF_TAGE * 86400000).toISOString();
  last = sh.getLastRow();
  if (last > 1) {
    var zeiten = sh.getRange(2, 9, Math.min(last - 1, 5000), 1).getValues();
    var alt = 0;
    while (alt < zeiten.length && afZeit_(zeiten[alt][0]) < grenze) alt++;
    if (alt > 0) {
      // erst ins Archiv kopieren, dann hier entfernen – nichts geht verloren
      var altRows = sh.getRange(2, 1, alt, n).getValues();
      afArchivieren_(altRows);
      sh.deleteRows(2, alt);
    }
  }
  CacheService.getScriptCache().remove('anfahrt');
  var snapshots = Rheinwelle.snapshotCandidates(verlauf, res.vessels);
  return { info: 'Anfahrt: ' + neu.length + ' neue Meldungen von ' + rows.length + ' Bergfahrern, ' + snapshots.length + ' Durchfahrten aus Meldungen', snapshots: snapshots };
}

/**
 * Archiv: eine Tabelle je Monat im Drive-Ordner „Rheinwelle“, z. B. „Rheinwelle Anfahrt-Archiv 2026-12“.
 * So bleibt die Haupttabelle schnell, und alle Meldungen bleiben dauerhaft erhalten
 * (eine Google-Tabelle fasst höchstens 10 Mio. Zellen – ein Monat sind etwa 0,7 Mio.).
 */
function afArchivieren_(rows) {
  var props = PropertiesService.getScriptProperties();
  var proMonat = {};
  rows.forEach(function (r) { var m = afZeit_(r[8]).slice(0, 7); (proMonat[m] = proMonat[m] || []).push(r); });
  Object.keys(proMonat).forEach(function (monat) {
    var key = 'afArchiv_' + monat, id = props.getProperty(key), ss = null;
    if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
    if (!ss) {
      var name = 'Rheinwelle Anfahrt-Archiv ' + monat;
      var eltern = DriveApp.getFileById(SpreadsheetApp.getActiveSpreadsheet().getId()).getParents();
      var ordner = eltern.hasNext() ? eltern.next() : DriveApp.getRootFolder();
      var it = ordner.getFilesByName(name);
      if (it.hasNext()) ss = SpreadsheetApp.openById(it.next().getId());
      else {
        ss = SpreadsheetApp.create(name);
        DriveApp.getFileById(ss.getId()).moveTo(ordner);
        var s0 = ss.getSheets()[0];
        s0.setName('Anfahrt');
        s0.appendRow(Rheinwelle.APPROACH_COLUMNS);
        s0.setFrozenRows(1);
        s0.getRange('I:I').setNumberFormat('@');
      }
      props.setProperty(key, ss.getId());
    }
    var sh = ss.getSheetByName('Anfahrt') || ss.getSheets()[0];
    var werte = proMonat[monat].map(function (r) { var c = r.slice(); c[8] = afZeit_(c[8]); return c; });
    sh.getRange(sh.getLastRow() + 1, 1, werte.length, werte[0].length).setValues(werte);
  });
}

/** Meldungen der letzten Stunden je Schiff: { mmsi: [[t(ms), km, sog kn], …] } */
function anfahrtLesen_(stunden) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(AF_BLATT);
  if (!sh || sh.getLastRow() < 2) return {};
  var last = sh.getLastRow();
  var von = Math.max(2, last - 2500);
  var grenze = Date.now() - stunden * 3600000;
  var out = {};
  sh.getRange(von, 1, last - von + 1, Rheinwelle.APPROACH_COLUMNS.length).getValues().forEach(function (r) {
    var t = Date.parse(afZeit_(r[8]));
    if (!(t >= grenze)) return;
    var mmsi = String(r[3]).padStart(9, '0');
    (out[mmsi] = out[mmsi] || []).push([t, Number(r[4]), Math.round(Number(r[5]) / 1.852 * 10) / 10]);
  });
  return out;
}

function doGet(e) {
  var action = e && e.parameter && e.parameter.action;
  if (action === 'statistik') return json_({ ok: true, stats: statistikGespeichert_() });
  if (action === 'durchfahrten') {
    // Alle Durchfahrten der letzten 48 h, die der Sammler gefunden hat (für die Bewerten-Seite)
    var cd = CacheService.getScriptCache();
    var hit = cd.get('durchfahrten');
    if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);
    var items = (speicher_().read('passagen') || {}).items || [];
    var grenze48 = Date.now() - 48 * 3600000;
    items = items.filter(function (p) { return Date.parse(p.passedAt) > grenze48; });
    var txt = JSON.stringify({ ok: true, at: Date.now(), items: items });
    if (txt.length < 95000) cd.put('durchfahrten', txt, 300);
    return ContentService.createTextOutput(txt).setMimeType(ContentService.MimeType.JSON);
  }
  if (action === 'skala') {
    // Kennzahlen aller Schiffe der letzten 14 Tage: gemeinsame Rangliste für die Punkte
    var smp = ((speicher_().read('punkteskala') || {}).samples || []).map(function (x) { return [x.mmsi, x.t, Math.round(x.s * 1000) / 1000]; });
    return json_({ ok: true, samples: smp });
  }
  if (action === 'anfahrt') {
    var c = CacheService.getScriptCache();
    var treffer = c.get('anfahrt');
    if (treffer) return ContentService.createTextOutput(treffer).setMimeType(ContentService.MimeType.JSON);
    var text = JSON.stringify({ ok: true, at: Date.now(), ships: anfahrtLesen_(3) });
    if (text.length < 95000) c.put('anfahrt', text, 300);
    return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
  }
  if (action === 'schiffe') {
    var cache = CacheService.getScriptCache();
    var hit = cache.get('schiffe');
    if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);
    var txt = JSON.stringify({ ok: true, ships: schiffeStatistik_() });
    if (txt.length < 95000) cache.put('schiffe', txt, 3600);
    return ContentService.createTextOutput(txt).setMimeType(ContentService.MimeType.JSON);
  }
  if (action === 'bewertungen') {
    var entries = bwLesen_();
    var geraete = {};
    entries.forEach(function (x) { if (x.device) geraete[x.device] = 1; });
    return json_({ ok: true, entries: entries, devices: Object.keys(geraete).length });
  }
  return json_({ ok: true, app: 'Rheinwelle Köln Nord', info: 'GET ?action=bewertungen' });
}

function doPost(e) {
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'Ungültige Anfrage' }); }
  var ops = (body && body.ops) || [];
  if (!Array.isArray(ops) || ops.length > 50) return json_({ ok: false, error: 'Zu viele Änderungen auf einmal' });
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'Gerade beschäftigt, bitte gleich nochmal' });
  try {
    var sh = bwBlatt_();
    var n = sh.getLastRow() - 1;
    var ids = n > 0 ? sh.getRange(2, 1, n, 1).getValues().map(function (r) { return String(r[0]); }) : [];
    var geraete = n > 0 ? sh.getRange(2, BW_SPALTEN.length - 1, n, 1).getValues().map(function (r) { return String(r[0]); }) : [];
    var applied = 0, rejected = 0, betroffen = [], zuLoeschen = [];
    ops.forEach(function (o) {
      if (o.op === 'upsert' && bwGueltig_(o.entry)) {
        var en = o.entry;
        var i = ids.indexOf(en.id);
        if (i >= 0) {
          if (geraete[i] && en.device && geraete[i] !== en.device) { rejected++; return; } // nur eigene Bewertungen ändern
          sh.getRange(i + 2, 1, 1, BW_SPALTEN.length).setValues([bwZeile_(en)]);
        } else {
          if (ids.length >= BW_MAX) { rejected++; return; }
          sh.appendRow(bwZeile_(en));
          ids.push(en.id); geraete.push(en.device || '');
        }
        betroffen.push({ mmsi: String(en.mmsi), passedAt: en.passedAt });
        applied++;
      } else if (o.op === 'delete' && typeof o.id === 'string') {
        var j = ids.indexOf(o.id);
        if (j < 0) { applied++; return; }
        if (geraete[j] && body.device && geraete[j] !== body.device) { rejected++; return; }
        zuLoeschen.push(j);
        applied++;
      } else rejected++;
    });
    zuLoeschen.sort(function (a, b) { return b - a; }).forEach(function (j) { sh.deleteRow(j + 2); });
    if (betroffen.length) durchfahrtenPunkte_(betroffen);
    return json_({ ok: true, applied: applied, rejected: rejected });
  } finally {
    lock.releaseLock();
  }
}

/** Eure Bewertungen in die Durchfahrten-Tabelle eintragen (Durchschnitt je Durchfahrt). */
function durchfahrtenPunkte_(betroffen) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(BLATT);
  if (!sh || sh.getLastRow() < 2) return;
  var kopf = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var cM = kopf.indexOf('MMSI'), cT = kopf.indexOf('Zeitpunkt (UTC)'), cP = kopf.indexOf('Punkte 0–10'), cV = kopf.indexOf('Punkte von');
  if (cM < 0 || cT < 0 || cP < 0 || cV < 0) return;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, kopf.length).getValues();
  var alle = bwLesen_();
  betroffen.forEach(function (b) {
    var t = Date.parse(b.passedAt);
    if (!isFinite(t)) return;
    var gleiche = alle.filter(function (x) { return x.mmsi === b.mmsi && Math.abs(Date.parse(x.passedAt) - t) < 3 * 3600000; });
    for (var r = 0; r < vals.length; r++) {
      var tr = vals[r][cT] instanceof Date ? vals[r][cT].getTime() : Date.parse(vals[r][cT]);
      if (String(vals[r][cM]) === b.mmsi && Math.abs(tr - t) < 3 * 3600000) {
        if (!gleiche.length) break;
        var avg = Math.round(gleiche.reduce(function (s, x) { return s + x.points; }, 0) / gleiche.length);
        sh.getRange(r + 2, cP + 1).setValue(avg);
        sh.getRange(r + 2, cV + 1).setValue('eure Bewertung (' + gleiche.length + ')');
        break;
      }
    }
  });
}
