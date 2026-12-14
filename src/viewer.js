// Lecture et affichage des PDF avec pdf.js
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const ASSETS = import.meta.env.BASE_URL + 'pdfjs/';

export const PasswordException = 'PasswordException';

/** Ouvre un PDF. Lève une erreur de nom PasswordException si un mot de passe est requis ou faux. */
export async function openPdf(bytes, password) {
  const task = pdfjsLib.getDocument({
    data: bytes.slice(), // pdf.js transfère le tampon au worker : on garde notre copie intacte
    password,
    cMapUrl: ASSETS + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: ASSETS + 'standard_fonts/',
    wasmUrl: ASSETS + 'wasm/',
    iccUrl: ASSETS + 'iccs/',
    isEvalSupported: false,
    fontExtraProperties: true, // donne le vrai nom des polices
  });
  return task.promise;
}

/** Dessine une page (sans rotation) dans un canvas, à l'échelle donnée. */
export async function renderPage(page, scale, canvas) {
  const dpr = window.devicePixelRatio || 1;
  const viewport = page.getViewport({ scale: scale * dpr, rotation: 0 });
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  await page.render({
    canvas,
    viewport,
    // Les champs de formulaire sont affichés par l'application, pas dans le canvas
    annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS,
  }).promise;
}

/**
 * Regroupe le texte d'une page en lignes cliquables.
 * Coordonnées en points PDF, origine en haut à gauche de la page non tournée.
 */
export async function getTextLines(page) {
  const content = await page.getTextContent();
  const [vx0, , , vy1] = page.view;
  const items = [];
  for (const it of content.items) {
    if (!it.transform || typeof it.str !== 'string' || it.str === '') continue;
    const [a, b, c, d, e, f] = it.transform;
    // On ne garde que le texte horizontal, non retourné
    if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01 || a <= 0 || d <= 0) continue;
    const size = Math.abs(d);
    if (size < 1) continue;
    items.push({ str: it.str, x: e - vx0, base: vy1 - f, w: it.width, size, fontName: it.fontName });
  }
  items.sort((p, q) => (Math.abs(p.base - q.base) < Math.min(p.size, q.size) * 0.4 ? p.x - q.x : p.base - q.base));

  const lines = [];
  for (const it of items) {
    const line = lines.findLast(
      (l) =>
        Math.abs(l.base - it.base) < Math.min(l.size, it.size) * 0.4 &&
        it.x >= l.right - l.size * 0.6 &&
        it.x - l.right < l.size * 1.2 &&
        it.size / l.size > 0.7 &&
        it.size / l.size < 1.4,
    );
    if (line) {
      const gap = it.x - line.right;
      if (gap > line.size * 0.15 && !line.text.endsWith(' ') && !it.str.startsWith(' ')) line.text += ' ';
      line.text += it.str;
      line.right = Math.max(line.right, it.x + it.w);
    } else {
      lines.push({ text: it.str, x: it.x, base: it.base, size: it.size, right: it.x + it.w, fontName: it.fontName });
    }
  }
  return {
    styles: content.styles,
    lines: lines
      .map((l) => ({ ...l, text: l.text.replace(/\s+$/, '').replace(/^\s+/, ''), w: l.right - l.x }))
      .filter((l) => l.text && l.w > 0),
  };
}

/** Devine la famille, la graisse et l'italique d'une police du PDF. */
export function guessFont(page, fontName, styles) {
  let f = null;
  try {
    if (page.commonObjs.has(fontName)) f = page.commonObjs.get(fontName);
  } catch {
    /* police non chargée : on se contente du style */
  }
  const sys = f?.systemFontInfo;
  const name = (f?.name || sys?.css || '').replace(/^[A-Z]{6}\+/, '');
  const family = styles?.[fontName]?.fontFamily || '';
  const bold = !!(f?.bold || f?.black || sys?.style?.weight === 'bold') || /bold|black|heavy|semibold|demi|[-,]bd\b/i.test(name);
  const italic = !!(f?.italic || sys?.style?.style === 'italic') || /italic|oblique|[-,]it\b/i.test(name);
  let font = 'helv';
  if (/courier|mono|consol|typewriter/i.test(name) || family === 'monospace') font = 'courier';
  else if (/sans/i.test(name)) font = 'helv';
  else if (/times|georgia|garamond|cambria|minion|palatino|baskerville|bookman|century|serif|roman/i.test(name) || family === 'serif') font = 'times';
  return { font, bold, italic };
}

/** Liste les champs de formulaire d'une page (coordonnées en points, origine en haut à gauche). */
export async function getWidgets(page) {
  const annots = await page.getAnnotations({ intent: 'display' });
  const [vx0, , , vy1] = page.view;
  const out = [];
  for (const a of annots) {
    if (a.subtype !== 'Widget' || !a.fieldName || a.hidden) continue;
    let kind = null;
    if (a.fieldType === 'Tx') kind = a.multiLine ? 'textarea' : 'text';
    else if (a.fieldType === 'Btn' && a.checkBox) kind = 'checkbox';
    else if (a.fieldType === 'Btn' && a.radioButton) kind = 'radio';
    else if (a.fieldType === 'Ch') kind = 'select';
    if (!kind) continue;
    const [x1, y1, x2, y2] = a.rect;
    out.push({
      kind,
      name: a.fieldName,
      x: Math.min(x1, x2) - vx0,
      y: vy1 - Math.max(y1, y2),
      w: Math.abs(x2 - x1),
      h: Math.abs(y2 - y1),
      value: a.fieldValue,
      exportValue: a.exportValue,
      buttonValue: a.buttonValue,
      options: a.options || [],
      readOnly: !!a.readOnly,
      maxLen: a.maxLen || 0,
      comb: !!a.comb,
    });
  }
  return out;
}
