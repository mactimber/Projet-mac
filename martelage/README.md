# Martelage 🌲

Application du Triage forestier du Vallon pour **relever au téléphone les arbres martelés** :
essence + diamètre en deux touchers, position GPS automatique, total en **sylves** en direct,
carte des arbres, procès-verbal PDF et exports SIG. Indépendante des autres applications, fonctionne **hors-ligne**.

Adresse (une fois publiée) : https://mactimber.github.io/Projet-mac/martelage/

## Sur le terrain (onglet « Marteler »)
1. Touchez l'**essence** (Épicéa, Mélèze, Arolle en grand ; Pin, Sapin, Feuillus en petit). Elle reste choisie.
2. Faites tourner le **rouleau des diamètres** avec le pouce (au **cm près**, de 8 à 150 cm ; boutons − / + pour 1 cm ;
   toucher le grand chiffre pour le taper au clavier). Le diamètre reste réglé pour l'arbre suivant.
3. **✓ Marquer** : l'arbre est enregistré tout de suite à votre position GPS (moyenne des positions des
   8 dernières secondes), avec son numéro. Le téléphone vibre, un message permet d'**annuler**.

- État optionnel pour le prochain arbre : Sec, Bostryche, Chablis / cassé, Dangereux.
- **Position = centre de la carte** : quand le GPS est mauvais, placez la croix rouge sur l'arbre (photo aérienne) puis « Marquer ».
- Toucher un rond sur la carte : modifier, déplacer ou supprimer l'arbre.
- L'écran reste allumé pendant le martelage.
- Sur la carte, chaque arbre est un **rond de la couleur de son essence**, d'autant plus grand que le diamètre est gros.
  Le dernier arbre est entouré de jaune. Les numéros apparaissent en zoomant.
- Bouton carte : fond (carte, photo aérienne, carte grise), cadastre, **périmètre** du martelage, enregistrement de la zone pour travailler sans réseau.

## Sylves
- Chaque tige reçoit son volume en sylves selon le **tarif** (Plus → Réglages → Tarif de cubage), classe par classe ;
  les diamètres au cm entre deux classes sont interpolés. Les classes servent aussi aux tableaux du résumé et du procès-verbal.
- **Le tarif fourni est indicatif** : saisissez ou collez (depuis Excel) le barème utilisé par le triage.
- **Taille de la sylve** par martelage (Plus) : 1 sylve = 0,80 / 0,85 / 0,90 / 0,95 / 1,00 m³ (ou valeur libre) ;
  sert à estimer les m³ dans le résumé et le procès-verbal.

## Documents (onglet « Documents »)
| Document | Pour qui / pourquoi |
|---|---|
| **Procès-verbal de martelage (PDF)** | Le document à signer et transmettre (propriétaire, Service des forêts, entrepreneur) : en-tête, totaux tiges / sylves / m³, tableau par essence, **plan des arbres** sur fond swisstopo, tableau par **classe de diamètre × essence**, remarques, visas ; en annexe la liste numérotée avec coordonnées LV95. |
| **Shapefile (.zip, LV95 / EPSG:2056)** | SIG du triage ou du canton (QGIS, ArcGIS) : un point par arbre (essence, DHP, sylves, état, E/N) + polygone du périmètre. |
| **Liste Excel (.csv)** | Une ligne par arbre : facturation, suivi, cubage. |
| **GeoJSON** | Même contenu en un fichier (WGS84) : QGIS, geo.admin.ch « Importer », Google My Maps. |
| **Fichier de martelage (.json)** | Fusionner le travail de **deux téléphones** sur le même martelage, ou garder une copie. |

## Enchaîner les martelages
Plus → **+ Nouveau** reprend commune, propriétaire, marteleurs, type de coupe et taille de sylve du martelage en cours.
Toucher le titre en haut ouvre la liste des martelages.

## Données
Tout reste **sur l'appareil** (IndexedDB). Faites une **copie de secours** (Plus) de temps en temps.
Positions : GPS du téléphone, précision typique 3–15 m sous couvert forestier. Conversion LV95 par les formules
approchées de swisstopo (~1 m). Données cartographiques © swisstopo.

## Fichiers
| Fichier | Rôle |
|---|---|
| `index.html`, `css/app.css` | Interface |
| `js/app.js` | Saisie rapide, GPS, carte, résumé, procès-verbal, réglages |
| `js/plan.js` | Plan des arbres dessiné pour le procès-verbal |
| `js/export.js` | CSV, GeoJSON, Shapefile LV95 (zip) |
| `js/swiss.js` | Conversion WGS84 ↔ LV95, surfaces |
| `js/db.js` | Stockage local (IndexedDB) |
| `sw.js`, `manifest.webmanifest` | Application installable et hors-ligne (cartes comprises) |
| `vendor/` | Leaflet 1.9.4 et Leaflet-Geoman 2.17 (licences incluses) |
