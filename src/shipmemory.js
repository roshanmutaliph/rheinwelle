// Schiffsgedächtnis: merkt sich für jedes Schiff (MMSI) über Wochen den
// kleinsten und größten gemeldeten Tiefgang. Bei Schiffen, die öfter
// vorbeikommen, weiß die App dann, wie tief genau DIESES Schiff leer und
// voll abgeladen geht – genauer als jeder Durchschnittswert.


export class ShipMemory {
  constructor({ storage = null, key = 'schiffe', minDraught_m = 0.8, maxDraught_m = 4.5 } = {}) {
    this.storage = storage;
    this.key = key;
    this.minD = minDraught_m;
    this.maxD = maxDraught_m;
    this.ships = new Map();
    this.dirty = false;
    const j = storage?.read(key);
    for (const [k, v] of Object.entries(j?.ships ?? {})) this.ships.set(k, v);
  }

  /** Ist der gemeldete Tiefgang auf dem Rhein möglich? */
  plausible(draught) {
    return draught != null && draught >= this.minD && draught <= this.maxD;
  }

  observe(vessel, now = Date.now()) {
    if (!vessel?.mmsi || !this.plausible(vessel.draught)) return;
    const k = vessel.mmsi;
    const s = this.ships.get(k) ?? { name: vessel.name ?? null, min: vessel.draught, max: vessel.draught, values: [], firstSeen: now };
    s.name = vessel.name ?? s.name;
    s.length = vessel.length ?? s.length ?? null;
    s.beam = vessel.beam ?? s.beam ?? null;
    s.lastSeen = now;
    const d = Math.round(vessel.draught * 10) / 10;
    if (s.last !== d) {
      s.values = [...(s.values ?? []), { d, t: now }].slice(-40);
      s.last = d;
      s.min = Math.min(s.min, d);
      s.max = Math.max(s.max, d);
      this.dirty = true;
    }
    this.ships.set(k, s);
  }

  get(mmsi) {
    return this.ships.get(mmsi) ?? null;
  }

  save() {
    if (!this.storage || !this.dirty) return;
    // nur Schiffe der letzten 400 Tage behalten
    const cutoff = Date.now() - 400 * 86400000;
    for (const [k, s] of this.ships) if ((s.lastSeen ?? 0) < cutoff) this.ships.delete(k);
    this.storage.write(this.key, { version: 1, ships: Object.fromEntries(this.ships) });
    this.dirty = false;
  }

  get size() {
    return this.ships.size;
  }
}
