// Fahrtziel aus AIS (von der Besatzung eingetippt) lesen und einordnen:
// Wo liegt das Ziel am Rhein (Rhein-km)? Hält ein Bergfahrer schon vor dem Revier?
//
// Rhein-km steigen flussab (Basel 166 → Köln 688 → Emmerich 852).
// Ziele an Mosel, Main, Neckar, Saar und am Oberrhein liegen flussauf (passieren Köln),
// Ziele in den Niederlanden und Belgien flussab.

const UP = 400; // irgendwo flussauf von Köln
const DOWN = 900; // irgendwo flussab (NL/BE)

// [Muster, Anzeige, Rhein-km] – grobe Lage der Häfen
const PLACES = [
  [/NIEHL/, 'Köln-Niehl', 695.0],
  [/MERKENICH/, 'Köln-Merkenich', 698.5],
  [/LEVERKUSEN|CHEMPARK|WIESDORF/, 'Leverkusen', 701.0],
  [/DORMAGEN/, 'Dormagen', 710.0],
  [/MONHEIM/, 'Monheim', 714.0],
  [/\bZONS\b/, 'Zons', 717.0],
  [/REISHOLZ|BENRATH/, 'Düsseldorf-Reisholz', 731.0],
  [/NEUSS/, 'Neuss', 739.5],
  [/DUESSELDORF|DUSSELDORF|DÜSSELDORF|DUSSELD/, 'Düsseldorf', 744.0],
  [/KAISERSWERTH/, 'Düsseldorf-Kaiserswerth', 755.0],
  [/KREFELD|UERDINGEN/, 'Krefeld-Uerdingen', 765.0],
  [/DUISBURG|RUHRORT|HOMBERG/, 'Duisburg', 778.0],
  [/WALSUM|ORSOY/, 'Walsum', 792.0],
  [/\bWESEL\b/, 'Wesel', 814.0],
  [/EMMERICH/, 'Emmerich', 852.0],
  [/MUELHEIM|MULHEIM|MÜLHEIM/, 'Köln-Mülheim', 691.0],
  [/DEUTZ/, 'Köln-Deutz', 689.0],
  [/RHEINAU/, 'Köln-Rheinauhafen', 686.0],
  [/GODORF/, 'Köln-Godorf', 674.0],
  [/WESSELING/, 'Wesseling', 670.0],
  [/LUELSDORF|LULSDORF|LÜLSDORF|NIEDERKASSEL/, 'Niederkassel-Lülsdorf', 666.0],
  [/\bBONN\b/, 'Bonn', 655.0],
  [/REMAGEN/, 'Remagen', 632.0],
  [/ANDERNACH/, 'Andernach', 613.0],
  [/NEUWIED/, 'Neuwied', 607.0],
  [/KOBLENZ|COBLENZ/, 'Koblenz', 591.0],
  [/BINGEN/, 'Bingen', 528.0],
  [/MAINZ/, 'Mainz', 498.0],
  [/WIESBADEN|GUSTAVSBURG|GINSHEIM/, 'Wiesbaden/Mainz', 500.0],
  [/WORMS/, 'Worms', 443.0],
  [/MANNHEIM/, 'Mannheim', 418.0],
  [/LUDWIGSHAFEN/, 'Ludwigshafen', 420.0],
  [/SPEYER/, 'Speyer', 400.0],
  [/GERMERSHEIM/, 'Germersheim', 385.0],
  [/KARLSRUHE|WOERTH|WORTH/, 'Karlsruhe', 360.0],
  [/STRASBOURG|STRASSBURG|KEHL/, 'Straßburg/Kehl', 293.0],
  [/BASEL|BIRSFELDEN|MUTTENZ|AUHAFEN/, 'Basel', 166.0],
  // Nebenflüsse flussauf von Köln
  [/TRIER|DILLINGEN|SAARLOUIS|METZ|THIONVILLE|MOSEL|MERTERT|SAAR/, null, UP],
  [/FRANKFURT|ASCHAFFENBURG|HANAU|OFFENBACH|WUERZBURG|WURZBURG|NUERNBERG|NURNBERG|BAMBERG|\bMAIN\b/, null, UP],
  [/HEILBRONN|STUTTGART|PLOCHINGEN|NECKAR/, null, UP],
  [/OTTMARSHEIM|MULHOUSE|COLMAR|LAUTERBOURG/, null, UP],
  // flussab ins Ausland
  [/ROTTERDAM|ANTWERP|AMSTERDAM|ZEEBRUG|ZEE BRUG|\bGENT\b|GHENT|MOERDIJK|DORDRECHT|NIJMEGEN|ARNHEM|\bTIEL\b|VLISSINGEN|TERNEUZEN|LIEGE|LUIK|MAASTRICHT|BOTLEK|EUROPOORT|MAASVLAKTE|DUISB/, null, DOWN],
];

// UN/LOCODE (Teil eines ISRS-Ortscodes) → Ort, nur bekannte Rhein-Häfen
const LOCODES = { DECGN: 'Köln', DEWLG: 'Wesseling', DELEV: 'Leverkusen', DENSS: 'Neuss', DEDUS: 'Düsseldorf', DEDUI: 'Duisburg', DEKRE: 'Krefeld', DEBON: 'Bonn', DEKOB: 'Koblenz' };

const title = (s) => s.toLowerCase().replace(/(^|[\s\-/(])([a-zäöü])/g, (m, a, b) => a + b.toUpperCase());

/**
 * @returns {{ raw, label, km, place }|null}
 *   km: Rhein-km des Ziels (null = unbekannt), place: erkannter Ort
 */
export function parseDestination(text) {
  const raw = String(text ?? '').replace(/[@_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw || raw.length < 2) return null;
  const up = raw.toUpperCase();

  // ISRS-Ortscode, z. B. DEWLG03900TERMC06722 → Wesseling, km 672,2
  const isrs = up.replace(/\s/g, '').match(/^([A-Z]{2}[A-Z0-9]{3})([A-Z0-9]{5})([A-Z0-9]{5})(\d{5})$/);
  if (isrs) {
    const city = LOCODES[isrs[1]];
    const km = Number(isrs[4]) / 10;
    if (city) return { raw, label: `${city} (km ${km.toLocaleString('de-DE')})`, km, place: city };
    return { raw, label: raw, km: null, place: null };
  }

  for (const [re, label, km] of PLACES) {
    if (re.test(up)) return { raw, label: label ?? title(raw), km, place: label ?? null };
  }
  if (/\b(KOLN|KOELN|KÖLN|COLOGNE|CGN)\b/.test(up)) return { raw, label: 'Köln', km: null, place: 'Köln' };
  return { raw, label: title(raw), km: null, place: null };
}

/**
 * Hält ein Bergfahrer vor dem Revier (Ziel zwischen jetziger Position und Revierende)?
 * @returns {{ state: 'vorher'|'unklar', text }|null}
 */
export function endsBeforeRevier(dest, { posKm, direction, group, revier }) {
  if (!dest || direction !== 'upstream' || posKm == null || !revier) return null;
  if (dest.place === 'Köln' && dest.km == null) {
    // „KOLN“ ohne Hafen: Fahrgastschiffe legen in der Altstadt an (nach dem Revier),
    // Güterschiffe fahren oft in den Niehler Hafen (vor dem Revierende).
    if (group === 'Fahrgastschiff' || posKm < revier.vonKm) return null;
    return { state: 'unklar', text: 'Ziel Köln – vielleicht Niehler Hafen' };
  }
  if (dest.km == null) return null;
  // Ziel liegt hinter dem Schiff (flussab) → Angabe veraltet, ignorieren
  if (dest.km > posKm + 1) return null;
  if (dest.km > revier.vonKm + 0.2) return { state: 'vorher', text: `Ziel ${dest.place ?? dest.label} – hält vor dem Revier` };
  return null;
}
