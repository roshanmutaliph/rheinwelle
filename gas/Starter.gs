/**
 * Rheinwelle Köln Nord – Starter für den Google-Sammler.
 *
 * Dieser kleine Teil bleibt fest im Apps-Script-Projekt. Den eigentlichen Sammler-Code
 * (gas/Rheinwelle-komplett.gs) holt er bei jedem Lauf frisch von GitHub. So kommt jede
 * Verbesserung automatisch hier an – ohne dass jemand den Code von Hand einspielen muss
 * und ohne eingeschalteten Rechner.
 *
 * Ist GitHub einmal nicht erreichbar, nimmt er die zuletzt geladene Fassung
 * (Datei „rheinwelle-code.js“ im Drive-Ordner „Rheinwelle“).
 */
var CODE_QUELLE = 'https://raw.githubusercontent.com/roshanmutaliph/rheinwelle/main/gas/Rheinwelle-komplett.gs';
var CODE_DATEI = 'rheinwelle-code.js';
var KERN_ = null;

function codeDatei_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('codeDateiId');
  if (id) { try { return DriveApp.getFileById(id); } catch (e) { /* neu anlegen */ } }
  var eltern = DriveApp.getFileById(SpreadsheetApp.getActiveSpreadsheet().getId()).getParents();
  var ordner = eltern.hasNext() ? eltern.next() : DriveApp.getRootFolder();
  var it = ordner.getFilesByName(CODE_DATEI);
  var datei = it.hasNext() ? it.next() : ordner.createFile(CODE_DATEI, '', 'text/plain');
  props.setProperty('codeDateiId', datei.getId());
  return datei;
}

function vollstaendig_(code) {
  return !!code && code.length > 50000 && code.indexOf('async function sammeln') >= 0 && code.indexOf('function doGet') >= 0;
}

/** Code laden: frisch von GitHub (frisch = true) oder schnell aus dem Zwischenspeicher. */
function kern_(frisch) {
  if (KERN_ && !frisch) return KERN_;
  var cache = CacheService.getScriptCache();
  var code = null, quelle = '';
  if (frisch) {
    try {
      var r = UrlFetchApp.fetch(CODE_QUELLE, { muteHttpExceptions: true });
      if (r.getResponseCode() === 200 && vollstaendig_(r.getContentText())) { code = r.getContentText(); quelle = 'GitHub'; }
    } catch (e) { /* weiter mit gespeicherter Fassung */ }
  } else {
    var teile = cache.getAll(['code0', 'code1', 'code2', 'code3']);
    var zus = (teile.code0 || '') + (teile.code1 || '') + (teile.code2 || '') + (teile.code3 || '');
    if (vollstaendig_(zus)) { code = zus; quelle = 'Zwischenspeicher'; }
  }
  var datei = null;
  if (!code) {
    datei = codeDatei_();
    code = datei.getBlob().getDataAsString();
    quelle = 'Drive';
    if (!vollstaendig_(code)) {
      // allererster Start ohne gespeicherte Fassung: doch GitHub fragen
      code = UrlFetchApp.fetch(CODE_QUELLE).getContentText();
      quelle = 'GitHub';
    }
  }
  if (quelle === 'GitHub') {
    datei = datei || codeDatei_();
    if (datei.getBlob().getDataAsString() !== code) datei.setContent(code);
  }
  if (quelle !== 'Zwischenspeicher') {
    var stuecke = {};
    for (var i = 0; i < 4; i++) stuecke['code' + i] = code.slice(i * 90000, (i + 1) * 90000);
    try { cache.putAll(stuecke, 3600); } catch (e) { /* ohne Zwischenspeicher weiter */ }
  }
  // Code in einem eigenen Bereich ausführen, damit er die Funktionen dieses Starters nicht überschreibt
  KERN_ = new Function(code + '\n;return { sammeln: sammeln, einrichten: einrichten, neuAufbauen: neuAufbauen, doGet: doGet, doPost: doPost };')();
  KERN_.quelle = quelle;
  return KERN_;
}

/** Alle 10 Minuten (Zeitplan): frischen Code von GitHub holen und sammeln. */
async function sammeln() { return await kern_(true).sammeln(); }
/** Einmal von Hand: Ordner, Tabelle und Zeitplan einrichten. */
async function einrichten() { return await kern_(true).einrichten(); }
async function neuAufbauen() { return await kern_(true).neuAufbauen(); }
/** Web-App: Bewertungen, Schiffe, Statistik, Anfahrt, Durchfahrten. */
function doGet(e) { return kern_(false).doGet(e); }
function doPost(e) { return kern_(false).doPost(e); }
