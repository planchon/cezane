# Ingestion : tout ce qui se calcule une fois

Ces étapes ne dépendent pas du montage. Elles tournent en arrière-plan à l'import (ou à
l'arrivée d'un fichier généré) et sont mises en cache **par empreinte du fichier source** dans un
cache global (`~/Cezane/cache`) : un fichier utilisé dans deux projets n'est traité qu'une fois.

| Étape | Outil | Quand |
|---|---|---|
| Métadonnées | ffprobe | import |
| Proxy : H.264, fréquence d'images constante, rotation appliquée, keyframes rapprochées (accès rapide à n'importe quelle image), 960 px de grand côté | ffmpeg + encodeur matériel VideoToolbox | import |
| Copie pleine résolution : mêmes règles, grand côté plafonné à 2560 px (de la marge pour les zooms) | ffmpeg + VideoToolbox | au premier export |
| Audio en WAV 48 kHz | ffmpeg | import |
| Transcription mot à mot | whisper.cpp sur le GPU (Metal), modèle large-v3-turbo | import |
| Silences, changements de plan, loudness | ffmpeg (`silencedetect`, score de scène, `ebur128`) | import |
| Voix traitée : débruitage, égaliseur, de-esser, compresseur, sur le rush entier | ffmpeg (`arnndn`) | import, puis à chaque changement de preset voix |
| Vignettes et forme d'onde pour l'UI | ffmpeg | import |
| Détourage de personne | `cezane-vision` (Apple Vision, sur le Neural Engine, gratuit) ; modèles de détourage vidéo de FAL en secours si la qualité ne suffit pas | par passage, quand le montage le montre ([vitesse.md](vitesse.md)) |

## Notes

- **Deux branches en parallèle** : l'image (proxy, vignettes, changements de plan) et le son
  (WAV, silences, transcription). Chaque résultat est publié dès qu'il existe, et le détourage
  et la piste du sujet du lecteur lisent le proxy ([vitesse.md](vitesse.md)). Le HEVC est décodé
  sur la puce vidéo du Mac (`-hwaccel videotoolbox`).

- **H.264 obligatoire** : l'iPhone filme en HEVC par défaut, et Remotion ne peut pas décoder le
  HEVC pendant un rendu headless.
- **Fréquence constante** : les téléphones et les enregistrements d'écran sont souvent en
  fréquence d'images variable, source de décalages son/image.
- **Détourage** : Apple Vision fournit le détourage de personne sur macOS
  (`VNGeneratePersonSegmentationRequest`, et les masques par personne depuis macOS 14), appelé
  par un petit helper Swift. Le résultat est une vidéo avec transparence (WebM VP9 avec alpha),
  lue par Remotion.
- **Cache** : taille maximale avec éviction des éléments les moins utilisés (le disque est
  limité).
- Les traitements « à la première utilisation » ont pour clé le fichier **et** les paramètres
  (par exemple le passage et la résolution d'un détourage, le preset d'une voix).
