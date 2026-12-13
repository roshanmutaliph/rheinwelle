// Querprofil des Rheins am Spot: Tiefe in Abhängigkeit vom Abstand zur
// Flussachse, bezogen auf den Gleichwertigen Wasserstand (GlW) und auf den
// aktuellen Pegel umgerechnet. Daten: data/querprofile.json (aus der
// Inland ENC der WSV ausgewertet).


export class CrossSection {
  constructor(json) {
    this.name = json.name;
    this.riverKm = json.riverKm ?? null;
    this.source = json.quelle;
    this.glwCm = json.glwCm;
    this.points = [...json.punkte].sort((a, b) => a.offset_m - b.offset_m);
    this.fairway = json.fahrrinne;
    this.notes = json.hinweise ?? [];
    this.left = this.points[0].offset_m;
    this.right = this.points[this.points.length - 1].offset_m;
  }


  /** Tiefe beim GlW an einer Stelle (linear interpoliert), 0 außerhalb. */
  depthAtGlW(offset) {
    const p = this.points;
    if (offset <= p[0].offset_m || offset >= p[p.length - 1].offset_m) return 0;
    for (let i = 1; i < p.length; i++) {
      if (offset <= p[i].offset_m) {
        const a = p[i - 1], b = p[i];
        const f = (offset - a.offset_m) / (b.offset_m - a.offset_m);
        return a.depthAtGlW_m + f * (b.depthAtGlW_m - a.depthAtGlW_m);
      }
    }
    return 0;
  }

  /** Tiefe beim aktuellen Pegel. Über GlW verbreitert sich der Fluss nicht (steile Ufer/Deiche angenommen). */
  depthAt(offset, gaugeCm) {
    const d0 = this.depthAtGlW(offset);
    if (d0 <= 0 && (offset <= this.left || offset >= this.right)) {
      // knapp außerhalb der GlW-Uferlinie: bei höherem Wasser überflutet
      const extra = (gaugeCm - this.glwCm) / 100;
      return extra > 0 && (offset > this.left - 15 && offset < this.right + 15) ? extra * 0.5 : 0;
    }
    return Math.max(0, d0 + (gaugeCm - this.glwCm) / 100);
  }

  zoneAt(offset) {
    let best = null;
    for (const p of this.points) if (!best || Math.abs(p.offset_m - offset) < Math.abs(best.offset_m - offset)) best = p;
    if (offset < this.left || offset > this.right) return 'an Land';
    if (this.fairway && offset >= this.fairway.von_m && offset <= this.fairway.bis_m) return 'Fahrrinne';
    return best?.zone ?? '';
  }

  /** Fläche und Breite des benetzten Querschnitts zwischen zwei Abständen. */
  section(from, to, gaugeCm, step = 2) {
    const a = Math.max(from, this.left), b = Math.min(to, this.right);
    let area = 0, width = 0;
    for (let s = a; s < b; s += step) {
      const ds = Math.min(step, b - s);
      const d = this.depthAt(s + ds / 2, gaugeCm);
      if (d > 0) { area += d * ds; width += ds; }
    }
    return { area, width, meanDepth: width > 0 ? area / width : 0, from: a, to: b };
  }

  full(gaugeCm) {
    return this.section(this.left, this.right, gaugeCm);
  }

  toJSON(gaugeCm) {
    return {
      name: this.name,
      source: this.source,
      fairway: this.fairway,
      notes: this.notes,
      points: this.points.map((p) => ({ offset: p.offset_m, depthGlW: p.depthAtGlW_m, depth: Number(this.depthAt(p.offset_m, gaugeCm).toFixed(2)), zone: p.zone })),
    };
  }
}

/** Mehrere Querprofile entlang des Reviers; je Flusskilometer gilt das nächstgelegene. */
export class RiverProfiles {
  constructor(json) {
    this.source = json.quelle;
    this.glwCm = json.glwCm;
    this.revier = json.revier ?? null;
    const rv = json.revier;
    const inRevier = (km) => !rv || (km >= rv.vonKm - 0.05 && km <= rv.bisKm + 0.05);
    const all = json.profile;
    const within = all.filter((p) => inRevier(p.riverKm));
    this.sections = (within.length ? within : all)
      .map((p) => new CrossSection({ ...p, quelle: json.quelle, glwCm: json.glwCm }))
      .sort((a, b) => a.riverKm - b.riverKm);
  }


  at(km) {
    let best = this.sections[0];
    for (const s of this.sections) if (Math.abs(s.riverKm - km) < Math.abs(best.riverKm - km)) best = s;
    return best;
  }

  get minKm() { return this.sections[0].riverKm; }
  get maxKm() { return this.sections[this.sections.length - 1].riverKm; }
}
