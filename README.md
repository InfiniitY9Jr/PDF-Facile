# PDF Facile

Application web pour modifier un PDF simplement, directement dans le navigateur.
Les fichiers ne quittent jamais l'appareil de l'utilisateur : tout est traité en local.

## Fonctions

- **Modifier le texte** : cliquer sur une ligne pour la corriger. L'appli recouvre l'ancienne ligne
  (avec la couleur du fond détectée) et réécrit le texte avec la police standard la plus proche
  (sans serif, serif ou machine à écrire, gras, italique, couleur).
- **Ajouter du texte**, **surligner**, **masquer** une zone, insérer une **image** ou une **signature** dessinée.
- **Remplir les formulaires** PDF.
- **Pages** : fusionner plusieurs PDF, réordonner (glisser-déposer), pivoter, supprimer, ajouter une page blanche.
- Annuler / rétablir illimité (Ctrl+Z / Ctrl+Y), téléchargement du résultat (Ctrl+S).
- Ouvre les PDF protégés par mot de passe.
- **PDF issus d'images ou de scans** : le texte est lu automatiquement (OCR en français, fait dans le
  navigateur avec Tesseract) puis se corrige comme un PDF normal. La correction est écrite avec les
  lettres de l'image elle-même (même police, même encre) ; le début de la ligne reste intact au pixel près.
  Une lettre absente de la page est imitée avec la police standard la plus proche.
- **Retouches ultérieures** : le PDF téléchargé contient, en pièces jointes, les fichiers d'origine et la
  liste des ajouts. En le rouvrant dans PDF Facile, tout reste modifiable.

## Limites connues

- Le texte d'origine n'est pas supprimé du fichier : il est recouvert. Il reste donc sélectionnable
  ou copiable avec certains logiciels. Même chose pour l'outil « Masquer » : ce n'est pas une
  suppression définitive d'informations confidentielles.
- La reconnaissance de texte peut se tromper sur un scan flou ; la police réécrite est une police standard.
- Le PDF téléchargé est plus lourd, car il embarque les fichiers d'origine pour permettre les retouches.
- Le texte corrigé ne se réorganise pas sur plusieurs lignes comme dans un traitement de texte.

## Développement

```bash
npm install
npm run dev      # serveur local
npm run build    # version de production dans dist/
```

Bibliothèques : [pdf.js](https://github.com/mozilla/pdf.js) (affichage, Apache-2.0) et
[@cantoo/pdf-lib](https://github.com/cantoo-scribe/pdf-lib) (écriture du PDF, MIT),
[tesseract.js](https://github.com/naptha/tesseract.js) (reconnaissance de texte, Apache-2.0).

La mise en ligne sur GitHub Pages se fait automatiquement à chaque envoi sur `main`
(voir `.github/workflows/deploy.yml`).
