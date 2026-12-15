// Reconnaissance du texte dans les pages qui ne sont que des images (scans, photos converties).
// Tout se passe dans le navigateur : le moteur et la langue sont servis par l'application.
import { createWorker } from 'tesseract.js';

const BASE = new URL(import.meta.env.BASE_URL + 'tesseract/', location.href).href;
let workerPromise = null;
let onLog = null;

function getWorker() {
  workerPromise ??= createWorker('fra', 1 /* LSTM seul */, {
    workerPath: BASE + 'worker.min.js',
    corePath: BASE,
    langPath: BASE,
    gzip: true,
    workerBlobURL: false,
    logger: (m) => onLog?.(m),
  }).catch((e) => {
    workerPromise = null;
    throw e;
  });
  return workerPromise;
}

/**
 * Lit le texte d'une page pdf.js. Renvoie des lignes au même format que getTextLines :
 * coordonnées en points, origine en haut à gauche de la page non tournée.
 * @param {(progress: number) => void} onProgress  entre 0 et 1
 */
export async function ocrPage(page, onProgress) {
  const [x0, y0, x1, y1] = page.view;
  const k = Math.min(300 / 72, 4000 / Math.max(x1 - x0, y1 - y0));
  const viewport = page.getViewport({ scale: k, rotation: 0 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  await page.render({ canvas, viewport }).promise;

  onLog = (m) => {
    if (m.status === 'recognizing text') onProgress?.(0.15 + m.progress * 0.85);
    else if (m.status?.includes('load')) onProgress?.(Math.min(0.15, (m.progress || 0) * 0.15));
  };
  try {
    const worker = await getWorker();
    const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
    const lines = [];
    for (const block of data.blocks || []) {
      for (const para of block.paragraphs) {
        for (const line of para.lines) {
          const text = line.text.replace(/\s+/g, ' ').trim();
          if (!text || line.confidence < 35) continue;
          const b = line.bbox;
          const bl = line.baseline;
          let base = b.y1 / k;
          if (bl && bl.x1 > bl.x0) base = (bl.y0 + bl.y1) / 2 / k;
          const top = b.y0 / k;
          const size = Math.max(4, (base - top) / 0.72);
          base = Math.min(base, b.y1 / k);
          lines.push({ text, x: b.x0 / k, base, size, w: (b.x1 - b.x0) / k, fontName: null, ocr: true });
        }
      }
    }
    return lines;
  } finally {
    onLog = null;
  }
}
