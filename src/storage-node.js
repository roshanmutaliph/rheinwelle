// Speicher-Adapter für den Node-Server: jeder Schlüssel ist eine JSON-Datei.
// (Im Browser gibt es dasselbe mit localStorage, siehe web/app.js.)

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

export function fileStorage(paths) {
  return {
    read(key) {
      const file = paths[key];
      if (!file || !existsSync(file)) return null;
      try {
        return JSON.parse(readFileSync(file, 'utf8'));
      } catch (e) {
        console.error(`${file} nicht lesbar:`, e.message);
        return null;
      }
    },
    write(key, obj) {
      const file = paths[key];
      if (!file) return;
      mkdirSync(dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      writeFileSync(tmp, JSON.stringify(obj));
      renameSync(tmp, file);
    },
  };
}
