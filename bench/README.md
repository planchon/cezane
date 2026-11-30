# Benchmark d'une itération

Mesure le temps d'une vraie itération dans Cezane, rejouée sur le projet 2911 du 29 novembre
(rush DJI de 2 min 30, HEVC 60 i/s, 1512×2688, 588 Mo). On le lance avant et après chaque
amélioration de [archi/vitesse.md](../archi/vitesse.md), et on compare.

```
bun bench/iteration.ts --label baseline
```

## Ce qui est mesuré

1. **Import** des 4 fichiers du projet, cache vide : durée de chaque étape et moment où chaque
   fichier dérivé (transcription, proxy…) apparaît.
2. **Rendus** des états réels du montage, gardés dans l'historique du projet : révision 4 (V1,
   cache vide, détourage compris au premier passage), 7 (V3), 8 (V4, un mème), puis un rendu sans
   changement. Les mêmes montages pour toutes les versions du code.
3. **Premier montage** par Claude avec la consigne du 29, depuis le montage vide, détourage pas
   encore calculé : temps jusqu'à la version regardable.
4. **Lot de commentaires** 1 et 3 à 7 du 29 (le #2 lançait une génération d'image) : temps entre
   l'envoi et la version regardable.

Pour Claude : temps de réflexion, attente de chaque outil, tours, tokens, lus dans le journal de
Claude Code. Les cartes d'autorisation sont refusées automatiquement.

Le script comprend les deux façons de travailler :

- **avec versions** (le code jusqu'au 29 novembre) : on attend que la version soit rendue ;
- **avec le lecteur direct** (depuis le 30) : on attend que le lecteur ait tout ce qu'il lui faut
  (plus aucun plan « en préparation »), puis l'export est mesuré à part.

« Envoi → montage regardable » compare les deux : la version prête avant, le lecteur prêt après.

## Conditions

- Tout tourne à part : un `CEZANE_HOME` neuf dans `~/Cezane/bench/<run>/`, un serveur sur un port
  libre, des copies du projet (clones APFS, sans place en plus). Le projet source n'est pas
  modifié. Le dossier est supprimé à la fin, sauf avec `--keep`.
- **La machine doit être au calme** : Cezane.app fermée, pas de simulateur, pas d'autre build ni
  d'autre session Cezane. Le résultat note si Cezane.app était ouverte.
- Les sessions Claude prennent du quota de l'abonnement (3 premiers montages et 3 lots par
  défaut).

## Options

| Option | Effet |
|---|---|
| `--label <nom>` | nom du run dans les résultats |
| `--claude-runs <n>` | sessions Claude par scénario (3) |
| `--render-runs <n>` | passages des rendus (2 ; le premier avec le détourage à froid) |
| `--only render,cut,batch` | scénarios à lancer après l'import (`none` : import seul) |
| `--keep` | garde le dossier du run |
| `--reuse <dossier>` | reprend l'import d'un run gardé, sans le mesurer |

Les résultats vont dans `bench/results/` : un `.json` complet et un `.md` résumé (médianes), avec
le commit mesuré.
