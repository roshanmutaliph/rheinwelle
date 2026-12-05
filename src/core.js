// Kern der App ohne Server und ohne Dateisystem: Daten sammeln, rechnen,
// Logbuch. Läuft unverändert im Node-Server (server.js) und im Browser
// (GitHub-Pages-Version, web/app.js).

import { River } from './river.js';
import { VesselStore } from './vessels.js';
import { GaugeService } from './pegel.js';
import { forecastVessel, environmentSummary } from './model.js';
import { RiverProfiles } from './profile.js';
import { ShipMemory } from './shipmemory.js';
import { Logbook } from './logbook.js';

export function createCore(config, { riverData, profilesData, storage, offlineGauge = false, createProvider }) {
  const river = new River(riverData.coordinates, config.river.kmAnchor);
  const profiles = new RiverProfiles(profilesData);
  const memory = new ShipMemory({
    storage,
    minDraught_m: config.shipMemory.minDraught_m,
    maxDraught_m: config.shipMemory.maxDraught_m,
  });
  config.model.minPlausibleDraught_m = config.shipMemory.minDraught_m;
  config.model.maxPlausibleDraught_m = config.shipMemory.maxDraught_m;
  let spotProjection = river.project(config.spot.lat, config.spot.lon);
  const store = new VesselStore(river);
  const gauge = new GaugeService({
    stationUuid: config.gauge.stationUuid,
    fallback: config.gauge.fallback,
    intervalMin: config.gauge.refreshMinutes,
    offline: offlineGauge,
  });
  const logbook = new Logbook({
    storage,
    priorWeight: config.logbook.priorWeight,
    defaultSigma: config.model.defaultSigma,
    maxAgeDays: config.logbook.maxAgeDays,
  });
  // Revier als Linie auf der Karte
  const revierLine = [];
  if (profiles.revier) {
    for (let km = profiles.revier.vonKm; km <= profiles.revier.bisKm + 1e-9; km += 0.05) {
      const p = river.pointAt(km * 1000 - river.kmOffset);
      revierLine.push([Number(p.lat.toFixed(6)), Number(p.lon.toFixed(6))]);
    }
  }
  const provider = createProvider(config.provider, { store, config, river, spotProjection });

  // Letzte Vorhersage je Schiff – damit du nach der Welle eintragen kannst,
  // wie hoch sie wirklich war, auch wenn das Schiff schon weg ist.
  const lastForecast = new Map();
  // Vorhersagen überleben einen Neustart (Server) bzw. das Schließen der Seite (Browser)
  for (const r of storage?.read('vorhersagen')?.items ?? []) if (r?.mmsi) lastForecast.set(r.mmsi, r);
  let lastSave = 0;
  function persist(now, force = false) {
    if (!storage || (!force && now - lastSave < 60000)) return;
    lastSave = now;
    memory.save();
    storage.write('vorhersagen', { items: [...lastForecast.values()] });
  }
  const ctx = { profiles, memory, revier: profiles.revier, wake: config.wake, directions: config.directions ?? null, calibrate: (key) => logbook.factorFor(key) };

  function setSpot({ lat, lon, name }) {
    const p = river.project(lat, lon);
    if (p.distanceToAxis > 400) throw new Error('Der Punkt liegt nicht am Rhein (mehr als 400 m von der Flussachse).');
    if (p.km < profiles.minKm - 0.8 || p.km > profiles.maxKm + 0.8) throw new Error(`Querprofile gibt es für Rhein-km ${profiles.minKm.toFixed(1).replace('.', ',')}–${profiles.maxKm.toFixed(1).replace('.', ',')}. Für einen anderen Abschnitt braucht es neue Profile.`);
    if (profiles.at(p.km).depthAt(p.offset, gauge.state.gaugeCm) <= 0) throw new Error('Der Punkt liegt an Land. Setz den Spot dorthin, wo du im Wasser bist.');
    config.spot = { ...config.spot, lat, lon, ...(name ? { name: String(name).slice(0, 60) } : {}) };
    spotProjection = p;
    lastForecast.clear();
    storage?.write('einstellungen', { spot: { lat, lon, name: config.spot.name } });
    return p;
  }

  function board(now = Date.now()) {
    store.prune(now);
    for (const v of store.list()) memory.observe(v, now);
    const g = gauge.state;
    const env = { gaugeCm: g.gaugeCm, dischargeM3s: g.dischargeM3s };
    const results = store.list().map((v) => forecastVessel(v, spotProjection, env, ctx, config.model, now));
    const upcoming = results
      .filter((r) => !r.excluded)
      .sort((a, b) => Date.parse(a.waveAt) - Date.parse(b.waveAt));
    const exclusionCounts = {};
    for (const r of results) if (r.excluded) exclusionCounts[r.excluded] = (exclusionCounts[r.excluded] ?? 0) + 1;
    for (const r of upcoming) lastForecast.set(r.mmsi, { ...r, gaugeCm: g.gaugeCm });
    for (const [k, r] of lastForecast) if (now - relevantAt(r) > 4 * 3600000) lastForecast.delete(k);
    persist(now);

    const future = upcoming.filter((r) => !r.spotPassed && Date.parse(r.waveAt) > now - 60000);
    // Revier: alle Schiffe, die noch durchs Revier fahren, nach Einfahrt sortiert
    const revierList = upcoming
      .filter((r) => r.revier && r.wake && Date.parse(r.revier.exitAt) > now)
      .sort((a, b) => Date.parse(a.revier.entryAt) - Date.parse(b.revier.entryAt));
    const bestRide = [...revierList].sort((a, b) => b.wake.score - a.wake.score)[0] ?? null;
    const best = [...future].sort((a, b) => b.waveHeight_m - a.waveHeight_m)[0] ?? null;
    const others = store.list()
      .filter((v) => v.position && now - v.position.t < config.model.staleAfterSec * 1000)
      .map((v) => ({ mmsi: v.mmsi, name: v.name ?? null, lat: v.position.lat, lon: v.position.lon, cog: v.position.cog, sogKnots: v.position.sogKnots }));
    const envSum = environmentSummary(env, profiles.at(spotProjection.km), spotProjection, config.model);
    return {
      generatedAt: new Date(now).toISOString(),
      spot: {
        ...config.spot,
        riverKm: Number(spotProjection.km.toFixed(2)),
        offsetFromAxis_m: Math.round(spotProjection.offset),
        flowBearing: Math.round(spotProjection.flowBearing),
        depth_m: envSum.spotDepth_m,
        zone: envSum.spotZone,
        inFairway: envSum.spotZone === 'Fahrrinne',
      },
      provider: { id: config.provider, ...provider.status, messages: store.messageCount, lastMessageAt: store.lastMessageAt ? new Date(store.lastMessageAt).toISOString() : null },
      gauge: { ...g, ...envSum },
      model: { name: 'BAW GBB 2010 (Primär- + Sekundärwellen)', calibration: config.model.calibration },
      revier: profiles.revier ? { ...profiles.revier, wake: config.wake, line: revierLine } : null,
      next: future[0] ?? null,
      best,
      vessels: future,
      revierVessels: revierList,
      bestRide,
      shipMemory: { ships: memory.size },
      directions: config.directions ?? ['upstream', 'downstream'],
      allPositions: others,
      exclusionCounts,
      logbook: { ...logbook.summary(), candidates: logCandidates(now) },
    };
  }

  /** Schiffe, deren Welle gerade durch ist und noch nicht eingetragen wurde. */
  function logCandidates(now) {
    const logged = logbook.entries.filter((e) => now - Date.parse(e.observedAt) < 5 * 3600000);
    return [...lastForecast.values()]
      .filter((r) => {
        const start = r.revier ? Date.parse(r.revier.entryAt) : Date.parse(r.waveAt);
        return start < now + 3 * 60000 && relevantAt(r) > now - 3 * 3600000;
      })
      .filter((r) => !logged.some((e) => e.mmsi === r.mmsi && Math.abs(Date.parse(e.observedAt) - relevantAt(r)) < 60 * 60000))
      .sort((a, b) => relevantAt(b) - relevantAt(a))
      .slice(0, 8)
      .map((r) => ({ mmsi: r.mmsi, name: r.name, waveAt: r.waveAt, revier: r.revier, direction: r.direction, category: r.category, loadClass: r.loadClass, waveHeight_m: r.waveHeight_m, wake: r.wake ? { heights: r.wake.heights, rating: r.wake.rating, ratingLevel: r.wake.ratingLevel, heckSpeed_kmh: r.wake.heckSpeed_kmh } : null }));
  }

  /** Zeitpunkt, an dem ein Schiff für dich „durch“ ist: Revier verlassen bzw. Welle am Spot. */
  function relevantAt(r) {
    return r.revier ? Date.parse(r.revier.exitAt) : Date.parse(r.waveAt);
  }

  function logEntry({ mmsi, observed_m, note, distance_m, caught, rideSec }) {
    const f = lastForecast.get(String(mmsi));
    if (!f) throw new Error('Für dieses Schiff liegt keine Vorhersage mehr vor (älter als 4 Stunden).');
    const withDistance = distance_m != null && distance_m !== '';
    const t = withDistance && f.revier ? Math.min(Date.now(), Date.parse(f.revier.exitAt)) : Math.min(Date.now(), Date.parse(f.waveAt));
    return logbook.add(f, observed_m, { note, observedAt: new Date(t).toISOString(), gaugeCm: f.gaugeCm, spot: { lat: config.spot.lat, lon: config.spot.lon }, distance_m, caught, rideSec });
  }

  /**
   * Die Schnittstelle der App – genutzt vom Node-Server und, im Browser,
   * direkt von der Seite (GitHub-Pages-Version ohne Server).
   * @returns {{status:number, json?:object, text?:string, type?:string}}
   */
  function handleApi(method, path, query = {}, body = {}) {
    if (path === '/api/board') return { status: 200, json: board() };
    if (path === '/api/health') return { status: 200, json: { ok: true, provider: provider.status, vessels: store.vessels.size, messages: store.messageCount } };
    if (path === '/api/river') return { status: 200, json: riverData };
    if (path === '/api/profil') {
      const km = Number(query.km) || spotProjection.km;
      const sec = profiles.at(km);
      return { status: 200, json: { ...sec.toJSON(gauge.state.gaugeCm), riverKm: sec.riverKm, gaugeCm: gauge.state.gaugeCm, spotOffset: Math.abs(spotProjection.km - sec.riverKm) < 0.4 ? spotProjection.offset : null, all: profiles.sections.map((x) => x.riverKm) } };
    }
    if (path === '/api/logbuch' && method === 'GET') return { status: 200, json: { summary: logbook.summary(), entries: logbook.recent(500) } };
    if (path === '/api/logbuch' && method === 'POST') {
      try { const entry = logEntry(body); persist(Date.now(), true); return { status: 201, json: { ok: true, entry, summary: logbook.summary() } }; }
      catch (e) { return { status: 400, json: { ok: false, error: e.message } }; }
    }
    if (path.startsWith('/api/logbuch/') && method === 'DELETE') {
      const ok = logbook.remove(decodeURIComponent(path.slice('/api/logbuch/'.length)));
      return { status: ok ? 200 : 404, json: { ok } };
    }
    if (path === '/api/logbuch.csv') return { status: 200, text: '\ufeff' + logbook.toCSV(), type: 'text/csv; charset=utf-8' };
    if (path === '/api/logbuch.json') return { status: 200, json: { app: 'rheinwelle', version: 1, entries: logbook.entries }, };
    if (path === '/api/logbuch/import' && method === 'POST') {
      try { const n = logbook.importEntries(body?.entries); return { status: 200, json: { ok: true, imported: n, summary: logbook.summary() } }; }
      catch (e) { return { status: 400, json: { ok: false, error: e.message } }; }
    }
    if (path === '/api/spot' && method === 'POST') {
      const lat = Number(body.lat), lon = Number(body.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { status: 400, json: { ok: false, error: 'lat/lon fehlen' } };
      try { const p = setSpot({ lat, lon, name: body.name }); return { status: 200, json: { ok: true, riverKm: p.km, offset: p.offset } }; }
      catch (e) { return { status: 400, json: { ok: false, error: e.message } }; }
    }
    return null;
  }

  return { provider, gauge, store, river, profiles, memory, logbook, board, logEntry, setSpot, handleApi, persist, riverData, get spotProjection() { return spotProjection; } };
}
