// Sonnenaufgang und -untergang (NOAA-Näherung, auf etwa 1 Minute genau).

const RAD = Math.PI / 180;

/** @returns {{ sunrise: Date|null, sunset: Date|null }} für den Kalendertag von `date` (UTC-Tag) */
export function sunTimes(date, lat, lon) {
  const day0 = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const n = Math.round((day0 - Date.UTC(2000, 0, 1, 12)) / 86400000) + 0.0008;
  const Js = n - lon / 360; // mittlerer Sonnenmittag
  const M = (357.5291 + 0.98560028 * Js) % 360;
  const C = 1.9148 * Math.sin(M * RAD) + 0.02 * Math.sin(2 * M * RAD) + 0.0003 * Math.sin(3 * M * RAD);
  const L = (M + C + 180 + 102.9372) % 360;
  const Jtransit = 2451545 + Js + 0.0053 * Math.sin(M * RAD) - 0.0069 * Math.sin(2 * L * RAD);
  const decl = Math.asin(Math.sin(L * RAD) * Math.sin(23.4397 * RAD));
  const cosH = (Math.sin(-0.833 * RAD) - Math.sin(lat * RAD) * Math.sin(decl)) / (Math.cos(lat * RAD) * Math.cos(decl));
  if (cosH > 1 || cosH < -1) return { sunrise: null, sunset: null };
  const H = Math.acos(cosH) / RAD;
  const toDate = (jd) => new Date((jd - 2440587.5) * 86400000);
  return { sunrise: toDate(Jtransit - H / 360), sunset: toDate(Jtransit + H / 360) };
}
