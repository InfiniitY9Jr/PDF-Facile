// Création du PDF final avec pdf-lib
import {
  PDFDocument,
  StandardFonts,
  rgb,
  degrees,
  BlendMode,
  PDFTextField,
  PDFCheckBox,
  PDFRadioGroup,
  PDFDropdown,
  PDFOptionList,
} from '@cantoo/pdf-lib';
import { FIRST_BASELINE, LINE_HEIGHT, rotPt, hexToRgb01 } from './geom.js';

const STD = {
  helv: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'],
  times: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'],
  courier: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'],
};

const color = (hex) => rgb(...hexToRgb01(hex));

/** Remplace les caractères que la police standard ne sait pas écrire. */
function makeSanitizer(font) {
  const cache = new Map();
  return (text) =>
    Array.from(text.replace(/\t/g, '    '))
      .map((ch) => {
        if (!cache.has(ch)) {
          try {
            font.encodeText(ch);
            cache.set(ch, ch);
          } catch {
            cache.set(ch, '?');
          }
        }
        return cache.get(ch);
      })
      .join('');
}

async function loadLib(source) {
  const opts = { updateMetadata: false, throwOnInvalidObject: false };
  try {
    return await PDFDocument.load(source.bytes, opts);
  } catch (e) {
    if (e?.name !== 'EncryptedPDFError' && !/encrypt/i.test(e?.message || '')) throw e;
    // PDF chiffré : on le déchiffre (mot de passe vide pour les PDF seulement « protégés en écriture »)
    return PDFDocument.load(source.bytes, { ...opts, password: source.password ?? '' });
  }
}

function fillForm(doc, values, helv) {
  const names = Object.keys(values || {});
  if (!names.length) return false;
  const form = doc.getForm();
  const clean = makeSanitizer(helv);
  for (const name of names) {
    const v = values[name];
    try {
      const f = form.getField(name);
      if (f instanceof PDFTextField) f.setText(clean(String(v ?? '')));
      else if (f instanceof PDFCheckBox) (v ? f.check() : f.uncheck());
      else if (f instanceof PDFRadioGroup) {
        if (v && f.getOptions().includes(v)) f.select(v);
        else if (!v) f.clear();
      } else if (f instanceof PDFDropdown || f instanceof PDFOptionList) {
        if (v) f.select(v);
        else f.clear();
      }
    } catch (e) {
      console.warn('Champ non rempli :', name, e);
    }
  }
  try {
    form.updateFieldAppearances(helv);
  } catch (e) {
    console.warn('Apparence des champs :', e);
  }
  return true;
}

/**
 * Construit le PDF modifié.
 * @returns {Promise<Uint8Array>}
 */
export const PROJECT_FILE = 'pdf-facile.json';

export async function exportPdf(state, sources, images, fileName = '') {
  const pages = state.pages;
  const used = [...new Set(pages.filter((p) => p.src).map((p) => p.src))];

  // Cas simple : un seul fichier, pages complètes et dans l'ordre → on modifie le fichier lui-même
  // (les formulaires restent remplissables).
  const only = used.length === 1 ? sources.get(used[0]) : null;
  const inPlace =
    only &&
    pages.length === only.numPages &&
    pages.every((p, i) => p.src === used[0] && p.index === i);

  let out;
  if (inPlace) {
    out = await loadLib(only);
    const helv = await out.embedFont(StandardFonts.Helvetica);
    fillForm(out, state.forms[used[0]], helv);
  } else {
    out = await PDFDocument.create();
    const libs = new Map();
    for (const p of pages) {
      if (!p.src) {
        out.addPage([p.W, p.H]);
        continue;
      }
      let lib = libs.get(p.src);
      if (!lib) {
        lib = await loadLib(sources.get(p.src));
        const helv = await lib.embedFont(StandardFonts.Helvetica);
        if (fillForm(lib, state.forms[p.src], helv)) {
          try {
            lib.getForm().flatten();
          } catch (e) {
            console.warn('Formulaire non aplati :', e);
          }
        }
        libs.set(p.src, lib);
      }
      const [copy] = await out.copyPages(lib, [p.index]);
      out.addPage(copy);
    }
  }

  const fonts = new Map();
  async function getFont(name, bold, italic) {
    const std = STD[name][(bold ? 1 : 0) + (italic ? 2 : 0)];
    if (!fonts.has(std)) {
      const font = await out.embedFont(StandardFonts[std]);
      fonts.set(std, { font, clean: makeSanitizer(font) });
    }
    return fonts.get(std);
  }
  const embedded = new Map();
  async function getImage(id) {
    if (!embedded.has(id)) {
      const img = images.get(id);
      embedded.set(id, img.kind === 'jpg' ? await out.embedJpg(img.bytes) : await out.embedPng(img.bytes));
    }
    return embedded.get(id);
  }

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const page = out.getPage(i);
    page.setRotation(degrees(((p.baseRot + p.rot) % 360 + 360) % 360));
    const [vx0, , , vy1] = p.view;
    const X = (x) => vx0 + x;
    const Y = (y) => vy1 - y;

    for (const a of p.annots) {
      if (a.type === 'highlight') {
        page.drawRectangle({
          x: X(a.x), y: Y(a.y + a.h), width: a.w, height: a.h,
          color: color(a.color), opacity: 0.4, blendMode: BlendMode.Multiply,
        });
      } else if (a.type === 'whiteout') {
        page.drawRectangle({ x: X(a.x), y: Y(a.y + a.h), width: a.w, height: a.h, color: color(a.color) });
      } else if (a.type === 'image') {
        const img = await getImage(a.imgId);
        const [dx, dy] = rotPt(0, a.h, a.cr);
        page.drawImage(img, { x: X(a.x + dx), y: Y(a.y + dy), width: a.w, height: a.h, rotate: degrees(a.cr) });
      } else if (a.type === 'text' || a.type === 'edit') {
        if (a.type === 'edit' && a.clone && !a.cloneOff) {
          // correction écrite avec les lettres de l'image d'origine
          const c = a.clone;
          page.drawRectangle({ x: X(c.x), y: Y(c.top + c.h), width: c.coverW, height: c.h, color: color(a.bg) });
          page.drawImage(await getImage(c.imgId), { x: X(c.x), y: Y(c.top + c.h), width: c.w, height: c.h });
          continue;
        }
        const { font, clean } = await getFont(a.font, a.bold, a.italic);
        const lines = clean(a.text).split('\n');
        if (a.type === 'edit') {
          const textW = Math.max(0, ...lines.map((l) => font.widthOfTextAtSize(l, a.size)));
          const w = Math.max(a.minW, textW);
          const h = Math.max(1, lines.length) * a.size * LINE_HEIGHT;
          page.drawRectangle({ x: X(a.x) - 1, y: Y(a.y + h) - 1, width: w + 2, height: h + 2, color: color(a.bg) });
        }
        lines.forEach((line, n) => {
          if (!line) return;
          const by = a.size * (FIRST_BASELINE[a.font] + n * LINE_HEIGHT);
          const [dx, dy] = rotPt(0, by, a.cr || 0);
          page.drawText(line, {
            x: X(a.x + dx), y: Y(a.y + dy), size: a.size, font, color: color(a.color), rotate: degrees(a.cr || 0),
          });
        });
      }
    }
  }

  await attachProject(out, state, sources, images, fileName);
  return out.save();
}

/**
 * Glisse dans le PDF les fichiers d'origine et la liste des ajouts, en pièces jointes,
 * pour pouvoir tout retoucher en rouvrant le fichier dans PDF Facile.
 */
async function attachProject(out, state, sources, images, fileName) {
  const srcIds = [...new Set(state.pages.filter((p) => p.src).map((p) => p.src))];
  const imgIds = [...new Set(state.pages.flatMap((p) => p.annots.map((a) => a.imgId || a.clone?.imgId).filter(Boolean)))];
  const meta = {
    app: 'pdf-facile',
    version: 1,
    fileName,
    state,
    sources: srcIds.map((id, i) => ({ id, name: sources.get(id).name, file: `pdf-facile-source-${i + 1}.pdf` })),
    images: imgIds.map((id, i) => {
      const img = images.get(id);
      return { id, kind: img.kind, w: img.w, h: img.h, file: `pdf-facile-image-${i + 1}.${img.kind}` };
    }),
  };
  const opts = (mimeType) => ({ mimeType, description: 'PDF Facile : données pour retoucher ce document' });
  await out.attach(new TextEncoder().encode(JSON.stringify(meta)), PROJECT_FILE, opts('application/json'));
  for (const s of meta.sources) await out.attach(sources.get(s.id).bytes, s.file, opts('application/pdf'));
  for (const m of meta.images) await out.attach(images.get(m.id).bytes, m.file, opts(m.kind === 'jpg' ? 'image/jpeg' : 'image/png'));
}
