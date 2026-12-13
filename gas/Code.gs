/**
 * Rheinwelle Köln Nord – Sammler für die Schiffsdatenbank.
 *
 * Läuft auf Googles Servern. Alle 2 Stunden fragt er bei Open Waters nach,
 * welche Bergfahrer in den letzten 48 Stunden durchs Revier Niehler Hafen –
 * Mülheimer Brücke gefahren sind, berechnet Welle und Punkte und schreibt jede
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
var fetch = function (url, opts) {
  try {
    var r = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: { 'User-Agent': 'Rheinwelle-Koeln-Nord/1.0 (Google Apps Script; private Nutzung)' },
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
  }
  return sh;
}

/** Ein Sammel-Durchgang (auch zum Testen von Hand). */
async function sammeln() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) { console.log('Läuft schon.'); return 'Läuft schon.'; }
  try {
    var sp = speicher_();
    var ergebnis = await Rheinwelle.collect({ storage: sp });
    var sh = blatt_();
    if (ergebnis.rows.length) {
      sh.getRange(sh.getLastRow() + 1, 1, ergebnis.rows.length, ergebnis.rows[0].length).setValues(ergebnis.rows);
      // zeitlich sortieren (nachgeladene Fahrten können älter sein als schon eingetragene)
      var n = Rheinwelle.COLUMNS.length;
      if (sh.getLastRow() > 2) sh.getRange(2, 1, sh.getLastRow() - 1, n).sort({ column: n, ascending: true });
    }
    sp.sichern();
    var info = 'Geprüft: ' + ergebnis.status.checked + ' von ' + ergebnis.status.total + ' Fahrtspuren, neu eingetragen: ' + ergebnis.newCount +
      ', Pegel Köln: ' + ergebnis.gaugeCm + ' cm' + (ergebnis.status.error ? ', Fehler: ' + ergebnis.status.error : '');
    console.log(info);
    PropertiesService.getScriptProperties().setProperty('letzterLauf', new Date().toISOString() + ' – ' + info);
    return info;
  } finally {
    lock.releaseLock();
  }
}

/** Einmal ausführen: Blatt anlegen, Zeitplan (alle 2 Stunden) setzen, ersten Durchgang starten. */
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
  ScriptApp.newTrigger('sammeln').timeBased().everyHours(2).create();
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
