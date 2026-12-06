# Journal des décisions

Chaque décision avec sa raison et les options écartées. Décisions prises les 15 et 16 novembre
2026, pendant la phase d'architecture.

## Produit

**D1 — Un outil perso, local, vertical d'abord.** Un seul utilisateur, sur son Mac. Format
principal 1080×1920 (TikTok, Reels, Shorts).

**D2 — Je relis le rendu final, pas une preview.** *Révisée le 30 novembre par D48.* La latence de rendu est acceptable ; on
optimise le temps de rendu (cache par segments) plutôt que de construire un lecteur temps réel.
*Écarté* : une preview temps réel façon Premiere, un projet à part entière.

**D3 — L'interface sert à regarder et à commenter.** Je ne monte pas à la main ; l'UI montre ce
que fait Claude et me permet de rester attentif. *Révisée le 30 novembre par D62* : je règle
moi-même les propriétés d'un clip.

**D4 — Interface à la Figma, outil commentaire au centre.** Barre d'outils minimale ; épingles et
zones sur les frames, plages sur la timeline ; versions comparables. *Les versions sont retirées le
30 novembre (D50).*

**D5 — Claude marque « corrigé », moi seul je valide.** *Remplacée le 30 novembre par D53* (les
commentaires vont en aller simple). Un commentaire n'est jamais fermé sans que j'aie vu le
résultat.

**D6 — Deux usages : monter des rushes, et créer des vidéos 100 % IA.** Les assets peuvent venir
de l'IA (script, personnages, images, vidéos, voix, musique).

**D7 — Publication reportée.** On verra plus tard ; contraintes notées dans
[plus-tard.md](plus-tard.md).

## Architecture

**D8 — Le projet est un ensemble de documents déclaratifs.** Claude édite par des outils typés ;
chaque modification est une révision. *Pourquoi* : undo, comparaison, commentaires ancrés sur des
ids stables, l'UI et Claude voient la même chose. *Écarté* : laisser Claude piloter ffmpeg
directement.

**D9 — L'IA pour le jugement, le déterministe pour le mécanique.** La philosophie du projet : un
écosystème de montage sur mon ordinateur, piloté par Claude, pour créer des vidéos rapidement.

**D10 — TypeScript + Bun.** *Pourquoi* : Remotion et Electron imposent l'écosystème JavaScript ;
un seul modèle partagé entre l'UI, le moteur et la composition Remotion ; le travail lourd est
fait par ffmpeg, Chrome et whisper, donc Rust apporterait peu en vitesse. *Écarté* : un cœur Rust
avec un worker Node pour Remotion (deux langages, modèle dupliqué).

**D11 — Claude Code headless (`claude -p`) plutôt que l'Agent SDK.** *Pourquoi* : rester sur
l'abonnement ; la documentation de l'Agent SDK demande une clé API (facturée au token) et ne
couvre pas explicitement l'usage d'un abonnement. Tous les outils vivent dans le serveur MCP, donc
changer d'avis ne touche qu'un adaptateur.

**D12 — Le serveur lance Claude, pas Electron.** *Pourquoi* : l'UI reste une simple interface, et
on peut aussi lancer Claude depuis la ligne de commande.

**D13 — Frugalité en tokens.** Grilles d'images, zoom ciblé, texte d'abord, dossier de
commentaire préparé, éditions groupées, `--strict-mcp-config`, sessions courtes. *Révisée le 30
novembre* : une conversation par session de montage (D54) et seulement les outils de Claude Code utiles (D56).

## Vidéo

**D14 — Remotion pour la composition et le motion design.** *Pourquoi* : rendu pro, belles
polices, Claude écrit bien du React, licence gratuite pour un indépendant. *Écarté* : graphe de
filtres ffmpeg seul (le ffmpeg local n'a d'ailleurs pas de rendu de texte), MLT, GStreamer
Editing Services.

**D15 — ffmpeg prépare les sources et fait le son.** Remotion ne fait nativement ni LUT ni
traitement audio.

**D16 — Trois niveaux de cache, segments qui suivent les plans.** Seuls les segments dont le
contenu a changé sont re-rendus ; un décalage dans le temps ne provoque pas de re-rendu.

**D17 — Normalisation en H.264 à l'import.** *Pourquoi* : l'iPhone filme en HEVC et Remotion ne
le décode pas en rendu headless ; la normalisation rend aussi les accès aux images rapides.

**D18 — Détourage de personne, pas de fond vert.** Apple Vision en local (gratuit), FAL en
secours. *Écarté* : chroma key ffmpeg (je n'ai pas de fond vert).

**D19 — Transcription locale avec whisper.cpp, débruitage avec DeepFilterNet.**

## Canvas et génération

**D20 — Un canvas libre, pas un éditeur de workflow.** C'est moi qui crée ; Claude lit et
intervient, il ne construit pas le canvas. *Écarté* : un graphe de nœuds façon ComfyUI.

**D21 — Workflows réutilisables.** Un groupe de cartes reliées s'enregistre et se relance sur de
nouvelles entrées.

**D22 — tldraw pour le canvas.** *Pourquoi* : formes personnalisées en React (cartes de
génération), flèches liées aux éléments avec texte, vidéos, sections, API complète. *Écarté* :
Excalidraw (MIT, mais pas d'éléments personnalisés ni de vidéo), React Flow (MIT, mais orienté
workflow). Licence : mode développement pendant le développement, licence hobby ensuite (à
confirmer, voir [stack.md](stack.md)).

**D23 — Barre de prompt directe, commentaire vers Claude.** Générer depuis la barre de prompt ne
coûte aucun token ; commenter un élément est une demande à Claude.

**D24 — Providers interchangeables, FAL en premier.** Registre de modèles lu depuis l'API de FAL,
formulaires générés depuis leurs schémas, coût affiché et confirmé avant toute dépense. N'importe
quel provider pour la voix et la musique.

**D25 — Clips du montage liés aux éléments du canvas.** Régénérer un plan met le montage à jour.

**D26 — Capture d'apps en composant des MCP existants.** Cezane ajoute l'enregistrement et la
mise en valeur, pas l'automatisation.

## v0.1 (16 novembre 2026)

**D27 — Codex comme fournisseur d'images gratuit.** `codex exec` génère des images sur
l'abonnement ChatGPT ; c'est le modèle par défaut de la barre de prompt. FAL reste pour la vidéo
et les modèles spécialisés, payants.

**D28 — `look` est une composition Remotion.** La grille d'images étiquetées (et l'avant/après)
est rendue par Remotion en une seule image, réduite à 720 px de large avant d'être envoyée à
Claude.

**D29 — MCP en Streamable HTTP sans session.** Un serveur MCP est créé par requête sur `/mcp` ;
le même point d'accès sert Claude headless et un Claude Code ouvert dans un terminal.

**D30 — Recherche d'outils désactivée pour Claude headless.** Avec la recherche d'outils, Claude
perd des tours à charger les outils Cezane ; ils sont chargés d'emblée (`ENABLE_TOOL_SEARCH=false`).

**D31 — Les projets de démo versionnent leurs documents, pas leurs médias.**

## Patte graphique (16 novembre 2026)

**D32 — Le look « Studio » remplace le look Cézanne dans les vidéos.** Le serif Fraunces, le
crème et la terracotta, les petites capitales espacées et les cartes à barre colorée faisaient
« généré par IA ». Les vidéos passent à Inter Tight serré en graisse moyenne, titres en deux tons,
étiquettes en Geist Mono, encre chaude et gris, bleu iOS pour le curseur. Cézanne reste dans
l'interface, l'icône, et dans les vidéos par des fonds peints générés avec Codex, floutés avec du
grain. Entrées de texte : léger flou et montée de 0,2 em, sans rebond. Options écartées : un look
100 % natif TikTok (crédible mais sans identité) et un look affiche en aplats (plus marqué, moins
adapté aux docs).

**D33 — Les captures d'écran servent aux docs, à l'onboarding et à l'aide, pas à l'UGC.** La
scène de capture fonctionne en vertical et en paysage, et montre où regarder ou cliquer avec un
curseur à la Figma (flèche et étiquette colorées) et une loupe.

**D34 — Les codes TikTok sont les réglages par défaut** (voir [tiktok.md](tiktok.md)). Ce sont
les zones sûres, les sous-titres sur une ligne en phrase normale et l'accroche en bloc natif. Le
look Hormozi n'est utilisé que si on le demande.

**D35 — Le texte derrière la personne est décidé par le rendu, pas par Claude.** Une marque
`behind` sur un graphique suffit. Le placement vient de la position de la tête mesurée par Vision,
et le texte reste devant sur un gros plan ou s'il n'y a pas d'espace au-dessus de la tête.

**D36 — Les textes passent en serif (Newsreader).** Titres, sous-titres et chiffres utilisent
Newsreader, auto-hébergé en police variable pour garder ses tailles optiques : la coupe
« display » en grand, la coupe « texte » en sous-titres. Le second ton est en italique. Inter Tight
reste pour les éléments d'interface (étiquette du curseur), Geist Mono pour les petites
étiquettes, TikTok Sans pour le style natif. Options montrées : Instrument Serif, Gloock,
EB Garamond, Young Serif.

**D37 — Sous-titres : on lit en avance, sans changer de couleur.** Toute la page est affichée ;
les mots déjà dits sont blancs, les suivants à 40 % d'opacité. Aucun changement de couleur sur
le mot actif (le style `pill` reste une option). Une page trop longue rapetisse au lieu de passer
sur deux lignes.

**D38 — L'étalonnage passe par des LUT 3D sur des copies en cache.** *Révisée le 30 novembre par D51 (LUT en direct sur le GPU).* Un `grade` (LUT, intensité,
vignettage) se règle sur le montage et se surcharge par clip. Le serveur prépare une copie
étalonnée de chaque source (vidéo et détourage) avec ffmpeg `lut3d`, mise en cache par contenu de
LUT et intensité ; le rendu la lit à la place de l'original. Le texte et les graphismes ne sont
jamais étalonnés, ni les captures d'écran ni les images générées. Six LUT maison générées par
script (drame, film, provence, nuit, pastel, noir) ; on peut déposer ses .cube dans `luts/`.

**D39 — Les scènes d'app sont de vraies vidéos, avec leur journal d'interactions.** Un
enregistrement d'écran est accompagné d'un `events.json` (clics, saisie, défilements, gestes). La
scène de capture rejoue ces interactions avec le curseur à la Figma, aux bons instants. Le web est
enregistré par Chrome (horodatage exact). Sur iOS, les instants notés sont recalés sur les
changements visibles de l'image.

**D47 — Les prises en double : Claude les trouve, je choisis.** *Révisée le 30 novembre par D57* (les prises se comparent dans une fenêtre, pas au centre). Le texte du reel est un onglet
du panneau de droite (Texte), à côté de Commentaires et Claude. On y coupe du texte (⌫) ou on
remet du texte barré, et un clic sur un mot lit le rush au centre, sans rendu. Ce qui est un
doublon, c'est Claude qui le décide, pas un calcul : une session courte (outil `takes` seul, texte
numéroté dans le prompt, aucune image) part toute seule dès qu'un rush transcrit arrive dans un
reel. Claude ne coupe jamais une prise : il groupe, note ce qui aide à choisir, et je tranche. La
dernière prise est présélectionnée, et « Garder les dernières partout » tranche tout d'un coup.
Options écartées : une vue Texte à part entière, une détection déterministe (même avec Claude en
complément), une recherche seulement sur bouton, Claude qui garde la dernière prise d'office ou
présélectionne celle qu'il préfère. Détails dans [texte.md](texte.md).

## Vitesse (29 et 30 novembre 2026)

Le détail est dans [vitesse.md](vitesse.md), avec les mesures du 29 sur le projet 2911.

**D40 — On travaille sur des proxys, on exporte en pleine résolution.** Un proxy de 960 px est
fait en premier à l'import, et tout ce qui sert à travailler le lit (lecteur, `look`, détourage
et LUT du lecteur). La copie pleine résolution n'est préparée qu'au premier export. *Écarté* :
préparer la pleine résolution en arrière-plan dès l'import (du disque et du calcul pour des
rushes qu'on ne garde pas). *Révisée le 30* : plus de brouillons à rendre (D48, D50).

**D41 — L'import se fait en deux branches parallèles.** L'image d'un côté, le son et la
transcription de l'autre : ils n'utilisent pas le même matériel. Chaque résultat est publié dès
qu'il existe.

**D42 — Le premier montage part de la transcription.** Claude commence dès que les A-rolls ont
leur transcription et leurs silences. Les outils qui ont besoin de l'image attendent le proxy.

**D43 — Le contexte est dans le premier message.** Le serveur y met le résumé du projet et les
dossiers des commentaires. *Pourquoi* : `overview` puis `comment_context` coûtaient deux tours du
modèle. Mesuré le 29 : environ 2 s par session, donc fait en dernier.

**D44 — Brouillons en encodage matériel.** *Abandonnée le 30* : sans versions, il n'y a plus de
brouillon. L'export reste en x264, CRF 18.

**D45 — Segments de 3 s au plus.** *Reportée le 30* : le rendu ne sert plus qu'à l'export. On
garde 5 s.

**D46 — Le passage commenté d'abord.** *Remplacée le 30 par D48* : le lecteur direct montre tout
le montage tout de suite.

**D48 — Je relis dans un lecteur direct, pas dans un rendu.** L'app joue la composition
`Timeline` avec le lecteur de Remotion, sur les proxys : couper un plan, déplacer un titre ou une
image se voit tout de suite. Le rendu vidéo ne sert qu'à l'export, à la demande. Une source en
cours de préparation (détourage, LUT) est jouée sans ce traitement en attendant. *Pourquoi* : le
29, chaque petite remarque coûtait un rendu (25 à 75 s) en plus du travail de Claude. Le lecteur
utilise le même code que l'export, donc l'image reste la vraie. *Révise D2.*

**D49 — La voix est traitée une fois par rush.** La chaîne voix tourne sur le rush entier, en
cache. Le lecteur joue le son depuis ces voix traitées, sans mix ; l'export mixe avec ffmpeg et
normalise à −14 LUFS. *Pourquoi* : le 29, le son était remixé en entier après chaque coupe
(15,9 s pour une version sans aucun segment à rendre).

**D50 — Plus de versions du montage.** Le montage est un seul état vivant. Disparaissent les
versions (V1, V2…) et leurs rendus, le sélecteur, la comparaison A/B, la restauration d'une
version, le rendu automatique après chaque session. Restent les révisions et les commentaires,
ancrés sur le montage. Annuler (⌘Z) revient d'une révision ou de toute une session de Claude, et
les passages qu'une session a changés sont surlignés sur la timeline. L'export écrase le précédent dans
`Exports/<reel>.mp4`. Les variantes des éléments du canvas restent. *Révise D4.*

**D51 — L'étalonnage se fait en direct, sur le GPU.** La LUT est un effet de la composition
(`@remotion/effects`), appliqué au lecteur comme à l'export ; l'intensité est mélangée dans la LUT.
Plus de copies étalonnées des sources. *Pourquoi* : changer de LUT ou d'intensité réencodait
chaque source entière. *Révise D38.*

**D52 — On ne détoure que ce que le montage montre.** Les passages des plans détourés et des
plans sous un texte « derrière moi », élargis à une grille de 2 s, sur le proxy pour le lecteur et
en pleine résolution pour l'export ; `look` ne détoure que les images qu'il montre. *Pourquoi* :
le 29, détourer le rush entier a pris 10 min 40 s pour un plan de 2,3 s.

## Claude et son contexte (30 novembre 2026)

**D53 — Les commentaires vont en aller simple.** Je commente ce qui ne me plaît pas, Claude le
traite et le commentaire quitte l'app. Plus de validation, plus de fil de discussion ni de
réponses : je ne fais pas d'allers-retours avec Claude, je recommente ou j'annule. Claude clôt
chaque commentaire avec une note d'une ligne ; s'il ne peut pas le faire, il me le renvoie avec la
raison. Les commentaires traités restent pour Claude : dans sa conversation, et dans le contexte
qu'on lui donne. Détails dans [commentaires.md](commentaires.md). *Remplace D5.*

**D54 — Une conversation par session de montage.** Chaque envoi (commentaires, consigne,
réparation) reprend la conversation Claude Code de la session en cours sur le reel : Claude garde
ce qu'il a lu et pourquoi il a fait ses choix. Une session se termine après une heure sans envoi
(le cache de Claude a expiré) ou avec un bouton ; la suivante repart du résumé du projet et de la
mémoire (D55). Un message ne porte que la demande et l'endroit où elle pointe (la tête de lecture
et le clip sélectionné, ou les dossiers des commentaires) : le projet est déjà dans la
conversation, et Claude a les outils pour le relire (`overview` dit aussi ce que j'ai changé
depuis son dernier message). Seul le premier message d'une session apporte le résumé du projet.
Claude Code compacte seul, avec son propre réglage. *Écartés* : une seule conversation par reel pour
toujours ; renvoyer à chaque message le résumé du projet et mes changements (Claude les a déjà, ou
peut les lire) ; un processus Claude qui reste ouvert entre deux envois (il ne survit pas à la
fermeture de l'app, pour gagner moins d'une seconde par envoi).

**D55 — Claude a une mémoire, par projet et globale.** Deux fichiers Markdown, `Mémoire.md` à la
racine du projet et `~/Cezane/Mémoire.md`, que Claude tient avec l'outil `memory` et que je peux
modifier. C'est le relais entre deux sessions de montage : Claude la met à jour au fil de l'eau
(mes consignes, la direction de chaque reel, ce qui reste à faire), pas dans un résumé de fin de
session. Ils sont dans le prompt système de chaque session, relu à chaque requête. La mémoire
automatique de Claude Code est coupée : elle serait cachée dans `~/.claude`, hors du projet.

**D56 — Seuls les outils de Claude Code utiles sont chargés.** `--tools` limite les outils
intégrés à ceux que mes autorisations couvrent (Bash, lecture, écriture, recherche, web). *Pourquoi*
: mesuré le 30, les autres pesaient environ 51 000 des 67 700 tokens relus à chaque tour ; il en
reste 16 500. Les sessions du benchmark relisaient 500 000 à 700 000 tokens chacune.

**D57 — Le centre ne montre que le montage.** Le lecteur du centre ne joue que la timeline, et sa
tête de lecture dit toujours où on est. Un passage qui n'est pas dans le montage (les prises d'une
phrase redite, un passage coupé) s'écoute dans une fenêtre, et on y choisit : les prises côte à
côte, « Garder celle-ci » sous chacune. Un clic sur un mot gardé déplace la tête de lecture.
*Pourquoi* : un rush lu au centre à la place du montage laissait croire qu'il était dans la
timeline. *Révise D47* (le clic sur un mot lisait le rush au centre).

**D58 — Un mot mal transcrit se corrige dans la transcription.** La correction (« aile » →
« reel ») est gardée dans le projet, mot par mot (`asset.wordFixes` : où il commence dans le rush,
ce qu'il disait, ce qu'il dit), et tout ce qui lit la transcription l'applique : les sous-titres
refaits, l'onglet Texte, les outils de Claude. Le cache partagé n'est pas touché. Claude passe par
`fix_words`, qui corrige aussi les sous-titres du montage sur place. *Pourquoi* : le 30, une
correction faite dans les sous-titres a sauté quand Claude les a refaits, et la réécriture des 341
mots pour en changer deux lui prenait 36 s.

**D59 — La musique ne se coupe pas avec la voix.** Une coupe de temps (`cut_range`, `remove_clip`
avec `ripple`) coupe chaque piste, sauf la musique : la chanson continue sans sauter, seule sa fin
arrive plus tôt (même `srcIn`, durée raccourcie de ce que la coupe prend sous elle). Remettre du
texte (`insert_range`) l'allonge d'autant au lieu d'y ouvrir un trou. Pour monter la musique
elle-même, on coupe ses clips. *Pourquoi* : le 30, la musique du projet 2911 était en 23 morceaux
et sautait de 0,13 à 0,33 s à chaque coupe de la voix, un accroc de rythme toutes les 4 s.

**D60 — Le lecteur charge chaque plan 2 s avant sa coupe, image et son.** Le son de chaque plan est
un `<Audio>` placé par ses propres `from`/`durationInFrames`, jamais dans une
`<Sequence layout="none">`, que Remotion ne précharge pas : le son ne se chargeait qu'à la coupe et
le lecteur s'arrêtait (image et son) à chaque coupe. Les rushes importés avant les proxies reçoivent
le leur en arrière-plan. *Pourquoi* : le 30, le montage paraissait saccadé dans le lecteur, des
« cuts plus longs partout ».

**D61 — Ce que je colle dans un commentaire va dans Collés/.** ⌘V d'une image ou un fichier glissé
dans un commentaire (ou l'onglet Claude) devient un asset d'un cinquième dossier de médias,
`Collés/`, et le commentaire garde ses ids. Claude reçoit une image par pièce jointe (1 024 px au
plus) et décide quoi en faire : la mettre dans le montage ou s'en inspirer. Un lien reste dans le
texte ; Claude télécharge sa vidéo (`import url`, yt-dlp, juste l'extrait) ou fait une capture
(`capture element`). Les sites avec un compte passent par un profil Chrome propre à Cezane, où je
me connecte une fois. *Pourquoi* : itérer vite sans passer par Médias. *Écarté* : garder l'image
comme simple pièce jointe hors des médias, puis l'importer seulement si Claude la monte ; j'ai
préféré tout ce qui est collé dans un dossier à part, visible dans Médias.

**D62 — Je règle les propriétés d'un clip moi-même.** Le panneau Propriétés n'affiche plus le JSON
du clip : il le rend modifiable. Titres : texte, police, graisse, taille, couleur, position, hauteur,
« Derrière moi ». Sous-titres : style, police, couleur, position. Plans : cadrage, détourage,
opacité, cadre, son, vitesse. Sans sélection, le panneau règle la police des titres du reel. Le
formulaire d'un composant vient de son schéma (`catalog.ts`) : un nouveau composant a le sien sans
code de plus. Le lecteur suit un curseur ou une police survolée en direct (`montage/live.ts`) ; le
geste fini, une révision signée « user » (⌘Z l'annule), que Claude voit dans `overview`. Claude
garde mes choix sauf si je lui demande, et refaire les sous-titres garde leur style, leur police et
leur position. *Pourquoi* : le 30, sur le 2911, Claude ne pouvait pas changer la police des titres
et la position se réglait en trois allers-retours ; ce sont des réglages, pas du montage. *Révise
D3.*

**D63 — « Derrière moi » passe toujours derrière.** Avec `behind: true`, le détourage de la
personne est dessiné par-dessus le texte quel que soit le cadrage : plus de règle « gros plan =
devant ». Sans `y` ni `size`, le texte se centre sur le haut des cheveux ; un `y` ou une `size`
donnés sont gardés tels quels (un titre qui touche le haut, le pied derrière les cheveux).
`overview` dit à Claude, pour chaque texte derrière, où sont le haut des cheveux et le visage, et
prévient d'un gros plan. *Pourquoi* : le 30, sur le 2911 (selfie DJI, la tête prend 42 % de la
hauteur), la règle des 35 % gardait les quatre titres « BUT » devant sans le dire ; Claude a tourné
trois sessions en croyant le détourage actif. Ce qui marche ou pas en gros plan se juge sur l'image
(D9 : à Claude et à moi, pas à un seuil). *Révise* le placement de tiktok.md.

**D64 — 29 polices au choix.** Les titres (Title, BigText, TextPop, Counter) et les sous-titres
prennent une police du catalogue `remotion/src/typefaces.ts`, en 7 familles : titres condensés
(Anton, Bebas Neue, League Gothic, Oswald, Antonio), sans des créateurs (Montserrat, TikTok Sans,
Poppins, Inter, Archivo Black), grotesk design (Bricolage Grotesque, Syne, Space Grotesk,
Unbounded, Instrument Sans, Inter Tight), serif éditorial (Instrument Serif et son italique, DM
Serif Display, Playfair Display, Gloock, Newsreader), fun (Bangers, Luckiest Guy, Dela Gothic One),
manuscrit (Caveat, Permanent Marker), machine à écrire (Courier Prime, Space Mono). Choisies d'après
ce que les créateurs TikTok / Reels et les designers utilisent fin 2026 ; Google Fonts, libres en
usage commercial, chargées à la demande (seules celles du montage). Le reel a une police des titres
(`settings.font`) que chaque titre peut changer ; elle ne refait que les segments des textes qui
la prennent. BigText ajuste sa taille avec la chasse mesurée de chaque police. *Pourquoi* : une
seule serif imposée (« je ne veux pas cette police »), et les titres « derrière moi » demandent des
polices hautes et étroites.

**D65 — Le détourage d'un texte derrière se charge avant le texte, en léger.** La personne détourée
par-dessus un graphique `behind` est une Sequence calée sur le graphique, que le lecteur prépare 2 s
avant comme les autres plans. Le lecteur lit des morceaux de détourage faits sur le proxy (540×960,
juste les passages utiles) ; un détourage pleine résolution (celui d'un export, ou celui de tout un
rush fait avant le 30 novembre) ne sert qu'en attendant et à l'export. *Pourquoi* : en 0.5.0, sur le
2911, le lecteur se figeait ~1 s à l'arrivée de chaque titre « BUT » : la vidéo du détourage ne se
montait qu'à la première image du titre, et c'était le détourage du rush entier (1440×2560, une image
clé toutes les 4,3 s). Mesuré sur une copie du projet : 0,9–1 s de gel avant, aucun (≤ 110 ms)
après.

**D66 — La mémoire se lit et se modifie sur l'accueil, en deux sections.** L'onglet Mémoire de
l'accueil montre la mémoire de Cézanne (`~/Cezane/Mémoire.md`) et, projet sélectionné, celle du
projet, un onglet par section, en Markdown rendu et modifiable sur place (comme Obsidian : la
syntaxe ne réapparaît que sur la ligne où est le curseur), enregistré à mesure. Chaque fichier sépare les **Consignes**
(ce que j'ai demandé : Claude ne les retire pas sans moi) de ce que Claude a **retenu** seul (il le
nettoie, en terre cuite). « Retiens ça » écrit une consigne dans le projet, et aussi dans la mémoire
de Cézanne quand Claude juge la règle durable (`scope: "both"`) ; le prompt ne l'envoie qu'une
fois. Si Claude écrit pendant que j'édite, ses lignes sont fusionnées dans mon texte. *Pourquoi* :
je veux voir ce que Claude retient et ne plus lui redire les mêmes choses ; une liste où Claude
peut tout effacer ne garantit pas qu'une règle tienne. *Écarté* : une liste éditable ligne par
ligne, j'ai préféré le Markdown libre ; un éditeur WYSIWYG (TipTap), qui réécrit le Markdown en
l'enregistrant (puces, échappements) alors que Claude et la fusion travaillent sur le texte exact. *Complète D55.*

**D67 — Un thème sombre, au choix : Système, Clair ou Sombre.** Le réglage est en bas de la colonne
de l'accueil (« Apparence ») ; « Système » par défaut suit macOS, et sur iPhone le thème du
téléphone. Le sombre reprend les gris de Figma UI3 sombre (panneaux `#2c2c2c`, champs `#383838`,
bordures `#444`, texte blanc à 100 / 70 / 40 %) sur un canvas neutre `#1e1e1e` avec le même grain
fin. Le bleu Cézanne et la terre cuite gardent leurs aplats ; leurs tons de texte s'éclaircissent,
sinon ils tombent sous 3:1 sur le fond sombre. La vidéo, les couleurs des sous-titres et les
pastilles de projet ne changent pas. Toute couleur de l'interface passe par les variables de
`styles.css` (`:root` et `:root[data-theme="dark"]`), jamais en dur. *Pourquoi* : je veux pouvoir
monter le soir sans être ébloui, sans quitter le look Figma. *Écarté* : suivre macOS sans réglage ;
un canvas graphite chaud ou bleu nuit (j'avais déjà refusé le beige puis le bleu en clair).
