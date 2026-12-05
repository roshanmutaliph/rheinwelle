// Baut die Version ohne Server für GitHub Pages nach docs/.
// Aufruf: npm run build:web   (braucht einmalig: npm install)

import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'docs');
const stub = join(ROOT, 'web/node-stub.js');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

await build({
  entryPoints: [join(ROOT, 'web/app.js')],
  outfile: join(OUT, 'app.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020', 'safari15'],
  minify: true,
  legalComments: 'none',
  alias: { 'node:dgram': stub, 'node:net': stub },
  banner: { js: '/* Rheinwelle – Schiffswellen-Vorhersage. Quellcode: siehe Repository. */' },
});

for (const f of readdirSync(join(ROOT, 'public'))) {
  if (f === 'index.html') continue;
  copyFileSync(join(ROOT, 'public', f), join(OUT, f));
}

const marker = '<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>';
let html = readFileSync(join(ROOT, 'public/index.html'), 'utf8');
if (!html.includes(marker)) throw new Error('Einfügestelle für app.js nicht gefunden');
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
html = html.replace(marker, `<script src="app.js?v=${version}"></script>\n${marker}`);
writeFileSync(join(OUT, 'index.html'), html);
writeFileSync(join(OUT, '.nojekyll'), '');
console.log(`docs/ gebaut (Version ${version})`);
