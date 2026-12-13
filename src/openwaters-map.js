// Umwandlung der Open-Waters-Daten (/v1/vessels) in Nachrichten für den VesselStore.
// Eigenes Modul, damit der App-Kern es ohne die Netzwerk-Provider nutzen kann.

/** GeoJSON-Feature aus /v1/vessels -> Nachrichten für den VesselStore. */
export function mapOpenWatersFeature(f) {
  const p = f.properties ?? {};
  const mmsi = String(p.mmsi ?? '').padStart(9, '0');
  if (!p.mmsi) return [];
  const out = [{
    kind: 'static', mmsi,
    name: p.name?.trim() || undefined,
    shipType: p.type ?? undefined,
    toBow: p.to_bow, toStern: p.to_stern, toPort: p.to_port, toStarboard: p.to_starboard,
    draught: p.draught,
    destination: p.destination?.trim() || undefined,
  }];
  if (out[0].toBow == null && p.length) { out[0].toBow = p.length; out[0].toStern = 0; }
  if (out[0].toPort == null && p.beam) { out[0].toPort = p.beam; out[0].toStarboard = 0; }
  const [lon, lat] = f.geometry?.coordinates ?? [];
  if (lat != null && lon != null && p.seen) {
    out.push({
      kind: 'position', mmsi, lat, lon,
      sogKnots: p.sog ?? null, cog: p.cog ?? null, heading: p.heading ?? null,
      navStatus: p.nav_status ?? null,
      t: Date.parse(p.seen),
    });
  }
  return out;
}

