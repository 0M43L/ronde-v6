# DESIGN.md — « Facettes », test ludique logique + personnalité

> Direction choisie sans exemples réels : la bibliothèque UXKIN n'a pas pu se connecter
> pendant la session. Les décisions viennent du sujet lui-même et des règles des skills
> `web-design-system`, `frontend-design` et `dataviz`.

## Idée directrice

Le test découpe une personne en **facettes**, comme une pierre taillée. Le motif
central est un **pentagone à cinq facettes** : sur l'accueil, c'est une gemme vide ;
dans le rapport, il devient le graphique radar des cinq traits. La forme est la même,
remplie par les réponses. C'est le seul élément « audacieux » ; tout le reste est calme.

Ton : coloré et vivant, comme un vitrail. Chaque trait de personnalité a sa couleur,
chaque étape du test aussi, et ces couleurs reviennent partout (gemme, radar, barres,
carte à partager). Pas de dégradé décoratif, pas de verre dépoli, pas d'emoji.

## Couleurs

Toutes les valeurs vivent dans des variables CSS (`:root` et `[data-theme="dark"]`).
Le mode sombre suit le système et peut être forcé par le bouton de thème.

| Rôle | Variable | Clair | Sombre | Usage |
|---|---|---|---|---|
| Fond de page | `--paper` | `#F3F5FA` | `#10142B` | arrière-plan, papier froid |
| Surface | `--surface` | `#FFFFFF` | `#181D3A` | cartes, options, zone de question |
| Surface 2 | `--surface-2` | `#E7EBF4` | `#222849` | pistes de barres, états survolés |
| Texte principal | `--ink` | `#141A3A` | `#EEF0FA` | titres, corps (15,5:1 / 16:1) |
| Texte secondaire | `--ink-2` | `#4A5274` | `#AEB4D0` | aides, légendes (7:1 / 8,9:1) |
| Bordure | `--line` | `#8A93B5` | `#646C98` | bordures de contrôles (≥ 3:1) |
| Filet discret | `--hair` | `#D5DAE8` | `#2C3359` | séparateurs décoratifs uniquement |
| Primaire (encre) | `--primary` | `#3442D9` | `#8F98FF` | boutons principaux, liens, sélection |
| Texte sur primaire | `--on-primary` | `#FFFFFF` | `#10142B` | (7,2:1 / 7:1) |
| Accent (surligneur) | `--accent` | `#FFC83D` | `#FFD25C` | fond de mise en avant, jamais du texte sur fond clair |
| Série de graphique | `--series-1` | `#3442D9` | `#7C87F5` | radar, barres de facettes (validé par `validate_palette.js`) |
| Succès | `--ok` | `#1B6E45` | `#6FD4A0` | réponse juste, avec icône + texte |
| Alerte | `--warn` | `#8A4B00` | `#FFB867` | dernières secondes du minuteur, avec texte |
| Erreur | `--err` | `#B3261E` | `#FF8A80` | temps écoulé, avec texte |

Règles : un seul primaire, un seul accent. Les couleurs d'état ne servent jamais de
couleur de série. Le texte des graphiques reste dans `--ink` / `--ink-2`.

## Couleurs des traits et des étapes (v2)

Palette validée avec `validate_palette.js` (skill dataviz), dans l'ordre du radar
(O, C, E, A, N, puis retour à O) : toutes les paires voisines passent les seuils de
séparation (daltonisme et vision normale) et le contraste 3:1, en clair et en sombre.
Cinq teintes ne peuvent pas toutes se distinguer deux à deux : chaque couleur est donc
toujours accompagnée du nom du trait (pastille + texte).

| Trait | Variable | Clair | Sombre |
|---|---|---|---|
| Ouverture | `--t-O` | `#7A3FF0` violet | `#9479FA` |
| Conscienciosité | `--t-C` | `#0E8A6A` émeraude | `#14A57E` |
| Extraversion | `--t-E` | `#EE6A1C` orange | `#E9762C` |
| Agréabilité | `--t-A` | `#1F72E0` bleu | `#4A88F2` |
| Sensibilité émotionnelle | `--t-N` | `#D4246C` framboise | `#E8558C` |

Chaque étape colore le fond, le bandeau de la carte, les boutons et la sélection
(`body[data-sec]`) :

| Étape | `--sec` | `--sec-strong` (boutons, texte blanc ≥ 5,8:1) | `--sec-tint` (fond) |
|---|---|---|---|
| Accueil / rapport | `#7A3FF0` | `#5F2BD0` | `#F2EDFE` |
| Logique | `#1F72E0` | `#1A5FC4` | `#EAF1FE` |
| Personnalité | `#D4246C` | `#B21A58` | `#FDECF3` |
| Profil | `#EE6A1C` | `#A9470C` | `#FEF1E7` |

En sombre, `--sec-strong` devient une teinte claire et le texte des boutons passe en `#10142B`.
Les pauses sont un aplat plein de `--sec-strong`, texte blanc. L'échelle d'accord est une
rampe de la couleur de l'étape, du plus clair au plus soutenu. Le radar est découpé en
cinq secteurs, un par trait, séparés par un filet couleur surface.

## Typographie

Aucune police externe (aucune requête réseau). Deux piles système choisies exprès :

- **Titres** : `ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", system-ui, sans-serif`,
  graisse 700. Sur iPhone, c'est la variante arrondie de San Francisco : ludique sans être enfantine.
- **Texte** : `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`, 400 et 600.
- **Chiffres** : `font-variant-numeric: tabular-nums` pour le minuteur et les scores.

| Pas | Taille | Interligne | Usage |
|---|---|---|---|
| `--fs-xs` | 14 px | 1,4 | mentions légales, légendes de graphique |
| `--fs-sm` | 16 px | 1,5 | aides, étiquettes |
| `--fs-md` | 17 px | 1,55 | corps (minimum sur mobile) |
| `--fs-lg` | 20 px | 1,45 | énoncés de questions |
| `--fs-xl` | 26 px | 1,25 | titres de section |
| `--fs-2xl` | 36 px | 1,1 | titres d'écran |
| `--fs-3xl` | clamp(44 px, 9vw, 72 px) | 1,0 | titre d'accueil, score QI |

Lignes de 60 à 70 caractères (`max-width: 38rem` pour le texte). Pas de capitales
espacées pour les étiquettes, pas de mot isolé coloré dans un titre.

## Espacement

Base 4 px : `--s1` 4, `--s2` 8, `--s3` 12, `--s4` 16, `--s5` 24, `--s6` 32, `--s7` 48, `--s8` 64.
Marges latérales 16 px sur mobile, 24 px au-delà de 600 px. Colonne du test : 640 px max.
Colonne du rapport : 920 px max, deux colonnes au-delà de 820 px.

## Forme et profondeur

- Rayons : `--r-sm` 8 px (options, champs), `--r-md` 14 px (cartes), `--r-pill` 999 px (boutons).
  La hiérarchie se lit dans le rayon : plus l'objet est grand, plus il est rond.
- Ombres : une seule, `--shadow` (`0 1px 0 var(--hair), 0 8px 24px -12px rgb(20 26 58 / .25)`),
  réservée à la carte de question et à la carte à partager. Le reste est à plat avec bordure.

## Composants

- **Bouton principal** : pilule `--primary`, texte `--on-primary`, hauteur ≥ 48 px.
  Survol : assombri de 8 %. Focus : anneau 3 px `--accent` + 2 px `--ink` décalé. Désactivé : opacité 0,45.
- **Bouton secondaire** : pilule bordée `--line`, texte `--ink`. **Discret** : texte `--primary` souligné.
- **Option de réponse** : bloc `--surface`, bordure 1,5 px `--line`, rayon 8 px, ≥ 56 px de haut.
  Sélectionnée : bordure 2 px `--primary` + fond teinté + coche. Jamais la couleur seule.
- **Échelle de Likert** : 5 boutons empilés sur mobile, en ligne au-delà de 600 px, chacun ≥ 52 px.
  Libellés complets (« Pas du tout d'accord »…), raccourcis clavier 1 à 5.
- **Barre de progression** : trois segments (Logique, Personnalité, Profil) ; le segment
  en cours se remplit, les autres sont pleins ou vides. Texte « Question 12 sur 100 » à côté.
- **Minuteur** : barre fine qui se vide + secondes en chiffres tabulaires ; passe en `--warn`
  à 10 s avec le mot « Plus que 10 s ».
- **Carte de pause** : fond `--surface`, un fait surligné (`--accent` en marqueur sous le texte).
- **Carte à partager** : format 4:5, gemme-radar, type à 4 lettres, score QI indicatif.

## Graphiques (skill dataviz)

- Radar : une seule série → pas de légende ; trait 2 px `--series-1`, aire à 18 %, points 8 px
  avec anneau de 2 px couleur surface, grille en `--hair`, libellés en `--ink`.
  Valeur écrite à côté de chaque libellé, info-bulle au survol/focus, tableau des scores dans
  un `<details>`. L'anneau à 50 est « milieu de l'échelle », pas une moyenne de population.
- Barres de facettes : une teinte, fin 4 px arrondi, piste `--surface-2`, valeur écrite.
- Courbe en cloche du QI : courbe théorique, repère vertical pour le score, étiquette texte.

## Images et icônes

Aucune photo. Icônes SVG en ligne, trait 2 px, coins arrondis. Les formes des matrices
(cercle, carré, triangle, losange, flèche) sont dessinées en SVG avec `--ink`.
