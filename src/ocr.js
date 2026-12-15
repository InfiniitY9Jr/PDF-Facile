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
    const px = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
    const lines = [];
    for (const block of data.blocks || []) {
      for (const para of block.paragraphs) {
        for (const line of para.lines) {
          if (line.confidence < 35) continue;
          // Texte et boîte de chaque lettre (null pour les espaces)
          const chars = [];
          for (const w of line.words) {
            if (!w.text.trim()) continue;
            if (chars.length) chars.push({ ch: ' ', b: null });
            const syms = (w.symbols?.length ? w.symbols : [{ text: w.text, bbox: w.bbox }]).filter((sy) => sy.text);
            const boxes = refineBoxes(px, canvas.width, w.bbox, syms);
            syms.forEach((sy, i) => {
              const bb = boxes.list[i];
              const box = [bb[0] / k, bb[1] / k, bb[2] / k, bb[3] / k];
              for (const c of Array.from(sy.text)) chars.push({ ch: c, b: box, exact: boxes.exact });
            });
          }
          const text = chars.map((c) => c.ch).join('');
          if (!text.trim()) continue;
          const b = line.bbox;
          const bl = line.baseline;
          let base = b.y1 / k;
          if (bl && bl.x1 > bl.x0) base = Math.min(b.y1 / k, (bl.y0 + bl.y1) / 2 / k);
          const top = b.y0 / k;
          const size = Math.max(4, (base - top) / 0.72);
          lines.push({
            text, x: b.x0 / k, base, size, w: (b.x1 - b.x0) / k, fontName: null, ocr: true,
            chars, region: [b.x0 / k, top - size * 0.12, b.x1 / k, b.y1 / k + size * 0.12],
          });
        }
      }
    }
    return { lines, canvas, k };
  } finally {
    onLog = null;
  }
}

/**
 * Les boîtes de lettres données par la lecture sont approximatives : on les recale sur l'encre réelle
 * (colonnes de pixels sombres) pour pouvoir réutiliser chaque lettre proprement.
 */
function refineBoxes(px, width, wb, syms) {
  const x0 = Math.max(0, Math.floor(wb.x0) - 2);
  const x1 = Math.floor(wb.x1) + 2;
  const y0 = Math.max(0, Math.floor(wb.y0) - 2);
  const y1 = Math.floor(wb.y1) + 2;
  const lum = (x, y) => {
    const i = (y * width + x) * 4;
    return 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
  };
  // seuil entre le fond (bord de la boîte) et l'encre (pixel le plus sombre)
  let bg = 0;
  let n = 0;
  let dark = 255;
  for (let x = x0; x <= x1; x++) {
    bg += lum(x, y0) + lum(x, y1);
    n += 2;
  }
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) dark = Math.min(dark, lum(x, y));
  bg /= n;
  const fallback = syms.map((sy) => [sy.bbox.x0, sy.bbox.y0, sy.bbox.x1, sy.bbox.y1]);
  if (bg - dark < 40) return { list: fallback, exact: false };
  const th = dark + (bg - dark) * 0.6;
  const ink = (x, y) => lum(x, y) < th;

  // morceaux d'encre séparés par des colonnes vides
  const blobs = [];
  let start = -1;
  for (let x = x0; x <= x1 + 1; x++) {
    let has = false;
    if (x <= x1) for (let y = y0; y <= y1 && !has; y++) has = ink(x, y);
    if (has && start < 0) start = x;
    if (!has && start >= 0) {
      blobs.push([start, x - 1]);
      start = -1;
    }
  }
  const tighten = ([a, b]) => {
    let top = y1;
    let bot = y0;
    for (let y = y0; y <= y1; y++) for (let x = a; x <= b; x++) if (ink(x, y)) {
      if (y < top) top = y;
      if (y > bot) bot = y;
    }
    return top <= bot ? [a, top, b + 1, bot + 1] : null;
  };
  if (blobs.length === syms.length) {
    const out = blobs.map(tighten);
    if (out.every(Boolean)) return { list: out, exact: true };
  }
  // sinon : on garde les boîtes de la lecture, resserrées sur l'encre qu'elles contiennent
  const list = fallback.map((b) => {
    let a = Math.max(x0, Math.floor(b[0]));
    let c = Math.min(x1, Math.ceil(b[2]) - 1);
    while (a < c && ![...Array(y1 - y0 + 1).keys()].some((d) => ink(a, y0 + d))) a++;
    while (c > a && ![...Array(y1 - y0 + 1).keys()].some((d) => ink(c, y0 + d))) c--;
    return tighten([a, c]) || b;
  });
  return { list, exact: false };
}
