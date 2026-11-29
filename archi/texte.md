# Le texte du reel et les prises en double

Quand je filme, je refais souvent le même plan : une phrase ratée, je recommence, parfois trois
fois. Je filme aussi en plusieurs scènes. Couper les silences et les « euh » ne suffit pas : il
faut aussi **enlever les prises que je ne garde pas**, et c'est moi qui choisis lesquelles.

## L'onglet « Texte »

Un onglet du panneau de droite de la vue Timeline, à côté de Commentaires et Claude.

```
┌─ Propriétés · Commentaires · Texte · Claude ─┐
│ Prises en double · 1 à choisir  [Garder les   │
│                                   dernières]  │
│ ┌ ① « Salut ! Aujourd'hui je vais vous… » ──┐ │
│ │ [▶ 1] [▶ 2] [▶ 3]                          │ │
│ │ [Garder la prise 3]  Pas un doublon        │ │
│ └────────────────────────────────────────────┘ │
│ IMG_0412                               0:00   │
│ ┃ Prise 1/3                                   │
│ ┃ Salut, aujourd'hui je vais vous montrer…    │
│ ┃ Prise 2/3 …                                 │
│   Le secret, c'est le premier plan. ~~euh~~   │
│ Changement de plan                     1:42   │
├───────────────────────────────────────────────┤
│ 12 mots              ▶   Remettre   Couper    │
└───────────────────────────────────────────────┘
```

- **Le texte** : tous les mots transcrits des rushes de la piste principale, dans l'ordre du
  montage. Ce qui a été coupé (par moi ou par Claude) reste à sa place, barré en gris. Un titre
  par rush, et un « Changement de plan » quand l'analyse en voit un dans un rush.
- **Clic sur un mot** : le rush est lu au centre, à la place de la version, depuis ce mot. C'est
  le fichier source, il n'y a pas de rendu à attendre. Le mot lu est surligné. Échap ou « V4 »
  revient à la version.
- **Sélectionner du texte puis ⌫** : le passage est coupé du montage sur toutes les pistes
  (`cut_range`). La pause avant le passage reste, celle d'après part.
- **Remettre** : le texte barré sélectionné revient à sa place (`insert_range`). Si rien d'autre
  n'est coupé entre lui et le bord du trou, la pause qui allait avec revient aussi (moins d'une
  seconde). Les sous-titres sont refaits, avec le même style.
- **⌘Z** annule la dernière révision.
- Les modifications font une révision du montage tout de suite ; la vidéo se rend quand je clique
  « Rendre ». L'onglet le rappelle quand le montage a changé depuis la dernière version.
- Pendant que Claude travaille sur ce reel, le texte n'est pas modifiable (les deux éditions se
  marcheraient dessus).

## Les prises en double

### C'est Claude qui les repère

Rien de déterministe ne décide de ce qu'est un doublon : c'est un jugement, donc Claude.

- **Quand** : dès qu'un rush transcrit arrive sur la piste principale d'un reel et que Claude ne
  l'a pas encore lu, quelques secondes après le dernier changement (des rushes ajoutés ensemble
  sont lus ensemble). Si un rush du reel est encore en transcription, on l'attend. Au démarrage du
  serveur aussi, pour les rushes déjà là. Le bouton ↻ de l'onglet relance la recherche.
- **Comment** : une session courte (`claude -p`) avec le seul outil `takes`, sans les outils
  intégrés de Claude Code et avec un guide de trois lignes. Le texte du reel est dans le premier
  message, en phrases numérotées (P1, P2…), avec le nom du rush où il change et les mots déjà
  coupés entre ~tildes~. Que du texte, pas d'image.
- **Réponse** : un seul appel à `takes`, chaque groupe étant une liste de prises en plages de
  phrases (« 1 », « 2-3 ») avec une note courte en français quand elle aide à choisir (« la 1
  s'arrête au milieu »). Le serveur convertit les phrases en passages des rushes (secondes) et
  les enregistre dans le montage, ce qui remplace les groupes précédents.
- Si la session échoue, elle n'est pas relancée en boucle : le bouton ↻ reste.
- Pendant cette session, le texte reste modifiable : elle ne touche qu'aux groupes, pas au
  montage.
- Le découpage en phrases (pauses, fins de phrase, mêmes premiers mots redits) reste mécanique :
  il sert à l'affichage et à numéroter le texte pour Claude, pas à décider.

### Choisir

- Dans chaque carte (en terre cuite, puisque c'est Claude qui les propose), la note de Claude,
  et la dernière prise présélectionnée. Chaque prise s'écoute.
- « Garder la prise N » coupe les autres prises du groupe. Si la prise choisie était coupée, elle
  revient d'abord à sa place.
- « Garder les dernières partout » fait la même chose pour tous les groupes à choisir, en une
  révision.
- « Pas un doublon » écarte le groupe.

### Dans les autres sessions de Claude

Claude ne coupe jamais une prise de lui-même. `overview` signale les groupes à choisir, et
`takes` les liste. S'il voit un groupe faux ou manquant, il renvoie la liste complète corrigée.
Il termine en disant combien de groupes restent à choisir.

## Ce qui est stocké

Le texte se recalcule depuis la piste principale et les transcripts. Le montage garde
`takes.groups` (les groupes de Claude, chaque prise étant un ou plusieurs passages des rushes en
secondes, donc stables quand on coupe), `takes.searched` (les rushes que Claude a lus) et
`takes.dismissed` (les groupes écartés). L'identifiant d'un groupe vient de la position de ses
prises.

Nouvelles opérations de `core` : `insert_range` (remettre un passage d'un rush sur la piste
principale en ouvrant le temps sur toutes les pistes ; un clip qui chevauche le point est coupé
en deux, un graphique ou des sous-titres sont allongés), `set_takes`, `dismiss_takes`.
Routes : `POST /api/text` (cut, restore, keep, keep_last, dismiss), calculée sur le montage
courant du serveur ; `POST /api/takes/search` (relancer Claude).
