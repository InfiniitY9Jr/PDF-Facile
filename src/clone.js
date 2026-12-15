// Réécrit une ligne d'un scan avec les lettres de l'image elle-même, pour garder exactement la même police.
import { CSS_FONTS } from './geom.js';

const median = (arr, fallback) => {
  if (!arr.length) return fallback;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** Bibliothèque des lettres d'une page : caractère → exemples { box, base, size, line }. */
export function buildGlyphLibrary(lines) {
  const lib = new Map();
  const pairs = new Map();
  lines.forEach((l, li) => {
    const C = l.chars || [];
    C.forEach((c, i) => {
      if (!c.b || c.ch === ' ') return;
      const w = c.b[2] - c.b[0];
      const h = c.b[3] - c.b[1];
      if (w <= 0 || h <= 0) return;
      // écart avec la lettre d'avant et d'après dans le même mot (approche réelle de la police)
      const prev = C[i - 1];
      const next = C[i + 1];
      // les écarts ne sont fiables que si les lettres ont été bien séparées
      const lg = c.exact && prev?.b && prev.b !== c.b ? (c.b[0] - prev.b[2]) / l.size : null;
      const rg = c.exact && next?.b && next.b !== c.b ? (next.b[0] - c.b[2]) / l.size : null;
      if (!lib.has(c.ch)) lib.set(c.ch, []);
      lib.get(c.ch).push({ ch: c.ch, box: c.b, base: l.base, size: l.size, line: li, lg, rg, exact: !!c.exact });
      if (rg != null) {
        const key = c.ch + next.ch;
        if (!pairs.has(key)) pairs.set(key, []);
        pairs.get(key).push(rg);
      }
    });
  });
  lib.pairs = new Map([...pairs].map(([k, v]) => [k, median(v, 0)]));
  return lib;
}

function pickGlyph(lib, ch, size, lineIndex) {
  const list = lib.get(ch);
  if (!list?.length) return null;
  let best = null;
  let bestScore = Infinity;
  for (const g of list) {
    // même ligne d'abord, puis la taille la plus proche
    const score = (g.line === lineIndex ? 0 : 1) + Math.abs(Math.log(g.size / size)) * 4 + (g.lg == null ? 0.3 : 0) + (g.rg == null ? 0.3 : 0) + (g.exact ? 0 : 5);
    if (score < bestScore) {
      bestScore = score;
      best = g;
    }
  }
  return best;
}

/**
 * Compose la partie modifiée de la ligne (le début inchangé n'est pas touché).
 * @param ocr  { canvas, k, lib } : rendu haute définition de la page et lettres reconnues
 * @param line { orig, chars, region, base, size, ink, bg, lineIndex, font, bold, italic }
 * @returns { canvas, x, top, w, h, coverW } en points, ou null si rien n'a changé
 */
export function composeLine(ocr, line, text) {
  const { canvas: src, k, lib } = ocr;
  const C = line.chars;
  const orig = line.orig;
  const len = orig.length;
  const [rx0, ry0, rx1, ry1] = line.region;

  let p = 0;
  while (p < len && p < text.length && orig[p] === text[p]) p++;
  let q = 0;
  while (q < len - p && q < text.length - p && orig[len - 1 - q] === text[text.length - 1 - q]) q++;
  if (p === len && p === text.length) return null;

  const boxAt = (i, dir) => {
    for (let j = i; j >= 0 && j < len; j += dir) if (C[j]?.b) return C[j].b;
    return null;
  };
  const startEdge = (i) => (C[i]?.b ? C[i].b[0] : boxAt(i, -1)?.[2] ?? rx0);
  const endEdge = (j) => (C[j]?.b ? C[j].b[2] : boxAt(j, 1)?.[0] ?? rx1);

  const A = p < len ? startEdge(p) : rx1;
  const B = q > 0 ? (len - q - 1 >= 0 ? endEdge(len - q - 1) : rx0) : rx1;

  // espacements de la ligne d'origine
  const gaps = [];
  const spaces = [];
  for (let i = 0; i + 1 < len; i++) {
    if (C[i].b && C[i + 1].b && C[i].b !== C[i + 1].b) gaps.push(C[i + 1].b[0] - C[i].b[2]);
    if (C[i + 1].ch === ' ') {
      const a = C[i].b;
      const b = boxAt(i + 2, 1);
      if (a && b) spaces.push(b[0] - a[2]);
    }
  }
  const letterGap = Math.max(0, median(gaps, line.size * 0.06));
  const spaceW = median(spaces, line.size * 0.3);

  const font = `${line.italic ? 'italic ' : ''}${line.bold ? '700 ' : ''}${line.size * k}px ${CSS_FONTS[line.font || 'helv']}`;
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = font;

  // placement des lettres nouvelles (en points, à partir de A)
  const middle = text.slice(p, text.length - q);
  const G = letterGap / line.size;
  const gapOf = (v) => (v == null ? G : v);
  const sampleAt = (i) => (C[i]?.b && C[i].ch !== ' ' ? pickGlyph(lib, C[i].ch, line.size, line.lineIndex) : null);
  const items = [];
  let cur = 0;
  let prev = null; // dernière lettre posée
  let first = true;
  for (const ch of Array.from(middle)) {
    if (ch === ' ') {
      cur += spaceW;
      prev = null;
      first = false;
      continue;
    }
    const g = pickGlyph(lib, ch, line.size, line.lineIndex);
    if (prev) {
      // écart connu pour ce couple de lettres sur la page, sinon moyenne des approches
      const pair = lib.pairs?.get((prev.ch || '') + ch);
      cur += (pair ?? (gapOf(prev.rg) + gapOf(g?.lg)) / 2) * line.size;
    }
    else if (first && p < len) {
      // remplace une lettre existante : on corrige la différence d'approche entre l'ancienne et la nouvelle
      const o = sampleAt(p);
      cur += ((gapOf(g?.lg) - gapOf(o?.lg)) / 2) * line.size;
    }
    first = false;
    if (g) {
      const s = line.size / g.size;
      const w = (g.box[2] - g.box[0]) * s;
      items.push({ g, x: cur, y: line.base + (g.box[1] - g.base) * s, w, h: (g.box[3] - g.box[1]) * s });
      cur += w;
    } else {
      const w = measure.measureText(ch).width / k;
      items.push({ ch, x: cur, w });
      cur += w;
    }
    prev = g || { lg: null, rg: null };
  }
  // avant la fin inchangée de la ligne : même correction d'approche
  if (prev && q > 0 && len - q - 1 >= 0) {
    const o = sampleAt(len - q - 1);
    cur += ((gapOf(prev.rg) - gapOf(o?.rg)) / 2) * line.size;
  }
  const midW = Math.max(0, cur);
  const sufW = Math.max(0, rx1 - B);
  const W = Math.max(1, midW + sufW);
  const H = ry1 - ry0;

  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.ceil(W * k));
  out.height = Math.max(1, Math.ceil(H * k));
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = `rgb(${line.bg.join(',')})`;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingQuality = 'high';
  for (const it of items) {
    if (it.g) {
      const b = it.g.box;
      ctx.drawImage(src, b[0] * k, b[1] * k, (b[2] - b[0]) * k, (b[3] - b[1]) * k,
        it.x * k, (it.y - ry0) * k, it.w * k, it.h * k);
    } else {
      ctx.font = font;
      ctx.fillStyle = `rgb(${line.ink.join(',')})`;
      ctx.fillText(it.ch, it.x * k, (line.base - ry0) * k);
    }
  }
  if (sufW > 0) {
    ctx.drawImage(src, B * k, ry0 * k, sufW * k, H * k, midW * k, 0, sufW * k, H * k);
  }

  // fond rendu transparent : seule l'encre reste, pour se poser proprement sur la page
  const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
  const bgL = lum(...line.bg);
  const inkL = lum(...line.ink);
  if (bgL - inkL > 30) {
    const img = ctx.getImageData(0, 0, out.width, out.height);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const a = Math.max(0, Math.min(1, (bgL - lum(d[i], d[i + 1], d[i + 2])) / (bgL - inkL)));
      d[i] = line.ink[0];
      d[i + 1] = line.ink[1];
      d[i + 2] = line.ink[2];
      d[i + 3] = Math.round(a * 255);
    }
    ctx.putImageData(img, 0, 0);
  }

  return { canvas: out, x: A, top: ry0, w: W, h: H, coverW: Math.max(W, rx1 - A) };
}
