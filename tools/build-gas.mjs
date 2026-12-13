// Baut den Google-Apps-Script-Sammler: gas/Rheinwelle.gs (App-Kern) + gas/Code.gs
// Aufruf: node tools/build-gas.mjs
import { build } from 'esbuild';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
await build({
  entryPoints: [join(ROOT, 'gas/entry.js')],
  outfile: join(ROOT, 'gas/Rheinwelle.gs'),
  bundle: true,
  format: 'iife',
  globalName: 'Rheinwelle',
  platform: 'neutral',
  target: ['es2017'],
  minify: true,
  legalComments: 'none',
  banner: { js: '/* Rheinwelle Köln Nord – App-Kern für Google Apps Script (automatisch gebaut, nicht von Hand ändern). */' },
});
console.log('gas/Rheinwelle.gs gebaut');
// Alles in einer Datei – zum Einfügen in den Apps-Script-Editor
import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync(join(ROOT, 'gas/Rheinwelle-komplett.gs'), readFileSync(join(ROOT, 'gas/Code.gs'), 'utf8') + '\n\n' + readFileSync(join(ROOT, 'gas/Rheinwelle.gs'), 'utf8'));
