// Kern der App ohne Server und ohne Dateisystem: Daten sammeln, rechnen,
// Logbuch. Läuft unverändert im Node-Server (server.js) und im Browser
// (GitHub-Pages-Version, web/app.js).

import { River } from './river.js';
import { VesselStore } from './vessels.js';
import { GaugeService } from './pegel.js';
import { forecastVessel, environmentSummary, classify, currentSpeed, wakeForecast, interpolateDistance } from './model.js';
import { toCsv } from './table.js';
import { RiverProfiles } from './profile.js';
import { ShipMemory } from './shipmemory.js';
import { Ratings } from './ratings.js';
import { Passages } from './passages.js';
import { PointScale, rideScore } from './scale.js';
import { sunTimes } from './sun.js';
import { Calibration, windAgainstFlow } from './calibration.js';
import { SharedRatings } from './shared.js';
import { ShipSpeeds } from './shipspeeds.js';
import { parseDestination, endsBeforeRevier } from './destination.js';
import { operatingHours, arrivalWindow } from './operating.js';
import { mapOpenWatersFeature } from './openwaters-map.js';
import { WindService, windVsRiver, compassName, beaufort } from './wind.js';

export function createCore(config, { riverData, profilesData, storage, offlineGauge = false, createProvider, onPassage = null }) {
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
  const windAt = config.wind ?? { lat: 50.975, lon: 6.98 };
  const wind = new WindService({ lat: windAt.lat, lon: windAt.lon, intervalMin: windAt.refreshMinutes ?? 15, offline: offlineGauge });
  const ratings = new Ratings({ storage });
  // Die Rechnung lernt aus allen Bewertungen (wird bei jeder Änderung neu angepasst)
  const calib = new Calibration().fit(ratings.entries);
  ratings.onIndex = (entries) => calib.fit(entries);
  const shared = config.sharedRatingsUrl && config.provider !== 'demo' && !offlineGauge
    ? new SharedRatings({ url: config.sharedRatingsUrl, ratings, storage })
    : null;
  const scale = new PointScale({ storage });
  const passages = new Passages({ storage, river, revier: profiles.revier, config, estimate: estimateFromTrack });
  const speeds = new ShipSpeeds({ storage, passages, url: config.provider !== 'demo' && !offlineGauge ? config.sharedRatingsUrl : null });

  // ---------------- Anfahrt aus der Datenbank: Der Google-Sammler schreibt alle 10 Minuten auf,
  // wo die Bergfahrer zwischen Krefeld und Köln sind. So kennt die App das Tempo jedes Schiffs
  // über die letzte Stunde, auch direkt nach dem Öffnen.
  const approach = {
    url: config.sharedRatingsUrl && config.provider !== 'demo' && !offlineGauge ? config.sharedRatingsUrl : null,
    ships: {}, fetchedAt: 0, error: null, loading: null,
    refresh() {
      if (!this.url) return Promise.resolve();
      if (this.loading) return this.loading;
      this.loading = (async () => {
        try {
          const j = await (await fetch(`${this.url}?action=anfahrt&t=${Math.floor(Date.now() / 120000)}`)).json();
          if (j?.ok && j.ships) { this.ships = j.ships; this.fetchedAt = Date.now(); this.error = null; }
        } catch (e) { this.error = String(e.message ?? e); } finally { this.loading = null; }
      })();
      return this.loading;
    },
    start() {
      if (!this.url) return;
      this.refresh();
      const t = setInterval(() => this.refresh(), 5 * 60000);
      t?.unref?.();
    },
    /** Meldungen aus der Datenbank in die Fahrtspur der bekannten Schiffe einmischen. */
    apply(...stores) {
      for (const [mmsi, samples] of Object.entries(this.ships)) {
        for (const st of stores) {
          const v = st.vessels.get(mmsi);
          if (v) mergeHistory(v, samples);
        }
      }
    },
  };
  // ---------------- Durchfahrten aus der Datenbank: Der Google-Sammler prüft alle 10 Minuten bis zu
  // 150 Fahrtspuren und kennt so alle Schiffe der letzten 48 h. Die Bewerten-Seite übernimmt diese Liste,
  // statt sich nur auf die eigene (kurze) Suche des Handys zu verlassen.
  const dbPassages = {
    url: approach.url, fetchedAt: 0, count: 0, error: null, loading: null,
    refresh() {
      if (!this.url) return Promise.resolve();
      if (this.loading) return this.loading;
      this.loading = (async () => {
        try {
          const j = await (await fetch(`${this.url}?action=durchfahrten&t=${Math.floor(Date.now() / 120000)}`)).json();
          if (j?.ok && Array.isArray(j.items)) {
            const dirs = config.directions ?? null;
            for (const p of j.items) {
              if (!p?.mmsi || !p.passedAt) continue;
              if (dirs && p.direction && !dirs.includes(p.direction)) continue;
              passages.upsert({ ...p, source: p.source === 'live' ? 'live' : 'nachgeladen' });
            }
            passages.save();
            this.count = j.items.length; this.fetchedAt = Date.now(); this.error = null;
          }
          // gemeinsame Rangliste für die Punkte (Kennzahlen der letzten 14 Tage aus dem Sammler)
          const k = await (await fetch(`${this.url}?action=skala&t=${Math.floor(Date.now() / 600000)}`)).json();
          if (k?.ok && Array.isArray(k.samples)) { scale.merge(k.samples.map(([mmsi, t, s]) => ({ mmsi, t, s }))); scale.save(); }
        } catch (e) { this.error = String(e.message ?? e); } finally { this.loading = null; }
      })();
      return this.loading;
    },
    start() {
      if (!this.url) return;
      this.refresh();
      const t = setInterval(() => this.refresh(), 10 * 60000);
      t?.unref?.();
    },
  };
  function mergeHistory(v, samples) {
    const have = new Set(v.history.map((h) => h.t));
    let added = false;
    for (const [t, km, sog] of samples) {
      if (have.has(t) || !Number.isFinite(km)) continue;
      v.history.push({ t, station: km * 1000 - river.kmOffset, sog: Number.isFinite(sog) ? sog : null, db: true });
      added = true;
    }
    if (!added) return;
    v.history.sort((a, b) => a.t - b.t);
    const last = v.history[v.history.length - 1].t;
    v.history = v.history.filter((h) => h.t >= last - 3900000);
  }

  /**
   * Zu wenig Daten für eine verlässliche Rechnung (z. B. keine Länge im AIS, alte Position)?
   * Dann bleibt das Schiff in allen Listen, bekommt aber keine berechneten Punkte („?“) –
   * außer ihr habt genau dieses Schiff schon bewertet.
   */
  function applyDataPoor(r, extra = []) {
    const reasons = [...extra];
    // Länge fehlt, Tiefgang ist da → Länge und Breite aus Typ und Tiefgang schätzen (grau angezeigt);
    // fehlt auch ein brauchbarer Tiefgang → „?“
    const draughtOk = Number.isFinite(r.draught) && r.draught >= 0.8 && r.draught <= 4.5;
    r.estimated = r.length == null && draughtOk ? 'Länge und Breite geschätzt (AIS meldet keine Maße)' : null;
    if (r.length == null && !draughtOk) reasons.push('Länge und Tiefgang unbekannt');
    // Alte Position zählt nur, wenn sie im Verhältnis zur Ankunft alt ist: Bei einem Schiff, das erst in
    // 3 Stunden kommt, ist eine 20 Minuten alte Meldung kein Problem (die App rechnet die Fahrt weiter).
    const untilSec = r.revier?.entryAt ? Math.max(0, (Date.parse(r.revier.entryAt) - Date.now()) / 1000) : 0;
    // Eine alte Position macht nur die Ankunftszeit unsicher, nicht die Welle → Punkte bleiben, nur ein Hinweis
    r.timingNote = r.positionAgeSec != null && r.positionAgeSec > 600 && r.positionAgeSec > 0.25 * untilSec
      ? `Ankunftszeit unsicher: letzte AIS-Meldung vor ${Math.round(r.positionAgeSec / 60)} min` : null;
    r.dataPoor = reasons.length ? reasons : null;
    if (r.dataPoor) {
      // Keine verlässliche Rechnung: eure Bewertung gilt (±1 je nach Tiefgang/Tempo), sonst „?“
      const sog = r.sogKnots ?? (r.sogKmh != null ? r.sogKmh / 1.852 : null);
      r.points = ratings.foilerBased(r.mmsi, { draught: r.draught, sogKnots: sog })
        ?? { ...(r.points ?? {}), points: 0, exact: 0, unrated: true, basis: 'zu wenig Daten' };
    }
    return r;
  }

  /** Welle eines Schiffs nachträglich schätzen – aus Abmessungen, Tiefgang und Fahrt über Grund laut Fahrtspur. */
  function estimateFromTrack(vessel, sogKn, km, t = Date.now(), { record = true, stwKnots = null } = {}) {
    try {
      const cls = classify(vessel, config.model, memory);
      const g = gauge.state;
      const env = { gaugeCm: g.gaugeCm, dischargeM3s: g.dischargeM3s };
      const sec = profiles.at(km);
      const stw = stwKnots != null ? stwKnots * 0.514444 : sogKn * 0.514444 + currentSpeed(env, sec, config.model); // Bergfahrt: über Grund + Strömung
      const center = (sec.fairway.von_m + sec.fairway.bis_m) / 2;
      const wf = wakeForecast({ stw, center, cls, posKm: km }, profiles, env.gaugeCm, config.model, config.wake);
      if (!wf) return null;
      const [d0, d1] = config.wake.showDistances_m;
      const h0 = interpolateDistance(wf.mean, d0), h1 = interpolateDistance(wf.mean, d1) ?? h0;
      const raw = rideScore(0.5 * (h0 ?? 0) + 0.5 * (h1 ?? 0), wf.heckSpeed_kmh);
      if (record) scale.add(String(vessel.mmsi), raw, t); // fließt in die Rangliste ein (nicht bei Vorhersagen)
      return { ...(wind.at(t) ?? {}), rawScore: raw, modelPoints: scale.points(raw, t, String(vessel.mmsi)), height30_m: h0 == null ? null : Number(h0.toFixed(2)), waveSpeed_kmh: Number(wf.heckSpeed_kmh.toFixed(1)), stwKnots: Number((stw / 0.514444).toFixed(1)) };
    } catch {
      return null;
    }
  }
  // Revier als Linie auf der Karte
  const revierLine = [];
  if (profiles.revier) {
    for (let km = profiles.revier.vonKm; km <= profiles.revier.bisKm + 1e-9; km += 0.05) {
      const p = river.pointAt(km * 1000 - river.kmOffset);
      revierLine.push([Number(p.lat.toFixed(6)), Number(p.lon.toFixed(6))]);
    }
  }
  // Richtung, in die der Rhein im Revier fließt (von Rhein-km 693 zum Niehler Hafen)
  let revierFlowBearing = null;
  if (revierLine.length > 1) {
    const [a, b] = [revierLine[0], revierLine[revierLine.length - 1]];
    const y = Math.sin((b[1] - a[1]) * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180);
    const x = Math.cos(a[0] * Math.PI / 180) * Math.sin(b[0] * Math.PI / 180) - Math.sin(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.cos((b[1] - a[1]) * Math.PI / 180);
    revierFlowBearing = Math.round((Math.atan2(y, x) * 180 / Math.PI + 360) % 360);
  }
  /** Umstände für die gelernte Korrektur */
  function situation({ stwKnots, draught, gaugeCm, windKmh, windDirDeg, length }) {
    return { stwKnots, draught, gaugeCm, length, windAgainstKmh: windAgainstFlow(windKmh, windDirDeg, revierFlowBearing) };
  }
  /** Punkte der Rechnung, korrigiert um das, was eure Bewertungen gelehrt haben. */
  function learnedPoints(rawPoints, sit) {
    return calib.apply(rawPoints, situation(sit));
  }
  function forecastSituation(r, t) {
    const w = wind.at(t) ?? {};
    return { stwKnots: r.speedThroughWaterKnots, draught: r.draught, length: r.length, gaugeCm: gauge.state.gaugeCm, windKmh: w.windKmh, windDirDeg: w.windDirDeg };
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
    passages.save();
    scale.save();
    storage.write('vorhersagen', { items: [...lastForecast.values()] });
  }
  const ctx = { profiles, memory, revier: profiles.revier, wake: config.wake, directions: config.directions ?? null };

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

  // ---------------- Schiffe heute: alle Bergfahrer, die bis Mitternacht ins Revier kommen (auch im Dunkeln).
  // Dafür ein größerer Ausschnitt flussab bis Duisburg-Süd (so weit reicht die Flussachse),
  // per Abruf alle paar Minuten – nicht über den Live-Stream.
  const FAR_BBOX = [50.93, 6.6, 51.34, 7.06];
  const farStore = new VesselStore(river);
  const far = { fetchedAt: 0, loading: null, error: null, count: 0 };
  const coverageKm = Math.round(river.project(51.33, 6.725).km); // Nordrand des Ausschnitts (Krefeld-Uerdingen)
  function refreshFar(force = false) {
    if (config.provider === 'demo') return Promise.resolve();
    if (far.loading) return far.loading;
    if (!force && Date.now() - far.fetchedAt < 4 * 60000) return Promise.resolve();
    far.loading = (async () => {
      try {
        const res = await fetch(`https://ais.openwaters.io/v1/vessels?bbox=${FAR_BBOX.join(',')}&max_age=1800`);
        if (!res.ok) throw new Error(`Open Waters antwortet mit ${res.status}`);
        const j = await res.json();
        for (const f of j.features ?? []) for (const m of mapOpenWatersFeature(f)) farStore.ingest(m, m.t ?? Date.now());
        far.fetchedAt = Date.now();
        far.count = (j.features ?? []).length;
        far.error = null;
      } catch (e) {
        far.error = String(e.message ?? e);
      } finally {
        far.loading = null;
      }
    })();
    return far.loading;
  }
  /**
   * Zeitslot des Tages: das Zeitfenster (höchstens 2 Stunden) bis Mitternacht,
   * in dem die meisten gut bewerteten Schiffe ins Revier kommen.
   * „Gut“ = ab 7 Punkten; gibt es keins, ab 5 Punkten.
   */
  /** Fahrtziel lesen und prüfen, ob der Bergfahrer schon vor dem Revier hält. */
  function markDestination(r, v) {
    r.dest = parseDestination(r.destination ?? v?.destination);
    r.endsBefore = endsBeforeRevier(r.dest, { posKm: v?.position?.km ?? null, direction: r.direction, group: r.category, revier: profiles.revier });
    return r;
  }
  const rides = (r) => r.endsBefore?.state !== 'vorher';

  /** Übliches Tempo des Schiffs im Revier anhängen (aus Datenbank und eigenen Fahrten). */
  function withTypical(v) {
    const t = speeds.get(v.mmsi);
    return t ? { ...v, typicalStw: t } : v;
  }

  function bestSlot(list, now, maxMin = 120) {
    const LEAD = 5 * 60000, TAIL = 10 * 60000, MAX = maxMin * 60000;
    for (const thr of [7, 5]) {
      const good = list.filter((v) => v.points.points >= thr && v.endsBefore?.state !== 'vorher')
        .map((v) => ({ v, t: Math.max(now, Date.parse(v.revier.entryAt)) }))
        .sort((a, b) => a.t - b.t);
      if (!good.length) continue;
      let best = null;
      for (let i = 0; i < good.length; i++) {
        let j = i;
        while (j + 1 < good.length && good[j + 1].t - good[i].t <= MAX - LEAD - TAIL) j++;
        const ships = good.slice(i, j + 1);
        const score = ships.length * 100 + ships.reduce((s, x) => s + x.v.points.exact, 0);
        if (!best || score > best.score) best = { score, ships, from: Math.max(now, good[i].t - LEAD), to: good[j].t + TAIL };
      }
      const all = list.filter((v) => v.endsBefore?.state !== 'vorher').filter((v) => { const t = Date.parse(v.revier.entryAt); return t >= best.from && t <= best.to; });
      return {
        from: new Date(best.from).toISOString(),
        to: new Date(best.to).toISOString(),
        threshold: thr,
        good: best.ships.map((x) => ({ name: x.v.name, mmsi: x.v.mmsi, points: x.v.points.points, entryAt: x.v.revier.entryAt })),
        totalShips: all.length,
      };
    }
    return null;
  }

  /** Alle Bergfahrer aus Live- und Fern-Ausschnitt, die bis `until` ins Revier kommen. */
  function upcomingUntil(now, until) {
    const m = { ...config.model, horizonMin: Math.max(0, (until - now) / 60000) + 30, staleAfterSec: 2400 };
    farStore.prune(now);
    approach.apply(farStore, store);
    const byMmsi = new Map();
    for (const v of farStore.list()) byMmsi.set(v.mmsi, v);
    for (const v of store.list()) byMmsi.set(v.mmsi, v); // Live-Daten sind genauer
    const g = gauge.state;
    const env = { gaugeCm: g.gaugeCm, dischargeM3s: g.dischargeM3s };
    const list = [];
    for (const v of byMmsi.values()) {
      const r = markDestination(forecastVessel(withTypical(v), spotProjection, env, ctx, m, now), v);
      if (r.excluded || !r.revier || !r.wake) continue;
      const entry = Date.parse(r.revier.entryAt), exit = Date.parse(r.revier.exitAt);
      if (exit < now || entry > until) continue;
      r.wake.modelPointsRaw = scale.points(r.wake.rawScore, now, r.mmsi);
      r.wake.modelPoints = learnedPoints(r.wake.modelPointsRaw, forecastSituation(r, Date.parse(r.revier?.entryAt ?? now) || now));
      r.points = ratings.expected(r, r.wake.modelPoints);
      r.star = ratings.starred(r.mmsi);
      applyDataPoor(r);
      // Unsicherheit der Ankunftszeit wächst mit der Strecke
      r.etaPlusMinusMin = Math.max(2, Math.round(((entry - now) / 60000) * (config.model.etaUncertaintyFraction ?? 0.08) * 1.5));
      r.distanceKm = Math.max(0, Number(((r.position?.km ?? v.position?.km ?? 0) - (profiles.revier?.bisKm ?? 0)).toFixed(1)));
      r.live = store.list().some((x) => x.mmsi === v.mmsi);
      list.push(r);
    }
    list.sort((a, b) => Date.parse(a.revier.entryAt) - Date.parse(b.revier.entryAt));
    return list;
  }

  /** Zeitstrahl: alle Bergfahrer der nächsten Stunden (Standard 5 h), unabhängig vom Sonnenuntergang. */
  function aheadList(now = Date.now(), hours = 5) {
    const list = upcomingUntil(now, now + hours * 3600000);
    return { generatedAt: new Date(now).toISOString(), hours, coverageKm, error: far.error, list };
  }

  function todayList(now = Date.now()) {
    const sun = sunTimes(new Date(now), config.spot.lat, config.spot.lon);
    const sunset = sun.sunset?.getTime() ?? now;
    const sunrise = sun.sunrise?.getTime() ?? now;
    // „Heute“ = bis Mitternacht (Ortszeit), auch im Dunkeln
    const local = new Date(new Date(now).toLocaleString('en-US', { timeZone: 'Europe/Berlin' }));
    const untilMidnight = (24 * 3600 - (local.getHours() * 3600 + local.getMinutes() * 60 + local.getSeconds())) * 1000;
    const list = upcomingUntil(now, now + untilMidnight);
    for (const v of list) { const t = Date.parse(v.revier.entryAt); v.dark = t > sunset || t < sunrise; }
    return {
      generatedAt: new Date(now).toISOString(),
      sunrise: sun.sunrise?.toISOString() ?? null,
      sunset: sun.sunset?.toISOString() ?? null,
      afterSunset: false,
      untilAt: new Date(now + untilMidnight).toISOString(),
      coverageKm,
      fetchedAt: far.fetchedAt ? new Date(far.fetchedAt).toISOString() : null,
      error: far.error,
      demo: config.provider === 'demo',
      slot: now > sunset ? null : bestSlot(list, now),
      list,
    };
  }

  // ---------------- Morgen: Bergfahrer, die heute noch zwischen Krefeld und Rotterdam sind,
  // und der typische Tag aus der Datenbank (Statistik je Wochentag und Stunde).
  const TOMORROW_BBOX = [51.30, 4.45, 52.00, 6.80];
  const tmStore = new VesselStore(river);
  const tm = { fetchedAt: 0, loading: null, error: null, stats: null, statsAt: 0, opCache: new Map() };
  const KMH = 1.852;

  async function fetchOperating(mmsi, now) {
    const c = tm.opCache.get(mmsi);
    if (c && now - c.at < 6 * 3600000) return c.op;
    try {
      const from = new Date(now - 30 * 3600000).toISOString();
      const r = await fetch(`https://ais.openwaters.io/v1/vessels/${mmsi}/track?from=${from}&interval=300`);
      if (!r.ok) return null; // z. B. Abruf-Grenze erreicht → beim nächsten Mal erneut versuchen
      const tr = await r.json();
      const op = tr ? operatingHours(tr.properties?.times ?? [], tr.properties?.sog ?? [], { now, windowH: 30 }) : null;
      tm.opCache.set(mmsi, { at: now, op });
      return op;
    } catch { return null; }
  }

  function tomorrowCandidates(now) {
    const out = [];
    for (const v of tmStore.list()) {
      const pos = v.position;
      if (!pos || now - pos.t > 3 * 3600000) continue; // auch kurze Schiffe und Sportboote (machen oft gute Wellen)
      if (Math.abs(pos.offset) > 300 || pos.km <= (profiles.revier?.bisKm ?? 695.8) + 20) continue;
      const sogKmh = (pos.sogKnots ?? 0) * KMH;
      if (sogKmh < 3) continue; // liegt still (Hafen, Anker)
      const dir = v.alongTrackSpeed && Math.abs(v.alongTrackSpeed.v) > 0.3 && v.alongTrackSpeed.spanSec >= 60
        ? (v.alongTrackSpeed.v > 0 ? 'downstream' : 'upstream')
        : (() => { const d = Math.abs((((pos.cog ?? 0) - pos.flowBearing) % 360 + 540) % 360 - 180); return d > 110 ? 'upstream' : d < 70 ? 'downstream' : 'crossing'; })();
      if (dir !== 'upstream') continue;
      const cls = classify(v, config.model, memory);
      const dest = parseDestination(v.destination);
      const ends = endsBeforeRevier(dest, { posKm: pos.km, direction: 'upstream', group: cls.group, revier: profiles.revier });
      out.push({ v, pos, cls, dest, ends, sogKmh });
    }
    return out;
  }

  async function refreshTomorrow(force = false) {
    if (config.provider === 'demo') return;
    if (tm.loading) return tm.loading;
    const now = Date.now();
    tm.loading = (async () => {
      try {
        if (force || now - tm.fetchedAt > 10 * 60000) {
          const res = await fetch(`https://ais.openwaters.io/v1/vessels?bbox=${TOMORROW_BBOX.join(',')}&max_age=3600`);
          if (!res.ok) throw new Error(`Open Waters antwortet mit ${res.status}`);
          const j = await res.json();
          for (const f of j.features ?? []) for (const m of mapOpenWatersFeature(f)) tmStore.ingest(m, m.t ?? Date.now());
          tm.fetchedAt = Date.now();
          tm.error = null;
          // Betriebsform der Kandidaten aus ihrer Spur (höchstens 30 Abrufe, gemerkt für 6 h)
          let n = 0;
          for (const c of tomorrowCandidates(now)) {
            if (c.ends?.state === 'vorher' || !c.dest || speeds.get(c.v.mmsi)?.hoursPerDay != null || tm.opCache.has(c.v.mmsi)) continue;
            if (++n > 12) break; // höchstens 12 Fahrtspuren je Abruf (Open Waters: 12 pro Minute ohne Schlüssel)
            await fetchOperating(c.v.mmsi, now);
            await new Promise((r) => setTimeout(r, 5500)); // ≈ 11 Fahrtspuren pro Minute – unter der Grenze von 12
          }
        }
        if (config.sharedRatingsUrl && (force || now - tm.statsAt > 6 * 3600000)) {
          try {
            const j = await (await fetch(`${config.sharedRatingsUrl}?action=statistik&t=${now}`)).json();
            if (j?.stats) { tm.stats = j.stats; tm.statsAt = now; }
          } catch { /* Statistik optional */ }
        }
      } catch (e) {
        tm.error = String(e.message ?? e);
      } finally {
        tm.loading = null;
      }
    })();
    return tm.loading;
  }

  /** Bester Zeitraum (2 h) eines typischen Tages für diesen Wochentag aus der Datenbank. */
  function typicalSlot(stats, wd, fromH, toH) {
    if (!stats) return null;
    const totalDays = stats.days.reduce((a, b) => a + b, 0);
    if (totalDays < 3) return { enough: false, totalDays };
    const useWd = stats.days[wd] >= 2;
    const sum = (key, h) => (useWd ? stats[key][wd][h] : stats[key].reduce((s, row) => s + row[h], 0));
    const days = useWd ? stats.days[wd] : totalDays;
    let best = null;
    for (let h = Math.max(0, fromH); h + 2 <= Math.min(24, toH); h++) {
      const good = (sum('good', h) + sum('good', h + 1)) / days;
      const ships = (sum('ships', h) + sum('ships', h + 1)) / days;
      if (!best || good > best.good || (good === best.good && ships > best.ships)) best = { fromH: h, toH: h + 2, good, ships };
    }
    return best && { enough: true, ...best, good: Number(best.good.toFixed(1)), ships: Number(best.ships.toFixed(1)), basis: useWd ? 'wochentag' : 'alle Tage', days };
  }

  function tomorrowList(now = Date.now()) {
    const tmr = new Date(now + 24 * 3600000);
    const sun = sunTimes(tmr, config.spot.lat, config.spot.lon);
    const sunrise = sun.sunrise?.getTime(), sunset = sun.sunset?.getTime();
    const list = [];
    let noDest = 0;
    for (const c of tomorrowCandidates(now)) {
      // Ziele hinter dem Revier (flussauf) sind sicher; fehlende oder veraltete Ziele (hinter dem Schiff)
      // bleiben trotzdem in der Liste, markiert als „Ziel unklar“
      let destUnclear = false;
      if (!c.dest) destUnclear = true;
      else {
        if (c.ends?.state === 'vorher') continue;
        const passesRevier = c.dest.km != null ? c.dest.km < (profiles.revier?.vonKm ?? 693) : (c.dest.place === 'Köln' && c.cls.group === 'Fahrgastschiff');
        if (!passesRevier) destUnclear = true;
      }
      if (destUnclear) noDest++;
      const distKm = c.pos.km - (profiles.revier?.bisKm ?? 695.8);
      const known = speeds.get(c.v.mmsi);
      const op = known?.hoursPerDay != null ? { hoursPerDay: known.hoursPerDay, mode: known.hoursPerDay >= 19.5 ? 24 : known.hoursPerDay > 14.5 ? 18 : 14, from: 'datenbank' }
        : tm.opCache.get(c.v.mmsi)?.op ? { ...tm.opCache.get(c.v.mmsi).op, from: 'spur' } : null;
      const speed = Math.max(8, Math.min(18, c.sogKmh));
      const win = arrivalWindow(distKm, speed, op?.mode ?? null, now);
      if (win.latest < sunrise || win.earliest > sunset) continue; // nicht morgen bei Tageslicht
      const t = Math.min(Math.max(win.likely, sunrise), sunset);
      const est = estimateFromTrack({ ...c.v, mmsi: c.v.mmsi, name: c.v.name }, c.sogKmh / KMH, 694.4, t, { record: false, stwKnots: known?.stwKnots ?? null });
      if (!est) continue;
      const mpRaw = est.modelPoints;
      const mp = learnedPoints(mpRaw, { stwKnots: est.stwKnots, draught: c.v.draught, gaugeCm: gauge.state.gaugeCm, windKmh: est.windKmh, windDirDeg: est.windDirDeg });
      const points = ratings.expected({ mmsi: c.v.mmsi, category: c.cls.group, loadClass: c.cls.loadClass, draught: c.v.draught }, mp);
      list.push({
        mmsi: c.v.mmsi, name: c.v.name ?? `MMSI ${c.v.mmsi}`, category: c.cls.group, length: c.v.length ?? null, draught: c.v.draught ?? null,
        dest: c.dest, endsBefore: c.ends, posKm: Number(c.pos.km.toFixed(1)), distanceKm: Math.round(distKm), sogKmh: Number(c.sogKmh.toFixed(1)),
        operating: op, typicalStwKmh: known?.stwKnots != null ? Number((known.stwKnots * KMH).toFixed(1)) : null,
        earliest: new Date(win.earliest).toISOString(), latest: new Date(win.latest).toISOString(), likely: new Date(win.likely).toISOString(),
        height30_m: est.height30_m, waveSpeed_kmh: est.waveSpeed_kmh, points, star: ratings.starred(c.v.mmsi), destUnclear,
      });
    }
    list.sort((a, b) => Date.parse(a.likely) - Date.parse(b.likely));
    const hb = (t) => Number(new Date(t).toLocaleString('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hour12: false })) % 24;
    const wd = Number(new Date(tmr.toLocaleString('en-US', { timeZone: 'Europe/Berlin' })).getDay());
    const windHours = sunrise ? wind.series.filter((x) => x.t >= sunrise && x.t <= sunset && hb(x.t) % 2 === 0)
      .map((x) => ({ at: new Date(x.t).toISOString(), speed_kmh: x.speed, gusts_kmh: x.gusts, dirDeg: x.dir })) : [];
    for (const it of list) applyDataPoor(it);
    return {
      generatedAt: new Date(now).toISOString(),
      date: tmr.toISOString().slice(0, 10),
      sunrise: sun.sunrise?.toISOString() ?? null,
      sunset: sun.sunset?.toISOString() ?? null,
      fetchedAt: tm.fetchedAt ? new Date(tm.fetchedAt).toISOString() : null,
      error: tm.error,
      demo: config.provider === 'demo',
      coverage: { fromKm: Math.round(river.project(51.33, 6.725).km), toKm: Math.round(river.project(51.9088, 4.4878).km) },
      noDestination: noDest,
      typical: typicalSlot(tm.stats, wd, sunrise ? hb(sunrise) + 1 : 8, sunset ? hb(sunset) : 16),
      wind: windHours,
      list,
    };
  }

  function board(now = Date.now()) {
    store.prune(now);
    approach.apply(store);
    for (const v of store.list()) memory.observe(v, now);
    const g = gauge.state;
    const env = { gaugeCm: g.gaugeCm, dischargeM3s: g.dischargeM3s };
    const results = store.list().map((v) => markDestination(forecastVessel(withTypical(v), spotProjection, env, ctx, { ...config.model, staleAfterSec: 2400 }, now), v));
    const upcoming = results
      .filter((r) => !r.excluded)
      .sort((a, b) => Date.parse(a.waveAt) - Date.parse(b.waveAt));
    const exclusionCounts = {};
    for (const r of results) if (r.excluded) exclusionCounts[r.excluded] = (exclusionCounts[r.excluded] ?? 0) + 1;
    // Punkte 0–10: eure Bewertungen (dieses Schiff, ähnliche Schiffe), sonst die Rechnung
    // Rechnung → Punkte nach Rang: verglichen mit allen Schiffen der letzten 14 Tage
    for (const r of upcoming) {
      if (!r.wake) continue;
      const poor = r.length == null;
      if (r.revier?.inside && !poor) scale.add(r.mmsi, r.wake.rawScore, now);
      r.wake.modelPointsRaw = scale.points(r.wake.rawScore, now, r.mmsi);
      r.wake.modelPoints = learnedPoints(r.wake.modelPointsRaw, forecastSituation(r, Date.parse(r.revier?.entryAt ?? now) || now));
      r.points = ratings.expected(r, r.wake.modelPoints);
      r.star = ratings.starred(r.mmsi);
      applyDataPoor(r);
    }
    for (const r of upcoming) lastForecast.set(r.mmsi, { ...r, gaugeCm: g.gaugeCm });
    const w = wind.at(now);
    for (const r of upcoming) passages.fromForecast({ ...r, gaugeCm: g.gaugeCm, ...(w ?? {}) }, now);
    if (onPassage && passages.finalize(now, onPassage)) persist(now, true);
    for (const [k, r] of lastForecast) if (now - relevantAt(r) > 4 * 3600000) lastForecast.delete(k);
    persist(now);

    const future = upcoming.filter((r) => !r.spotPassed && Date.parse(r.waveAt) > now - 60000);
    // Revier: alle Schiffe, die noch durchs Revier fahren, nach Einfahrt sortiert
    const revierList = upcoming
      .filter((r) => r.revier && r.wake && Date.parse(r.revier.exitAt) > now)
      .sort((a, b) => Date.parse(a.revier.entryAt) - Date.parse(b.revier.entryAt));
    const bestRide = [...revierList].filter(rides).sort((a, b) => b.points.exact - a.points.exact || b.wake.score - a.wake.score)[0] ?? null;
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
      learning: { ...calib.toJSON(), shared: !!shared, sharedState: shared?.status.state ?? null, ratingsTotal: ratings.entries.length },
      wind: { ...wind.state, compass: compassName(wind.state.dirDeg), beaufort: beaufort(wind.state.speed_kmh), vsRiver: windVsRiver(wind.state.dirDeg, revierFlowBearing), flowBearing: revierFlowBearing },
      model: { name: 'BAW GBB 2010 (Primär- + Sekundärwellen)', calibration: config.model.calibration },
      revier: profiles.revier ? { ...profiles.revier, wake: config.wake, line: revierLine } : null,
      next: future[0] ?? null,
      best,
      vessels: future,
      revierVessels: revierList,
      bestRide,
      shipMemory: { ships: memory.size },
      scale: { samples: scale.size },
      directions: config.directions ?? ['upstream', 'downstream'],
      allPositions: others,
      exclusionCounts,
      ratings: { ...ratings.summary(), candidates: passageList(3, now), recent: ratings.recent(5) },
    };
  }

  /** Durchfahrt + eure Bewertung + Punkte der App (sofern eine Rechnung oder Bewertungen vorliegen). */
  function enrichPassage(p) {
    const r = ratings.findFor(p.mmsi, p.passedAt, shared?.device);
    // Punkte der Rechnung immer mit der aktuellen Rangliste neu bestimmen
    const modelPointsRaw = p.rawScore != null ? scale.points(p.rawScore, Date.parse(p.passedAt), p.mmsi) : p.modelPoints;
    const modelPoints = modelPointsRaw == null ? null : learnedPoints(modelPointsRaw, p);
    const known = modelPoints != null || ratings.ship(p.mmsi).n > 0;
    let expected = known ? ratings.expected(p, modelPoints ?? 5) : null;
    const pDraughtOk = Number.isFinite(p.draught) && p.draught >= 0.8 && p.draught <= 4.5;
    const dataPoor = [p.length == null && !pDraughtOk ? 'Länge und Tiefgang unbekannt' : null, modelPointsRaw == null ? 'Tempo unbekannt' : null, p.uncertain ? 'Durchfahrt nur grob bekannt' : null].filter(Boolean);
    const estimated = p.length == null && pDraughtOk ? 'Länge und Breite geschätzt (AIS meldet keine Maße)' : null;
    if (dataPoor.length) expected = ratings.foilerBased(p.mmsi, { draught: p.draught, sogKnots: p.sogKnots }) ?? { ...(expected ?? {}), points: 0, exact: 0, unrated: true, basis: 'zu wenig Daten' };
    // mehrere Bewertungen derselben Durchfahrt (verschiedene Geräte) → Durchschnitt
    const t = Date.parse(p.passedAt);
    const same = ratings.entries.filter((e) => e.mmsi === p.mmsi && e.passedAt && Math.abs(Date.parse(e.passedAt) - t) < 3 * 3600000);
    const avg = same.length ? Math.round(same.reduce((s, e) => s + e.points, 0) / same.length) : null;
    return { ...p, modelPoints, modelPointsRaw, rating: r ? { id: r.id, points: r.points } : null, ratedAvg: avg, ratedN: same.length, expected, star: ratings.starred(p.mmsi), dataPoor: dataPoor.length ? dataPoor : null, estimated };
  }

  /** Vorbeifahrten der letzten Stunden, mit eurer Bewertung (falls schon bewertet). */
  function passageList(hours, now = Date.now()) {
    const dirs = config.directions ?? null;
    return passages.list(hours, now)
      .filter((p) => !dirs || p.direction === 'unknown' || dirs.includes(p.direction))
      .map((p) => {
        const e = enrichPassage(p);
        return { ...e, shipAvg: e.expected?.shipAvg ?? null, shipN: e.expected?.shipN ?? 0 };
      });
  }

  /** Zeitpunkt, an dem ein Schiff für dich „durch“ ist: Revier verlassen bzw. Welle am Spot. */
  function relevantAt(r) {
    return r.revier ? Date.parse(r.revier.exitAt) : Date.parse(r.waveAt);
  }

  /** Bewertung für eine Vorbeifahrt anlegen oder ändern. */
  function rate({ mmsi, points, passedAt }) {
    mmsi = String(mmsi);
    const p = passages.find(mmsi, passedAt);
    const f = lastForecast.get(mmsi);
    if (!p && !f) throw new Error('Zu diesem Schiff liegen keine Daten mehr vor.');
    const when = p?.passedAt ?? f?.revier?.exitAt ?? f?.waveAt;
    const existing = ratings.findFor(mmsi, when, shared?.device);
    if (existing) return ratings.update(existing.id, points);
    const ep = p ? enrichPassage(p) : null;
    const base = p
      ? { mmsi, name: p.name, category: p.category, loadClass: p.loadClass, direction: p.direction, passedAt: p.passedAt, length: p.length, draught: p.draught, cargoTonnes: p.cargoTonnes, loadRatio: p.loadRatio ?? null, speedThroughWaterKnots: p.stwKnots ?? null,
          wake: ep.modelPoints != null ? { modelPoints: ep.modelPoints, heights: [{ h: p.height30_m }], heckSpeed_kmh: p.waveSpeed_kmh } : null }
      : { ...f, passedAt: when };
    const w = p ? { windKmh: p.windKmh, windDirDeg: p.windDirDeg } : wind.at(Date.parse(when)) ?? {};
    const gaugeCm = p?.gaugeCm ?? f?.gaugeCm ?? gauge.state.gaugeCm;
    const stw = p ? p.stwKnots : f?.speedThroughWaterKnots;
    const extra = {
      modelPointsRaw: p ? ep.modelPointsRaw : f?.wake?.modelPointsRaw ?? null,
      rawScore: p ? p.rawScore ?? null : f?.wake?.rawScore ?? null,
      sogKnots: p ? p.sogKnots ?? null : f?.sogKnots ?? null,
      windKmh: w.windKmh ?? null,
      windDirDeg: w.windDirDeg ?? null,
      windAgainstKmh: windAgainstFlow(w.windKmh, w.windDirDeg, revierFlowBearing),
    };
    if (extra.windAgainstKmh != null) extra.windAgainstKmh = Number(extra.windAgainstKmh.toFixed(1));
    return ratings.add({ ...base, gaugeCm, speedThroughWaterKnots: stw ?? null }, points, { extra });
  }

  /**
   * Die Schnittstelle der App – genutzt vom Node-Server und, im Browser,
   * direkt von der Seite (GitHub-Pages-Version ohne Server).
   * @returns {{status:number, json?:object, text?:string, type?:string}}
   */
  function handleApi(method, path, query = {}, body = {}) {
    if (path === '/api/board') return { status: 200, json: board() };
    if (path === '/api/woche') {
      // Wochenmuster aus der Datenbank: Bergfahrer und gute Schiffe je Wochentag und Stunde
      const now = Date.now();
      const need = config.sharedRatingsUrl && (query.neu === '1' || now - tm.statsAt > 3600000);
      const go = need ? fetch(`${config.sharedRatingsUrl}?action=statistik&t=${Math.floor(now / 600000)}`).then((r) => r.json()).then((j) => { if (j?.stats) { tm.stats = j.stats; tm.statsAt = now; } }).catch(() => {}) : Promise.resolve();
      return go.then(() => ({ status: 200, json: { stats: tm.stats, at: tm.statsAt ? new Date(tm.statsAt).toISOString() : null, demo: config.provider === 'demo' } }));
    }
    if (path === '/api/morgen') return refreshTomorrow(query.neu === '1').then(() => ({ status: 200, json: tomorrowList() }));
    if (path === '/api/zeitstrahl') return refreshFar(false).then(() => ({ status: 200, json: aheadList(Date.now(), Math.min(8, Math.max(1, Number(query.stunden) || 5))) }));
    if (path === '/api/heute') return refreshFar(query.neu === '1').then(() => ({ status: 200, json: todayList() }));
    if (path === '/api/health') return { status: 200, json: { ok: true, provider: provider.status, vessels: store.vessels.size, messages: store.messageCount } };
    if (path === '/api/river') return { status: 200, json: riverData };
    if (path === '/api/profil') {
      const km = Number(query.km) || spotProjection.km;
      const sec = profiles.at(km);
      return { status: 200, json: { ...sec.toJSON(gauge.state.gaugeCm), riverKm: sec.riverKm, gaugeCm: gauge.state.gaugeCm, spotOffset: Math.abs(spotProjection.km - sec.riverKm) < 0.4 ? spotProjection.offset : null, all: profiles.sections.map((x) => x.riverKm) } };
    }
    if (path === '/api/passagen' && method === 'GET') {
      const hours = Math.min(48, Math.max(1, Number(query.hours) || 48));
      return { status: 200, json: { items: passageList(hours), status: passages.status } };
    }
    if (path === '/api/passagen.csv') {
      const hours = Math.min(48, Math.max(1, Number(query.hours) || 48));
      return { status: 200, text: toCsv(passageList(hours)), type: 'text/csv; charset=utf-8' };
    }
    if (path === '/api/passagen/nachladen' && method === 'POST') {
      if (config.provider === 'demo') {
        passages.status = { running: false, checked: 0, total: 0, found: 0, finishedAt: null, error: 'im Demo-Modus nicht verfügbar' };
      } else {
        dbPassages.refresh().then(() => persist(Date.now(), true));
        // Die Liste kommt aus der Datenbank; das Handy prüft selbst nur noch wenige Fahrtspuren, langsam (Open-Waters-Grenze)
        passages.loadHistory({ directions: config.directions ?? null, maxTracks: 15, pauseMs: 5000 }).then(() => persist(Date.now(), true));
      }
      return { status: 202, json: { status: passages.status } };
    }
    if (path === '/api/bewertungen' && method === 'GET') return { status: 200, json: { summary: ratings.summary(), entries: ratings.recent(1000), shared: shared ? { ...shared.status, pending: shared.pending.length, device: shared.device } : null, learning: calib.toJSON() } };
    if (path === '/api/abgleich' && method === 'POST') return (shared ? shared.sync() : Promise.resolve()).then(() => ({ status: 200, json: { ok: true, shared: shared?.status ?? null } }));
    if (path === '/api/bewertung' && method === 'POST') {
      try { const entry = rate(body); persist(Date.now(), true); return { status: 201, json: { ok: true, entry } }; }
      catch (e) { return { status: 400, json: { ok: false, error: e.message } }; }
    }
    if (path.startsWith('/api/bewertung/') && method === 'DELETE') {
      const ok = ratings.remove(decodeURIComponent(path.slice('/api/bewertung/'.length)));
      return { status: ok ? 200 : 404, json: { ok } };
    }
    if (path === '/api/bewertungen.csv') return { status: 200, text: '\ufeff' + ratings.toCSV(), type: 'text/csv; charset=utf-8' };
    if (path === '/api/bewertungen.json') return { status: 200, json: { app: 'rheinwelle', typ: 'bewertungen', version: 1, entries: ratings.entries } };
    if (path === '/api/bewertungen/import' && method === 'POST') {
      try { const n = ratings.importEntries(body?.entries); return { status: 200, json: { ok: true, imported: n } }; }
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

  return { provider, gauge, wind, shared, calib, speeds, approach, dbPassages, tomorrowList, refreshTomorrow, typicalSlot, todayList, aheadList, bestSlot, refreshFar, store, river, profiles, memory, ratings, passages, scale, enrichPassage, board, rate, setSpot, handleApi, persist, riverData, get spotProjection() { return spotProjection; } };
}
