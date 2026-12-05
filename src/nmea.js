// Minimaler AIS-Decoder für NMEA-Sätze (!AIVDM / !AIVDO).
// Unterstützt die Nachrichten, die für die Wellenberechnung nötig sind:
//   1, 2, 3  Positionsbericht Klasse A
//   5        Stamm- und Reisedaten Klasse A (Name, Maße, Tiefgang, Typ)
//   18, 19   Positionsbericht Klasse B (Sportboote)
//   24       Stammdaten Klasse B
// Mehrteilige Sätze (z. B. Nachricht 5) werden zusammengesetzt.

function sixbit(payload) {
  const bits = [];
  for (const ch of payload) {
    let v = ch.charCodeAt(0) - 48;
    if (v > 40) v -= 8;
    for (let i = 5; i >= 0; i--) bits.push((v >> i) & 1);
  }
  return bits;
}

function uint(bits, start, len) {
  let v = 0;
  for (let i = start; i < start + len; i++) v = v * 2 + (bits[i] ?? 0);
  return v;
}

function int(bits, start, len) {
  const v = uint(bits, start, len);
  return bits[start] ? v - 2 ** len : v;
}

const CHARS = '@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_ !"#$%&\'()*+,-./0123456789:;<=>?';
function text(bits, start, len) {
  let s = '';
  for (let i = start; i + 6 <= start + len; i += 6) {
    if (i + 6 > bits.length) break;
    s += CHARS[uint(bits, i, 6)];
  }
  return s.replace(/@+$/, '').replace(/@/g, ' ').trim();
}

function checksumOk(sentence) {
  const star = sentence.lastIndexOf('*');
  if (star < 0) return true; // ohne Prüfsumme tolerieren
  const body = sentence.slice(sentence.indexOf('!') + 1, star);
  let cs = 0;
  for (const ch of body) cs ^= ch.charCodeAt(0);
  return cs === parseInt(sentence.slice(star + 1, star + 3), 16);
}

function decodeLatLon(bits, lonStart, lonLen, latStart, latLen) {
  const lon = int(bits, lonStart, lonLen) / 600000;
  const lat = int(bits, latStart, latLen) / 600000;
  if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return { lat: null, lon: null };
  return { lat, lon };
}

export function decodePayload(payload) {
  const bits = sixbit(payload);
  const type = uint(bits, 0, 6);
  const mmsi = String(uint(bits, 8, 30)).padStart(9, '0');
  if (type >= 1 && type <= 3) {
    const sog = uint(bits, 50, 10);
    const cog = uint(bits, 116, 12);
    const hdg = uint(bits, 128, 9);
    return {
      type,
      kind: 'position',
      mmsi,
      navStatus: uint(bits, 38, 4),
      sogKnots: sog === 1023 ? null : sog / 10,
      ...decodeLatLon(bits, 61, 28, 89, 27),
      cog: cog === 3600 ? null : cog / 10,
      heading: hdg === 511 ? null : hdg,
    };
  }
  if (type === 18 || type === 19) {
    const sog = uint(bits, 46, 10);
    const cog = uint(bits, 112, 12);
    const hdg = uint(bits, 124, 9);
    const out = {
      type,
      kind: 'position',
      mmsi,
      navStatus: null,
      sogKnots: sog === 1023 ? null : sog / 10,
      ...decodeLatLon(bits, 57, 28, 85, 27),
      cog: cog === 3600 ? null : cog / 10,
      heading: hdg === 511 ? null : hdg,
    };
    if (type === 19 && bits.length >= 312) {
      out.name = text(bits, 143, 120);
      out.shipType = uint(bits, 263, 8);
      out.toBow = uint(bits, 271, 9);
      out.toStern = uint(bits, 280, 9);
      out.toPort = uint(bits, 289, 6);
      out.toStarboard = uint(bits, 295, 6);
    }
    return out;
  }
  if (type === 5) {
    return {
      type,
      kind: 'static',
      mmsi,
      name: text(bits, 112, 120),
      shipType: uint(bits, 232, 8),
      toBow: uint(bits, 240, 9),
      toStern: uint(bits, 249, 9),
      toPort: uint(bits, 258, 6),
      toStarboard: uint(bits, 264, 6),
      draught: uint(bits, 294, 8) / 10,
      destination: text(bits, 302, 120),
    };
  }
  if (type === 24) {
    const part = uint(bits, 38, 2);
    if (part === 0) return { type, kind: 'static', mmsi, name: text(bits, 40, 120) };
    return {
      type,
      kind: 'static',
      mmsi,
      shipType: uint(bits, 40, 8),
      toBow: uint(bits, 132, 9),
      toStern: uint(bits, 141, 9),
      toPort: uint(bits, 150, 6),
      toStarboard: uint(bits, 156, 6),
    };
  }
  return { type, kind: 'other', mmsi };
}

/** Zustandsbehafteter Parser, der mehrteilige Sätze zusammensetzt. */
export class NmeaParser {
  constructor() {
    this.pending = new Map();
  }

  /** @returns {object|null} dekodierte Nachricht oder null */
  push(line) {
    const sentence = line.trim();
    const start = sentence.search(/!(AI|AB|BS|SA)VD[MO]/);
    if (start < 0) return null;
    const s = sentence.slice(start);
    if (!checksumOk(s)) return null;
    const fields = s.split('*')[0].split(',');
    if (fields.length < 7) return null;
    const total = Number(fields[1]);
    const num = Number(fields[2]);
    const seq = fields[3];
    const channel = fields[4];
    const payload = fields[5];
    if (total === 1) {
      try {
        return decodePayload(payload);
      } catch {
        return null;
      }
    }
    const key = `${seq}-${channel}`;
    const now = Date.now();
    for (const [k, v] of this.pending) if (now - v.t > 10000) this.pending.delete(k);
    const entry = this.pending.get(key) ?? { parts: [], t: now };
    entry.parts[num - 1] = payload;
    this.pending.set(key, entry);
    if (entry.parts.filter(Boolean).length === total) {
      this.pending.delete(key);
      try {
        return decodePayload(entry.parts.join(''));
      } catch {
        return null;
      }
    }
    return null;
  }
}
