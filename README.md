# Bippeur — séances de fractionné

Web app (PWA) qui génère les bips et les annonces vocales d'une séance de fractionné en course à pied, pensée pour être diffusée par un téléphone sur une enceinte Bluetooth en extérieur.

**Utiliser l'appli : https://cbt135.github.io/bippeur-seance-de-fractionne/**

## Fonctions

- Délai avant départ, échauffement, séries de répétitions Course / Récupération, récupération entre séries, récupération finale. Toutes les durées se saisissent en h / min / s.
- Plusieurs séries, chacune avec ses propres répétitions et durées (pyramides possibles). La dernière récupération de chaque série est ignorée : on passe directement à la récupération entre séries.
- 3 bips courts (un par seconde) avant chaque changement, puis un top distinct (double bip long) au début de l'étape.
- Annonce vocale après le top : « Course ! une minute trente secondes », « Récupération. trente secondes », « Série deux. », « Fin de la séance. Bravo ! ».
- Son au niveau maximal : bips en onde carrée légèrement saturée (timbre perçant), voix compressée et normalisée.
- **Le son continue téléphone verrouillé** (voir plus bas), avec pause / reprise depuis l'écran de verrouillage.
- Enregistrement de séances nommées (stockées sur le téléphone).
- Fonctionne hors ligne une fois chargée (service worker), installable sur l'écran d'accueil.

## Pourquoi le son ne s'arrête pas en veille

En veille, les navigateurs mobiles suspendent les minuteries JavaScript et la synthèse vocale. L'appli n'en dépend donc pas : au démarrage, **toute la séance est pré-calculée dans un seul fichier audio WAV** (bips + voix aux bons instants), puis lue par l'élément `<audio>`. Pour le téléphone, c'est une piste audio comme une autre, qui continue de jouer écran éteint. L'affichage se cale sur la position de lecture.

Format : PCM 8 bits mono 16 kHz, soit environ 1 Mo par minute (une séance de 1 h 30 fait environ 85 Mo en mémoire, générés en moins d'une seconde).

## Structure

| Fichier | Rôle |
|---|---|
| `index.html`, `style.css`, `app.js` | Interface, planification, rendu audio |
| `audio/voix.wav`, `audio/voix.json` | Sprite des mots prononcés et index des positions |
| `tools/gen_voix.py` | Régénère le sprite vocal avec [Piper](https://github.com/rhasspy/piper) |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA, mode hors ligne |

## Voix

Voix masculine de synthèse Piper `fr_FR-tom-medium` (modèle de Tjiho, https://git.bksp.space/Tjiho/French-tts-model-piper, AGPLv3), diction ralentie (`LENTEUR` dans le script). Pour régénérer :

```bash
pip install piper-tts
# modèle : https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-fr_FR-tom-medium.tar.bz2
python3 tools/gen_voix.py /chemin/fr_FR-tom-medium.onnx
```
