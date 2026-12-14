// Rheinwelle ohne Server – für GitHub Pages.
//
// Der komplette Kern (Schiffsdaten sammeln, Wellen rechnen, Logbuch) läuft
// hier im Browser. Jedes Handy holt sich die Schiffsdaten selbst live von
// Open Waters und den Pegel von PEGELONLINE. Logbuch, Schiffsgedächtnis und
// Spot werden im Browser gespeichert (localStorage).
//
// Die Oberfläche (public/index.html) ruft weiter /api/... auf. Diese Aufrufe
// werden hier abgefangen und direkt vom Kern beantwortet – es gibt also nur
// eine Oberfläche für beide Varianten.
//
// Bauen: npm run build:web   →   docs/ (das veröffentlicht GitHub Pages)

import config from '../config.json';
import riverData from '../data/rhein.json';
import profilesData from '../data/querprofile.json';
import { createCore } from '../src/core.js';
import { createProvider } from '../src/providers.js';

const PREFIX = 'rheinwelle:';

const storage = {
  read(key) {
    try {
      const s = localStorage.getItem(PREFIX + key);
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  },
  write(key, obj) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(obj));
    } catch (e) {
      console.warn('Speichern im Browser nicht möglich:', e.message);
    }
  },
};

const params = new URLSearchParams(location.search);
const demo = params.has('demo');
config.provider = demo ? 'demo' : 'openwaters';

// Eigener Spot aus dem Browser-Speicher
const settings = storage.read('einstellungen');
if (settings?.spot && Number.isFinite(settings.spot.lat) && Number.isFinite(settings.spot.lon)) {
  config.spot = { ...config.spot, ...settings.spot };
}

const core = createCore(config, { riverData, profilesData, storage, offlineGauge: demo, createProvider });
core.gauge.start();
core.wind.start();
core.shared?.start();
core.speeds.start();
core.approach.start();
core.dbPassages.start();
core.provider.start();

// Handy war gesperrt / Tab im Hintergrund → beim Zurückkommen alles auffrischen
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    core.provider.resume?.();
    core.gauge.refresh?.();
    core.wind.refresh?.();
    core.shared?.sync();
  } else {
    core.persist(Date.now(), true);
    core.provider.pause?.(); // Live-Platz bei Open Waters freigeben, solange das Handy gesperrt ist
  }
});
window.addEventListener('pagehide', () => core.persist(Date.now(), true));

// /api/...-Aufrufe der Oberfläche direkt beantworten
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  const i = url.pathname.indexOf('/api/');
  if (url.origin !== location.origin || i < 0) return realFetch(input, init);
  const path = url.pathname.slice(i);
  const method = (init.method ?? 'GET').toUpperCase();
  let body = {};
  if (init.body) {
    try { body = JSON.parse(init.body); } catch { body = {}; }
  }
  const r = await core.handleApi(method, path, Object.fromEntries(url.searchParams), body);
  if (!r) return new Response('Nicht gefunden', { status: 404 });
  if (r.text != null) return new Response(r.text, { status: r.status, headers: { 'Content-Type': r.type } });
  return new Response(JSON.stringify(r.json), { status: r.status, headers: { 'Content-Type': 'application/json' } });
};

window.RHEINWELLE_STATIC = true;
window.rheinwelle = core; // zum Nachschauen in der Browser-Konsole
