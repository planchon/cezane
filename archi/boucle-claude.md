# La boucle avec Claude

## Lancement

Le serveur lance Claude Code en headless, sur l'abonnement :

```
claude -p --output-format stream-json --model <modèle choisi dans l'app>
       --mcp-config <cezane.mcp.json> --strict-mcp-config
       --permission-prompt-tool mcp__cezane__approve
       --tools Bash,Read,Edit,MultiEdit,Write,Glob,Grep,WebFetch,WebSearch
       --session-id <id> | --resume <id>   (la conversation du reel)
       --system-prompt-snapshot off
       --append-system-prompt <guide de Cezane + mémoire>
```

- `--strict-mcp-config` : seuls les outils de Cezane sont chargés (et les MCP de capture quand
  on en a besoin), pas tous les serveurs MCP de mon compte.
- `--permission-prompt-tool` : quand Claude veut faire une action non autorisée d'avance (Bash,
  écriture de fichiers hors projet, dépense…), la demande arrive dans l'UI et j'approuve ou je
  refuse.
- `--tools` : seuls les outils de Claude Code que mes autorisations couvrent. Les autres (agents,
  tâches, notebooks…) pesaient environ 51 000 tokens de définitions relus à chaque tour, sur
  67 700 ; il en reste 16 500 (mesuré le 30 novembre sur Haiku).
- La mémoire automatique de Claude Code est coupée (`CLAUDE_CODE_DISABLE_AUTO_MEMORY`) : Cezane a
  la sienne (plus bas).
- Le flux JSON est relayé à l'UI : je vois chaque outil appelé, en direct.
- On n'utilise pas `--bare` : ce mode n'utilise pas la connexion de l'abonnement.

Les mêmes outils MCP sont utilisables depuis un Claude Code ouvert dans un terminal.

## Une conversation par session de montage

Quand je travaille sur un reel, la session de montage a sa conversation avec Claude, reprise à
chaque envoi (`--resume`) : un lot de commentaires, une consigne tapée dans l'onglet Claude, la
réparation d'un export. Claude garde ce qu'il a lu, ce qu'on lui a demandé et pourquoi il a fait
ses choix. L'identifiant est dans `.cezane/conversations.json`, avec la révision du montage à la
fin de son dernier tour.

- **Une session se termine** après une heure sans envoi, ou avec « Nouvelle session » dans
  l'onglet Claude. Passé une heure, le cache de Claude a expiré : reprendre une longue
  conversation coûterait autant que de la relire en entier, alors qu'une session neuve repart du
  résumé du projet et de la mémoire.
- **La mémoire fait le relais** d'une session à l'autre ([plus bas](#la-mémoire)) : Claude la
  tient à jour au fil de la session, pas dans un résumé de fin.

- **Un message ne porte que la demande et l'endroit où elle pointe** : le projet est déjà dans la
  conversation, et Claude a les outils pour le relire.
  - Pour une consigne de l'onglet Claude, **où je suis** : la frame de la tête de lecture, le clip
    sélectionné et ce qui est dit à cet endroit (« ce titre », « ici »).
  - Pour des commentaires, leurs **dossiers** ([plus bas](#le-cycle-de-revue)).
  - Seul le premier message d'une session apporte le résumé du projet (ce que rend `overview`).
    Le reste vient de la mémoire.
- **Ce que j'ai changé entre deux messages** (onglet Texte, ⌘Z, session annulée, fichiers
  ajoutés) : `overview` le donne quand Claude relit l'état. Le guide lui dit de le relire quand il
  en a besoin, puisque je modifie aussi le montage.
- **Compaction** : Claude Code s'en charge seul, avec son propre réglage.
- **Historique** : l'onglet Claude montre toute la session en cours du reel affiché, avec mes
  demandes en entier (aussi après un redémarrage : `.cezane/conversations/<id>.jsonl`). Il repart
  à zéro avec la session suivante.
- **Modèle** : je choisis dans l'onglet Claude celui des sessions de montage et celui de la passe
  des prises en double (Opus, Sonnet, Haiku), enregistrés dans le projet. L'envoi suivant
  l'utilise, même au milieu d'une session.
- Si Claude Code ne retrouve plus la conversation (historique effacé), le serveur renvoie le même
  message dans une session neuve.
- La passe des prises en double reste une session courte à part, avec son seul outil.

## La mémoire

Deux fichiers Markdown que Claude tient avec l'outil `memory`, et que je lis et modifie sur
l'accueil (onglet Mémoire) ou dans n'importe quel éditeur :

- `~/Cezane/Mémoire.md`, la mémoire de Cézanne : pour toutes les vidéos (« pas d'emoji », « les
  titres plus bas ») ;
- `Mémoire.md` à la racine du projet : ce projet (public, personnes, marque, ton) et, pour chaque
  reel, des lignes qui commencent par son nom : la direction que j'ai donnée, les choix tranchés,
  ce qui reste à faire.

Chaque fichier a deux sections :

- **Consignes** : ce que j'ai demandé, écrit sur l'accueil ou dicté à Claude (« retiens ça »). Claude
  les suit en premier et n'en retire ou n'en change une que si je le demande (`kind: "consigne"`).
  Un `remove` de Claude sans ce `kind` ne touche que ses propres lignes et lui signale les consignes
  qui correspondaient.
- **Retenu par Claude** : ce qu'il a déduit seul (un goût vu dans mes commentaires, le public, le
  ton, les notes de chaque reel). Il le tient à jour, fusionne et retire ce qui est dépassé. Marqué
  en terre cuite sur l'accueil.

Quand je dis à Claude de retenir quelque chose, il l'écrit en consigne dans le projet, et aussi dans
la mémoire de Cézanne (`scope: "both"`) quand c'est une règle durable : un goût, une erreur à ne
plus refaire, une façon de travailler. C'est Claude qui en juge. Un fichier écrit avant les
sections garde ses lignes en consignes : rien de ce que j'ai pu dicter n'est nettoyé.

C'est ce qui fait le relais entre deux sessions de montage : la session suivante repart du résumé
du projet et de la mémoire, pas de l'ancienne conversation. Claude met « Retenu » à jour au fil de
l'eau, à la fin d'une demande qui a tranché quelque chose, en quelques mots. Pas le journal de ce
qu'il a fait, ni ce que le montage montre déjà. *Écarté* : un tour de résumé en fin de session, qui
relirait toute la conversation (cache expiré) et ferait attendre le premier envoi de la session
suivante.

Les deux fichiers sont dans le prompt système de chaque session, relu à chaque requête
(`--system-prompt-snapshot off`) : une modification, de Claude ou de moi sur l'accueil, se voit
tout de suite et survit à la compaction. Une ligne présente dans les deux fichiers n'est envoyée
qu'une fois.

L'éditeur de l'accueil enregistre à mesure que j'écris (`PUT /api/memory`, avec le texte d'où il
est parti). Si Claude a écrit entre-temps, ses lignes ajoutées ou retirées sont fusionnées dans mon
texte au lieu d'être écrasées, et chaque écriture est annoncée sur `/api/projects/events` pour que
les éditeurs ouverts se rechargent.

## Le cycle de revue

1. Je regarde le montage dans le lecteur (ou le canvas) et je laisse plusieurs commentaires.
2. Je les envoie à Claude d'un coup, dans la conversation du reel.
3. Le message contient le **dossier** de chaque commentaire, préparé par le serveur (capture,
   zoom sur la zone, transcript du passage, clips ou élément concernés). Claude modifie, vérifie sur des images fixes, puis clôt chaque commentaire
   avec `resolve` et une note d'une ligne ([vitesse.md](vitesse.md)).
4. Le lecteur montre le résultat dès que Claude modifie le montage : pas de rendu à attendre.
   Les commentaires traités quittent l'app ; s'il y a un problème, j'annule ou je recommente
   ([commentaires.md](commentaires.md)).

## Les outils MCP

Peu d'outils, avec des descriptions courtes.

| Outil | Rôle |
|---|---|
| `overview` | résumé compact du projet : pistes et clips avec ids (props des graphiques en entier jusqu'à 300 caractères), assets du montage, dernier export, prises en double à choisir, ce que j'ai changé depuis le dernier message de Claude |
| `clips` | des clips en entier : tous les champs, props sans coupure |
| `assets` | tous les assets du projet (filtre par type ou par nom), et s'ils sont dans le montage |
| `transcript` | transcript horodaté d'un asset ou d'une plage de la timeline |
| `fix_words` | corrige un mot mal transcrit (« aile » → « reel ») dans la transcription du rush, gardée dans le projet : les sous-titres refaits, l'onglet Texte et les outils le gardent ; les sous-titres du montage sont corrigés sur place |
| `takes` | les prises en double (même plan filmé plusieurs fois), en plages de phrases ; avec `groups`, Claude les enregistre (remplace la liste). Une session courte dédiée les cherche à l'arrivée des rushes. Claude n'en coupe jamais : je choisis ([texte.md](texte.md)) |
| `look` | une seule image : grille de frames ou d'éléments étiquetés, zoom sur une zone, ou avant/après |
| `comment_context` | le dossier de commentaire d'un ou plusieurs commentaires |
| `edit` | lot d'opérations sur le montage → une révision ; renvoie un résumé des changements |
| `canvas` | lire une zone du canvas en version compacte, ou y créer/modifier des éléments |
| `generate` | générer via un provider (image, vidéo, texte, voix, musique…), avec confirmation du coût |
| `workflow` | lister et lancer les workflows de ma bibliothèque |
| `cut_silences` | coupe les silences et les hésitations d'après l'analyse (déterministe) |
| `captions` | crée les sous-titres depuis le transcript, dans un style donné (déterministe) |
| `audio_cleanup` | applique un preset de traitement voix/musique (déterministe) |
| `graphics` | catalogue des composants de motion design ; écriture d'un composant propre au projet, vérifié par un rendu d'image |
| `import` | importe des fichiers et lance leur ingestion ; avec `url`, télécharge la vidéo d'un lien (yt-dlp) dans `Collés/`, seulement `from`–`to` si donnés |
| `capture` | capture d'écran ou enregistrement d'une page web (profil Chrome de Cezane ; `element` pour un post seul) ou du simulateur, dans `Captures/` |
| `render` | lance l'export, seulement quand je le demande |
| `resolve` | clôt un commentaire traité avec une note d'une ligne ; `done:false` me le renvoie avec la raison |
| `memory` | ajoute ou retire des lignes de la mémoire (projet, globale ou les deux), en consigne ou en « retenu » |
| `approve` | réservé au mécanisme de validation des permissions |

## Frugalité en tokens

- **Images groupées** : le coût d'une image est proportionnel à ses pixels. `look` assemble
  plusieurs frames ou éléments étiquetés dans une image de la taille d'une seule frame.
- **Zoom ciblé** : pour un détail, seule la zone concernée est envoyée, en pleine résolution.
- **Avant/après** dans une même image pour vérifier une correction.
- **Texte d'abord** : transcript horodaté, résumé compact du montage et du canvas, chiffres
  d'analyse.
- **Un appel au lieu de plusieurs** : dossier de commentaire préparé d'avance, éditions groupées.
- **Peu d'outils** : seuls ceux de Cezane (`--strict-mcp-config`) et les outils de Claude Code que
  les autorisations couvrent (`--tools`).
- **Une conversation par session de montage**, compactée par Claude Code : Claude ne relit pas ce
  qu'il a déjà lu, et chaque message ne porte que la demande et l'endroit où elle pointe.
- **Déterministe partout où c'est possible**, et génération directe depuis la barre de prompt du
  canvas sans passer par Claude ([canvas.md](canvas.md)).
