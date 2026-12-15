// Copie les ressources de pdf.js (polices, cmaps, wasm) dans public/pdfjs
import { cpSync, mkdirSync, readdirSync } from 'node:fs';
const from = 'node_modules/pdfjs-dist/';
const to = 'public/pdfjs/';
mkdirSync(to, { recursive: true });
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  cpSync(from + dir, to + dir, { recursive: true });
}

// Reconnaissance de texte (OCR) : moteur Tesseract et langue française, servis par l'appli
const ocr = 'public/tesseract/';
mkdirSync(ocr, { recursive: true });
cpSync('node_modules/tesseract.js/dist/worker.min.js', ocr + 'worker.min.js');
for (const f of readdirSync('node_modules/tesseract.js-core')) {
  if (/lstm\.(wasm|wasm\.js|js)$/.test(f)) cpSync('node_modules/tesseract.js-core/' + f, ocr + f);
}
cpSync('node_modules/@tesseract.js-data/fra/4.0.0_best_int/fra.traineddata.gz', ocr + 'fra.traineddata.gz');
console.log('Ressources pdf.js et OCR copiées.');
