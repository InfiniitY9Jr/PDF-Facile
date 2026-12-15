import './style.css';
import { openPdf, renderPage, getTextLines, guessFont, getWidgets } from './viewer.js';
import { exportPdf, PROJECT_FILE } from './export.js';
import { ocrPage } from './ocr.js';
import { buildGlyphLibrary, composeLine } from './clone.js';
import { ICONS } from './icons.js';
import { CSS_FONTS, FONT_LABELS, FIRST_BASELINE, LINE_HEIGHT, rotPt, rgbToHex, hexToRgb01 } from './geom.js';

const $ = (id) => document.getElementById(id);
function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

// ─────────────────────────── État ───────────────────────────
/** id → { bytes, pdf, name, numPages, password, lines: Map, widgets: Map } */
const sources = new Map();
/** id → { bytes, kind: 'png'|'jpg', url, w, h } */
const images = new Map();
/**
 * Le document en cours. Tout ce qui est ici est sauvegardé dans l'historique (annuler / rétablir).
 * pages[] : { id, src, index, view, W, H, baseRot, rot, annots[] }
 * Coordonnées des annotations : points PDF, origine en haut à gauche de la page non tournée.
 */
let state = { pages: [], forms: {} };
let fileName = '';
let scale = 1;
let fitMode = true;
let tool = 'select';
let selectedId = null;
let history = [];
let hIndex = -1;
let savedIndex = 0;
let counter = 0;
const uid = (p) => `${p}${Date.now().toString(36)}${(counter++).toString(36)}`;

const TOOLS = [
  { id: 'select', label: 'Sélection', hint: 'Cliquez sur un élément ajouté pour le déplacer, le modifier ou le supprimer.' },
  { id: 'edit', label: 'Modifier le texte', hint: 'Cliquez sur une ligne du document pour corriger son texte. Sur une image ou un scan, le texte est d’abord lu automatiquement.' },
  { id: 'text', label: 'Ajouter du texte', hint: 'Cliquez à l’endroit où vous voulez écrire.' },
  { id: 'highlight', label: 'Surligner', hint: 'Cliquez sur une ligne pour la surligner, ou tracez un rectangle.' },
  { id: 'whiteout', label: 'Masquer', hint: 'Tracez un rectangle pour cacher une zone sous du blanc.' },
  { id: 'image', label: 'Image', action: true },
  { id: 'signature', label: 'Signature', action: true },
];
const TOOL_ICONS = { select: 'select', edit: 'edit', text: 'text', highlight: 'highlight', whiteout: 'whiteout', image: 'image', signature: 'signature' };
const HIGHLIGHT_COLORS = ['#ffe14d', '#8ef08e', '#ff9fd0', '#8fd3ff'];

const totalRot = (p) => (((p.baseRot + p.rot) % 360) + 360) % 360;
const pageKey = (p) => `${p.src}:${p.index}`;

// ─────────────────────────── Historique ───────────────────────────
function commit() {
  history = history.slice(0, hIndex + 1);
  history.push(JSON.stringify(state));
  if (history.length > 300) {
    history.shift();
    savedIndex--;
  }
  hIndex = history.length - 1;
  updateUndoButtons();
}
function resetHistory() {
  history = [JSON.stringify(state)];
  hIndex = 0;
  savedIndex = 0;
  updateUndoButtons();
}
function undo() {
  if (hIndex <= 0) return;
  hIndex--;
  restore();
}
function redo() {
  if (hIndex >= history.length - 1) return;
  hIndex++;
  restore();
}
function restore() {
  const top = $('viewer').scrollTop;
  state = JSON.parse(history[hIndex]);
  selectedId = null;
  renderAll();
  $('viewer').scrollTop = top;
}
const isDirty = () => hIndex !== savedIndex;
function updateUndoButtons() {
  $('undoBtn').disabled = hIndex <= 0;
  $('redoBtn').disabled = hIndex >= history.length - 1;
}

// ─────────────────────────── Interface générale ───────────────────────────
function setupChrome() {
  $('undoBtn').innerHTML = ICONS.undo;
  $('redoBtn').innerHTML = ICONS.redo;
  $('zoomInBtn').innerHTML = ICONS.zoomIn;
  $('zoomOutBtn').innerHTML = ICONS.zoomOut;
  $('openBtn').innerHTML = ICONS.open + '<span>Ouvrir</span>';
  $('downloadBtn').innerHTML = ICONS.download + '<span>Télécharger</span>';
  $('addPdfBtn').innerHTML = ICONS.plus + 'Ajouter un PDF';
  $('addBlankBtn').innerHTML = ICONS.page + 'Page blanche';
  document.querySelector('.drop-icon').innerHTML = ICONS.file;
  document.querySelector('.logo').innerHTML = ICONS.file;
  $('privacy').innerHTML = ICONS.lock + '<span>Vos fichiers restent sur votre appareil : rien n’est envoyé sur Internet.</span>';

  const bar = $('toolbar');
  for (const t of TOOLS) {
    const b = el('button', 'tool', ICONS[TOOL_ICONS[t.id]] + `<span>${t.label}</span>`);
    b.dataset.tool = t.id;
    b.title = t.label;
    b.addEventListener('click', () => {
      if (t.id === 'image') $('imageInput').click();
      else if (t.id === 'signature') openSignature();
      else setTool(t.id);
    });
    bar.appendChild(b);
  }

  $('undoBtn').onclick = undo;
  $('redoBtn').onclick = redo;
  $('zoomInBtn').onclick = () => zoom(1.2);
  $('zoomOutBtn').onclick = () => zoom(1 / 1.2);
  $('openBtn').onclick = () => $('openInput').click();
  $('welcomeOpenBtn').onclick = () => $('openInput').click();
  $('downloadBtn').onclick = download;
  $('addPdfBtn').onclick = () => $('addInput').click();
  $('addBlankBtn').onclick = addBlankPage;

  $('openInput').onchange = (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) openFile(f);
  };
  $('addInput').onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    for (const f of files) await addFile(f);
  };
  $('imageInput').onchange = (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) insertImageFile(f);
  };

  setupDragAndDrop();
  setupKeyboard();
  setupSignature();
  window.addEventListener('beforeunload', (e) => {
    if (state.pages.length && isDirty()) e.preventDefault();
  });
  setTool('select');
}

function setTool(id) {
  tool = id;
  document.body.dataset.tool = id;
  for (const b of document.querySelectorAll('.tool')) b.classList.toggle('active', b.dataset.tool === id);
  const t = TOOLS.find((x) => x.id === id);
  $('hint').textContent = t?.hint || '';
  if (id === 'edit' && state.pages.length) ensureText(state.pages[currentPageIndex()], true);
}

function toast(msg, kind = 'info') {
  const t = el('div', `toast ${kind}`);
  t.textContent = msg;
  $('toasts').appendChild(t);
  setTimeout(() => t.classList.add('out'), kind === 'error' ? 6000 : 3000);
  setTimeout(() => t.remove(), kind === 'error' ? 6500 : 3500);
}

function busy(text) {
  $('busy').hidden = !text;
  if (text) $('busyText').textContent = text;
}

function showApp(has) {
  document.body.classList.toggle('has-doc', has);
  $('fileName').textContent = has ? fileName : '';
  document.title = has ? `${fileName} – PDF Facile` : 'PDF Facile';
}

// ─────────────────────────── Fichiers ───────────────────────────
const isPdfFile = (f) => f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name));

function askPassword(message) {
  return new Promise((resolve) => {
    const d = $('pwdDialog');
    $('pwdMsg').textContent = message;
    $('pwdInput').value = '';
    d.returnValue = '';
    d.onclose = () => resolve(d.returnValue === 'ok' ? $('pwdInput').value : null);
    d.showModal();
    $('pwdInput').focus();
  });
}

/** Charge un fichier PDF comme source. Renvoie son id, ou null si l'utilisateur abandonne. */
async function loadSource(file) {
  return loadSourceBytes(new Uint8Array(await file.arrayBuffer()), file.name);
}

async function loadSourceBytes(bytes, name) {
  let pdf;
  let password;
  try {
    pdf = await openPdf(bytes);
  } catch (e) {
    if (e?.name !== 'PasswordException') throw e;
    let msg = `« ${name} » est protégé. Entrez le mot de passe pour l’ouvrir.`;
    for (;;) {
      busy(false);
      password = await askPassword(msg);
      if (password == null) return null;
      busy('Ouverture…');
      try {
        pdf = await openPdf(bytes, password);
        break;
      } catch (e2) {
        if (e2?.name !== 'PasswordException') throw e2;
        msg = 'Mot de passe incorrect. Réessayez.';
      }
    }
  }
  const id = uid('s');
  sources.set(id, { bytes, pdf, name, numPages: pdf.numPages, password, lines: new Map(), widgets: new Map() });
  return id;
}

async function pagesFromSource(id) {
  const s = sources.get(id);
  const out = [];
  for (let i = 0; i < s.numPages; i++) {
    const page = await s.pdf.getPage(i + 1);
    const view = [...page.view];
    out.push({ id: uid('p'), src: id, index: i, view, W: view[2] - view[0], H: view[3] - view[1], baseRot: page.rotate || 0, rot: 0, annots: [] });
  }
  return out;
}

async function openFile(file) {
  if (!isPdfFile(file)) return toast('Ce fichier n’est pas un PDF.', 'error');
  if (state.pages.length && isDirty() && !confirm('Vos modifications n’ont pas été téléchargées. Ouvrir un autre fichier quand même ?')) return;
  busy('Ouverture…');
  try {
    const old = [...sources.values()];
    const id = await loadSource(file);
    if (!id) return;
    for (const s of old) (s.pdf.loadingTask ?? s.pdf).destroy?.();
    for (const [k] of sources) if (k !== id) sources.delete(k);
    for (const img of images.values()) URL.revokeObjectURL(img.url);
    images.clear();
    canvasCache.clear();
    thumbCache.clear();
    const project = await readProject(id);
    if (project) {
      (sources.get(id).pdf.loadingTask ?? sources.get(id).pdf).destroy?.();
      sources.delete(id);
      state = project.state;
      fileName = project.fileName || file.name;
    } else {
      state = { pages: await pagesFromSource(id), forms: {} };
      fileName = file.name;
    }
    selectedId = null;
    showApp(true);
    fitWidth();
    resetHistory();
    setTool('select');
    renderAll();
    $('viewer').scrollTop = 0;
    if (project) toast('Vos ajouts précédents sont de nouveau modifiables.', 'success');
  } catch (e) {
    console.error(e);
    toast('Impossible d’ouvrir ce fichier. Il est peut-être abîmé.', 'error');
  } finally {
    busy(false);
  }
}

/**
 * Si le PDF a été créé par PDF Facile, recharge les fichiers d'origine et les ajouts
 * pour qu'ils restent modifiables. Renvoie null sinon.
 */
async function readProject(id) {
  const pdf = sources.get(id).pdf;
  let atts;
  try {
    atts = await pdf.getAttachments();
  } catch {
    return null;
  }
  if (!atts) return null;
  const entries = atts instanceof Map ? [...atts] : Object.entries(atts);
  const ids = new Map(entries.map(([k, v]) => [v.filename || k, { key: k, att: v }]));
  const read = async (name) => {
    const e = ids.get(name);
    if (!e) return null;
    if (e.att.content) return e.att.content;
    return pdf.getAttachmentContent ? pdf.getAttachmentContent(e.key) : null;
  };
  if (!ids.has(PROJECT_FILE)) return null;
  try {
    const raw = await read(PROJECT_FILE);
    if (!raw) return null;
    const meta = JSON.parse(new TextDecoder().decode(raw));
    if (meta.app !== 'pdf-facile' || meta.version !== 1) return null;
    const idMap = new Map();
    for (const s of meta.sources) {
      const bytes = await read(s.file);
      if (!bytes) return null;
      const newId = await loadSourceBytes(new Uint8Array(bytes), s.name);
      if (!newId) return null;
      idMap.set(s.id, newId);
    }
    for (const m of meta.images) {
      const bytes = new Uint8Array(await read(m.file));
      const url = URL.createObjectURL(new Blob([bytes], { type: m.kind === 'jpg' ? 'image/jpeg' : 'image/png' }));
      images.set(m.id, { bytes, kind: m.kind, url, w: m.w, h: m.h });
    }
    const st = meta.state;
    for (const p of st.pages) if (p.src) p.src = idMap.get(p.src);
    st.forms = Object.fromEntries(Object.entries(st.forms || {}).map(([k, v]) => [idMap.get(k), v]).filter(([k]) => k));
    return { state: st, fileName: meta.fileName };
  } catch (e) {
    console.warn('Données PDF Facile illisibles', e);
    return null;
  }
}

async function addFile(file) {
  if (!state.pages.length) return openFile(file);
  if (!isPdfFile(file)) return toast(`« ${file.name} » n’est pas un PDF.`, 'error');
  busy('Ajout des pages…');
  try {
    const id = await loadSource(file);
    if (!id) return;
    const pages = await pagesFromSource(id);
    const first = state.pages.length;
    state.pages.push(...pages);
    commit();
    renderAll();
    scrollToPage(first);
    toast(`${pages.length} page${pages.length > 1 ? 's' : ''} ajoutée${pages.length > 1 ? 's' : ''} à la fin.`);
  } catch (e) {
    console.error(e);
    toast(`Impossible d’ajouter « ${file.name} ».`, 'error');
  } finally {
    busy(false);
  }
}

function outputName() {
  const base = fileName.replace(/\.pdf$/i, '') || 'document';
  return `${base} (modifié).pdf`;
}

async function download() {
  if (!state.pages.length) return;
  document.activeElement?.blur?.();
  busy('Préparation de votre PDF…');
  try {
    const bytes = await exportPdf(state, sources, images, fileName);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = outputName();
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 1000);
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    savedIndex = hIndex;
    toast('Votre PDF a été téléchargé.', 'success');
  } catch (e) {
    console.error(e);
    toast('Le PDF n’a pas pu être créé. ' + (e?.message || ''), 'error');
  } finally {
    busy(false);
  }
}

function setupDragAndDrop() {
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    depth++;
    document.body.classList.add('dragging');
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    if (--depth <= 0) {
      depth = 0;
      document.body.classList.remove('dragging');
    }
  });
  window.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    document.body.classList.remove('dragging');
    const files = [...e.dataTransfer.files];
    const pdfs = files.filter(isPdfFile);
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    if (state.pages.length && imgs.length && !pdfs.length) return insertImageFile(imgs[0]);
    if (!pdfs.length) return toast('Déposez un fichier PDF.', 'error');
    // Sur la colonne des pages : on ajoute. Ailleurs : on ouvre.
    if (state.pages.length && e.target.closest?.('.sidebar')) {
      for (const f of pdfs) await addFile(f);
    } else {
      await openFile(pdfs[0]);
      for (const f of pdfs.slice(1)) await addFile(f);
    }
  });
}

function setupKeyboard() {
  document.addEventListener('keydown', (e) => {
    if (!state.pages.length) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 's') {
      e.preventDefault();
      return download();
    }
    if (document.querySelector('dialog[open]')) return;
    const editing = e.target.closest?.('[contenteditable], input, textarea, select');
    if (editing) {
      if (e.key === 'Escape') e.target.blur();
      return;
    }
    if (mod && key === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
    } else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) {
      e.preventDefault();
      redo();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
      e.preventDefault();
      deleteAnnot(selectedId);
    } else if (e.key === 'Escape') {
      select(null);
      setTool('select');
    } else if (mod && (key === '+' || key === '=')) {
      e.preventDefault();
      zoom(1.2);
    } else if (mod && key === '-') {
      e.preventDefault();
      zoom(1 / 1.2);
    }
  });
}

// ─────────────────────────── Zoom et défilement ───────────────────────────
function fitWidth() {
  const avail = Math.max(200, $('viewer').clientWidth - 64);
  const widest = Math.max(...state.pages.map((p) => (totalRot(p) % 180 ? p.H : p.W)));
  scale = Math.min(2, Math.max(0.3, avail / widest));
  fitMode = true;
  updateZoomLabel();
}
function updateZoomLabel() {
  $('zoomLabel').textContent = `${Math.round((scale * 72) / 96 * 100)} %`;
}
function zoom(f) {
  const viewer = $('viewer');
  const i = currentPageIndex();
  const wrap = viewer.querySelector(`.page-wrap[data-index="${i}"]`);
  const rel = wrap ? (viewer.scrollTop - wrap.offsetTop) / wrap.offsetHeight : 0;
  scale = Math.min(4, Math.max(0.25, scale * f));
  fitMode = false;
  updateZoomLabel();
  renderAll();
  const w2 = viewer.querySelector(`.page-wrap[data-index="${i}"]`);
  if (w2) viewer.scrollTop = w2.offsetTop + rel * w2.offsetHeight;
}
function currentPageIndex() {
  const viewer = $('viewer');
  const mid = viewer.scrollTop + viewer.clientHeight / 3;
  let best = 0;
  for (const w of viewer.querySelectorAll('.page-wrap')) {
    if (w.offsetTop <= mid) best = +w.dataset.index;
  }
  return best;
}
function scrollToPage(i) {
  const w = $('viewer').querySelector(`.page-wrap[data-index="${i}"]`);
  if (w) $('viewer').scrollTo({ top: w.offsetTop - 16, behavior: 'smooth' });
}

// ─────────────────────────── Affichage des pages ───────────────────────────
/** clé de page → { scale, canvas, ready } */
const canvasCache = new Map();
const thumbCache = new Map();
let pageObserver;
let thumbObserver;

function getCanvas(p) {
  const key = pageKey(p);
  let c = canvasCache.get(key);
  if (c && c.scale === scale) return c;
  const canvas = el('canvas', 'page-canvas');
  c = {
    scale,
    canvas,
    ready: sources
      .get(p.src)
      .pdf.getPage(p.index + 1)
      .then((page) => renderPage(page, scale, canvas))
      .catch((e) => console.error('Rendu de page', e)),
  };
  canvasCache.set(key, c);
  return c;
}

function getLines(p) {
  const s = sources.get(p.src);
  if (!s.lines.has(p.index)) {
    s.lines.set(
      p.index,
      s.pdf
        .getPage(p.index + 1)
        .then(getTextLines)
        .catch(() => ({ lines: [], styles: {} })),
    );
  }
  return s.lines.get(p.index);
}

function getPageWidgets(p) {
  const s = sources.get(p.src);
  if (!s.widgets.has(p.index)) {
    s.widgets.set(
      p.index,
      s.pdf
        .getPage(p.index + 1)
        .then(getWidgets)
        .catch(() => []),
    );
  }
  return s.widgets.get(p.index);
}

function renderAll() {
  const host = $('pages');
  host.innerHTML = '';
  pageObserver?.disconnect();
  pageObserver = new IntersectionObserver(
    (entries) => {
      for (const en of entries) if (en.isIntersecting) loadPageContent(en.target);
    },
    { root: $('viewer'), rootMargin: '1200px 0px' },
  );
  state.pages.forEach((p, i) => host.appendChild(buildPage(p, i)));
  renderThumbs();
  updatePropbar();
  updateUndoButtons();
}

function buildPage(p, i) {
  const T = totalRot(p);
  const W = p.W * scale;
  const H = p.H * scale;
  const swap = T % 180 !== 0;
  const wrap = el('div', 'page-wrap');
  wrap.dataset.index = i;
  wrap.dataset.pageId = p.id;
  const slot = el('div', 'page-slot');
  slot.style.width = (swap ? H : W) + 'px';
  slot.style.height = (swap ? W : H) + 'px';
  const pg = el('div', 'page');
  pg.style.width = W + 'px';
  pg.style.height = H + 'px';
  pg.style.transform = `translate(-50%, -50%) rotate(${T}deg)`;
  const holder = el('div', 'canvas-holder');
  const forms = el('div', 'layer forms-layer');
  const lines = el('div', 'layer lines-layer');
  const annots = el('div', 'layer annots-layer');
  pg.append(holder, lines, forms, annots);
  slot.appendChild(pg);
  const label = el('div', 'page-label');
  label.textContent = `Page ${i + 1} sur ${state.pages.length}`;
  wrap.append(slot, label);
  pg.addEventListener('pointerdown', (e) => onPagePointerDown(e, p, pg));
  fillAnnots(annots, p);
  pageObserver.observe(wrap);
  return wrap;
}

async function loadPageContent(wrap) {
  if (wrap.dataset.loaded) return;
  wrap.dataset.loaded = '1';
  const p = state.pages.find((x) => x.id === wrap.dataset.pageId);
  if (!p) return;
  const pg = wrap.querySelector('.page');
  if (!p.src) return; // page blanche
  const c = getCanvas(p);
  pg.querySelector('.canvas-holder').appendChild(c.canvas);
  const [{ lines }, widgets] = await Promise.all([getLines(p), getPageWidgets(p)]);
  fillLines(pg, lines);
  buildForms(pg.querySelector('.forms-layer'), p, widgets);
}

function fillLines(pg, lines) {
  const layer = pg.querySelector('.lines-layer');
  layer.innerHTML = '';
  lines.forEach((l, n) => {
    const d = el('div', 'tline');
    d.dataset.n = n;
    place(d, l.x - 1, l.base - l.size * 0.95, l.w + 2, l.size * 1.2);
    layer.appendChild(d);
  });
}

/** Résultats de lecture des images, par page : { canvas, k, lib } */
const ocrCache = new Map();

async function runOcr(p) {
  const s = sources.get(p.src);
  const page = await s.pdf.getPage(p.index + 1);
  busy('Lecture du texte de l’image…');
  try {
    const res = await ocrPage(page, (v) => busy(`Lecture du texte de l’image… ${Math.round(v * 100)} %`));
    ocrCache.set(pageKey(p), { canvas: res.canvas, k: res.k, lib: buildGlyphLibrary(res.lines) });
    s.lines.set(p.index, Promise.resolve({ lines: res.lines, styles: {}, ocr: true }));
    return res.lines;
  } finally {
    busy(false);
  }
}

/** Données de lecture d'une page (relance la lecture si besoin, par exemple après réouverture). */
async function getOcr(p) {
  if (!ocrCache.has(pageKey(p))) await runOcr(p);
  return ocrCache.get(pageKey(p));
}

/** Pour une page sans texte (image, scan) : lit le texte de l'image puis rend les lignes cliquables. */
const ocrRunning = new Set();
async function ensureText(p, ask) {
  if (!p.src) return false;
  const s = sources.get(p.src);
  const { lines, ocr } = await getLines(p);
  if (lines.length || ocr) return false;
  const key = pageKey(p);
  if (ocrRunning.has(key)) return true;
  ocrRunning.add(key);
  try {
    const found = await runOcr(p);
    for (const q of state.pages) {
      if (q.src === p.src && q.index === p.index) {
        const pg = pageEl(q);
        if (pg) fillLines(pg, found);
      }
    }
    if (found.length) toast(`Texte reconnu (${found.length} ligne${found.length > 1 ? 's' : ''}). Cliquez sur une ligne pour la corriger.`, 'success');
    else if (ask) toast('Aucun texte n’a été trouvé sur cette page.', 'error');
  } catch (e) {
    console.error(e);
    toast('La lecture du texte a échoué.', 'error');
  } finally {
    ocrRunning.delete(key);
  }
  return true;
}

function place(e, x, y, w, h) {
  e.style.left = x * scale + 'px';
  e.style.top = y * scale + 'px';
  if (w != null) e.style.width = w * scale + 'px';
  if (h != null) e.style.height = h * scale + 'px';
}

function pageEl(p) {
  return $('pages').querySelector(`.page-wrap[data-page-id="${p.id}"] .page`);
}

/** Convertit un point de l'écran en coordonnées de page (points, page non tournée). */
function clientToPage(pg, p, cx, cy) {
  const r = pg.parentElement.getBoundingClientRect();
  const [ux, uy] = rotPt(cx - (r.left + r.width / 2), cy - (r.top + r.height / 2), totalRot(p));
  return [(ux + (p.W * scale) / 2) / scale, (uy + (p.H * scale) / 2) / scale];
}
function clientDelta(p, dx, dy) {
  const [ux, uy] = rotPt(dx, dy, totalRot(p));
  return [ux / scale, uy / scale];
}

// ─────────────────────────── Formulaires ───────────────────────────
function buildForms(layer, p, widgets) {
  layer.innerHTML = '';
  const values = state.forms[p.src] || {};
  for (const w of widgets) {
    const key = `${p.src}::${w.name}`;
    let input;
    const cur = w.name in values ? values[w.name] : null;
    if (w.kind === 'text' || w.kind === 'textarea') {
      input = el(w.kind === 'textarea' ? 'textarea' : 'input', 'form-field');
      if (w.kind === 'text') input.type = 'text';
      input.value = cur ?? (typeof w.value === 'string' ? w.value : '');
      if (w.maxLen) input.maxLength = w.maxLen;
      const fs = Math.min(w.h * 0.7, 12) * scale;
      input.style.fontSize = (w.kind === 'textarea' ? Math.min(fs, 12 * scale) : fs) + 'px';
      if (w.comb && w.maxLen) input.style.letterSpacing = `${(w.w / w.maxLen - 7) * scale}px`;
      input.addEventListener('input', () => {
        setFormValue(p.src, w.name, input.value, false);
        for (const o of document.querySelectorAll(`.form-field[data-key="${CSS.escape(key)}"]`)) if (o !== input) o.value = input.value;
      });
      input.addEventListener('change', () => commit());
    } else if (w.kind === 'checkbox') {
      input = el('input', 'form-field check');
      input.type = 'checkbox';
      input.checked = cur ?? (w.value != null && w.value !== 'Off' && w.value === w.exportValue);
      input.addEventListener('change', () => {
        setFormValue(p.src, w.name, input.checked, true);
        for (const o of document.querySelectorAll(`.form-field[data-key="${CSS.escape(key)}"]`)) o.checked = input.checked;
      });
    } else if (w.kind === 'radio') {
      input = el('input', 'form-field check radio');
      input.type = 'radio';
      input.name = key;
      input.value = w.buttonValue ?? '';
      input.checked = (cur ?? w.value) === w.buttonValue;
      input.addEventListener('change', () => input.checked && setFormValue(p.src, w.name, w.buttonValue, true));
    } else if (w.kind === 'select') {
      input = el('select', 'form-field');
      input.appendChild(el('option', '', ''));
      for (const o of w.options) {
        const opt = el('option');
        opt.value = o.exportValue ?? o.displayValue;
        opt.textContent = o.displayValue ?? o.exportValue;
        input.appendChild(opt);
      }
      const v = cur ?? (Array.isArray(w.value) ? w.value[0] : w.value);
      input.value = v ?? '';
      input.style.fontSize = Math.min(w.h * 0.65, 12) * scale + 'px';
      input.addEventListener('change', () => setFormValue(p.src, w.name, input.value, true));
    }
    if (!input) continue;
    input.dataset.key = key;
    input.title = w.name;
    if (w.readOnly) input.disabled = true;
    place(input, w.x, w.y, w.w, w.h);
    layer.appendChild(input);
  }
}

function setFormValue(src, name, value, doCommit) {
  (state.forms[src] ||= {})[name] = value;
  if (doCommit) commit();
}

// ─────────────────────────── Annotations ───────────────────────────
function findAnnot(id) {
  for (const p of state.pages) {
    const a = p.annots.find((x) => x.id === id);
    if (a) return { p, a };
  }
  return null;
}

function fillAnnots(layer, p) {
  layer.innerHTML = '';
  for (const a of p.annots) layer.appendChild(buildAnnot(a, p));
}

function refreshAnnots(p) {
  const pg = pageEl(p);
  if (pg) fillAnnots(pg.querySelector('.annots-layer'), p);
}

function styleText(body, a) {
  body.style.fontFamily = CSS_FONTS[a.font];
  body.style.fontSize = a.size * scale + 'px';
  body.style.fontWeight = a.bold ? '700' : '400';
  body.style.fontStyle = a.italic ? 'italic' : 'normal';
  body.style.color = a.color;
  body.style.lineHeight = String(LINE_HEIGHT);
}

function makeEditable(body) {
  try {
    body.contentEditable = 'plaintext-only';
  } catch {
    body.contentEditable = 'true';
    body.addEventListener('paste', (e) => {
      e.preventDefault();
      document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
    });
  }
}

const readText = (body) => body.innerText.replace(/\r/g, '').replace(/\n$/, '');

function buildAnnot(a, p) {
  const e = el('div', `annot annot-${a.type}`);
  e.dataset.id = a.id;
  if (a.id === selectedId) e.classList.add('selected');

  if (a.type === 'highlight' || a.type === 'whiteout') {
    place(e, a.x, a.y, a.w, a.h);
    const fill = el('div', 'fill');
    fill.style.background = a.color;
    e.append(fill, el('div', 'handle'));
    return e;
  }

  place(e, a.x, a.y);
  e.style.transform = `rotate(${-(a.cr || 0)}deg)`;

  if (a.type === 'image') {
    e.style.width = a.w * scale + 'px';
    e.style.height = a.h * scale + 'px';
    const img = el('img');
    img.src = images.get(a.imgId)?.url || '';
    img.draggable = false;
    img.alt = '';
    e.append(img, el('div', 'handle'));
    return e;
  }

  // Texte ajouté ou texte corrigé
  const body = el('div', 'tbody');
  makeEditable(body);
  body.spellcheck = true;
  body.dataset.ph = 'Tapez votre texte';
  body.textContent = a.text;
  styleText(body, a);
  if (a.type === 'edit') {
    e.style.setProperty('--bg', a.bg);
    e.style.setProperty('--pad', scale + 'px');
    body.style.minWidth = a.minW * scale + 'px';
    if (a.clone && !a.cloneOff) {
      // affichage avec les lettres de l'image ; le texte normal réapparaît pendant la saisie
      e.classList.add('has-clone');
      const c = el('div', 'clone');
      place(c, a.clone.x - a.x, a.clone.top - a.y, a.clone.coverW, a.clone.h);
      const img = el('img');
      img.src = images.get(a.clone.imgId)?.url || '';
      img.draggable = false;
      img.style.width = a.clone.w * scale + 'px';
      img.style.height = a.clone.h * scale + 'px';
      c.appendChild(img);
      e.appendChild(c);
    }
  }
  const grip = el('div', 'grip', ICONS.move);
  grip.title = 'Déplacer';
  e.append(body, grip);

  body.addEventListener('input', () => {
    a.text = readText(body);
  });
  body.addEventListener('focus', () => select(a.id));
  body.addEventListener('blur', () => finishTextEdit(a, p));
  return e;
}

function finishTextEdit(a, p) {
  if (!p.annots.includes(a)) return;
  const unchanged = a.type === 'edit' && a.text === a.orig && !a.styled;
  if (a.ocrLine && !a.cloneOff && !unchanged) return finishCloneEdit(a, p);
  if ((a.type === 'text' && !a.text.trim()) || unchanged) {
    p.annots = p.annots.filter((x) => x !== a);
    if (selectedId === a.id) selectedId = null;
    setTimeout(() => {
      // la page peut avoir été reconstruite entre-temps
      refreshAnnots(p);
      updatePropbar();
    });
  }
  if (JSON.stringify(state) !== history[hIndex]) commit();
}

/** Recompose la ligne corrigée avec les lettres de l'image d'origine. */
async function finishCloneEdit(a, p) {
  const text = a.text;
  try {
    const ocr = await getOcr(p);
    if (a.text !== text || !p.annots.includes(a)) return; // modifiée entre-temps
    const r = composeLine(ocr, { ...a.ocrLine, font: a.font, bold: a.bold, italic: a.italic }, text);
    if (r) {
      const blob = await new Promise((res) => r.canvas.toBlob(res, 'image/png'));
      const id = uid('img');
      images.set(id, { bytes: new Uint8Array(await blob.arrayBuffer()), kind: 'png', url: URL.createObjectURL(blob), w: r.canvas.width, h: r.canvas.height });
      a.clone = { imgId: id, x: r.x, top: r.top, w: r.w, h: r.h, coverW: r.coverW };
    }
  } catch (e) {
    console.error(e);
    a.cloneOff = true;
  }
  if (document.activeElement?.closest?.(`.annot[data-id="${a.id}"]`)) return; // on écrit de nouveau dedans
  refreshAnnots(p);
  if (JSON.stringify(state) !== history[hIndex]) commit();
}

function select(id) {
  selectedId = id;
  for (const e of document.querySelectorAll('.annot')) e.classList.toggle('selected', e.dataset.id === id);
  updatePropbar();
}

function deleteAnnot(id) {
  const f = findAnnot(id);
  if (!f) return;
  f.p.annots = f.p.annots.filter((x) => x !== f.a);
  selectedId = null;
  commit();
  refreshAnnots(f.p);
  updatePropbar();
}

function addAnnot(p, a, focus) {
  p.annots.push(a);
  selectedId = a.id;
  refreshAnnots(p);
  updatePropbar();
  if (focus) {
    const body = pageEl(p)?.querySelector(`.annot[data-id="${a.id}"] .tbody`);
    body?.focus();
    return body;
  }
}

// ─────────────────────────── Souris / doigt sur la page ───────────────────────────
function startDrag(e, onMove, onUp) {
  const sx = e.clientX;
  const sy = e.clientY;
  let moved = false;
  const move = (ev) => {
    if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
    moved = true;
    onMove(ev.clientX - sx, ev.clientY - sy, ev);
  };
  const up = (ev) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    onUp(moved, ev);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

function onPagePointerDown(e, p, pg) {
  if (e.button !== 0) return;
  if (e.target.closest('.form-field')) return;

  const annotEl = e.target.closest('.annot');
  if (annotEl) return onAnnotPointerDown(e, p, annotEl);

  if (document.activeElement?.classList?.contains('tbody')) document.activeElement.blur();
  const [x, y] = clientToPage(pg, p, e.clientX, e.clientY);

  if (tool === 'select') {
    select(null);
  } else if (tool === 'text') {
    e.preventDefault();
    createText(p, x, y);
  } else if (tool === 'edit') {
    const line = e.target.closest('.tline');
    if (line) {
      e.preventDefault();
      createEdit(p, pg, +line.dataset.n, x);
    } else {
      select(null);
      ensureText(p, true);
    }
  } else if (tool === 'highlight' || tool === 'whiteout') {
    e.preventDefault();
    drawRect(e, p, pg, x, y);
  }
}

function onAnnotPointerDown(e, p, annotEl) {
  const f = findAnnot(annotEl.dataset.id);
  if (!f) return;
  const a = f.a;
  if (e.target.closest('.tbody')) {
    select(a.id);
    return; // laisse le curseur se placer dans le texte
  }
  e.preventDefault();
  if (document.activeElement?.classList?.contains('tbody')) document.activeElement.blur();
  select(a.id);
  const ox = a.x, oy = a.y, ow = a.w, oh = a.h;

  if (e.target.closest('.handle')) {
    startDrag(
      e,
      (dx, dy) => {
        const [ux, uy] = clientDelta(p, dx, dy);
        if (a.type === 'image') {
          const [cx] = rotPt(ux, uy, -(a.cr || 0));
          a.w = Math.max(10, ow + cx);
          a.h = (a.w * oh) / ow;
        } else {
          a.w = Math.max(3, ow + ux);
          a.h = Math.max(3, oh + uy);
        }
        place(annotEl, a.x, a.y, a.w, a.h);
      },
      (moved) => moved && commit(),
    );
    return;
  }

  startDrag(
    e,
    (dx, dy) => {
      const [ux, uy] = clientDelta(p, dx, dy);
      a.x = ox + ux;
      a.y = oy + uy;
      place(annotEl, a.x, a.y);
    },
    (moved) => {
      if (moved) commit();
      else if (a.type === 'text' || a.type === 'edit') annotEl.querySelector('.tbody')?.focus();
    },
  );
}

function createText(p, x, y) {
  const size = 14;
  const cr = totalRot(p);
  const [dx, dy] = rotPt(0, size * 0.6, cr);
  const a = { id: uid('a'), type: 'text', x: x - dx, y: y - dy, size, font: 'helv', bold: false, italic: false, color: '#000000', text: '', cr };
  addAnnot(p, a, true);
  setTool('select');
}

async function createEdit(p, pg, n, clickX) {
  const { lines, styles } = await getLines(p);
  const line = lines[n];
  if (!line) return;
  const page = await sources.get(p.src).pdf.getPage(p.index + 1);
  const { font, bold, italic } = guessFont(page, line.fontName, styles);
  const { color, bg } = sampleColors(p, line);
  const size = Math.round(line.size * 10) / 10;
  const a = {
    id: uid('a'), type: 'edit',
    x: line.x, y: line.base - FIRST_BASELINE[font] * size,
    size, font, bold, italic, color, bg,
    text: line.text, orig: line.text, minW: line.w, cr: 0,
  };
  if (line.ocr && line.chars) {
    // ligne lue dans une image : la correction sera écrite avec les lettres de l'image
    const rgb = (h) => hexToRgb01(h).map((v) => Math.round(v * 255));
    a.ocrLine = { orig: line.text, chars: line.chars, region: line.region, base: line.base, size: line.size, lineIndex: n, ink: rgb(color), bg: rgb(bg) };
  }
  const body = addAnnot(p, a, true);
  // place le curseur à peu près là où l'on a cliqué
  const node = body?.firstChild;
  if (node) {
    const pos = Math.max(0, Math.min(line.text.length, Math.round(((clickX - line.x) / line.w) * line.text.length)));
    const r = document.createRange();
    r.setStart(node, pos);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
}

/** Devine la couleur du texte et celle du fond autour d'une ligne, à partir du rendu. */
function sampleColors(p, line) {
  const fallback = { color: '#000000', bg: '#ffffff' };
  const c = canvasCache.get(pageKey(p));
  if (!c || !c.canvas.width) return fallback;
  try {
    const k = c.canvas.width / p.W;
    const x0 = Math.max(0, Math.floor((line.x - 2) * k));
    const y0 = Math.max(0, Math.floor((line.base - line.size * 1.0) * k));
    const x1 = Math.min(c.canvas.width - 1, Math.ceil((line.x + line.w + 2) * k));
    const y1 = Math.min(c.canvas.height - 1, Math.ceil((line.base + line.size * 0.3) * k));
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    const data = c.canvas.getContext('2d', { willReadFrequently: true }).getImageData(x0, y0, w, h).data;
    const px = (x, y) => {
      const i = (y * w + x) * 4;
      return [data[i], data[i + 1], data[i + 2]];
    };
    const counts = new Map();
    const vote = ([r, g, b]) => {
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const v = counts.get(key) || { n: 0, r: 0, g: 0, b: 0 };
      v.n++;
      v.r += r;
      v.g += g;
      v.b += b;
      counts.set(key, v);
    };
    for (let x = 0; x < w; x++) {
      vote(px(x, 0));
      vote(px(x, h - 1));
    }
    for (let y = 0; y < h; y++) {
      vote(px(0, y));
      vote(px(w - 1, y));
    }
    const top = [...counts.values()].sort((m, n2) => n2.n - m.n)[0];
    const bgc = [top.r / top.n, top.g / top.n, top.b / top.n];
    let best = null;
    let bestD = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const q = px(x, y);
        const d = Math.abs(q[0] - bgc[0]) + Math.abs(q[1] - bgc[1]) + Math.abs(q[2] - bgc[2]);
        if (d > bestD) {
          bestD = d;
          best = q;
        }
      }
    }
    return { bg: rgbToHex(...bgc), color: best && bestD > 90 ? rgbToHex(...best) : '#000000' };
  } catch {
    return fallback;
  }
}

function drawRect(e, p, pg, x, y) {
  const layer = pg.querySelector('.annots-layer');
  const color = tool === 'highlight' ? HIGHLIGHT_COLORS[0] : '#ffffff';
  const type = tool;
  const ghost = el('div', `annot annot-${type} ghost`);
  const fill = el('div', 'fill');
  fill.style.background = color;
  ghost.appendChild(fill);
  place(ghost, x, y, 0, 0);
  layer.appendChild(ghost);
  let rect = null;
  startDrag(
    e,
    (dx, dy, ev) => {
      const [x2, y2] = clientToPage(pg, p, ev.clientX, ev.clientY);
      rect = { x: Math.min(x, x2), y: Math.min(y, y2), w: Math.abs(x2 - x), h: Math.abs(y2 - y) };
      place(ghost, rect.x, rect.y, rect.w, rect.h);
    },
    async (moved) => {
      ghost.remove();
      if (moved && rect && rect.w > 2 && rect.h > 2) {
        addAnnot(p, { id: uid('a'), type, ...rect, color });
        commit();
        return;
      }
      if (type === 'highlight' && p.src) {
        const { lines } = await getLines(p);
        const l = lines.find((q) => x >= q.x - 1 && x <= q.x + q.w + 1 && y >= q.base - q.size && y <= q.base + q.size * 0.3);
        if (l) {
          addAnnot(p, { id: uid('a'), type, x: l.x - 1, y: l.base - l.size * 0.85, w: l.w + 2, h: l.size * 1.1, color });
          commit();
        }
      }
    },
  );
}

// ─────────────────────────── Barre de propriétés ───────────────────────────
function updatePropbar() {
  const bar = $('propbar');
  const f = selectedId && findAnnot(selectedId);
  bar.innerHTML = '';
  if (!f) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const { a, p } = f;
  const change = (fn, now = true) => {
    fn();
    a.styled = true;
    if (a.ocrLine) a.cloneOff = true;
    refreshAnnots(p);
    if (now) commit();
  };
  // Les clics sur la barre ne doivent pas retirer le curseur du texte avant d'agir
  const keep = (b) => b.addEventListener('pointerdown', (ev) => ev.preventDefault());

  if (a.type === 'text' || a.type === 'edit') {
    bar.appendChild(el('span', 'prop-title', a.type === 'edit' ? 'Texte corrigé' : 'Texte'));
    const fontSel = el('select', 'prop-select');
    for (const [k, label] of Object.entries(FONT_LABELS)) {
      const o = el('option');
      o.value = k;
      o.textContent = label;
      fontSel.appendChild(o);
    }
    fontSel.value = a.font;
    fontSel.title = 'Police';
    fontSel.onchange = () => change(() => (a.font = fontSel.value));
    bar.appendChild(fontSel);

    const sizeBox = el('div', 'prop-size');
    const minus = el('button', 'icon-btn small', '−');
    const input = el('input');
    input.type = 'number';
    input.min = '4';
    input.max = '200';
    input.step = '0.5';
    input.value = a.size;
    input.title = 'Taille';
    const plus = el('button', 'icon-btn small', '+');
    keep(minus);
    keep(plus);
    minus.onclick = () => change(() => (a.size = Math.max(4, Math.round(a.size) - 1)));
    plus.onclick = () => change(() => (a.size = Math.min(200, Math.round(a.size) + 1)));
    input.onchange = () => {
      const v = parseFloat(input.value);
      if (v >= 4 && v <= 200) change(() => (a.size = v));
    };
    sizeBox.append(minus, input, plus);
    bar.appendChild(sizeBox);

    const bold = el('button', 'icon-btn toggle' + (a.bold ? ' on' : ''), ICONS.bold);
    bold.title = 'Gras';
    keep(bold);
    bold.onclick = () => change(() => (a.bold = !a.bold));
    const italic = el('button', 'icon-btn toggle' + (a.italic ? ' on' : ''), ICONS.italic);
    italic.title = 'Italique';
    keep(italic);
    italic.onclick = () => change(() => (a.italic = !a.italic));
    bar.append(bold, italic);

    bar.appendChild(colorInput('Couleur du texte', a.color, (v) => change(() => (a.color = v))));
    if (a.ocrLine) {
      const orig = el('button', 'btn small' + (a.cloneOff ? '' : ' on-blue'), a.cloneOff ? 'Revenir aux lettres d’origine' : 'Lettres d’origine ✓');
      orig.title = 'Écrire la correction avec les lettres de l’image elle-même';
      keep(orig);
      orig.onclick = async () => {
        if (!a.cloneOff) return;
        a.cloneOff = false;
        await finishCloneEdit(a, p);
        updatePropbar();
      };
      bar.appendChild(orig);
    }
    if (a.type === 'edit') bar.appendChild(colorInput('Couleur du fond', a.bg, (v) => change(() => (a.bg = v)), 'Fond'));
  } else if (a.type === 'highlight') {
    bar.appendChild(el('span', 'prop-title', 'Surlignage'));
    for (const c of HIGHLIGHT_COLORS) {
      const s = el('button', 'swatch' + (c === a.color ? ' on' : ''));
      s.style.background = c;
      s.title = 'Couleur';
      s.onclick = () => change(() => (a.color = c));
      bar.appendChild(s);
    }
  } else if (a.type === 'whiteout') {
    bar.appendChild(el('span', 'prop-title', 'Zone masquée'));
    bar.appendChild(colorInput('Couleur', a.color, (v) => change(() => (a.color = v))));
  } else if (a.type === 'image') {
    bar.appendChild(el('span', 'prop-title', 'Image'));
    bar.appendChild(el('span', 'muted', 'Glissez pour déplacer, tirez le coin pour agrandir.'));
  }

  bar.appendChild(el('div', 'spacer'));
  const del = el('button', 'btn small danger', ICONS.trash + 'Supprimer');
  keep(del);
  del.onclick = () => deleteAnnot(a.id);
  bar.appendChild(del);
}

function colorInput(title, value, onChange, label = 'Couleur') {
  const wrap = el('label', 'prop-color');
  wrap.title = title;
  const input = el('input');
  input.type = 'color';
  input.value = value;
  input.onchange = () => onChange(input.value);
  wrap.append(input, el('span', '', label));
  return wrap;
}

// ─────────────────────────── Images et signature ───────────────────────────
async function prepareImage(blob, forcePng = false) {
  const bmp = await createImageBitmap(blob);
  const max = 3000;
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k);
  const h = Math.round(bmp.height * k);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  const jpg = !forcePng && blob.type === 'image/jpeg';
  const out = await new Promise((r) => canvas.toBlob(r, jpg ? 'image/jpeg' : 'image/png', 0.92));
  return { bytes: new Uint8Array(await out.arrayBuffer()), kind: jpg ? 'jpg' : 'png', url: URL.createObjectURL(out), w, h };
}

async function placeImage(img, widthPt) {
  const id = uid('img');
  images.set(id, img);
  const i = currentPageIndex();
  const p = state.pages[i];
  const cr = totalRot(p);
  const pageW = cr % 180 ? p.H : p.W;
  const w = Math.min(widthPt, pageW * 0.6);
  const h = (w * img.h) / img.w;
  // au centre de la partie visible de la page
  let cx = p.W / 2;
  let cy = p.H / 2;
  const pg = pageEl(p);
  if (pg) {
    const v = $('viewer').getBoundingClientRect();
    const r = pg.parentElement.getBoundingClientRect();
    const sx = (Math.max(v.left, r.left) + Math.min(v.right, r.right)) / 2;
    const sy = (Math.max(v.top, r.top) + Math.min(v.bottom, r.bottom)) / 2;
    [cx, cy] = clientToPage(pg, p, sx, sy);
  }
  const [dx, dy] = rotPt(w / 2, h / 2, cr);
  addAnnot(p, { id: uid('a'), type: 'image', imgId: id, x: cx - dx, y: cy - dy, w, h, cr });
  commit();
  setTool('select');
}

async function insertImageFile(file) {
  if (!state.pages.length) return;
  try {
    busy('Ajout de l’image…');
    const img = await prepareImage(file);
    await placeImage(img, (img.w * 72) / 150);
    toast('Image ajoutée. Glissez-la où vous voulez.');
  } catch (e) {
    console.error(e);
    toast('Cette image n’a pas pu être lue.', 'error');
  } finally {
    busy(false);
  }
}

const SIG_KEY = 'pdf-facile.signature';
const SIG_COLORS = ['#111111', '#1c3faa'];
let sigColor = SIG_COLORS[0];
let sigDirty = false;

function setupSignature() {
  const pad = $('sigPad');
  const ctx = pad.getContext('2d');
  let last = null;
  const pos = (e) => {
    const r = pad.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * pad.width, ((e.clientY - r.top) / r.height) * pad.height];
  };
  pad.addEventListener('pointerdown', (e) => {
    pad.setPointerCapture(e.pointerId);
    last = pos(e);
    ctx.fillStyle = sigColor;
    ctx.beginPath();
    ctx.arc(last[0], last[1], 2.5, 0, Math.PI * 2);
    ctx.fill();
    sigDirty = true;
  });
  pad.addEventListener('pointermove', (e) => {
    if (!last) return;
    const pt = pos(e);
    ctx.strokeStyle = sigColor;
    ctx.lineWidth = e.pressure && e.pointerType === 'pen' ? 2 + e.pressure * 5 : 5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(...last);
    ctx.lineTo(...pt);
    ctx.stroke();
    last = pt;
  });
  const end = () => (last = null);
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);

  $('sigClear').onclick = () => {
    ctx.clearRect(0, 0, pad.width, pad.height);
    sigDirty = false;
  };
  const colors = $('sigColors');
  for (const c of SIG_COLORS) {
    const b = el('button', 'swatch' + (c === sigColor ? ' on' : ''));
    b.type = 'button';
    b.style.background = c;
    b.title = c === SIG_COLORS[0] ? 'Noir' : 'Bleu';
    b.onclick = () => {
      sigColor = c;
      for (const o of colors.children) o.classList.toggle('on', o === b);
    };
    colors.appendChild(b);
  }
  $('sigLast').onclick = async () => {
    $('sigDialog').close('cancel');
    const url = localStorage.getItem(SIG_KEY);
    if (url) placeSignatureBlob(await (await fetch(url)).blob());
  };
  $('sigDialog').addEventListener('close', async () => {
    if ($('sigDialog').returnValue !== 'ok') return;
    if (!sigDirty) return toast('Dessinez votre signature avant de la placer.', 'error');
    const blob = trimCanvas(pad);
    if (!blob) return;
    try {
      localStorage.setItem(SIG_KEY, await blobToDataUrl(blob));
    } catch {
      /* stockage plein ou désactivé */
    }
    placeSignatureBlob(blob);
  });
}

function openSignature() {
  if (!state.pages.length) return;
  const pad = $('sigPad');
  pad.getContext('2d').clearRect(0, 0, pad.width, pad.height);
  sigDirty = false;
  $('sigLast').hidden = !localStorage.getItem(SIG_KEY);
  $('sigDialog').returnValue = '';
  $('sigDialog').showModal();
}

async function placeSignatureBlob(blob) {
  const img = await prepareImage(blob, true);
  await placeImage(img, 160);
  toast('Signature ajoutée. Glissez-la à sa place.');
}

function trimCanvas(c) {
  const { width: w, height: h } = c;
  const d = c.getContext('2d').getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 10) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const pad = 6;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad);
  y1 = Math.min(h - 1, y1 + pad);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  const url = out.toDataURL('image/png');
  return dataUrlToBlob(url);
}

function dataUrlToBlob(url) {
  const [head, b64] = url.split(',');
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: head.match(/:(.*?);/)[1] });
}

function blobToDataUrl(blob) {
  return new Promise((r) => {
    const fr = new FileReader();
    fr.onload = () => r(fr.result);
    fr.readAsDataURL(blob);
  });
}

// ─────────────────────────── Colonne des pages ───────────────────────────
function renderThumbs() {
  const host = $('thumbs');
  host.innerHTML = '';
  thumbObserver?.disconnect();
  thumbObserver = new IntersectionObserver(
    (entries) => {
      for (const en of entries) if (en.isIntersecting) loadThumb(en.target);
    },
    { root: host, rootMargin: '400px 0px' },
  );
  const cur = currentPageIndex();
  state.pages.forEach((p, i) => {
    const T = totalRot(p);
    const swap = T % 180 !== 0;
    const k = 110 / (swap ? p.H : p.W);
    const t = el('div', 'thumb' + (i === cur ? ' current' : ''));
    t.dataset.index = i;
    t.dataset.pageId = p.id;
    t.draggable = true;
    const box = el('div', 'thumb-box');
    box.style.width = (swap ? p.H : p.W) * k + 'px';
    box.style.height = (swap ? p.W : p.H) * k + 'px';
    const inner = el('div', 'thumb-inner');
    inner.style.width = p.W * k + 'px';
    inner.style.height = p.H * k + 'px';
    inner.style.transform = `translate(-50%, -50%) rotate(${T}deg)`;
    box.appendChild(inner);
    const num = el('div', 'thumb-num', String(i + 1));
    const actions = el('div', 'thumb-actions');
    const btn = (icon, title, fn) => {
      const b = el('button', 'icon-btn small', ICONS[icon]);
      b.title = title;
      b.onclick = (ev) => {
        ev.stopPropagation();
        fn();
      };
      actions.appendChild(b);
    };
    btn('rotLeft', 'Pivoter à gauche', () => rotatePage(i, -90));
    btn('rotRight', 'Pivoter à droite', () => rotatePage(i, 90));
    btn('up', 'Monter', () => movePage(i, i - 1));
    btn('down', 'Descendre', () => movePage(i, i + 2));
    btn('trash', 'Supprimer la page', () => deletePage(i));
    t.append(box, num, actions);
    t.onclick = () => scrollToPage(i);
    t.addEventListener('dragstart', (ev) => {
      ev.dataTransfer.setData('text/x-page', String(i));
      ev.dataTransfer.effectAllowed = 'move';
      t.classList.add('dragging');
    });
    t.addEventListener('dragend', () => t.classList.remove('dragging'));
    t.addEventListener('dragover', (ev) => {
      if (![...ev.dataTransfer.types].includes('text/x-page')) return;
      ev.preventDefault();
      const r = t.getBoundingClientRect();
      const after = ev.clientY > r.top + r.height / 2;
      t.classList.toggle('drop-before', !after);
      t.classList.toggle('drop-after', after);
    });
    t.addEventListener('dragleave', () => t.classList.remove('drop-before', 'drop-after'));
    t.addEventListener('drop', (ev) => {
      const from = ev.dataTransfer.getData('text/x-page');
      t.classList.remove('drop-before', 'drop-after');
      if (from === '') return;
      ev.preventDefault();
      ev.stopPropagation();
      const r = t.getBoundingClientRect();
      movePage(+from, ev.clientY > r.top + r.height / 2 ? i + 1 : i);
    });
    host.appendChild(t);
    thumbObserver.observe(t);
  });
}

function loadThumb(t) {
  if (t.dataset.loaded) return;
  t.dataset.loaded = '1';
  const p = state.pages.find((x) => x.id === t.dataset.pageId);
  if (!p || !p.src) return;
  const key = pageKey(p);
  let canvas = thumbCache.get(key);
  if (!canvas) {
    canvas = el('canvas');
    thumbCache.set(key, canvas);
    sources
      .get(p.src)
      .pdf.getPage(p.index + 1)
      .then((page) => renderPage(page, 110 / Math.min(p.W, p.H), canvas))
      .catch(() => {});
  }
  t.querySelector('.thumb-inner').appendChild(canvas);
}

/** Déplace la page « from » pour qu'elle se retrouve avant la position « to » actuelle. */
function movePage(from, to) {
  if (to < 0 || to > state.pages.length) return;
  const [p] = state.pages.splice(from, 1);
  state.pages.splice(to > from ? to - 1 : to, 0, p);
  if (JSON.stringify(state) === history[hIndex]) return;
  commit();
  renderAll();
}

function rotatePage(i, d) {
  const p = state.pages[i];
  p.rot = (((p.rot + d) % 360) + 360) % 360;
  commit();
  const top = $('viewer').scrollTop;
  renderAll();
  $('viewer').scrollTop = top;
}

function deletePage(i) {
  if (state.pages.length === 1) return toast('Un PDF doit garder au moins une page.', 'error');
  state.pages.splice(i, 1);
  selectedId = null;
  commit();
  const top = $('viewer').scrollTop;
  renderAll();
  $('viewer').scrollTop = top;
  toast(`Page ${i + 1} supprimée. Ctrl+Z pour annuler.`);
}

function addBlankPage() {
  const i = currentPageIndex();
  const ref = state.pages[i];
  const swap = totalRot(ref) % 180 !== 0;
  const W = swap ? ref.H : ref.W;
  const H = swap ? ref.W : ref.H;
  state.pages.splice(i + 1, 0, { id: uid('p'), src: null, index: 0, view: [0, 0, W, H], W, H, baseRot: 0, rot: 0, annots: [] });
  commit();
  renderAll();
  scrollToPage(i + 1);
}

// Garde la miniature de la page courante en évidence
let scrollRaf = 0;
$('viewer').addEventListener('scroll', () => {
  cancelAnimationFrame(scrollRaf);
  scrollRaf = requestAnimationFrame(() => {
    const cur = currentPageIndex();
    for (const t of document.querySelectorAll('.thumb')) t.classList.toggle('current', +t.dataset.index === cur);
  });
});

// Garde la page à la largeur de l'écran quand la fenêtre change de taille
let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!state.pages.length || !fitMode || document.activeElement?.isContentEditable) return;
    const i = currentPageIndex();
    const old = scale;
    fitWidth();
    if (Math.abs(old - scale) > 0.01) {
      renderAll();
      scrollToPage(i);
    }
  }, 250);
});

setupChrome();
showApp(false);
