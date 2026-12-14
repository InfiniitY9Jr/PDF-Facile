// Copie les ressources de pdf.js (polices, cmaps, wasm) dans public/pdfjs
import { cpSync, mkdirSync } from 'node:fs';
const from = 'node_modules/pdfjs-dist/';
const to = 'public/pdfjs/';
mkdirSync(to, { recursive: true });
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  cpSync(from + dir, to + dir, { recursive: true });
}
console.log('Ressources pdf.js copiées.');
