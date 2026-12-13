// Wie viele Stunden am Tag fährt ein Schiff? Aus seiner AIS-Fahrtspur (Zeitpunkte + Fahrt über Grund).
//
// Auf dem Rhein gibt es drei Betriebsformen: bis 14 h Fahrt am Tag (nur tagsüber),
// bis 18 h, und rund um die Uhr (mit Wechselbesatzung). Welche ein Schiff hat, steht
// nicht im AIS – man sieht es aber an der Spur: Wer nachts ankert, fährt höchstens 18 h.

const MOVING_KN = 1.0; // ab hier „fährt“
const MAX_GAP_MS = 30 * 60000; // längere Lücken in der Spur = keine Daten

const localHour = (t) => Number(new Date(t).toLocaleString('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hour12: false })) % 24;

/**
 * @param times ISO-Zeiten, sog Fahrt über Grund in Knoten (gleiche Länge)
 * @returns {{ hoursPerDay, coveredHours, nightMoving, mode, label }|null}
 */
export function operatingHours(times, sog, { now = Date.now(), windowH = 48 } = {}) {
  if (!Array.isArray(times) || !Array.isArray(sog) || times.length < 10) return null;
  const from = now - windowH * 3600000;
  let moving = 0, covered = 0, night = 0;
  for (let i = 1; i < times.length; i++) {
    const t0 = Date.parse(times[i - 1]), t1 = Date.parse(times[i]);
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0 || t1 < from) continue;
    const dt = t1 - Math.max(t0, from);
    if (dt <= 0 || t1 - t0 > MAX_GAP_MS) continue;
    covered += dt;
    const v = Math.max(sog[i - 1] ?? 0, sog[i] ?? 0);
    if (v >= MOVING_KN) {
      moving += dt;
      const h = localHour(t1);
      if (h >= 0 && h < 4) night += dt; // zwischen 0 und 4 Uhr fährt nur, wer rund um die Uhr fährt
    }
  }
  const coveredHours = covered / 3600000;
  if (coveredHours < 12) return null; // zu wenig Spur
  const hoursPerDay = Math.min(24, (moving / covered) * 24);
  const nightMoving = night > 30 * 60000;
  let mode, label;
  if (hoursPerDay >= 19.5 || (nightMoving && hoursPerDay > 14.5)) { mode = 24; label = 'rund um die Uhr'; }
  else if (hoursPerDay > 14.5) { mode = 18; label = 'bis 18 h am Tag'; }
  else { mode = 14; label = 'tagsüber (bis 14 h)'; }
  return { hoursPerDay: Number(hoursPerDay.toFixed(1)), coveredHours: Number(coveredHours.toFixed(1)), nightMoving, mode, label };
}

/**
 * Ankunft im Revier abschätzen: Strecke / Tempo, dabei Fahrpausen je nach Betriebsform.
 * Ohne bekannte Betriebsform: frühestens rund um die Uhr, spätestens nur tagsüber.
 * @returns {{ earliest, latest, likely }} Zeitpunkte in ms
 */
export function arrivalWindow(distKm, speedKmh, mode, now = Date.now()) {
  const sim = (hoursPerDay) => {
    if (hoursPerDay >= 24) return now + (distKm / speedKmh) * 3600000;
    // Fahrzeiten: 14 h → 6–20 Uhr, 18 h → 5–23 Uhr (Ortszeit)
    const [a, b] = hoursPerDay <= 14 ? [6, 20] : [5, 23];
    let t = now, left = distKm;
    for (let i = 0; i < 24 * 4 * 6 && left > 0; i++) { // höchstens 6 Tage in 15-min-Schritten
      const h = localHour(t);
      if (h >= a && h < b) left -= speedKmh / 4;
      t += 15 * 60000;
    }
    return t;
  };
  const fast = speedKmh * 1.12, slow = speedKmh * 0.88;
  if (mode) {
    const simF = (v) => { const s = speedKmh; speedKmh = v; const r = sim(mode); speedKmh = s; return r; };
    return { earliest: simF(fast), latest: simF(slow), likely: sim(mode) };
  }
  const s0 = speedKmh;
  speedKmh = fast; const earliest = sim(24);
  speedKmh = slow; const latest = sim(14);
  speedKmh = s0; const likely = sim(18);
  return { earliest, latest, likely };
}
