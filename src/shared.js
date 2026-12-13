// Gemeinsame Bewertungen: Jede Bewertung geht in die Google-Tabelle (Apps-Script-Web-App),
// und jedes Gerät holt sich von dort alle Bewertungen der anderen.
// Ohne Netz wird gesammelt und später nachgeschickt.

const PENDING_KEY = 'bewertungen-ausstehend';
const DEVICE_KEY = 'geraet';

export class SharedRatings {
  constructor({ url, ratings, storage, pullMinutes = 5 }) {
    this.url = url;
    this.ratings = ratings;
    this.storage = storage;
    this.pullMs = pullMinutes * 60000;
    this.pending = storage?.read(PENDING_KEY)?.ops ?? [];
    let dev = storage?.read(DEVICE_KEY)?.id;
    if (!dev) {
      dev = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      storage?.write(DEVICE_KEY, { id: dev });
      // Bewertungen von vor dem Abgleich einmal hochladen
      for (const e of ratings.entries) this.pending.push({ op: 'upsert', entry: { ...e, device: e.device ?? dev } });
    }
    this.device = dev;
    this.status = { state: 'idle', lastPull: null, lastPush: null, total: ratings.entries.length, devices: null, error: null };
    ratings.onChange = (op, entry) => {
      if (op === 'upsert') { entry.device ??= this.device; this.queue({ op, entry: { ...entry } }); }
      else this.queue({ op, id: entry.id });
    };
    this.savePending();
  }

  queue(op) {
    // ältere Einträge zur selben Bewertung ersetzen
    const id = op.entry?.id ?? op.id;
    this.pending = this.pending.filter((o) => (o.entry?.id ?? o.id) !== id);
    this.pending.push(op);
    this.savePending();
    this.push();
  }

  savePending() { this.storage?.write(PENDING_KEY, { ops: this.pending }); }

  async push() {
    if (!this.pending.length || this.pushing) return;
    this.pushing = true;
    const ops = this.pending.slice(0, 50);
    try {
      const res = await fetch(this.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ device: this.device, ops }) });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error || 'Speichern fehlgeschlagen');
      this.pending = this.pending.filter((o) => !ops.includes(o));
      this.savePending();
      this.status = { ...this.status, lastPush: new Date().toISOString(), error: null };
    } catch (e) {
      this.status = { ...this.status, error: String(e.message ?? e) };
    } finally {
      this.pushing = false;
    }
    if (this.pending.length && !this.status.error) this.push();
  }

  async pull() {
    try {
      const res = await fetch(`${this.url}?action=bewertungen&t=${Date.now()}`);
      const j = await res.json();
      if (!Array.isArray(j.entries)) throw new Error(j.error || 'keine Bewertungen erhalten');
      // Server ist maßgeblich; noch nicht verschickte eigene Änderungen kommen obendrauf
      const byId = new Map(j.entries.map((e) => [e.id, e]));
      for (const o of this.pending) {
        if (o.op === 'upsert') byId.set(o.entry.id, o.entry);
        else byId.delete(o.id);
      }
      this.ratings.setAll([...byId.values()]);
      this.status = { ...this.status, state: 'ok', lastPull: new Date().toISOString(), total: this.ratings.entries.length, devices: j.devices ?? null, error: null };
    } catch (e) {
      this.status = { ...this.status, state: 'error', error: String(e.message ?? e) };
    }
  }

  async sync() {
    await this.push();
    await this.pull();
  }

  start() {
    this.sync();
    setInterval(() => this.sync(), this.pullMs).unref?.();
  }
}
