# Commentaires

C'est la partie qui doit être la plus solide : j'utilise surtout l'outil commentaire, dans le
temps et surtout sur les frames.

Depuis le 30 novembre 2026, il n'y a plus de versions du montage (D50) : le montage est un seul
état vivant, joué par le lecteur direct ([vitesse.md](vitesse.md)). Les commentaires portent sur
ce montage.

## Révisions

Chaque modification d'un document est une révision, automatique et invisible au quotidien. Elles
servent à l'historique fin et au journal de ce que Claude a changé.

- **Annuler** (⌘Z) revient une révision en arrière ; un clic annule toute une session de Claude.
  Annuler crée une nouvelle révision : l'historique n'est jamais réécrit.
- **Ce que Claude vient de changer** est surligné sur la timeline : les passages dont le contenu a
  changé entre la révision d'avant la session et celle d'après.

Les variantes et versions des éléments du **canvas** restent : chaque génération d'un élément en
crée une, les variantes d'une même génération sont empilées et j'en choisis une
([canvas.md](canvas.md)).

## L'outil commentaire

- C puis clic sur l'image : une épingle sur cette frame précise.
- C puis glisser sur l'image : une zone.
- Glisser sur la timeline : une plage de temps.
- Sur le canvas : épingle ou zone sur une image, une vidéo ou un texte.

Le commentaire enregistre la frame exacte du lecteur (numéro de frame, pas un timecode
approximatif) et la révision du montage à ce moment-là. Le serveur rend en arrière-plan la
capture de cette frame (image fixe Remotion) : Claude et moi savons toujours de quoi il parlait,
même si le montage a changé depuis.

## Coller une image, un fichier ou un lien

Pour itérer vite sans passer par Médias, ce que je colle va directement dans le commentaire :

- **⌘V d'une image** (capture d'écran, image copiée du navigateur) ou **un fichier glissé depuis le
  Finder** (image, vidéo, son) : une vignette apparaît dans la bulle. À l'ajout du commentaire, le
  fichier part dans `Collés/` (un fichier du Finder y est lié, pas copié) et devient un asset ; le
  commentaire garde ses ids (`attachments`). Tant qu'il n'est pas envoyé, j'en ajoute (⌘V en
  modifiant le texte, ou un dépôt sur le commentaire) ou j'en retire.
- **⌘V d'un lien** (post, vidéo, site) : il reste dans le texte et devient cliquable. Rien n'est
  fait de plus : c'est ma consigne qui dit à Claude quoi en faire.
- Pareil dans l'onglet Claude, pour une consigne tapée.

```mermaid
flowchart LR
  P[⌘V ou glisser dans la bulle] -->|image, vidéo, son| A["asset dans Collés/<br/>commentaire.attachments"]
  P -->|lien| T[reste dans le texte]
  A & T --> E[Envoyer à Claude]
  E --> D["dossier + une image par pièce jointe"]
  D --> C{Claude lit la consigne}
  C -->|à mettre dans le montage| M[edit]
  C -->|vidéo d'un lien| Y["import url → yt-dlp, l'extrait demandé → Collés/"]
  C -->|page ou post| K["capture, element pour le post seul → Captures/"]
  C -->|simple référence| R[il s'en inspire]
  Y & K --> M
```

- **Ce que Claude reçoit** : le dossier liste les pièces jointes (id, type, taille, fichier) et le
  message porte une image par pièce jointe, réduite à 1 024 px de grand côté (environ 800 tokens ;
  Claude peut relire le fichier pour un détail). Une vidéo y est 4 images côte à côte, un son
  n'est qu'une ligne.
- **Les sites avec un compte** (X, Instagram, LinkedIn) : `capture` et `import url` passent par le
  profil Chrome de Cezane (`~/Cezane/chrome`). Le bouton « Se connecter aux sites » de l'onglet
  Claude l'ouvre dans une fenêtre, une fois ; ses cookies sont exportés pour yt-dlp après chaque
  usage. Mon Chrome à moi n'est pas utilisable : Chrome refuse de piloter le profil principal.
- **Ménage** : retirer une pièce jointe d'un commentaire pas encore envoyé, ou supprimer ce
  commentaire, supprime le fichier de `Collés/`, sauf si un autre commentaire, un montage ou un
  canvas l'utilise. Une fois envoyé, il reste.

## Ancres

Un commentaire est ancré sur :

- **le montage** : révision, frame (ou plage de frames), zone éventuelle (coordonnées normalisées
  sur l'image), et une **ancre de contenu** — le clip et l'instant de la source à cet endroit ;
- **ou un élément du canvas** : l'élément, sa version, une zone éventuelle.

L'ancre de contenu fait tenir le commentaire quand le montage bouge : si Claude coupe 3 s avant,
l'épingle suit le moment. Si le passage a été supprimé, le commentaire l'indique.

## Cycle de vie : un aller simple

```
À envoyer → Chez Claude → Traité (quitte l'app)
                 └──────→ À envoyer (Claude n'a pas pu, avec la raison)
```

Depuis le 30 novembre 2026, il n'y a plus de validation ni de fil de discussion par commentaire :
je commente ce qui ne me plaît pas, sur l'image ou sur la piste, et je ne fais pas d'allers-retours
avec Claude.

- Les commentaires restent « à envoyer » jusqu'à « Envoyer à Claude (n) » : un lot, un message
  dans la conversation du reel. Tant qu'il n'est pas envoyé, je peux modifier le texte ou le
  supprimer.
- Claude clôt chaque commentaire avec une note d'une ligne (`resolve`). Un commentaire traité
  disparaît du panneau, de l'image et de la timeline.
- S'il ne peut pas le faire (génération refusée, demande impossible), il me le renvoie : le
  commentaire revient « à envoyer » avec sa raison en une ligne. C'est la seule trace de Claude
  dans le panneau.
- Pour juger le résultat : les passages changés sont surlignés sur la timeline, ⌘Z, et « Annuler
  la session », qui remet aussi ses commentaires « à envoyer ».

**Claude, lui, garde tout** : les commentaires traités restent dans `comments.json` avec la note
de Claude, et dans la conversation de la session de montage. D'une session à l'autre, c'est la
mémoire de Claude qui garde ce qui compte ([boucle-claude.md](boucle-claude.md)).

## L'export

« Exporter » rend le montage en 1080×1920 dans `Exports/<reel>.mp4`, en écrasant l'export
précédent ([rendu.md](rendu.md)). L'app montre la date du dernier export et si le montage a
changé depuis.

## Migration des projets existants

- Les commentaires gardent leur frame et leur ancre de contenu ; la version sur laquelle ils ont
  été faits devient sa révision (`versions.json` la donne).
- Le fil devient le texte (mes messages) et la note (la dernière réponse de Claude). Corrigé et
  validé deviennent traité ; brouillon, envoyé, en cours et rouvert reviennent « à envoyer ».
- `versions.json`, `.cezane/versions/` et `.cezane/renders/` sont supprimés. Les fichiers de
  `Exports/` restent : ce sont des liens physiques, ils ne dépendent pas des rendus internes.
