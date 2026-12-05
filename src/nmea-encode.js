// AIS-Encoder (Gegenstück zu nmea.js). Wird vom Demo-Modus und den Tests
// benutzt, damit simulierte Schiffe exakt denselben Weg nehmen wie echte
// Funkdaten eines Empfängers.

const CHARS = '@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_ !"#$%&\'()*+,-./0123456789:;<=>?';

class Bits {
  constructor() {
    this.b = [];
  }
  u(value, len) {
    let v = Math.round(value);
    if (v < 0) v += 2 ** len; // Zweierkomplement
    for (let i = len - 1; i >= 0; i--) this.b.push(Math.floor(v / 2 ** i) % 2);
    return this;
  }
  t(str, len) {
    const s = (str ?? '').toUpperCase().padEnd(len / 6, '@').slice(0, len / 6);
    for (const ch of s) {
      const idx = CHARS.indexOf(ch);
      this.u(idx < 0 ? 0 : idx, 6);
    }
    return this;
  }
  payload() {
    const bits = [...this.b];
    const fill = (6 - (bits.length % 6)) % 6;
    for (let i = 0; i < fill; i++) bits.push(0);
    let out = '';
    for (let i = 0; i < bits.length; i += 6) {
      let v = 0;
      for (let j = 0; j < 6; j++) v = v * 2 + bits[i + j];
      out += String.fromCharCode(v < 40 ? v + 48 : v + 56);
    }
    return { payload: out, fill };
  }
}

function wrap(payload, fill, { total = 1, num = 1, seq = '', channel = 'A' } = {}) {
  const body = `AIVDM,${total},${num},${seq},${channel},${payload},${fill}`;
  let cs = 0;
  for (const ch of body) cs ^= ch.charCodeAt(0);
  return `!${body}*${cs.toString(16).toUpperCase().padStart(2, '0')}`;
}

export function encodePosition({ mmsi, navStatus = 0, sogKnots, lat, lon, cog, heading }) {
  const b = new Bits()
    .u(1, 6).u(0, 2).u(Number(mmsi), 30).u(navStatus, 4).u(-128, 8)
    .u(sogKnots == null ? 1023 : Math.min(1022, sogKnots * 10), 10)
    .u(1, 1).u(lon * 600000, 28).u(lat * 600000, 27)
    .u(cog == null ? 3600 : cog * 10, 12).u(heading == null ? 511 : heading, 9)
    .u(new Date().getUTCSeconds(), 6).u(0, 2).u(0, 3).u(0, 1).u(0, 19);
  const { payload, fill } = b.payload();
  return [wrap(payload, fill)];
}

let seqCounter = 0;
export function encodeStatic({ mmsi, name, shipType, toBow, toStern, toPort, toStarboard, draught, destination = '' }) {
  const b = new Bits()
    .u(5, 6).u(0, 2).u(Number(mmsi), 30).u(0, 2).u(0, 30).t('', 42).t(name, 120)
    .u(shipType, 8).u(toBow, 9).u(toStern, 9).u(toPort, 6).u(toStarboard, 6)
    .u(1, 4).u(0, 4).u(0, 5).u(24, 5).u(60, 6).u(Math.round(draught * 10), 8)
    .t(destination, 120).u(0, 1).u(0, 1);
  const { payload, fill } = b.payload();
  seqCounter = (seqCounter % 9) + 1;
  const half = Math.ceil(payload.length / 2);
  return [
    wrap(payload.slice(0, half), 0, { total: 2, num: 1, seq: seqCounter }),
    wrap(payload.slice(half), fill, { total: 2, num: 2, seq: seqCounter }),
  ];
}
