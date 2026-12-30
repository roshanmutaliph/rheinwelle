// Vorbeifahrten durchs Revier der letzten 48 Stunden – damit man Schiffe auch
// noch später bewerten kann.
//
// Zwei Quellen:
//  1. live: Schiffe, die die App selbst durchs Revier fahren sah.
//  2. nachgeladen: Die App fragt bei Open Waters, welche Schiffe gerade
//     stromauf von Köln unterwegs sind oder liegen, und prüft deren Fahrtspur
//     der letzten 48 Stunden (/v1/vessels/{mmsi}/track). Führt die Spur durchs
//     Revier, wird die Vorbeifahrt eingetragen. So tauchen auch Schiffe auf,
//     die vorbeikamen, während die App geschlossen war.

import { operatingHours } from './operating.js';
import { classify, directionOf } from './model.js';

const KEEP_MS = 48 * 3600000;
const RECHECK_MS = 6 * 3600000; // eine Spur frühestens nach 6 h erneut prüfen
// Rhein stromauf von Köln bis etwa Karlsruhe, dazu Mosel, Main und Neckar: Bergfahrer, die in den
// letzten 48 h durchs Revier kamen, sind jetzt irgendwo hier (in 48 h schaffen sie bis ~350 km).
const UPSTREAM_BBOX = [48.9, 6.3, 51.0, 9.3];

export class Passages {
  constructor({ storage = null, river, revier, config, estimate = null }) {
    this.estimate = estimate; // (vessel, sogKnots, km) → Wellen-Schätzung aus der Fahrtspur
    this.storage = storage;
    this.river = river;
    this.revier = revier;
    this.config = config;
    this.items = storage?.read('passagen')?.items ?? [];
    this.checked = storage?.read('spurpruefung2')?.items ?? {};
    this.loading = null;
    this.status = { running: false, checked: 0, total: 0, found: 0, finishedAt: null, error: null };
    this.prune();
  }

  prune(now = Date.now()) {
    this.items = this.items.filter((p) => now - Date.parse(p.passedAt) < KEEP_MS);
    for (const [k, t] of Object.entries(this.checked)) if (now - t > KEEP_MS) delete this.checked[k];
  }

  save() {
    this.storage?.write('passagen', { items: this.items });
    this.storage?.write('spurpruefung2', { items: this.checked });
  }

  /** Vorbeifahrt eintragen oder aktualisieren (gleiches Schiff, ±3 h = dieselbe Fahrt). */
  upsert(p) {
    const t = Date.parse(p.passedAt);
    const i = this.items.findIndex((x) => x.mmsi === p.mmsi && Math.abs(Date.parse(x.passedAt) - t) < 3 * 3600000);
    if (i >= 0) {
      // Live-Daten sind genauer als nachgeladene – nicht überschreiben
      if (this.items[i].source === 'live' && p.source !== 'live') return this.items[i];
      this.items[i] = { ...this.items[i], ...p };
      return this.items[i];
    }
    this.items.push(p);
    return p;
  }

  find(mmsi, passedAt) {
    const t = passedAt ? Date.parse(passedAt) : null;
    const xs = this.items.filter((x) => x.mmsi === mmsi);
    if (!xs.length) return null;
    if (t == null) return xs.sort((a, b) => Date.parse(b.passedAt) - Date.parse(a.passedAt))[0];
    return xs.sort((a, b) => Math.abs(Date.parse(a.passedAt) - t) - Math.abs(Date.parse(b.passedAt) - t))[0];
  }

  /** Aus einer Live-Vorhersage (Schiff ist im Revier oder gerade durch). */
  fromForecast(r, now = Date.now()) {
    if (!r.revier || !r.wake) return;
    const entry = Date.parse(r.revier.entryAt);
    const exit = Date.parse(r.revier.exitAt);
    if (entry > now) return; // noch nicht angekommen
    this.upsert({
      mmsi: r.mmsi,
      name: r.name,
      category: r.category,
      loadClass: r.loadClass,
      length: r.length,
      beam: r.beam,
      draught: r.draught,
      cargoTonnes: r.cargoTonnes,
      loadRatio: r.loadRatio,
      gaugeCm: r.gaugeCm ?? null,
      destination: r.destination ?? null,
      windKmh: r.windKmh ?? null,
      gustsKmh: r.gustsKmh ?? null,
      windDirDeg: r.windDirDeg ?? null,
      direction: r.direction,
      passedAt: new Date((entry + exit) / 2).toISOString(),
      entryAt: r.revier.entryAt,
      exitAt: r.revier.exitAt,
      modelPoints: r.wake.modelPoints,
      rawScore: r.wake.rawScore ?? null,
      height30_m: r.wake.heights?.[0]?.h ?? null,
      waveSpeed_kmh: r.wake.heckSpeed_kmh,
      stwKnots: r.speedThroughWaterKnots,
      source: 'live',
    });
  }

  /**
   * Fertige Live-Durchfahrten (Heck hat das Revier vor über einer Minute verlassen)
   * genau einmal melden – für das fortlaufende Protokoll (durchfahrten-JJJJ.csv).
   */
  finalize(now, cb) {
    let n = 0;
    for (const p of this.items) {
      if (p.source !== 'live' || p.logged || !p.exitAt) continue;
      if (Date.parse(p.exitAt) > now - 60000) continue;
      p.logged = true;
      n++;
      try { cb(p); } catch (e) { console.error('Durchfahrt nicht protokolliert:', e.message); }
    }
    return n;
  }

  list(hours = 48, now = Date.now()) {
    this.prune(now);
    return this.items
      .filter((p) => now - Date.parse(p.passedAt) < hours * 3600000)
      .sort((a, b) => Date.parse(b.passedAt) - Date.parse(a.passedAt));
  }

  /**
   * Vorbeifahrten der letzten 48 h bei Open Waters nachschlagen.
   * Höchstens maxTracks Spuren pro Durchgang (Open Waters erlaubt 120 Abrufe pro Minute).
   */
  loadHistory({ maxTracks = 140, directions = ['upstream'], budgetMs = Infinity, pauseMs = 450 } = {}) {
    if (this.loading) return this.loading;
    this.status = { running: true, checked: 0, total: 0, found: 0, finishedAt: null, error: null };
    this.loading = (async () => {
      try {
        const now = Date.now();
        const [a, b, c, d] = UPSTREAM_BBOX;
        const res = await fetch(`https://ais.openwaters.io/v1/vessels?bbox=${a},${b},${c},${d}&max_age=48h`);
        if (!res.ok) throw new Error(`Open Waters antwortet mit ${res.status}`);
        const j = await res.json();
        const known = new Set(this.items.filter((p) => p.source === 'live').map((p) => p.mmsi));
        const candidates = (j.features ?? [])
          .map((f) => ({ ...f.properties, lat: f.geometry?.coordinates?.[1], lon: f.geometry?.coordinates?.[0] }))
          .filter((v) => v.mmsi && (v.length == null || v.length < 400)) // jede Länge: auch kurze Schiffe und Sportboote machen gute Wellen
          .filter((v) => !known.has(String(v.mmsi)))
          .filter((v) => !this.checked[v.mmsi] || now - this.checked[v.mmsi] > RECHECK_MS)
          // näher an Köln zuerst: die kamen am ehesten kürzlich vorbei
          .sort((x, y) => (y.lat ?? 0) - (x.lat ?? 0))
          .slice(0, maxTracks);
        this.status.total = candidates.length;
        const from = new Date(now - KEEP_MS).toISOString();
        const started = Date.now();
        for (const v of candidates) {
          if (Date.now() - started > budgetMs) break; // Rest beim nächsten Durchgang
          try {
            const r = await fetch(`https://ais.openwaters.io/v1/vessels/${v.mmsi}/track?from=${from}&interval=60`);
            if (r.status === 429) { await sleep(20000); continue; }
            if (r.ok) {
              const tr = await r.json();
              const p = this.passageFromTrack(v, tr, directions);
              if (p) { this.upsert(p); this.status.found++; }
              // Noch keine Durchfahrt, Schiff aber in der Nähe von Köln: in 30 min erneut prüfen
              // (sonst wird ein Bergfahrer, der gerade erst anrollt, 6 h lang nicht mehr angeschaut).
              this.checked[v.mmsi] = p || !(v.lat > 50.85 && v.lat < 51.35) ? Date.now() : Date.now() - RECHECK_MS + 30 * 60000;
            } else this.checked[v.mmsi] = Date.now();
          } catch { /* einzelne Spur übergehen */ }
          this.status.checked++;
          await sleep(pauseMs);
        }
        this.save();
      } catch (e) {
        this.status.error = e.message;
      } finally {
        this.status.running = false;
        this.status.finishedAt = new Date().toISOString();
        this.loading = null;
      }
    })();
    return this.loading;
  }

  /** Durchfahrt durchs Revier in einer Spur finden. */
  /**
   * Durchfahrt aus einer Fahrtspur (Open Waters) – oder mit opts.kmPoints direkt aus Rhein-km-Punkten
   * (z. B. aus den 10-Minuten-Meldungen im Blatt „Anfahrt“). opts.strict: nur echte Durchfahrten,
   * keine groben Schätzungen.
   */
  passageFromTrack(v, tr, directions, opts = {}) {
    if (opts.kmPoints) {
      const kp = opts.kmPoints.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.km)).sort((a, b) => a.t - b.t);
      tr = { properties: { times: kp.map((p) => new Date(p.t).toISOString()), sog: kp.map((p) => p.sog ?? null), name: v.name } };
      opts = { ...opts, pts: kp };
    }
    const coords = tr?.geometry?.type === 'LineString' ? tr.geometry.coordinates : tr?.geometry?.type === 'Point' ? [tr.geometry.coordinates] : [];
    const times = tr?.properties?.times ?? [];
    const pts = opts.pts ? [...opts.pts] : [];
    for (let i = 0; i < coords.length; i++) {
      const [lon, lat] = coords[i];
      if (lat < 50.9 || lat > 51.05 || lon < 6.9 || lon > 7.05) continue; // grob ums Revier
      const pr = this.river.project(lat, lon);
      if (pr.distanceToAxis > 300) continue;
      pts.push({ km: pr.km, t: Date.parse(times[i]), sog: tr?.properties?.sog?.[i] ?? null });
    }
    let inside = pts.filter((p) => p.km >= this.revier.vonKm - 0.3 && p.km <= this.revier.bisKm + 0.3 && Number.isFinite(p.t));
    // Kein Spurpunkt im Revier (AIS-Lücke)? Dann Durchfahrt aus dem Punkt davor und danach errechnen.
    if (!inside.length) inside = crossingFromGap(pts, this.revier);
    // Schiff taucht erst kurz hinter dem Revier im AIS auf (z. B. aus dem Niehler Hafen, Meldelücke)?
    if (!inside.length && !opts.strict) inside = edgeFromTrack(pts, this.revier);
    // Nur einzelne Meldungen in der Nähe (bis 4 km)? Trotzdem aufnehmen – als „nur grob bekannt“, damit ihr es bewerten könnt.
    if (!inside.length && !opts.strict) inside = nearFromTrack(pts, this.revier);
    if (!inside.length) return null;
    inside.sort((x, y) => x.t - y.t);
    const first = inside[0], last = inside[inside.length - 1];
    // Richtung: Rhein-km steigt stromab
    let direction = 'unknown';
    const nearby = pts.filter((p) => Math.abs(p.t - first.t) < 3600000).sort((x, y) => x.t - y.t);
    if (nearby.length >= 2) direction = nearby[nearby.length - 1].km > nearby[0].km ? 'downstream' : 'upstream';
    else if (v.cog != null) direction = directionOf(v.cog, 300); // Rhein fließt bei Köln grob nach NW
    if (directions && !directions.includes(direction)) return null;
    const passedAt = new Date((first.t + last.t) / 2).toISOString();
    const vessel = { mmsi: String(v.mmsi), length: v.length ?? null, beam: v.beam ?? null, draught: v.draught ?? null, shipType: v.type ?? null };
    const cls = classify({ ...vessel, name: v.name }, this.config.model);
    // Fahrt über Grund im Revier (Median der Spurpunkte) → Welle schätzen
    const sogs = inside.map((p) => p.sog).filter((x) => Number.isFinite(x) && x > 0.5).sort((a, b) => a - b);
    const sogKn = sogs.length ? sogs[Math.floor(sogs.length / 2)] : null;
    const midKm = (first.km + last.km) / 2;
    const est = this.estimate && sogKn ? this.estimate({ ...vessel, name: v.name }, sogKn, midKm, (first.t + last.t) / 2) : null;
    return {
      mmsi: String(v.mmsi),
      name: v.name || tr?.properties?.name || `MMSI ${v.mmsi}`,
      category: cls.group,
      loadClass: cls.loadClass,
      length: v.length ?? null,
      beam: v.beam ?? null,
      draught: v.draught ?? null,
      cargoTonnes: cls.cargoTonnes,
      loadRatio: cls.load ?? null,
      destination: v.destination?.trim?.() || null,
      ...(() => { const o = operatingHours(times, tr?.properties?.sog ?? []); return { hoursPerDay: o?.hoursPerDay ?? null, operatingMode: o?.mode ?? null }; })(),
      direction,
      passedAt,
      entryAt: new Date(first.t).toISOString(),
      exitAt: new Date(last.t).toISOString(),
      modelPoints: est?.modelPoints ?? null,
      rawScore: est?.rawScore ?? null,
      height30_m: est?.height30_m ?? null,
      waveSpeed_kmh: est?.waveSpeed_kmh ?? null,
      stwKnots: est?.stwKnots ?? null,
      sogKnots: sogKn,
      windKmh: est?.windKmh ?? null,
      gustsKmh: est?.gustsKmh ?? null,
      windDirDeg: est?.windDirDeg ?? null,
      source: 'nachgeladen',
      uncertain: inside.some((p) => p.uncertain) || undefined,
    };
  }
}

/**
 * Zwei aufeinanderfolgende Spurpunkte auf beiden Seiten des Reviers (höchstens 2 h auseinander):
 * Ein- und Ausfahrt linear dazwischen schätzen. Tempo = Strecke ÷ Zeit (in Knoten).
 */
export function crossingFromGap(pts, revier) {
  const ok = pts.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.km)).sort((x, y) => x.t - y.t);
  for (let i = 1; i < ok.length; i++) {
    const a = ok[i - 1], b = ok[i];
    const dt = b.t - a.t;
    if (dt <= 0 || dt > 2 * 3600000) continue;
    const up = a.km > revier.bisKm && b.km < revier.vonKm;
    const down = a.km < revier.vonKm && b.km > revier.bisKm;
    if (!up && !down) continue;
    const kmh = Math.abs(b.km - a.km) / (dt / 3600000);
    if (kmh < 2 || kmh > 40) continue; // unplausibel (lag z. B. lange still)
    const tAt = (km) => a.t + ((km - a.km) / (b.km - a.km)) * dt;
    const sogKn = kmh / 1.852;
    const e1 = { km: up ? revier.bisKm : revier.vonKm, sog: sogKn, interpolated: true };
    const e2 = { km: up ? revier.vonKm : revier.bisKm, sog: sogKn, interpolated: true };
    e1.t = Math.round(tAt(e1.km));
    e2.t = Math.round(tAt(e2.km));
    return [e1, e2];
  }
  return [];
}

/**
 * Erste Meldung liegt höchstens 1,5 km hinter dem Revier und das Schiff fährt vom Revier weg:
 * Durchfahrt zurückrechnen (Tempo aus den Meldungen). Davor darf es keine Meldung auf der
 * anderen Seite geben – sonst hätte crossingFromGap() schon gegriffen.
 */
export function edgeFromTrack(pts, revier, maxKm = 1.5) {
  const ok = pts.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.km)).sort((x, y) => x.t - y.t);
  if (!ok.length) return [];
  const a = ok[0];
  const b = ok.find((p) => p.t - a.t >= 60000 && Math.abs(p.km - a.km) > 0.05);
  let kmh = Number.isFinite(a.sog) && a.sog > 1.5 ? a.sog * 1.852 : null;
  let up = null;
  if (b) {
    up = b.km < a.km;
    const v = Math.abs(b.km - a.km) / ((b.t - a.t) / 3600000);
    if (v > 2 && v < 40) kmh = kmh ?? v;
  }
  if (up == null || !kmh) return [];
  // bergauf: Schiff muss oberhalb des Reviers liegen (km < vonKm), talab unterhalb (km > bisKm)
  const dist = up ? revier.vonKm - a.km : a.km - revier.bisKm;
  if (dist < -0.3 || dist > maxKm) return [];
  const sogKn = kmh / 1.852;
  const exitT = a.t - (Math.max(0, dist) / kmh) * 3600000;
  const entryT = exitT - ((revier.bisKm - revier.vonKm) / kmh) * 3600000;
  return [
    { km: up ? revier.bisKm : revier.vonKm, t: Math.round(entryT), sog: sogKn, interpolated: true },
    { km: up ? revier.vonKm : revier.bisKm, t: Math.round(exitT), sog: sogKn, interpolated: true },
  ];
}

/** Schiff war in Fahrt höchstens 4 km vom Revier entfernt, aber die Meldungen reichen für keine Durchfahrt. */
export function nearFromTrack(pts, revier, maxKm = 4, now = Date.now()) {
  const near = pts.filter((p) => Number.isFinite(p.t) && p.km >= revier.vonKm - maxKm && p.km <= revier.bisKm + maxKm);
  if (!near.length) return [];
  // Nicht für Schiffe, die gerade erst anrollen: Es braucht eine Meldung oberhalb des Reviers
  // oder das Schiff ist seit über einer Stunde verstummt (dann war es vermutlich schon da).
  const lastT = Math.max(...pts.map((p) => p.t).filter(Number.isFinite));
  if (!near.some((p) => p.km < revier.vonKm) && now - lastT < 3600000) return [];
  const moving = near.some((p) => Number.isFinite(p.sog) && p.sog > 1.5) || Math.max(...near.map((p) => p.km)) - Math.min(...near.map((p) => p.km)) > 0.3;
  if (!moving) return [];
  const mid = (revier.vonKm + revier.bisKm) / 2;
  const best = near.reduce((a, b) => (Math.abs(b.km - mid) < Math.abs(a.km - mid) ? b : a));
  return [{ ...best, uncertain: true }];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
