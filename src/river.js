// Flussachse des Rheins als Linie (stromauf -> stromab) mit Stationierung.
// Jede Position (Schiff, Spot) wird auf die Achse projiziert. Daraus ergeben
// sich: Fluss-Station in Metern (entlang des Flusses), seitlicher Abstand zur
// Achse und die lokale Fließrichtung.

import { makeProjection, bearingOfVector } from './geo.js';

export class River {
  /**
   * @param {Array<[number, number]>} latLonPoints Punkte stromauf -> stromab
   * @param {{refLat:number, refLon:number, refKm:number}} kmAnchor
   *   Bekannter Punkt mit offiziellem Rhein-km (z. B. Pegel Köln = km 688,0)
   */
  constructor(latLonPoints, kmAnchor) {
    const [lat0, lon0] = latLonPoints[Math.floor(latLonPoints.length / 2)];
    this.proj = makeProjection(lat0, lon0);
    this.pts = latLonPoints.map(([la, lo]) => this.proj.toXY(la, lo));
    this.cum = [0];
    for (let i = 1; i < this.pts.length; i++) {
      const [x1, y1] = this.pts[i - 1];
      const [x2, y2] = this.pts[i];
      this.cum.push(this.cum[i - 1] + Math.hypot(x2 - x1, y2 - y1));
    }
    this.length = this.cum[this.cum.length - 1];
    this.kmOffset = 0;
    if (kmAnchor) {
      const p = this.project(kmAnchor.refLat, kmAnchor.refLon);
      this.kmOffset = kmAnchor.refKm * 1000 - p.station;
    }
  }


  /**
   * Projiziert eine Position auf die Flussachse.
   * station: Meter entlang der Achse (wächst stromab)
   * offset:  seitlicher Abstand in m (+ = rechts in Fließrichtung, also
   *          rechtes Ufer; - = linkes Ufer)
   * flowBearing: Fließrichtung an dieser Stelle (Grad)
   */
  project(lat, lon) {
    const [px, py] = this.proj.toXY(lat, lon);
    let best = null;
    for (let i = 1; i < this.pts.length; i++) {
      const [ax, ay] = this.pts[i - 1];
      const [bx, by] = this.pts[i];
      const vx = bx - ax;
      const vy = by - ay;
      const len2 = vx * vx + vy * vy;
      let t = ((px - ax) * vx + (py - ay) * vy) / len2;
      t = Math.max(0, Math.min(1, t));
      const qx = ax + t * vx;
      const qy = ay + t * vy;
      const d = Math.hypot(px - qx, py - qy);
      if (!best || d < best.dist) {
        const segLen = Math.sqrt(len2);
        // Vorzeichen: Kreuzprodukt (Segmentrichtung x Punktvektor)
        const cross = vx * (py - ay) - vy * (px - ax);
        best = {
          dist: d,
          station: this.cum[i - 1] + t * segLen,
          offset: cross > 0 ? -d : d, // links von der Fließrichtung = negativ
          flowBearing: bearingOfVector(vx, vy),
        };
      }
    }
    return {
      station: best.station,
      km: (best.station + this.kmOffset) / 1000,
      offset: best.offset,
      distanceToAxis: best.dist,
      flowBearing: best.flowBearing,
    };
  }

  /** Punkt auf der Achse bei gegebener Station (für Demo/Simulation). */
  pointAt(station, offset = 0) {
    const s = Math.max(0, Math.min(this.length, station));
    let i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < s) i++;
    const [ax, ay] = this.pts[i - 1];
    const [bx, by] = this.pts[i];
    const seg = this.cum[i] - this.cum[i - 1];
    const t = seg > 0 ? (s - this.cum[i - 1]) / seg : 0;
    const vx = bx - ax;
    const vy = by - ay;
    const n = Math.hypot(vx, vy) || 1;
    // Normale nach rechts (in Fließrichtung gesehen)
    const nx = vy / n;
    const ny = -vx / n;
    const x = ax + t * vx + nx * offset;
    const y = ay + t * vy + ny * offset;
    const [lat, lon] = this.proj.toLatLon(x, y);
    return { lat, lon, flowBearing: bearingOfVector(vx, vy) };
  }
}
