// Geometrie-Hilfen. Für die kurzen Distanzen am Rhein reicht eine lokale
// ebene Projektion (Meter) um einen Bezugspunkt völlig aus.

const R = 6371008.8;
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Lokale Projektion: Grad -> Meter (x = Ost, y = Nord) um einen Ursprung. */
export function makeProjection(lat0, lon0) {
  const kx = (Math.PI / 180) * R * Math.cos(toRad(lat0));
  const ky = (Math.PI / 180) * R;
  return {
    toXY: (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky],
    toLatLon: (x, y) => [lat0 + y / ky, lon0 + x / kx],
  };
}

/** Kurs (Grad, 0 = Nord, im Uhrzeigersinn) eines Vektors in lokalen Metern. */
export function bearingOfVector(dx, dy) {
  return (toDeg(Math.atan2(dx, dy)) + 360) % 360;
}

/** Kleinster Winkelunterschied zweier Kurse (0..180). */
export function angleDiff(a, b) {
  const d = Math.abs(((a - b) % 360 + 360) % 360);
  return d > 180 ? 360 - d : d;
}

export { toRad, toDeg };
