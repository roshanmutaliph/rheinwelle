// Berechnung von Vorbeifahrtzeit und Schiffswellenhöhe am Spot
// nach dem Verfahren der Bundesanstalt für Wasserbau (BAW):
// "Grundlagen zur Bemessung von Böschungs- und Sohlensicherungen an
// Binnenwasserstraßen" (GBB 2010), Kapitel 5.
//
// Ein fahrendes Binnenschiff erzeugt zwei Wellensysteme:
//
// 1. Primärwellensystem (Absunk, Rückströmung, Heckquerwelle)
//    Das Schiff verdrängt Wasser, das seitlich und unter ihm nach hinten
//    zurückströmt. Neben dem Schiff sinkt der Wasserspiegel ab (Absunk), am
//    Heck füllt er sich ruckartig wieder auf: die Heckquerwelle. Das ist die
//    lange, schiebende Welle, die auf dem Rhein zum Pumpfoilen taugt.
//    Gerechnet wird mit der eindimensionalen Kanaltheorie in einem
//    "äquivalenten Kanal" der Breite b_E (Einflussbreite) über dem echten
//    Querprofil:
//        b_E      = 1,6 · (L + 1,75 · B)                 (BAW)
//        A        = benetzte Fläche des Querprofils im Band ±b_E/2 ums Schiff
//        n        = A / A_M,   A_M = B · T
//        v_krit   = √(g·h_m) · (2·sin(arcsin(1 − 1/n) / 3))^1,5   (Schijf)
//        Kontinuität + Bernoulli → mittlerer Absunk Δh und Rückströmung v_r,
//        ξ1 = 1,4 − 0,4 · v_S/v_krit (Korrekturbeiwert GBB)
//        Heckwelle  H_Heck ≈ C_H · Δh_Spot,   C_H = 1,1 … 1,5 je nach T/h
//
// 2. Sekundärwellensystem (Kelvin-Wellen von Bug und Heck)
//        H_Sek = A_W · f_cr · (v_S² / g)^(4/3) · u'^(−1/3)        (GBB 5-56)
//        A_W  = 0,25 Motorschiffe / Schlepper, 0,35 leere Schubverbände,
//               0,80 beladene mehrspurige Schubverbände und Sportboote
//        f_cr = 1 bis v_S/v_krit = 0,8, steigt dann bis ~1,7    (GBB 5-57)
//        u'   = Abstand Schiffswand → Spot (aus AIS-Antennenversatz)
//
// Am Heck überlagern sich beide: H = H_Heck + 0,5 · H_Sek (GBB, f_red = 1).
// Am Spot: Flachwasser-Aufsteilen (Shoaling) und Brechen (H ≤ 0,78 · d).
//
// v_S ist die Geschwindigkeit DURCH DAS WASSER: Bergfahrer = Fahrt über Grund
// + Strömung, Talfahrer = Fahrt über Grund − Strömung.

import { angleDiff } from './geo.js';
import { rideScore } from './scale.js';
import { smoothedMotion, smoothingWindowSec } from './vessels.js';

const G = 9.81;
const KN = 0.514444; // m/s pro Knoten
const RAD = Math.PI / 180;

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r2 = (x) => Number(x.toFixed(2));

/** Fahrtrichtung relativ zum Fluss. */
export function directionOf(cog, flowBearing) {
  if (cog == null) return 'unknown';
  const d = angleDiff(cog, flowBearing);
  if (d < 70) return 'downstream';
  if (d > 110) return 'upstream';
  return 'crossing';
}

/** Strömungsgeschwindigkeit in der Fahrrinne [m/s] aus Abfluss und Querprofil. */
export function currentSpeed({ dischargeM3s, gaugeCm }, profile, m) {
  const full = profile.full(gaugeCm);
  if (dischargeM3s && full.area > 0) {
    return clamp((m.channelFactor * dischargeM3s) / full.area, 0.5, 3.2);
  }
  return clamp(1.1 + (gaugeCm - profile.glwCm) * 0.0022, 0.5, 3.2);
}

// ---------------------------------------------------------------- Schiff

/** Typischer Tiefgang leer / voll abgeladen nach Schiffsgröße (Rhein-Binnenschiffe). */
export function typicalDraughts(group, L, m) {
  if (group === 'Schubverband') return { empty: m.draughtEmptyConvoy_m, full: m.draughtLoadedConvoy_m };
  if (L == null) return { empty: m.draughtEmpty_m, full: m.draughtLoaded_m };
  if (L < 70) return { empty: 1.0, full: 2.3 };
  if (L < 86) return { empty: 1.1, full: 2.6 };
  if (L < 100) return { empty: 1.2, full: 2.9 };
  if (L < 120) return { empty: 1.3, full: 3.3 };
  return { empty: 1.5, full: 3.6 };
}

/**
 * Einordnung des Schiffs: Gruppe, Beladung, Tiefgang, Wellenbeiwerte.
 * AIS liefert keine Ladungsangabe in Tonnen – die Beladung wird aus dem
 * gemeldeten Tiefgang geschätzt. Unmögliche Tiefgänge (Eingabefehler an
 * Bord) werden verworfen. Kennt das Schiffsgedächtnis das Schiff, gelten
 * seine eigenen bisher gemeldeten Tiefgänge als leer/voll.
 */
export function classify(vessel, m, memory = null) {
  const L = vessel.length ?? null;
  const B = vessel.beam ?? null;
  const type = vessel.shipType ?? null;
  const plausible = (d) => d != null && d >= (m.minPlausibleDraught_m ?? 0.8) && d <= (m.maxPlausibleDraught_m ?? 4.5);
  const T = plausible(vessel.draught) ? vessel.draught : null;
  const draughtRejected = vessel.draught != null && vessel.draught > 0 && T == null;

  let group = 'Güterschiff';
  // Flusskreuzfahrtschiffe melden oft AIS-Typ 90 („sonstige“) – an bekannten Reedereinamen erkennen
  const cruiseName = /^(VIKING|A-ROSA|AMA[A-Z]*|NICKO|AVALON|SCENIC|EMERALD|EXCELLENCE|SWISS|DCS|RIVIERA|CROISI)\b/i.test(vessel.name ?? '');
  // Sportboote (Typ 36/37) und sehr kurze Boote; kurze Arbeitsschiffe mit Tiefgang bleiben Verdränger
  if ((L != null && L < 15) || type === 36 || type === 37) group = 'Kleinfahrzeug';
  else if (type === 31 || type === 32 || (L != null && L >= m.convoyMinLength_m) || (B != null && B >= 17)) group = 'Schubverband';
  else if ((type != null && type >= 60 && type <= 69) || cruiseName) group = 'Fahrgastschiff';
  else if (type != null && type >= 80 && type <= 89) group = 'Tankschiff';
  else if (type === 52 || type === 33) group = 'Schlepper';
  const cargo = group === 'Güterschiff' || group === 'Tankschiff' || group === 'Schubverband';

  // leer / voll: typische Werte, verfeinert durch das Schiffsgedächtnis
  const typ = typicalDraughts(group, L, m);
  let tEmpty = typ.empty, tFull = typ.full, fromMemory = false;
  const mem = memory && cargo ? memory.get(vessel.mmsi) : null;
  if (mem && mem.max - mem.min >= 0.6) {
    tEmpty = Math.min(typ.empty + 0.3, mem.min);
    tFull = Math.max(typ.full - 0.3, mem.max);
    fromMemory = true;
  }
  if (tFull - tEmpty < 0.5) tFull = tEmpty + 0.5;

  let load = null;
  let cargoTonnes = null;
  if (T != null && cargo) {
    load = clamp((T - tEmpty) / (tFull - tEmpty), 0, 1);
    if (L != null && B != null) {
      // Ladung ≈ Länge · Breite · Eintauchung über leer · Völligkeit der Wasserlinie (~0,88) · 1 t/m³
      cargoTonnes = Math.max(0, Math.round((L * B * Math.max(0, T - tEmpty) * 0.88) / 50) * 50);
    }
  }
  const loadClass = !cargo ? '–'
    : load == null ? 'unbekannt' : load >= 0.6 ? 'beladen' : load <= 0.3 ? 'leer' : 'teilbeladen';

  // Tiefgang für die Rechnung (unbekannt → typischer Wert)
  const draughtUsed = T ?? (group === 'Fahrgastschiff' ? 1.6 : group === 'Kleinfahrzeug' ? 1.0 : (tEmpty + tFull) / 2);

  // Sekundärwellenbeiwert A_W (GBB 2010)
  let aw;
  let awNote;
  const loadForAw = load ?? 0.5;
  if (group === 'Kleinfahrzeug') { aw = 0.8; awNote = 'Sportboot/Kleinfahrzeug'; }
  else if (group === 'Schubverband') {
    const multiLane = (B ?? 11.4) >= 17;
    const aLoaded = multiLane ? 0.8 : 0.55; // einspurig beladen: zwischen leer und mehrspurig (Annahme)
    aw = 0.35 + loadForAw * (aLoaded - 0.35);
    awNote = `${multiLane ? 'mehrspuriger' : 'einspuriger'} Schubverband`;
  } else { aw = 0.25; awNote = 'konventionelles Binnenschiff'; }

  return {
    group,
    cargo,
    load,
    loadKnown: load != null,
    loadClass,
    cargoTonnes,
    draughtEmpty: tEmpty,
    draughtFull: tFull,
    draughtFromMemory: fromMemory,
    draughtRejected,
    draughtUsed,
    draughtKnown: T != null,
    // fehlende Maße schätzen: aus Schiffstyp und (bei Fahrgastschiffen) Tiefgang
    length: L ?? (group === 'Schubverband' ? 185 : group === 'Kleinfahrzeug' ? 12 : group === 'Schlepper' ? 25
      : group === 'Fahrgastschiff' ? ((T ?? 1.6) >= 1.3 ? 110 : 60) : 105),
    beam: B ?? (group === 'Schubverband' ? 11.4 : group === 'Kleinfahrzeug' ? 4 : group === 'Schlepper' ? 8
      : group === 'Fahrgastschiff' ? ((T ?? 1.6) >= 1.3 ? 11.4 : 9) : 11.4),
    dimsKnown: L != null && B != null,
    aw,
    awNote,
  };
}

/** Heckabsunk-Faktor C_H (GBB 5-29) aus dem Verhältnis Tiefgang/Wassertiefe. */
export function sternFactor(T, h) {
  const r = T / h;
  if (r >= 0.7) return 1.3;
  if (r <= 0.4) return 1.5;
  return 1.5 - ((r - 0.4) / 0.3) * 0.2;
}

/** Geschwindigkeitsbeiwert f_cr (GBB 5-57). */
export function fCrit(ratio) {
  if (ratio <= 0.8) return 1;
  if (ratio >= 1.2) return 1.7;
  return 1 + 0.35 * (1 - Math.cos((Math.PI * (ratio - 0.8)) / 0.4));
}

/** Einflussbreite b_E nach BAW. */
/**
 * Formfaktor für die Heckwelle (Rumpfform, nicht im AIS): kurze, tief liegende Schiffe sind meist
 * kastenförmig mit stumpfem Heck und machen eine kurze, steile Welle; lange, schlanke Schiffe
 * (moderne Frachter, Flusskreuzfahrt, lange Schubverbände) eine flachere.
 * Maß: Tiefgang ÷ Länge. Bezug 2,2 % (z. B. 110 m × 2,4 m) = Faktor 1. Vorsichtig begrenzt auf 0,8–1,35,
 * eure Bewertungen justieren über die Lernkorrektur nach.
 */
export function formFactor(T, L) {
  if (!Number.isFinite(T) || !Number.isFinite(L) || L <= 0) return 1;
  const r = T / L, r0 = 0.022;
  return clamp(1 + 0.6 * (r - r0) / r0, 0.8, 1.35);
}

export function influenceWidth(L, B) {
  return 1.6 * (L + 1.75 * B);
}

/** Kritische Schiffsgeschwindigkeit nach Schijf (1D-Kanaltheorie). */
export function criticalSpeed(n, hm) {
  const x = clamp(1 - 1 / n, -1, 1);
  return Math.sqrt(G * hm) * Math.pow(2 * Math.sin(Math.asin(x) / 3), 1.5);
}

/**
 * Mittlerer Absunk und Rückströmung im äquivalenten Kanal.
 * Kontinuität:  v_S · A = (v_S + v_r) · (A − A_M − b · Δh)
 * Bernoulli:    Δh = ξ1 · ((v_S + v_r)² − v_S²) / 2g
 */
export function drawdown(vS, A, AM, b, vKrit) {
  const ratio = vS / vKrit;
  const xi = clamp(1.4 - 0.4 * ratio, 1.0, 1.4);
  let vr = (vS * AM) / (A - AM);
  let dh = 0;
  for (let i = 0; i < 60; i++) {
    dh = (xi * ((vS + vr) ** 2 - vS ** 2)) / (2 * G);
    const free = A - AM - b * dh;
    if (free <= AM * 0.05) return { dh, vr, xi, converged: false };
    const next = (vS * A) / free - vS;
    if (Math.abs(next - vr) < 1e-5) { vr = next; break; }
    vr = next;
  }
  dh = (xi * ((vS + vr) ** 2 - vS ** 2)) / (2 * G);
  return { dh, vr, xi, converged: true };
}

/** Wellenzahl aus der Dispersionsrelation (Newton). */
function waveNumber(T, d) {
  const w = (2 * Math.PI) / T;
  let k = (w * w) / G;
  for (let i = 0; i < 30; i++) {
    const t = Math.tanh(k * d);
    const f = G * k * t - w * w;
    const df = G * t + G * k * d * (1 - t * t);
    k -= f / df;
  }
  return k;
}
/** Gruppengeschwindigkeit einer Welle der Periode T in Tiefe d. */
function groupSpeed(T, d) {
  const k = waveNumber(T, d);
  const c = (2 * Math.PI) / T / k;
  const n = 0.5 * (1 + (2 * k * d) / Math.sinh(2 * k * d));
  return n * c;
}
/** Shoaling-Koeffizient von Tiefe d1 nach d2 (lineare Wellentheorie). */
export function shoaling(T, d1, d2) {
  if (d2 >= d1 || d2 <= 0.05) return 1;
  return clamp(Math.sqrt(groupSpeed(T, d1) / groupSpeed(T, d2)), 0.85, 2);
}

export function rateWave(h, ratings) {
  for (const r of ratings) if (h >= r.minHeight_m) return r;
  return ratings[ratings.length - 1];
}

/** Winkel der Interferenzlinie zur Fahrtrichtung (Kelvin 19,5°, nahe v_krit breiter). */
export function cuspAngleDeg(ratio) {
  if (ratio <= 0.7) return 19.47;
  return Math.min(60, 19.47 + ((ratio - 0.7) / 0.3) * (60 - 19.47));
}

/**
 * Reine Hydraulik: Wellenhöhen am Spot für ein Schiff mit gegebener
 * Geschwindigkeit durchs Wasser und Lage im Querprofil. Ohne Kalibrierung.
 *
 * @param p.vS         Geschwindigkeit durchs Wasser [m/s]
 * @param p.shipCenter Abstand Schiffsmitte zur Flussachse [m]
 * @param p.spotOffset Abstand Spot zur Flussachse [m]
 * @param p.L, p.B, p.T Schiffsabmessungen [m]
 * @param p.aw         Sekundärwellenbeiwert A_W
 */
export function waveAtSpot(p, profile, gaugeCm, m) {
  const { vS, shipCenter, spotOffset, L, B, aw } = p;

  // Äquivalenter Kanal um das Schiff
  const bE = influenceWidth(L, B);
  const band = profile.section(shipCenter - bE / 2, shipCenter + bE / 2, gaugeCm);
  const hShip = Math.max(0.8, profile.depthAt(shipCenter, gaugeCm));
  const T = Math.min(p.T, 0.85 * hShip); // Schiff kann nicht tiefer gehen als das Wasser
  const AM = B * T;
  const A = Math.max(band.area, AM * 2.5);
  const n = A / AM;
  const hm = Math.max(0.8, band.meanDepth || hShip);
  const vKrit = criticalSpeed(n, hm);

  // Schiffe fahren in der Praxis nicht schneller als ~97 % von v_krit
  const ratioRaw = vS / vKrit;
  const v = Math.min(vS, m.maxCritRatio * vKrit);
  const ratio = v / vKrit;

  // ---- Primärwellen
  // Gleitende/schnelle Kleinfahrzeuge erzeugen kaum Absunk – dort nur Sekundärwellen.
  const dd = p.noPrimary ? { dh: 0, vr: 0, xi: 1, converged: true } : drawdown(v, A, AM, band.width || bE, vKrit);
  const lateralCenter = Math.abs(spotOffset - shipCenter);
  const halfBand = Math.max(B, (band.width || bE) / 2);
  // innerhalb der Einflussbreite voller Absunk, außerhalb Abklingen ~ Abstand^-1/2
  const decay = lateralCenter <= halfBand ? 1 : Math.sqrt(halfBand / lateralCenter);
  const dhSpot = dd.dh * decay;
  const cH = sternFactor(T, hShip);
  const heckDeep = cH * dhSpot;

  // ---- Sekundärwellen
  const uPrime = Math.max(m.minPassingDistance_m, lateralCenter - B / 2);
  const fcr = fCrit(ratio);
  let sekDeep = aw * fcr * Math.pow((v * v) / G, 4 / 3) * Math.pow(uPrime, -1 / 3);
  // Steilheitsgrenze: Divergierende Wellen (θ ≈ 35°) haben λ = 2π (v·cos35°)² / g
  const lambdaSek = (2 * Math.PI * (v * Math.cos(35 * RAD)) ** 2) / G;
  sekDeep = Math.min(sekDeep, lambdaSek / 7);

  // ---- Perioden
  const periodSek = 0.816 * ((2 * Math.PI * v) / G);
  const periodHeck = (2 * Math.PI * v) / G; // Heckquerwelle: λ_q = 2π v²/g
  const lambdaHeck = (2 * Math.PI * v * v) / G;

  // ---- Aufsteilen und Brechen am Spot
  const dSpot = profile.depthAt(spotOffset, gaugeCm);
  const dRef = Math.max(hShip, 0.5);
  const ksSek = dSpot > 0.05 ? shoaling(periodSek, dRef, dSpot) : 1;
  const ksHeck = dSpot > 0.05 && dSpot < dRef ? clamp(Math.pow(dRef / dSpot, 0.25), 1, 1.6) : 1; // Green
  const sek = sekDeep * ksSek;
  const form = p.form ?? 1;
  const heck = heckDeep * ksHeck * form;
  let total = Math.max(sek, heck + 0.5 * sek);
  const breakLimit = dSpot > 0.05 ? 0.78 * dSpot : Infinity;
  const broken = total > breakLimit;
  total = Math.min(total, breakLimit);

  return {
    total,
    heck: Math.min(heck, breakLimit),
    sek: Math.min(sek, breakLimit),
    broken,
    periodSek,
    periodHeck,
    lambdaHeck,
    drawdownShip: dd.dh,
    drawdownSpot: dhSpot,
    returnCurrent: dd.vr,
    converged: dd.converged,
    xi: dd.xi,
    cH,
    fcr,
    uPrime,
    lateralCenter,
    bE,
    A,
    AM,
    n,
    hm,
    hShip,
    dSpot,
    vKrit,
    ratio,
    ratioRaw,
    speedCapped: ratioRaw > m.maxCritRatio,
    v,
    ksSek,
    ksHeck,
    T,
    form,
  };
}

/** Bewertung einer Welle zum Mitsurfen (0 = nichts … 4 = sehr gut). */
export function rideRating(height, speedKmh, w) {
  const fh = clamp((height - w.minHeight_m) / (w.goodHeight_m - w.minHeight_m), 0, 1.4);
  const fs = clamp((speedKmh - w.foilMinSpeed_kmh) / (w.foilGoodSpeed_kmh - w.foilMinSpeed_kmh), 0, 1);
  const score = speedKmh < w.foilMinSpeed_kmh - 1 ? fh * 0.15 : fh * (0.35 + 0.65 * fs);
  const level = score >= 1.0 ? 4 : score >= 0.7 ? 3 : score >= 0.4 ? 2 : score >= 0.15 ? 1 : 0;
  const label = ['kaum surfbar', 'knapp', 'surfbar', 'gut', 'sehr gut'][level];
  return { score: Number(score.toFixed(2)), level, label };
}

/**
 * Welle zum Mitsurfen: Höhen in verschiedenen Abständen zur Bordwand und
 * Geschwindigkeit der Wellen gegenüber dem Wasser, für jedes Querprofil im
 * Revier. Das Schiff behält seine relative Lage in der Fahrrinne bei.
 */
export function wakeForecast({ stw, center, cls, posKm }, profiles, gaugeCm, m, wc) {
  const here = profiles.at(posKm);
  const fwMid = (here.fairway.von_m + here.fairway.bis_m) / 2;
  const fwHalf = (here.fairway.bis_m - here.fairway.von_m) / 2;
  const laneFrac = clamp((center - fwMid) / fwHalf, -1.2, 1.2);
  const stations = [];
  for (const sec of profiles.sections) {
    const mid = (sec.fairway.von_m + sec.fairway.bis_m) / 2;
    const half = (sec.fairway.bis_m - sec.fairway.von_m) / 2;
    const c = mid + laneFrac * half;
    // Seite mit mehr Wasser zum Ufer hin
    const roomLeft = c - cls.beam / 2 - sec.left;
    const roomRight = sec.right - (c + cls.beam / 2);
    const side = roomRight >= roomLeft ? 1 : -1;
    const room = Math.max(roomLeft, roomRight);
    let vInfo = null;
    const heights = wc.distances_m.map((d) => {
      if (d > room - 5) return { d, total: null };
      const spotOffset = c + side * (cls.beam / 2 + d);
      const form = cls.dimsKnown && cls.group !== 'Kleinfahrzeug' ? formFactor(cls.draughtUsed, cls.length) : 1;
      const w = waveAtSpot({ vS: stw, shipCenter: c, spotOffset, L: cls.length, B: cls.beam, T: cls.draughtUsed, aw: cls.aw, noPrimary: cls.group === 'Kleinfahrzeug', form }, sec, gaugeCm, m);
      vInfo = vInfo ?? w;
      return { d, total: w.total, heck: w.heck, sek: w.sek, depth: w.dSpot };
    });
    if (!vInfo) continue;
    stations.push({ km: sec.riverKm, side: side > 0 ? 'rechts' : 'links', room: Math.round(room), shipOffset: Math.round(c), heights, v: vInfo.v, vKrit: vInfo.vKrit, ratio: vInfo.ratio });
  }
  if (!stations.length) return null;
  // Mittel über das Revier je Abstand
  const mean = wc.distances_m.map((d, i) => {
    const xs = stations.map((s) => s.heights[i]).filter((h) => h.total != null);
    if (!xs.length) return { d, total: null, heck: null, sek: null };
    const avg = (k) => xs.reduce((a, h) => a + h[k], 0) / xs.length;
    return { d, total: avg('total'), heck: avg('heck'), sek: avg('sek'), min: Math.min(...xs.map((h) => h.total)), max: Math.max(...xs.map((h) => h.total)) };
  });
  const v = stations.reduce((a, s) => a + s.v, 0) / stations.length;
  const ref = (d) => mean.find((x) => x.d === d)?.total;
  const best = [...stations].sort((a, b) => (b.heights[1]?.total ?? 0) - (a.heights[1]?.total ?? 0))[0];
  return {
    mean,
    stations,
    bestKm: best.km,
    heckSpeed_kmh: v * 3.6,
    bugSpeed_kmh: 0.816 * v * 3.6,
    heckWavelength_m: (2 * Math.PI * v * v) / G,
    bugWavelength_m: (2 * Math.PI * (0.816 * v) ** 2) / G,
    heckPeriod_s: (2 * Math.PI * v) / G,
    ref,
  };
}

/** Wellenhöhe in einem bestimmten Abstand (linear zwischen den Stützstellen). */
export function interpolateDistance(points, d) {
  const xs = points.filter((p) => p.total != null);
  if (!xs.length) return null;
  if (d <= xs[0].d) return xs[0].total;
  for (let i = 1; i < xs.length; i++) {
    if (d <= xs[i].d) {
      const a = xs[i - 1], b = xs[i];
      return a.total + ((d - a.d) / (b.d - a.d)) * (b.total - a.total);
    }
  }
  return xs[xs.length - 1].total;
}

/** Lage der Schiffsmitte quer zum Fluss aus der Antennenposition. */
export function shipCenterOffset(antennaOffset, dir, dims) {
  if (!dims || dims.toPort == null || dims.toStarboard == null) return antennaOffset;
  const shift = (dims.toStarboard - dims.toPort) / 2; // Mitte liegt Richtung Steuerbord, wenn Antenne backbords sitzt
  // Talfahrt: Steuerbord = rechtes Ufer (+), Bergfahrt: Steuerbord = linkes Ufer (−)
  return antennaOffset + (dir === 'downstream' ? shift : -shift);
}

/**
 * Hauptberechnung für ein Schiff.
 * @param vessel   Zustand aus dem VesselStore
 * @param spot     {station, offset} Projektion des Spots auf die Flussachse
 * @param env      {gaugeCm, dischargeM3s}
 * @param ctx      {profile, calibrate(key) → {factor, n, sigma, level}}
 * @param m        config.model
 */
export function forecastVessel(vessel, spot, env, ctx, m, now = Date.now()) {
  const out = { mmsi: vessel.mmsi, excluded: null };
  const pos = vessel.position;
  if (!pos) return { ...out, excluded: 'keine Position' };

  const ageSec = (now - pos.t) / 1000;
  if (ageSec > m.staleAfterSec) return { ...out, excluded: 'Position veraltet' };
  if ([1, 5, 6].includes(pos.navStatus)) return { ...out, excluded: 'liegt vor Anker / festgemacht' };
  if (Math.abs(pos.offset) > m.maxOffsetFromAxis_m) return { ...out, excluded: 'außerhalb des Fahrwassers (Hafen?)' };

  // Geschwindigkeit entlang des Flusses: aus der Spur der letzten Minuten,
  // sonst aus Fahrt über Grund und Kurs.
  const track0 = vessel.alongTrackSpeed; // m/s, + = stromab (letzte 15 min)
  let dir = directionOf(pos.cog, pos.flowBearing);
  if (track0 && Math.abs(track0.v) > 0.3 && track0.spanSec >= 60) dir = track0.v > 0 ? 'downstream' : 'upstream';
  // Tempo glätten: je weiter das Schiff noch weg ist, desto länger das Zeitfenster (15–60 min).
  const distToSpot = Math.abs(spot.station - pos.station);
  const windowSec = smoothingWindowSec(distToSpot);
  const sm = smoothedMotion(vessel.history, windowSec);
  const track = sm?.track && sm.track.spanSec >= 60 ? sm.track : track0;
  let sog = (sm?.sogMedianKnots ?? pos.sogKnots ?? 0) * KN;
  let along;
  if (track && Math.abs(track.v) > 0.3 && track.spanSec >= 60 && (track.v > 0) === (dir === 'downstream')) {
    along = Math.abs(track.v);
    sog = Math.max(sog * 0.5, along); // SOG kann in Kurven größer sein als die Flussprojektion
  } else {
    along = Math.abs(sog * Math.cos(angleDiff(pos.cog ?? 0, pos.flowBearing) * RAD));
  }
  const speedSmoothing = { windowMin: Math.round(windowSec / 60), spanMin: Math.round((track?.spanSec ?? 0) / 60), samples: sm?.samples ?? 1 };
  if (sog < m.minSpeedKnots * KN || along < 0.3) return { ...out, excluded: 'fährt nicht' };
  if (dir !== 'upstream' && dir !== 'downstream') return { ...out, excluded: 'quert den Fluss' };
  if (ctx.directions && !ctx.directions.includes(dir)) return { ...out, excluded: dir === 'downstream' ? 'Talfahrt (ausgeblendet)' : 'Bergfahrt (ausgeblendet)' };

  const cls = classify(vessel, m, ctx.memory);
  const dims = vessel.dims ?? null;
  const sign = dir === 'downstream' ? 1 : -1;

  // Bug und Heck entlang des Flusses (Antenne sitzt toBow hinter dem Bug)
  const toBow = dims?.toBow ?? cls.length * 0.8;
  const toStern = dims?.toStern ?? cls.length * 0.2;
  const bowStation = pos.station + sign * toBow;
  const sternStation = pos.station - sign * toStern;
  const remainingBow = (spot.station - bowStation) * sign; // > 0: Bug kommt noch
  const remainingStern = (spot.station - sternStation) * sign;
  const etaBowSec = remainingBow / along;

  // Zeitfenster im Revier (Rhein-km steigt stromab)
  let revier = null;
  if (ctx.revier) {
    const bowKm = pos.km + (sign * toBow) / 1000;
    const sternKm = pos.km - (sign * toStern) / 1000;
    const entryKm = sign > 0 ? ctx.revier.vonKm : ctx.revier.bisKm;
    const exitKm = sign > 0 ? ctx.revier.bisKm : ctx.revier.vonKm;
    const toEntry = (entryKm - bowKm) * 1000 * sign; // > 0: Bug noch nicht drin
    const toExit = (exitKm - sternKm) * 1000 * sign; // < 0: Heck schon raus
    const t0 = now - ageSec * 1000;
    revier = {
      entryAt: t0 + Math.max(0, toEntry / along) * 1000,
      exitAt: t0 + (toExit / along) * 1000,
      inside: toEntry <= 0 && toExit > 0,
      entryKm,
      exitKm,
    };
  }
  const spotPassed = remainingStern < -m.keepAfterPass_m;
  const revierPassed = !revier || revier.exitAt < now - 60000;
  if (spotPassed && revierPassed) return { ...out, excluded: 'schon vorbei' };
  const soonest = Math.min(etaBowSec, revier ? (revier.entryAt - now) / 1000 : Infinity);
  if (soonest > m.horizonMin * 60) return { ...out, excluded: 'zu weit weg' };

  // Umweltbedingungen (Querprofil am Spot)
  const profile = ctx.profiles.at(spot.km);
  const current = currentSpeed(env, profile, m);
  let stw = Math.max(0.3, dir === 'upstream' ? sog + current : sog - current);
  // Weit vor dem Revier: übliches Tempo dieses Schiffs im Revier (aus früheren Fahrten) einmischen.
  // Je öfter gesehen, desto mehr zählt es (1 Fahrt: ½, 3 Fahrten: ¾, höchstens 80 %).
  let stwSource = 'jetzt';
  const typ = vessel.typicalStw;
  const farM = m.typicalStwFromM ?? 3000;
  if (typ?.n && typ.stwKnots > 1 && dir === 'upstream' && remainingBow > farM) {
    const wTyp = Math.min(0.8, typ.n / (typ.n + 1));
    // Übergang: ab 3 km vor dem Spot voll, darunter langsam wieder das aktuelle Tempo
    const fade = Math.min(1, (remainingBow - farM) / farM + 0.5);
    const w = wTyp * Math.min(1, fade);
    stw = (1 - w) * stw + w * typ.stwKnots * KN;
    stwSource = { n: typ.n, weight: Number(w.toFixed(2)), typicalKnots: Number(typ.stwKnots.toFixed(1)) };
  }

  // Lage quer zum Fluss: Schiffe halten auf dem Rhein meist ihre Seite.
  const center = shipCenterOffset(pos.offset, dir, dims);
  const w = waveAtSpot(
    { vS: stw, shipCenter: center, spotOffset: spot.offset, L: cls.length, B: cls.beam, T: cls.draughtUsed, aw: cls.aw, noPrimary: cls.group === 'Kleinfahrzeug' },
    profile, env.gaugeCm, m,
  );

  // Kalibrierung aus dem Wellen-Logbuch
  const key = { group: cls.group, direction: dir, load: cls.loadClass };
  const cal = ctx.calibrate ? ctx.calibrate(key) : { factor: 1, n: 0, sigma: m.defaultSigma, level: 'keine' };
  const factor = cal.factor * m.calibration;
  const height = w.total * factor;
  const sigma = cal.sigma ?? m.defaultSigma;

  // Welle zum Mitsurfen im Revier
  let wake = null;
  if (ctx.wake) {
    const wf = wakeForecast({ stw, center, cls, posKm: pos.km }, ctx.profiles, env.gaugeCm, m, ctx.wake);
    if (wf) {
      const showH = (d) => { const h = interpolateDistance(wf.mean, d); return h == null ? null : r2(h * factor); };
      const rideD = ctx.wake.showDistances_m;
      const refH = (showH(rideD[0]) ?? 0) * 0.5 + (showH(rideD[1]) ?? showH(rideD[0]) ?? 0) * 0.5;
      const rr = rideRating(refH, wf.heckSpeed_kmh, ctx.wake);
      wake = {
        heights: rideD.map((d) => ({ d, h: showH(d), heck: (() => { const x = wf.mean.find((p) => p.d === d); return x?.heck == null ? null : r2(x.heck * factor); })(), sek: (() => { const x = wf.mean.find((p) => p.d === d); return x?.sek == null ? null : r2(x.sek * factor); })() })),
        raw: wf.mean.map((p) => ({ d: p.d, total: p.total == null ? null : Number(p.total.toFixed(3)) })),
        heckSpeed_kmh: Number(wf.heckSpeed_kmh.toFixed(1)),
        formFactor: Number((cls.dimsKnown && cls.group !== 'Kleinfahrzeug' ? formFactor(cls.draughtUsed, cls.length) : 1).toFixed(2)),
        bugSpeed_kmh: Number(wf.bugSpeed_kmh.toFixed(1)),
        heckWavelength_m: Math.round(wf.heckWavelength_m),
        bugWavelength_m: Math.round(wf.bugWavelength_m),
        heckPeriod_s: Number(wf.heckPeriod_s.toFixed(1)),
        bestKm: wf.bestKm,
        stations: wf.stations.map((st) => ({ km: st.km, side: st.side, room: st.room, h: st.heights.map((x) => (x.total == null ? null : r2(x.total * factor))) })),
        rating: rr.label,
        ratingLevel: rr.level,
        score: rr.score,
        // Rechnung in Punkte 0–10 umgerechnet (Höhe + Wellentempo); eure Bewertungen verfeinern das
        // Kennzahl für die Rangliste; die Punkte 0–10 vergibt die PointScale relativ zu allen Schiffen
        rawScore: Number(rideScore(refH, wf.heckSpeed_kmh).toFixed(4)),
        modelPoints: Math.round(clamp((rr.score / 1.4) * 9, 0, 10) * 10) / 10, // nur Rückfall ohne Skala
      };
    }
  }

  // Zeitpunkte
  const passBowAt = now + etaBowSec * 1000 - ageSec * 1000;
  const passSternAt = now + (remainingStern / along) * 1000 - ageSec * 1000;
  const theta = cuspAngleDeg(w.ratio);
  const lagSek = w.lateralCenter / Math.tan(theta * RAD) / sog; // Interferenzwelle läuft schräg nach hinten
  const sekAt = passBowAt + lagSek * 1000;
  // Heckwelle: die Heckquerwelle reicht über die ganze Einflussbreite und
  // rollt am Spot an, wenn das Heck querab ist.
  const heckAt = passSternAt;
  const heckDominates = w.heck > 0.25 * w.sek;
  const waveAt = heckDominates ? heckAt : sekAt;
  const etaUncertaintySec = Math.max(60, Math.abs(etaBowSec) * m.etaUncertaintyFraction);

  const rating = rateWave(height, m.ratings);
  const confidenceScore = (cls.draughtKnown ? 1 : 0) + (cls.dimsKnown ? 1 : 0) + (cal.n >= 3 ? 1 : 0) + (w.ratioRaw < 0.9 ? 1 : 0);

  return {
    ...out,
    name: vessel.name || `MMSI ${vessel.mmsi}`,
    mmsi: vessel.mmsi,
    lat: pos.lat,
    lon: pos.lon,
    cog: pos.cog,
    direction: dir,
    category: cls.group,
    loadClass: cls.loadClass,
    length: vessel.length ?? null,
    beam: vessel.beam ?? null,
    draught: vessel.draught ?? null,
    loadRatio: cls.load == null ? null : r2(cls.load),
    loadKnown: cls.loadKnown,
    cargoTonnes: cls.cargoTonnes,
    draughtEmpty_m: cls.draughtEmpty,
    draughtFull_m: cls.draughtFull,
    draughtFromMemory: cls.draughtFromMemory,
    draughtRejected: cls.draughtRejected,
    shipType: vessel.shipType ?? null,
    destination: vessel.destination ?? null,
    sogKnots: Number((sog / KN).toFixed(1)),
    speedSmoothing,
    speedThroughWaterKnots: Number((stw / KN).toFixed(1)),
    stwSource,
    current_ms: r2(current),
    distanceAlongRiver_m: Math.round(remainingBow),
    riverKm: Number(pos.km.toFixed(2)),
    shipOffset_m: Math.round(center),
    lateralDistance_m: Math.round(w.uPrime),
    positionAgeSec: Math.round(ageSec),
    passAt: new Date(passBowAt).toISOString(),
    sternPassAt: new Date(passSternAt).toISOString(),
    secondaryAt: new Date(sekAt).toISOString(),
    heckAt: new Date(heckAt).toISOString(),
    waveAt: new Date(waveAt).toISOString(),
    waveLagSec: Math.round((waveAt - passBowAt) / 1000),
    etaUncertaintySec: Math.round(etaUncertaintySec),
    waveHeight_m: r2(height),
    waveRange_m: [r2(height * Math.exp(-sigma)), r2(height * Math.exp(sigma))],
    heckWave_m: r2(w.heck * factor),
    secondaryWave_m: r2(w.sek * factor),
    rawHeight_m: Number(w.total.toFixed(3)),
    wavePeriod_s: Number((heckDominates ? w.periodHeck : w.periodSek).toFixed(1)),
    mainComponent: heckDominates ? 'heck' : 'sekundaer',
    heckPeriod_s: Number(w.periodHeck.toFixed(1)),
    secondaryPeriod_s: Number(w.periodSek.toFixed(1)),
    heckWavelength_m: Math.round(w.lambdaHeck),
    broken: w.broken,
    physics: {
      vKrit_kmh: Number((w.vKrit * 3.6).toFixed(1)),
      critRatio: r2(w.ratioRaw),
      speedCapped: w.speedCapped,
      n: Number(w.n.toFixed(1)),
      influenceWidth_m: Math.round(w.bE),
      meanDepth_m: r2(w.hm),
      depthAtShip_m: r2(w.hShip),
      depthAtSpot_m: r2(w.dSpot),
      drawdownShip_m: r2(w.drawdownShip),
      drawdownSpot_m: r2(w.drawdownSpot),
      returnCurrent_ms: r2(w.returnCurrent),
      cH: r2(w.cH),
      aw: r2(cls.aw),
      awNote: cls.awNote,
      fcr: r2(w.fcr),
      shoalingSek: r2(w.ksSek),
      draughtUsed_m: r2(w.T),
      draughtAssumed: !cls.draughtKnown,
    },
    calibration: { key: `${key.group} · ${dir === 'upstream' ? 'Berg' : 'Tal'} · ${key.load}`, factor: r2(factor), n: cal.n, level: cal.level },
    spotPassed,
    revier: revier ? { entryAt: new Date(revier.entryAt).toISOString(), exitAt: new Date(revier.exitAt).toISOString(), inside: revier.inside, entryKm: revier.entryKm, exitKm: revier.exitKm } : null,
    wake,
    rating: rating.label,
    ratingLevel: rating.level,
    confidence: confidenceScore >= 4 ? 'hoch' : confidenceScore >= 2 ? 'mittel' : 'niedrig',
  };
}

export function environmentSummary(env, profile, spot, m) {
  const current = currentSpeed(env, profile, m);
  const full = profile.full(env.gaugeCm);
  return {
    depth_m: r2(profile.depthAt(0, env.gaugeCm)),
    meanDepth_m: r2(full.meanDepth),
    width_m: Math.round(full.width),
    area_m2: Math.round(full.area),
    spotDepth_m: r2(profile.depthAt(spot.offset, env.gaugeCm)),
    spotZone: profile.zoneAt(spot.offset),
    current_ms: r2(current),
    current_kmh: Number((current * 3.6).toFixed(1)),
  };
}
