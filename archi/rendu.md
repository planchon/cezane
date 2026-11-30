# Rendu : l'export, et seulement ce qui a changé

Je relis le montage dans le lecteur direct de l'app, qui joue la composition sans la rendre
([vitesse.md](vitesse.md)). Le rendu vidéo ne sert qu'à **l'export**, quand je le demande : il
écrit `Exports/<reel>.mp4` en écrasant le précédent, et ne re-rend que ce qui a changé depuis.

## Le pipeline

1. **Image** : une seule composition Remotion, `Timeline`, sait dessiner n'importe quelle frame
   d'un montage. À l'export, elle lit les copies pleine résolution des sources
   ([ingestion.md](ingestion.md)) et elle est muette. Le lecteur direct joue la même composition
   sur les proxys, avec le son.
2. **Son** : une piste audio rendue à part par ffmpeg sur toute la durée, depuis les voix déjà
   traitées une fois par rush (EQ, compression, de-esser) : musique baissée sous la voix, effets
   sonores, puis normalisation à -14 LUFS en deux passes. Une modification du son ne déclenche
   jamais de rendu d'image.
3. **Assemblage** : ffmpeg recolle les segments vidéo sans réencoder et ajoute le son.

Remotion compose l'image et applique les LUT (effet `lut`, sur le GPU) ; ffmpeg prépare les
sources et s'occupe de l'audio.

## Les trois niveaux de cache

1. **Par fichier source**, à l'import ([ingestion.md](ingestion.md)).
2. **Par traitement lourd** (détourage d'un passage, voix traitée), clé = fichier + paramètres, à
   la première utilisation. L'étalonnage n'en est plus un : la LUT s'applique en direct sur le GPU.
3. **Par segment de l'export.** La vidéo est découpée en segments ; chacun a une empreinte
   de tout ce qui s'y affiche. D'un export à l'autre, seuls les segments dont l'empreinte a
   changé sont re-rendus.

## Les segments suivent les plans

Les segments sont découpés sur les plans de la piste principale (les plans longs sont
redécoupés à partir de leur début), pas sur une grille fixe.

L'empreinte d'un segment décrit son contenu **par rapport au début du segment** : si Claude coupe
2 s au début, les plans suivants sont décalés mais identiques, donc pas re-rendus.

L'empreinte contient :

- la partie visible de chaque élément dans le segment (par exemple seulement les mots de
  sous-titres qui y tombent) ;
- la version du code des composants utilisés ;
- l'empreinte des sources et de leurs dérivés ;
- les réglages de rendu.

Le rendu Remotion est déterministe à la frame : un segment rendu seul est identique au même
passage dans un rendu complet, même si une animation déborde sur le segment voisin.

## Réglages de vitesse

- **Worker Remotion chaud** : le projet Remotion n'est reconstruit que quand le code d'un
  composant change ; le navigateur reste ouvert entre les rendus.
- **Frames en JPEG** (le PNG ne sert qu'aux rendus avec transparence).
- **Encodage x264 en CRF 18**, avec les mêmes paramètres pour tous les segments afin de pouvoir
  les recoller sans réencoder. Segments de 5 s au plus.
- **Export de publication** : réencode l'export avec les réglages de la plateforme.
- **Un seul gros job de rendu à la fois** (16 Go de RAM) ; un export devenu obsolète (nouvelle
  révision pendant qu'il tourne) est annulé.

## Ce que Claude regarde pendant qu'il travaille

Claude ne déclenche pas de rendu vidéo pour vérifier son travail : il demande des images fixes
(Remotion `renderStill`), assemblées en une seule image ([boucle-claude.md](boucle-claude.md)).
Aucun rendu vidéo n'est lancé à la fin d'une session : le lecteur montre le résultat tout de
suite.
