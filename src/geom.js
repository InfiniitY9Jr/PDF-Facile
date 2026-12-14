// Outils partagés entre l'affichage et l'export

/** Hauteur d'une ligne de texte, en multiple de la taille de police. */
export const LINE_HEIGHT = 1.2;

/**
 * Position de la première ligne de base sous le haut de la boîte de texte,
 * en multiple de la taille de police, avec un interligne de 1,2.
 */
export const FIRST_BASELINE = { helv: 0.947, times: 0.938, courier: 0.867 };

export const CSS_FONTS = {
  helv: 'Helvetica, Arial, "Liberation Sans", "Nimbus Sans", sans-serif',
  times: '"Times New Roman", Times, "Liberation Serif", "Nimbus Roman", serif',
  courier: '"Courier New", Courier, "Liberation Mono", "Nimbus Mono PS", monospace',
};

export const FONT_LABELS = { helv: 'Sans serif', times: 'Serif', courier: 'Machine à écrire' };

/**
 * Fait tourner le point (x, y) d'un angle de -deg (sens écran, axe y vers le bas).
 * Sert à passer du repère d'un contenu tourné au repère de la page.
 */
export function rotPt(x, y, deg) {
  const t = (-deg * Math.PI) / 180;
  const c = Math.round(Math.cos(t) * 1e6) / 1e6;
  const s = Math.round(Math.sin(t) * 1e6) / 1e6;
  return [x * c - y * s, x * s + y * c];
}

export function hexToRgb01(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}
