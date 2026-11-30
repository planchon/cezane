# Aller vite : lecteur direct, import, Claude

**Une petite modification se voit tout de suite.** Couper un plan, déplacer un titre ou une
image, changer un texte : rien de tout ça ne demande de rendu vidéo. Ce qui peut faire attendre,
c'est seulement la préparation des sources (proxy, détourage, LUT, traitement de la voix), et
l'export quand je le demande.

Décisions des 29 et 30 novembre 2026 (D40 à D46 et D48 à D52 dans [decisions.md](decisions.md)).

## Ce qu'on a mesuré le 29 sur 2911

Retracé depuis les journaux de Claude Code et du rendu :

| Étape | Durée | Dont |
|---|---|---|
| Import du rush (2 min 30, HEVC 60 i/s) | ≈ 2 min | conversion ≈ 1 min, transcription 13 s |
| Premier montage | 10 min 16 s | Claude ≈ 20 s ; deux `look` qui attendent le détourage puis expirent |
| Détourage du rush entier | 10 min 40 s | pour un plan détouré de 2,3 s |
| Lot de commentaires 1 à 7 | 3 min 48 s | Claude ≈ 40 s ; génération Codex ratée 171 s, `look` bloqué derrière |
| Rendu V3 (6 segments sur 36) | 73,5 s | |
| Rendu V4 (1 segment) | 25,9 s | ≈ 20 s pour un segment de 5 s |
| Rendu V2 (aucun segment) | 15,9 s | surtout le son, remixé en entier |

Claude réfléchit peu. Ce qui coûte, c'est d'attendre un rendu après chaque lot et de préparer des
sources entières alors qu'on n'en utilise qu'un bout. Le benchmark ([bench/](../bench/README.md))
refait ces mesures avant et après chaque étape.

## Le lecteur direct

L'app joue la composition `Timeline` elle-même, avec le lecteur de Remotion (`@remotion/player`),
au lieu d'un fichier rendu. C'est le même code et les mêmes props que l'export : l'image est
celle de l'export, aux sources près (les proxys).

- **Chaque modification se voit tout de suite**, qu'elle vienne de Claude ou de moi : l'app reçoit
  le nouveau montage et le lecteur le rejoue. Pas de rendu, pas d'attente.
- **Une source pas encore prête** (détourage ou LUT en cours de calcul, proxy pas fini) est jouée
  sans ce traitement, avec un repère « préparation… » sur le plan, puis remplacée quand elle est
  prête.
- **Fidélité** : à l'arrêt, le lecteur montre la frame exacte. En lecture, il peut sauter des
  images sur un passage lourd pour rester à l'heure : c'est la seule différence avec l'export.
- **Commentaires** : on commente sur le lecteur, à la frame près. La capture du commentaire est
  rendue par le serveur (une image fixe Remotion, la frame exacte), en arrière-plan.
- **Claude** vérifie toujours son travail avec `look` (images fixes rendues par le serveur).
- **Plus tard, si besoin** : pré-rendre un passage trop lourd pour la lecture, avec le cache de
  segments, et le jouer à sa place.

Le lecteur lit les proxys : ils sont légers à décoder, même avec plusieurs vidéos superposées.
Chaque plan est monté 1 s avant son début, caché et déjà sur sa première image
(`defaultPremountInSeconds`) : sans ça, une coupe montrait une image noire le temps que la vidéo
du plan suivant se cale (mesuré le 30 sur 2911 : 2 images noires en 12 s de lecture, aucune
après). L'export n'est pas concerné : il attend chaque image.

## Le son du lecteur

La chaîne voix (débruitage, égaliseur, de-esser, compresseur) tourne **une fois par rush**, sur le
rush entier, et le résultat est gardé en cache (clé : fichier source + preset).

- **Dans le lecteur**, la composition joue le son elle-même : chaque plan lit sa tranche de la
  voix déjà traitée, avec ses fondus de coupe ; la musique et les bruitages suivent leurs volumes.
  Une coupe ne recalcule donc rien. Le volume global vise −14 LUFS à partir de la loudness
  mesurée une fois par source.
- **À l'export**, ffmpeg mixe comme aujourd'hui, mais à partir des voix déjà traitées : il ne reste
  que l'assemblage, la musique sous la voix et la normalisation à −14 LUFS en deux passes.
- Différences entre le lecteur et l'export : la loudness exacte et la forme du ducking en mode
  sidechain (approchée dans le lecteur d'après les passages parlés).
- Le débruitage et le compresseur tournent en continu sur le rush, au lieu de repartir à zéro à
  chaque plan.
- Changer de preset voix (`audio_cleanup`) retraite les rushes une fois.

## Plus de versions du montage

Le montage est un seul état vivant, qu'on modifie et qu'on regarde dans le lecteur. Les versions
(V1, V2…) disparaissent. Le détail est dans [commentaires.md](commentaires.md).

- **Disparaissent** : les versions et leurs rendus, `versions.json`, le sélecteur de version, la
  comparaison A/B, la restauration d'une version, le rendu automatique après chaque session de
  Claude, « Corrigé dans V4 ».
- **Restent** : les révisions (historique fin, journal des changements de Claude), les
  commentaires (en aller simple depuis le 30 novembre, [commentaires.md](commentaires.md)), les
  variantes des éléments du canvas (ce ne sont pas des versions de la vidéo).
- **Annuler** (⌘Z) revient une révision en arrière ; un clic annule toute une session de Claude
  (retour à la révision d'avant la session).
- **Ce que Claude vient de changer** est surligné sur la timeline : les passages dont le contenu a
  changé pendant la session, calculés depuis les révisions (empreintes de segments avant et
  après).
- **L'export** rend le montage en 1080×1920 dans `Exports/<reel>.mp4`, et écrase l'export
  précédent. L'app indique si le montage a changé depuis le dernier export.

## Proxys et export

- **Proxy à l'import** : la première chose calculée pour une vidéo est un proxy de 960 px de
  grand côté (H.264 VideoToolbox, 30 i/s, rotation appliquée, une image clé toutes les 0,5 s).
- **Tout ce qui sert à travailler lit le proxy** : lecteur, vignettes, changements de plan, `look`,
  détourage et LUT du lecteur, piste du sujet.
- **L'export lit la pleine résolution.** La copie pleine résolution (grand côté plafonné à
  2560 px), le détourage et les LUT en pleine résolution ne sont faits qu'au premier export, puis
  gardés en cache.
- **La piste du sujet** est calculée une fois, sur le proxy ; ses coordonnées sont relatives à
  l'image et l'export la réutilise.
- **L'export garde le cache de segments** : un nouvel export ne re-rend que les segments qui ont
  changé depuis le précédent. Encodage x264 en CRF 18, la qualité d'abord.

## Ne préparer que ce qui sert

Le 29, le détourage du rush entier (10 min 40 s) a servi à un plan de 2,3 s.

- **Détourage seulement sur les passages utilisés** de chaque source, élargis à une grille de 2 s
  (un plan raccourci réutilise le même morceau) ; le cache garde les morceaux déjà faits. Le
  lecteur et `look` utilisent des morceaux de la taille du proxy, l'export en refait en pleine
  résolution, et la piste du sujet de chaque morceau rejoint celle du rush.
- **`look` ne détoure que les images qu'il montre** : Vision sur une image fixe est presque
  instantané. `look` n'attend donc plus le détourage du rush.

## L'étalonnage en direct

Révise D38. Avant, chaque couple LUT + intensité réencodait une copie complète de chaque source
avec ffmpeg, et une copie VP9 de son détourage. Passer de 80 % à 70 % refaisait tout.

- **La LUT est appliquée dans la composition**, sur le GPU : l'effet `lut` de `@remotion/effects`
  sur le `<Video>` de `@remotion/media`. L'intensité est mélangée dans la LUT elle-même (chaque
  point rapproché de l'identité), ce qui donne exactement le mélange de l'image en une passe. Le
  vignettage est déjà dessiné en direct.
- Changer de LUT ou d'intensité se voit **tout de suite** dans le lecteur.
- **L'export utilise le même shader** : le lecteur et l'export ont exactement la même couleur.
- Plus de copies étalonnées : rien à préparer, du disque en moins. Le détourage est étalonné de la
  même façon, en direct.
- À vérifier en l'écrivant : l'écart de couleur avec ffmpeg (interpolation trilinéaire sur le GPU,
  tétraédrique dans ffmpeg) sur les six LUT maison, et la tenue du shader en lecture et à l'export
  (Chrome headless tourne déjà sur le GPU, `gl: "angle"`).

## À l'import : le son et l'image en parallèle

Aujourd'hui, toutes les étapes s'enchaînent ([ingest.ts](../packages/engine/src/ingest.ts)). Elles
se séparent en deux branches lancées ensemble :

| Branche | Étapes | Matériel |
|---|---|---|
| Image | proxy → vignettes, affiche → changements de plan | encodeur vidéo (VideoToolbox) |
| Son | WAV → silences et loudness, forme d'onde → voix traitée → transcription | processeur, puis GPU (whisper) |

- L'analyse est coupée en deux : silences et loudness viennent du son, les changements de plan
  viennent du proxy.
- **Chaque résultat est publié dès qu'il existe** : l'asset reçoit ses fichiers dérivés un par un,
  et il est « prêt » quand tout est là.
- Chaque attente porte sur ce dont on a besoin : le lecteur attend le proxy, `look` le proxy, le
  premier montage la transcription et les silences.
- Deux imports à la fois, mais une seule transcription à la fois (GPU et mémoire).

## Claude commence avec la transcription

- La session du premier montage démarre dès que les A-rolls ont leur transcription et leurs
  silences, même si leur image est encore en cours.
- `overview` indique ce qui manque encore à chaque asset (« image en cours »).
- `transcript`, `edit`, `cut_silences` et `captions` marchent tout de suite ; `look` attend le
  proxy des assets concernés au lieu d'échouer.

## Moins d'attente dans la session de Claude

- **Outils de lecture en parallèle** : `look`, `transcript`, `overview` et `graphics` sont marqués
  « lecture seule » (`readOnlyHint`), pour que Claude Code puisse les lancer pendant qu'une
  génération tourne. Le 29, `look` a attendu 171 s derrière une génération.
- **Le contexte dans le premier message** : le serveur y met le résumé du projet et les dossiers
  des commentaires du lot (texte et captures), avec `--input-format stream-json`. Le guide dit que
  le contexte est déjà là. Gain mesuré le 29 : environ 2 s par session, donc en dernier.

## Sortis du plan

- **Brouillons 540×960 et encodage matériel** (ancien D44) : sans versions, il n'y a plus de
  brouillon à rendre. L'export reste en x264.
- **Le passage commenté d'abord** (ancien D46) : le lecteur direct montre tout, tout de suite.
- **Segments de 3 s** (ancien D45) : le rendu ne sert plus qu'à l'export, plus rare. On garde 5 s
  pour l'instant.

## Pas dans ce lot

- **Alléger chaque session** : ne charger que les outils Cezane et le guide, sans les outils
  intégrés de Claude Code ni mon `CLAUDE.md` global.
- **Choisir le modèle selon la tâche** : le plus fort pour le premier montage, un plus rapide pour
  les petites corrections.
- **Une transcription plus rapide** (silences sautés, transcription de macOS 26), à vérifier sur
  mon français avant tout.

## Ordre de réalisation

Le benchmark est relancé après chaque étape.

1. Proxy, import en deux branches et publication étape par étape.
2. Lecteur direct, voix traitée une fois par rush, étalonnage en direct ; plus de rendu automatique
   après une session.
3. Retrait des versions : commentaires ancrés sur le montage, export unique écrasé, migration des
   projets existants, ⌘Z et « Annuler la session ».
4. Détourage seulement sur ce qui sert, `look` qui ne détoure que ses images.
5. Premier montage lancé sur la transcription.
6. Outils de lecture en parallèle, contexte dans le premier message.

## Le bug du son du 29

Au premier rendu de 2911, le mix ne s'est pas arrêté : 77 h d'audio, un WAV de 105 Go, le disque
plein. La fin du mix (`apad` puis `atrim=duration`) dépendait des horodatages, que ffmpeg laissait
parfois vides : deux mix sur trois de la même révision s'emballaient. La fin est maintenant
comptée en échantillons (`apad=whole_len`, `atrim=end_sample`), et toute commande ffmpeg qui
dépasse de loin la durée attendue est arrêtée.
