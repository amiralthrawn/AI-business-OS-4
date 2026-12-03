# AI Business OS 4

**Le système d'exploitation d'une PME de négoce : ventes, achats, stock, comptabilité et agents IA, reliés de bout en bout.**

La V4 part de la V3 (comptes, configuration guidée par l'IA, flux de décisions, agents Analyste / Veilleur / Directeur / Exécutant) et refond tout l'onglet **Données** pour qu'il fonctionne comme le quotidien d'une entreprise de négoce : une demande de prix arrive, l'IA chiffre, interroge les bons fournisseurs, relance, et chaque facture entre directement en comptabilité.

> Historique : le README complet de la V3 (architecture détaillée, principes, limites) est conservé dans [`docs/README-V3.md`](docs/README-V3.md). Les choix de conception sont dans [`brain/`](brain/).

---

## Nouveautés de la V4

### 1. Onglet Données en vues tableur
Une seule page, des onglets : **Vue d'ensemble · Ventes · Achats · Clients · Fournisseurs · Listing produits · Comptabilité · Historique & export**.
- Chaque vue est un tableur : recherche, tri par colonne, filtres (type de document, statut), totaux, export Excel (CSV `;`).
- La **vue d'ensemble** montre les indicateurs (ventes, devis en cours, à encaisser, à payer, TVA à reverser, valeur du stock, demandes de prix en attente) et les deux flux complets :
  - vente : demande → devis → commande → bon de livraison → facture → retour → avoir → **comptabilité**
  - achat : demande d'achat → demandes de prix → commande → réception → facture → retour → avoir → **comptabilité**

### 2. Flux d'achat et de vente réalistes
- Nouveaux documents **Retour client** (accord de retour, réception, contrôle, clôture par un avoir) et **Retour fournisseur** (accord, renvoi, avoir fournisseur).
- Devis, bons de livraison (transporteur, n° de suivi), factures avec échéances, règlements, avoirs et remboursements, déjà présents en V3, sont tous reliés dans « l'affaire complète ».

### 3. Comptabilité en direct
Une facture émise, un avoir validé, une facture fournisseur reçue ou un règlement enregistré **est immédiatement une écriture** : journaux Ventes / Achats / Banque, comptes 411 / 401 / 707 / 607 / 709 / 609 / 44571 / 44566 / 512, balance, et **export FEC**. Les écritures sont calculées depuis les documents : impossible d'oublier une facture ou de la passer deux fois.

### 4. Fiches complètes
- **Fiche produit** : référence interne, description **universelle**, marque, référence fabricant, EAN, caractéristiques techniques, marge cible, et **la référence propre à chaque fournisseur** (la description reste la même, la référence change selon le fournisseur). Les champs manquants sont signalés.
- **Fiche fournisseur** : coordonnées, franco, délai avant relance, et surtout **les marques qu'il distribue** (distributeur officiel ou revendeur, remise).
- **Fiche client** : type (artisan, entreprise, collectivité…), SIRET, conditions de paiement, plafond d'encours.

### 5. Devis assisté par l'IA
Données → **+ Devis assisté par l'IA**. On colle la demande du client (« 30 boîtes de chevilles Fisher DuoPower, 4 serrures Vachette… ») :
1. l'IA lit la demande (modèle de langage via OpenRouter si une clé est configurée, sinon lecture automatique) ;
2. elle retrouve chaque produit dans la base (même mal orthographié : « Fisher » = Fischer), le **meilleur prix d'achat** et sa date, le **stock** (dépôt et fournisseurs), les **distributeurs de la marque** ;
3. elle propose le prix de vente à la marge cible ; on ajuste ;
4. un clic crée la demande client, le **devis**, et une demande d'achat pour ce qui manque.

### 6. Agent achats (demandes de prix, relances, sourcing)
- Une demande de prix n'est envoyée **qu'aux fournisseurs qui distribuent la marque** du produit.
- Les e-mails sont **préparés en brouillon** (rien n'est envoyé sans validation, dans Communications).
- Sans réponse au bout du délai du fournisseur, l'agent prépare une **relance** ; après 2 relances, il **source des alternatives** (fournisseurs déjà en compte sur la même famille, puis recherche web si configurée).
- Quand un fournisseur répond, on saisit sa réponse sur la demande de prix : prix, **sa référence**, délai, stock. La base est mise à jour partout, la comparaison montre la meilleure offre, et le devis client se recalcule en un clic (« Appliquer les meilleures offres »).
- L'agent tourne tout seul avec les autres agents, ou à la demande (« Lancer les relances »).

### 7. Listes de stock fournisseurs et boutique en ligne
- Sur une fiche fournisseur, on importe sa **liste de stock / tarif** (CSV ou copier-coller Excel : `reference ; designation ; marque ; quantite ; prix`). Les produits sont reconnus par la référence du fournisseur, la référence fabricant ou l'EAN ; les nouveaux sont créés.
- **Données → Boutique en ligne** : on choisit les produits publiés. La **boutique publique** (`/boutique/<id de l'entreprise>`) affiche les prix TTC et la disponibilité réelle (« En stock », « Disponible sous 3 à 5 jours » grâce au stock fournisseur, « Sur commande »).

### 8. Historique & export
- **Questions en français sur l'historique** (« Combien a-t-on facturé à BTP Rénov ? », « nos 3 plus gros clients ? ») : réponse calculée uniquement sur les données de l'entreprise, avec les documents concernés.
- **Export complet** en un clic (ZIP) : clients, fournisseurs, produits, ventes, achats, lignes, écritures, balance et FEC.

### 9. Accès libre (temporaire)
Plus besoin d'e-mail ni de mot de passe : en ouvrant le lien, chaque visiteur obtient **son propre espace d'entreprise** (isolé des autres) et arrive **directement dans la configuration**. La page de connexion reste disponible pour les comptes existants. Pour refermer : `OPEN_ACCESS=false` (API) et `NEXT_PUBLIC_OPEN_ACCESS=false` (site).

### 10. Données d'exemple
Dans un espace vide, **Données → « Charger l'exemple négoce »** remplit une entreprise de quincaillerie / BTP fictive : 5 distributeurs (Fischer, Vachette, Abus, Legrand, Bosch Professional), 13 produits, 5 clients (artisans, entreprise, mairie) et toutes leurs affaires : devis envoyés, refusés, commandes livrées, factures payées ou en retard, un retour client avec avoir, un retour fournisseur, des demandes de prix en attente dont une à relancer. Les marques sont réelles ; distributeurs, clients et montants sont fictifs.

---

## Démarrer en local (Windows)

1. Installez **Python 3.10+** et **Node.js 20.9+** (une seule fois).
2. Téléchargez le dépôt (bouton **Code → Download ZIP**, puis décompressez) ou `git pull`.
3. Double-cliquez sur **`start.bat`** : il prépare `.env`, les dépendances et la base, puis lance l'API et le site.
4. Le navigateur s'ouvre sur `http://localhost:3000` : vous arrivez directement dans la configuration.
5. Allez dans **Données** et cliquez sur **« Charger l'exemple négoce »** pour voir la V4 avec des données.

## Mettre la V4 en ligne sur le même lien que la V3 (Render)

Le lien actuel est servi par les deux services Render de la V3 (API et site), branchés sur le dépôt `AI-business-OS-3.0`. Pour garder **le même lien** :
1. Render → service **API** → *Settings* → *Build & Deploy* → *Repository* : choisir `AI-business-OS-4`, branche `main`. Vérifier : *Root Directory* `backend`, *Build Command* `pip install -r requirements.txt`, *Start Command* identique à celle de `render.yaml` (elle réessaie la mise à jour de la base).
2. Même chose pour le service **site web** : *Root Directory* `frontend`, *Build Command* `npm ci && npm run build`, *Start Command* `npm run start -- -p $PORT`.
3. Dans *Environment* : ajouter `OPEN_ACCESS=true` sur l'API et `NEXT_PUBLIC_OPEN_ACCESS=true` sur le site. Pour la création de compte : `SIGNUP_ENABLED=true` et `ALLOWED_LOGIN_EMAILS=*` sur l'API (une liste d'adresses réserve de nouveau l'accès à ces comptes).
4. *Manual Deploy* → *Deploy latest commit* sur les deux. La base est conservée : sa structure est mise à jour automatiquement au démarrage (`alembic upgrade head`). Si le log montre `deadlock detected`, c'est l'ancienne version encore active pendant le déploiement : relancer le déploiement suffit, rien n'est perdu.

L'hébergement définitif (Hostinger), l'authentification à 4 niveaux et le parcours site → logiciel sont les prochaines étapes.

## Variables utiles

| Variable | Rôle |
|---|---|
| `OPENROUTER_API_KEY` | Active la lecture des demandes par l'IA, les réponses sur l'historique et la recherche web d'alternatives. Sans clé, tout fonctionne en mode automatique (règles). |
| `OPEN_ACCESS` / `NEXT_PUBLIC_OPEN_ACCESS` | Accès libre sans compte (`true` par défaut en V4). |
| `AUTH_SECRET_KEY` | Signe les sessions (obligatoire). |
| `AGENTS_SCHEDULER` | Fait tourner les agents (dont l'agent achats) en continu. |

## Tests

```bash
cd backend
python -m pytest -q          # ~490 tests, dont tests/test_v4_trade.py pour la V4
cd ../frontend
npm run build
```

## Limites connues (V4)

- Les montants des documents sont **HT** ; la TVA est calculée au taux de 20 % en comptabilité. Les taux par ligne (5,5 %, 10 %, autoliquidation BTP) viendront ensuite.
- Les e-mails aux fournisseurs et clients sont **préparés, jamais envoyés seuls** : ils partent après validation, depuis la messagerie de l'entreprise.
- La réponse d'un fournisseur se saisit sur la demande de prix (la lecture automatique des réponses reçues par e-mail est une étape suivante).
- La recherche web d'alternatives et la lecture « IA » des demandes nécessitent une clé OpenRouter.
- L'accès libre crée un espace par visiteur (cookie de 30 jours) : pratique pour présenter, à refermer avant les vrais clients.
