# Module LMS — Learning Management System pour Snapify

Cours (chapitres, leçons texte / vidéo / lien **avec plusieurs médias par leçon** : vidéos, images, documents, liens), inscriptions, suivi de progression, quiz notés **par le serveur** et **certificats PDF vérifiables**.
Même architecture que les modules CRM et ERP : un cœur métier sans dépendance au CMS, trois dépôts de données interchangeables (mémoire, PostgreSQL, collections Snapify) et une table de routes unique.

## Installation (5 commandes)

```bash
docker compose up -d                       # PostgreSQL (ou une base Neon : DATABASE_URL=…?sslmode=require)
npm install
export DATABASE_URL=postgresql://lms:lms@localhost:5432/lms   # PowerShell : $env:DATABASE_URL="…"  ·  cmd : set DATABASE_URL=…
npm run db:migrate && npm run db:seed
export LMS_JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))") && npm start   # API sur http://localhost:3000/api
```

`npm run check` (contrôle des types + tests). `npm test` fonctionne sans base de données ; avec `TEST_DATABASE_URL`, les tests propres à PostgreSQL s'exécutent aussi.
Comptes de démonstration (mot de passe `Demo1234!`) : `admin@demo.tn`, `instructeur@demo.tn`, `apprenant@demo.tn`, `sami@demo.tn`, `auditeur@demo.tn`.
Documentation de l'API : `docs/openapi.yaml` et `docs/postman_collection.json` (lancer d'abord « Connexion »).

## Intégration dans Snapify

```bat
:: depuis le dossier du site (le module ne doit contenir ni node_modules ni .git)
npm install zod
npm run module -- build modules/lms --unsigned
npm run dev
```
Puis installer le paquet généré depuis l'administration Snapify : le menu affiche 5 pages — *Formation — Tableau de bord*, *Cours*, *Mon apprentissage*, *Inscriptions et suivi*, *Certificats* — et le site public gagne les pages `/formation/*` (ci-dessous).
Dans l'administration, l'administrateur connecté (`req.admin`) peut aussi suivre des cours : son identifiant de session devient celui de l'apprenant. Les apprenants **sans compte** sont inscrits par e-mail par un formateur, qui enregistre leur progression (formation présentielle).

## Interface d'administration

Même présentation que le module CRM : en-tête de page avec actions, **barre de recherche + filtres** au-dessus de chaque tableau, tableaux du SDK (lignes cliquables, badges, **pagination**), cartes de statistiques et états vides.
- **Cours** : recherche (titre, description, formateur), filtres statut / niveau, export du suivi. L'éditeur de leçon permet d'ajouter, réordonner (Monter / Descendre) et retirer des médias (voir « Médias multiples par leçon »).
- **Inscriptions et suivi** : choix du cours, recherche (nom, e-mail), filtre d'état, clic sur une ligne = progression détaillée (« Marquer fait »).
- **Certificats** : recherche (apprenant, cours, code), vérification d'un code, export.
- **Import CSV / Excel** (page *Inscriptions et suivi*) : colonnes `Nom`, `Prénom` (facultative), `E-mail` ; `.csv` (séparateur `,` ou `;`) ou `.xlsx` (1re feuille). 1 000 lignes maximum, cours publié obligatoire. Mêmes règles que l'inscription manuelle ; les doublons (déjà inscrit ou répété dans le fichier) et les lignes invalides sont listés dans un rapport, jamais réinscrits. Via l'API : `POST /inscriptions/import` avec `dryRun: true` pour valider sans écrire.
- **Export CSV** : suivi (par cours ou tous les cours) et certificats ; les cellules commençant par `=`, `+`, `-`, `@` sont neutralisées (injection de formules Excel).
- La lecture des `.xlsx` utilise `read-excel-file` (déjà présent dans le module CRM) : lancez `npm install` pour mettre à jour `package-lock.json`.

## E-mail d'invitation personnalisable

Page *Invitations* → *Inviter quelqu'un* → **Message de l'e-mail** : « Message standard » (automatique, FR / EN / AR) ou « Personnaliser le message ».
- **Trois façons d'écrire** : *Éditeur* (gras, italique, titre, liste, lien), *HTML* (code), ou **Importer un fichier** (`.html`, `.htm`, `.txt` ; 300 Ko maximum). L'onglet *Aperçu* montre l'e-mail exact (valeurs d'exemple), sans rien envoyer.
- **Champs** remplacés à l'envoi, dans l'objet comme dans le message : `{nom}` `{email}` `{motdepasse}` `{lien}` `{cours}` `{plateforme}` `{invitepar}` `{role}` `{expiration}`. Les valeurs sont échappées (aucun HTML injecté par un nom ou un titre de cours).
- **Mot de passe** : quand le module crée le compte, le message doit contenir `{motdepasse}` (sinon l'envoi est refusé : la personne ne pourrait pas se connecter). Dans Snapify (l'apprenant crée son compte sur le site) ce champ est facultatif.
- **Sécurité** : scripts, cadres, formulaires, gestionnaires `onclick…` et adresses `javascript:` sont retirés côté serveur ; l'aperçu s'affiche dans un cadre isolé (`sandbox`).
- « Renvoyer » réutilise le message enregistré avec l'invitation (nouveau mot de passe). PostgreSQL : `npm run db:migrate` (migration `008_invitation_message.sql`).
- API : `GET /invitation/modele?langue=fr` (modèle standard à modifier), `POST /invitation/apercu`, et `sujet` + `message` dans `POST /invitation/add`.

## Certificat PDF

Format A4 paysage, généré sans dépendance (`core/pdf.ts`) : titre, nom de l'apprenant et du cours (ajustés et tronqués proprement s'ils sont très longs), date en français, sceau, **code de vérification**, **empreinte SHA-256** complète et, si l'adresse du site est connue, un **lien de vérification cliquable** (`…/formation/verifier/?code=CERT-…`) et un **QR code** qui ouvre la même page (≈ 2,5 cm, noir sur blanc, légende « Scannez pour vérifier »). Le QR code est généré sans dépendance (`core/qr.ts`, norme ISO 18004, correction d'erreurs M) ; il n'est dessiné que si l'adresse commence par `https://` et tient dans un QR code (213 octets), sinon le certificat reste valable, sans QR. Le QR code est vérifié en lisant le PDF rendu avec un vrai décodeur.
Réglages (Administration → Modules → Formation → *Certificat*) : nom de l'organisme, nom du signataire, adresse du site (`https://…`). En API autonome : variables `LMS_ORGANISATION`, `LMS_SIGNATORY`, `LMS_VERIFY_URL`. Les réglages sont relus à chaque téléchargement ; les certificats déjà délivrés prennent donc le nouvel habillage sans être modifiés en base (le hash ne couvre pas l'habillage).
Un lien n'est imprimé que si l'adresse commence par `https://`.

## Pages publiques pour les apprenants (`/formation/*`)

| Adresse | Contenu |
|---|---|
| `/formation/` | catalogue des cours publiés + « Mes formations » avec barres de progression |
| `/formation/cours/<id>/` | programme visible par tous ; pour un inscrit : leçons (texte, vidéo YouTube/Vimeo intégrée, lien, puis tous les médias de la leçon : vidéos, images, documents, liens), « marquer comme terminée », quiz, certificat PDF |
| `/formation/certificats/` | mes certificats (téléchargement PDF) |
| `/formation/verifier/?code=CERT-…` | vérification publique d'un certificat (nom, cours, date, organisme — jamais l'e-mail) ; **le QR code du certificat y mène et la vérification se fait toute seule**, sans rien saisir |

- **Comptes** : le module s'appuie sur l'« Espace client » (`novalabs.customers`, déclaré en `uses`) — inscription et connexion sur `/compte/`. L'apprenant est le client connecté, reconnu par `customers.current(cookies)`. Sans ce module, le catalogue reste consultable et le site indique que les comptes ne sont pas activés.
- **Réglages** (Administration → Modules → Formation) : titre et introduction du catalogue, *inscription libre des visiteurs connectés* (désactivée : seuls les formateurs inscrivent) et *relier les inscriptions faites par un formateur au compte du même e-mail* (désactivé par défaut : l'e-mail d'un compte client n'est pas forcément vérifié).
- **Sécurité** (`src/public-api.ts`) : un visiteur n'a que le rôle `apprenant` et passe par les mêmes méthodes du cœur que les autres apprenants ; aucune route publique ne crée ni ne modifie un cours ; seuls les champs attendus sont lus (inscrire quelqu'un d'autre ou se donner un rôle via le corps de la requête est ignoré) ; contenu des leçons réservé aux inscrits ; bonnes réponses jamais envoyées ; vérification des certificats limitée à 20 essais par minute et par adresse ; vidéos YouTube/Vimeo seules intégrées (cadre `sandbox`), toute autre adresse s'ouvre dans un nouvel onglet ; texte des leçons affiché sans HTML. Les cookies de session restent ceux de l'Espace client (`HttpOnly`, `SameSite=Lax`).
- **Vérification par QR code** : arrivée avec `?code=…` → vérification immédiate (une seule requête), carte verte « Certificat authentique » (nom, cours, date, « Délivré par <organisme> » si le réglage est rempli) ou carte rouge « non reconnu ». Un code mal formé est signalé sans requête ; la saisie manuelle reste possible.
- **Retour après connexion** : avant d'aller sur `/compte/`, la page de formation en cours est retenue (`sessionStorage`) ; une fois connecté, la première page `/formation/…` ouverte y ramène, une seule fois. Seules les adresses `/formation/…` sont acceptées (jamais un autre site). Si l'Espace client ramène déjà au bon endroit, rien ne change.
- **États vides et erreurs** : catalogue vide ou déjà tout suivi, cours introuvable (avec retour au catalogue), erreur de chargement avec bouton « Réessayer », comptes non activés.
- **Routes publiques** (sous `/api/modules/local.lms/`) : `GET public/me`, `GET public/cours`, `GET public/cours/detail?id=`, `POST public/inscription`, `POST public/lecon/terminer`, `POST public/quiz/soumettre`, `GET public/certificats`, `GET public/certificat/pdf?id=`, `GET public/certificat/verifier?code=`.

## Médias multiples par leçon

Une leçon a un **contenu principal** (texte, vidéo ou lien, comme avant) et une liste ordonnée de **médias complémentaires** (jusqu'à 20), affichés à la suite dans l'ordre choisi :

| Type | Affichage pour l'apprenant |
|---|---|
| `video` | YouTube / Vimeo : lecteur intégré (cadre `sandbox`, chargement différé) ; autre adresse : lien dans un nouvel onglet |
| `image` | image affichée (chargement différé, sans en-tête *referrer*), cliquable pour l'ouvrir en grand |
| `document` | lien « Ouvrir le document » dans un nouvel onglet (PDF, Word, PowerPoint, etc.) |
| `lien` | lien dans un nouvel onglet (le titre du média sert de texte du lien) |

- **Éditeur** (Cours → leçon → *Ajouter un média*) : type, titre facultatif, adresse `https://`, boutons *Monter / Descendre / Retirer*. Le **type est deviné d'après l'adresse** (YouTube/Vimeo → vidéo, `.jpg` / `.png`… → image, `.pdf` / `.docx`… → document, sinon lien) tant que le formateur ne l'a pas choisi lui-même. Les lignes laissées sans adresse sont ignorées à l'enregistrement.
- **Texte facultatif** : une leçon de type texte peut ne contenir que des médias (le texte n'est obligatoire que s'il n'y a aucun média).
- **API** : `POST /lecon/save` accepte `medias: [{ type, titre?, url }]`. À la modification, la liste fournie **remplace** l'ancienne ; omise, elle est conservée ; `[]` la vide (ce qui exige alors un texte ou une adresse principale). Voir `docs/openapi.yaml`.
- **Accès** : comme le texte des leçons, les médias ne sont envoyés qu'aux inscrits, aux gestionnaires du cours et aux auditeurs. Un visiteur voit seulement le **nombre** de médias de chaque leçon (`nbMedias`), jamais leurs adresses.
- **Sécurité** : chaque adresse doit commencer par `https://` (aucun `http:`, `javascript:`, `data:`…), vérifiée par zod **et** par la base (contrainte SQL `lessons_medias_valid`) ; titres débarrassés de tout HTML ; une seule leçon reste à terminer, quel que soit le nombre de médias.
- **Mise à jour depuis la 1.0.0** : lancez `npm run db:migrate` (migration `002_lesson_medias.sql` : colonne `medias`, `'[]'` pour les leçons existantes). Dans Snapify (collections JSON), rien à migrer : une leçon sans champ `medias` est lue comme n'en ayant aucun. Réinstallez ensuite le paquet du module (version 1.1.0).

## Quiz par chapitre et quiz final (1.3.0)

Chaque chapitre peut avoir **son quiz** (facultatif) ; le cours a en plus **un quiz final**. Règles, appliquées par le serveur :

- le quiz d'un chapitre se débloque quand l'apprenant a terminé **les leçons de ce chapitre** ;
- le quiz final se débloque quand **toutes les leçons** sont terminées **et** que chaque quiz de chapitre (ayant des questions) est réussi ;
- chaque quiz a son **seuil de réussite (70 % par défaut)** et son nombre de tentatives ; la **meilleure tentative** est retenue ;
- le **certificat** est délivré quand toutes les leçons sont faites et que **chaque quiz (chapitres + final) a atteint son seuil** ;
- un apprenant déjà « terminé » le reste si le formateur ajoute des quiz ensuite ; un chapitre archivé emporte son quiz ;
- anciens cours : le quiz existant devient automatiquement le quiz final (migration `004`) ; les anciens appels (`/quiz/save` sans `chapterId`, `/question/save` avec `courseId`, `/quiz/soumettre` sans `quizId`) continuent de viser le quiz final.

Routes : `POST /quiz/save {courseId, chapterId?}`, `POST /question/save {quizId}`, `POST /public/quiz/soumettre {enrollmentId, quizId}`. Le résumé d'inscription contient `quizzes[]` (état de chaque quiz : `debloque`, `reussi`, `meilleurScore`, `restantes`).

## Contenu principal en fichier (PDF / Word) et aperçus (1.4.0)

- **Nouveau type de leçon « Fichier (PDF, Word, PowerPoint ou vidéo) »** : le contenu principal de la leçon est un PDF (25 Mo max), un Word `.docx` (15 Mo max), un PowerPoint `.pptx` (25 Mo max) ou une vidéo MP4/MOV/WebM (100 Mo max) téléversé, au lieu d'un texte ou d'une adresse. `contenu` y contient l'identifiant du fichier ; le service vérifie qu'il appartient au cours, que le téléversement est terminé et que le type est bien PDF, Word, PowerPoint ou vidéo. Dans l'éditeur, une nouvelle leçon n'a plus que ce type de contenu principal (les anciennes leçons texte / vidéo / lien restent modifiables). Le fichier se remplace à la modification de la leçon.
- **Aperçus dans l'éditeur de cours** : bouton « Aperçu » sur chaque leçon, « Aperçu du chapitre » sur chaque chapitre (toutes les leçons dans l'ordre de l'apprenant) et « Aperçu » dans le formulaire de leçon (avant d'enregistrer). Même rendu que le lecteur de l'apprenant ; rien n'est enregistré ni compté dans la progression.
- **Mise à jour** : lancez `npm run db:migrate` (migration `006_lesson_main_file.sql` : autorise le type `fichier`). Dans Snapify, rien à migrer.

## Fichiers téléversés (1.3.0)

Une leçon peut contenir des **fichiers** en plus des liens : vidéo (MP4, MOV, WebM — 100 Mo), PDF (25 Mo), Word `.docx` (15 Mo), images PNG/JPG/GIF/WebP (5 Mo). Les limites se changent par `fileLimits` (options du service).

- **Envoi par morceaux de 256 Kio** : `POST /fichier/init` → `/fichier/chunk` (répété, un morceau renvoyé écrase l'ancien : l'envoi reprend sans doublon) → `/fichier/finish`. L'interface affiche la progression et réessaie 3 fois chaque morceau.
- **Contrôles à la fin de l'envoi** : le type vient de l'extension (le type MIME du navigateur n'est jamais cru) ; la **signature du contenu** doit correspondre (un `.exe` renommé en `.pdf` est refusé ; un `.docx` doit contenir `word/document.xml`) ; SVG, HTML, scripts et exécutables sont refusés ; empreinte SHA-256 enregistrée ; une fonction `scan` (antivirus) peut être branchée dans les options du service.
- **Lecture réservée** : `GET /fichier/lire` (ou `/public/fichier/lire`) vérifie l'inscription **à chaque morceau** ; un non-inscrit ne reçoit ni le fichier ni le média dans le contenu de la leçon.
- **Lecture dans la page, sans téléchargement** (1.5.0) : les fichiers téléversés s'affichent dans la leçon, sans bouton « Télécharger ».
  - **PDF** : visionneuse intégrée (pdf.js) page par page — précédente / suivante / numéro de page / zoom — sans la barre d'outils du navigateur (donc sans téléchargement ni impression). pdf.js n'est chargé qu'à l'ouverture d'un PDF. Dépendance : `pdfjs-dist` (build « legacy », compatible avec les navigateurs qui n'ont pas encore les fonctions JavaScript les plus récentes).
  - **Vidéo** : lecteur sans bouton de téléchargement, sans image dans l'image ni menu clic droit (chargée au clic : jusqu'à 100 Mo). Bouton **Annuler le chargement** pendant le chargement et **Fermer la vidéo** ensuite : la lecture s'arrête et la mémoire est libérée. **Image** : non glissable.
  - **Word et PowerPoint** : **texte** des paragraphes / des diapositives (« Diapositive N » puis le texte) ; la mise en forme, les images et les animations ne sont pas conservées.
  - Clic droit, sélection et glisser-déposer sont bloqués dans la visionneuse, qui est masquée à l'impression. Les certificats PDF restent téléchargeables (c'est leur raison d'être).
  - **Limite** : ce qui s'affiche à l'écran peut toujours être copié (capture d'écran, outils de développement du navigateur). Ces mesures retirent les moyens ordinaires de télécharger ; pour protéger un contenu contre un copiste déterminé, il faut un service de vidéo à protection DRM.
- Stockage : les morceaux sont gardés en base (base64) — simple et sans service externe, adapté à des fichiers de quelques dizaines de Mo.

## Invitations par e-mail (1.3.0)

Page « Invitations » (administrateur ; formateur pour ses propres cours). Pour inviter : nom, e-mail, rôle, cours, langue de l'e-mail (français, anglais, arabe).

- **API autonome** : le compte est créé avec un **mot de passe temporaire** (aléatoire cryptographique, 14 signes, haché en base — seul l'e-mail le contient, jamais l'API ni les journaux), valable **7 jours** ; à la première connexion la session est **limitée au changement de mot de passe** (10 caractères, lettre + chiffre), puis le compte devient actif et l'invitation « acceptée ».
- **Droits** : l'administrateur invite tous les rôles ; un formateur n'invite que des **apprenants**, dans **ses** cours publiés. E-mail déjà connu : la personne est **inscrite** aux cours, sans doublon ni nouveau mot de passe. Liste blanche de domaines facultative.
- **Suivi** : envoyée / e-mail non envoyé / expirée / acceptée / annulée ; **Renvoyer** = nouveau mot de passe (l'ancien est invalidé) et nouveau délai ; **Annuler** = le compte ne peut plus se connecter.
- **Envoi** via **Brevo** (API HTTP, sans dépendance) : variables `BREVO_API_KEY`, `LMS_SENDER_EMAIL` (+ `LMS_SENDER_NAME`, `LMS_LOGIN_URL`, `LMS_PLATFORM_NAME`, `LMS_ALLOWED_DOMAINS`). Sans clé, inviter est refusé avec un message clair et rien n'est créé.
- **Dans Snapify** les apprenants créent leur compte sur le site (Espace client) : le module **ne crée pas de compte ni de mot de passe**. L'e-mail invite la personne à créer son compte **avec la même adresse** ; ses cours sont déjà réservés (réglage `linkByEmail`). Réglages du module : clé Brevo, adresse et nom d'expédition, domaines autorisés.

## Journal d'audit (1.4.0)

Chaque action d'administration réussie laisse une ligne dans le journal : **qui** (identifiant, nom, rôle), **quoi** (`action`, `cible`, `cibleId`), **quel cours**, un court **détail**, **quand**. Rien n'y est jamais modifié ni supprimé (écriture seule, y compris en SQL direct sur PostgreSQL) et aucun mot de passe n'y figure.

| Action | Déclenchée par |
|---|---|
| `cours.creer`, `cours.modifier`, `cours.statut` | création, modification, publication / archivage d'un cours |
| `chapitre.archiver`, `lecon.archiver`, `question.archiver` | archivage |
| `quiz.enregistrer` | création ou réglage d'un quiz (seuil, tentatives) |
| `inscription.ajouter` | inscription d'un apprenant par un formateur ou un administrateur |
| `utilisateur.creer` | création d'un compte |
| `invitation.envoyer`, `invitation.renvoyer`, `invitation.annuler` | invitations |

- **Lecture** : `GET /audit?courseId=&action=&limit=` (100 par défaut, 500 au plus), du plus récent au plus ancien ; réservée à l'**administrateur** et à l'**auditeur** (permission `audit.read`).
- **Mise à jour depuis la 1.3.0** : lancez `npm run db:migrate` (migration `005_audit_log.sql`, table nouvelle : rien à convertir). Dans Snapify, rien à migrer : la collection `audit_log` se crée à la première écriture.
- **Limites de cette version** : pas encore d'écran (API seulement) ; les changements de notes et la révocation de certificat n'existent pas encore, ils s'ajouteront à ce journal quand ils seront créés ; dans Snapify (collections sans transaction), une panne entre l'action et son entrée de journal laisserait l'action sans trace.

## Séances en direct (Google Meet) et avis des apprenants

Chaque cours peut avoir, en plus des leçons, **trois champs facultatifs** (Cours → ouvrir un cours → carte d'informations) :

| Champ | Contenu | Qui le voit |
|---|---|---|
| `meetUrl` | salle Google Meet, `https://meet.google.com/abc-defg-hij` | inscrits et gestionnaires du cours, auditeurs |
| `meetHoraire` | jours et heure en texte libre (« Chaque mardi, 18 h (heure de Tunis) ») | tout le monde, y compris le catalogue |
| `feedbackUrl` | formulaire d'avis (Google Forms, etc.), adresse `https://` | inscrits et gestionnaires ; le bouton « Donner mon avis » apparaît une fois le cours **terminé** |

- **Page du cours** : un encadré « Séances en direct » avec l'horaire et le bouton « Rejoindre la séance (Google Meet) » (nouvel onglet, `noopener noreferrer`). Un visiteur non inscrit ne voit que l'horaire.
- **Sécurité** : seules les adresses `https://meet.google.com/…` sont acceptées pour la salle (zod **et** contrainte SQL `courses_meet_url_valid`) : `http:`, `javascript:`, `meet.google.com.autre-site.tn`, Zoom, etc. sont refusés. Le lien d'une salle et celui du formulaire ne sont jamais envoyés à un visiteur non inscrit (`liveFields` dans `core/services.ts`), comme le contenu des leçons.
- **API** : `POST /cours/save` accepte `meetUrl`, `meetHoraire`, `feedbackUrl` ; omis à la modification, ils sont conservés ; une chaîne vide les retire. Voir `docs/openapi.yaml`.
- **Mise à jour** : lancez `npm run db:migrate` (migration `003_course_live.sql` : trois colonnes `''` par défaut). Dans Snapify (collections JSON), rien à migrer : un cours sans ces champs est lu comme n'en ayant aucun. Réinstallez ensuite le paquet du module (version 1.2.0).
- **Conseils** : créez la salle dans Google Agenda (événement récurrent avec « Ajouter une visioconférence Google Meet ») pour qu'elle reste la même à chaque séance, et réglez-la sur « accès sur invitation / approbation de l'organisateur » pour éviter les intrusions. Le texte d'horaire doit toujours préciser le **fuseau horaire**.

## Améliorer un cours

Un plan en 5 étapes (avis → analyse → améliorations → test → répétition) et un **modèle de module** (Word) se trouvent dans `docs/` : `plan-amelioration-cours.md` et `modele-de-module.docx`. Le formulaire d'avis (`feedbackUrl`) et le tableau de bord (taux d'achèvement, score moyen, inactifs) fournissent les chiffres de départ.

## Confort de lecture (défilement)

- Choisir une leçon dans le programme amène directement au contenu de la leçon (utile sur mobile, où le programme est au-dessus) ; le focus suit pour le clavier et les lecteurs d'écran.
- « Marquer comme terminée » passe à la leçon suivante non terminée, ou amène au quiz s'il n'en reste plus. Boutons *leçon précédente / suivante* sous chaque leçon.
- Le programme est une liste défilante (hauteur limitée sur mobile, collante sur ordinateur) qui garde la leçon active visible ; le résultat du quiz est amené à l'écran, avec le bouton du certificat en cas de réussite.
- Changer de page (catalogue → cours…) repart en haut. Le défilement doux est désactivé si le système demande de réduire les animations.

## Fonctionnement

- **Cours** : brouillon → publié → archivé. Publier exige au moins une leçon ; un cours qui a des inscrits ne repasse pas en brouillon.
- **Leçons** : texte (retours à la ligne conservés), vidéo ou lien (adresse `https://` uniquement, vérifiée aussi par une contrainte SQL), plus jusqu'à **20 médias complémentaires** (voir ci-dessous). Seules les vidéos YouTube et Vimeo sont intégrées dans une page (cadre `sandbox`) ; toute autre adresse s'ouvre dans un nouvel onglet (`noopener noreferrer`).
- **Rien n'est supprimé** : retirer un chapitre, une leçon ou une question la marque `archive` ; la progression déjà enregistrée reste lisible et le pourcentage est recalculé sur les leçons actives.
- **Progression** : une ligne `progressions` par leçon terminée (append-only, unique par inscription et leçon). L'apprenant valide ses leçons, ou le formateur du cours le fait pour lui.
- **Quiz** : un quiz final par cours, questions à choix unique ou multiple. Disponible une fois toutes les leçons terminées ; seuil et nombre de tentatives paramétrables. Le **score est calculé côté serveur** (une question à réponses multiples n'est juste que si l'ensemble est exact) ; les bonnes réponses ne sont **jamais** envoyées à un apprenant, ni avant ni après la soumission.
- **Fin de cours et certificat** : cours terminé = toutes les leçons faites **et** (pas de quiz ou quiz réussi). Le certificat est alors délivré une seule fois, dans la même transaction. Il porte un code `CERT-XXXXXXXXXX` (alphabet sans caractères ambigus) et une empreinte SHA-256 de (code, cours, apprenant, titre, date). La vérification publique (`GET /certificat/verifier?code=…`) ne renvoie que le nom, le cours et la date ; une ligne modifiée directement en base est détectée (empreinte différente → « invalide », PDF refusé).
- **Tableau de bord** : inscrits, terminés, taux d'achèvement, score moyen (meilleure tentative de chaque inscrit), apprenants inactifs (aucune activité depuis 14 jours).

## Rôles et contrôle d'accès

| Rôle | Peut |
|---|---|
| `admin` | tout, y compris créer des comptes ; suit aussi des cours |
| `instructeur` | créer des cours et gérer **uniquement les siens** (contenu, quiz, inscriptions, progression, certificats de ses cours) |
| `apprenant` | voir les cours publiés, s'inscrire, suivre ses cours, passer les quiz, télécharger ses certificats ; ne voit que ses inscriptions |
| `auditeur` | lecture seule sur tout, y compris le journal d'audit |

Un seul point de contrôle (`core/permissions.ts`) vérifie le rôle **et** le périmètre (le cours est-il à ce formateur ?). Un brouillon est « introuvable » pour qui n'a aucun droit dessus ; le contenu des leçons n'est donné qu'aux inscrits et aux gestionnaires.

## Mise en production

**API autonome** (Docker) :
```bash
export LMS_JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))")
docker compose --profile api up -d --build      # base PostgreSQL + API sur :3000 ; migrations appliquées au démarrage
```
Pour une base gérée (Neon, RDS…) : construire l'image seule (`docker build -t lms .`) et lancer avec `DATABASE_URL=…?sslmode=require`.
- `GET /health` interroge la base (500 si elle ne répond pas) : à brancher sur la sonde de santé de l'hébergeur. `HEALTHCHECK` Docker inclus.
- Arrêt propre sur `SIGTERM` (requêtes en cours terminées, pool fermé, 10 s maximum) ; connexions PostgreSQL inactives perdues sans faire tomber le processus ; délais de requête, corps limité à 1 Mo, `statement_timeout` de 15 s.
- En-têtes de sécurité (HSTS, CSP, `nosniff`, `no-referrer`, pas de cache). **Placez l'API derrière un proxy TLS** (Nginx, Caddy, load balancer) : elle ne parle pas HTTPS elle-même.
- Ne lancez **pas** `npm run db:seed` en production : il crée des comptes de démonstration au mot de passe connu. Créez le premier administrateur autrement (voir ci-dessous), puis les autres comptes via `POST /api/users/add`.
- Le limiteur de connexions et celui de la vérification des certificats sont **en mémoire** : avec plusieurs instances, la limite s'applique par instance (ajoutez une limite au niveau du proxy si besoin).
- Sauvegardez la base (`pg_dump`) : les certificats, tentatives et progressions sont append-only mais ne sont pas répliqués ailleurs.

Premier administrateur, sans données de démonstration :
```bash
ADMIN_EMAIL=moi@exemple.tn ADMIN_NAME="Mon Nom" ADMIN_PASSWORD='un-mot-de-passe-long' npm run db:create-admin
```
Dans Docker : `docker compose --profile api run --rm -e ADMIN_EMAIL=… -e ADMIN_PASSWORD=… api npm run db:create-admin`.

**Module Snapify** : voir « Intégration dans Snapify » ci-dessus ; renseignez les réglages du module (organisme, signataire, adresse du site) avant de délivrer les premiers certificats.

## Choix techniques

- **TypeScript + zod** (validation de toutes les entrées ; HTML supprimé du texte saisi) ; **React** pour l'interface (composants du SDK Snapify), mobile d'abord.
- **PostgreSQL** comme base relationnelle livrée : migration `001_init.sql`, clés étrangères, `UNIQUE` (une inscription par cours, une progression par leçon, un numéro de tentative, un certificat par cours et apprenant), `CHECK`, et **triggers append-only** sur `progressions`, `tentatives` et `certificats`. Requêtes toujours paramétrées ; les noms de tables et de colonnes viennent d'une liste blanche.
- **Authentification** de l'API autonome : mots de passe `scrypt` salés, jetons HS256 à durée limitée, limitation des tentatives de connexion, message d'erreur identique pour e-mail inconnu et mauvais mot de passe.
- **Node natif** (`node:http`, `node:test`, `node:crypto`) : pas de framework, peu de dépendances (`pg`, `zod`).

## Limites connues

- Dans Snapify, les collections JSON n'ont ni transactions ni contrainte `UNIQUE` : toutes les écritures sont sérialisées par `ctx.lock`, mais la « fin de cours + certificat » n'est pas atomique comme sur PostgreSQL.
- Les pages publiques dépendent du module « Espace client » pour la connexion ; l'identité qu'il renvoie (`id`, `firstName`, `lastName`, `email`) est lue de façon défensive dans `src/server.ts` — c'est le point à vérifier sur votre site. Après connexion, l'Espace client ne ramène pas forcément à la formation : le module ramène alors l'apprenant à la page qu'il consultait dès qu'il ouvre une page de formation (voir « Retour après connexion »).
- Un apprenant sans compte ne peut pas passer le quiz lui-même : le formateur saisit ses réponses papier (route d'administration `/quiz/soumettre`, sans interface dédiée).
- Pas de paiement, forum, e-mails de rappel (ni rappels automatiques avant les séances Meet : le module affiche le lien, il ne crée pas la salle ni n'invite les apprenants), import SCORM, ni interface en arabe. Les vidéos, images et documents peuvent être des **liens** externes (YouTube, Vimeo…) ou des **fichiers téléversés** (voir plus haut). Une image s'affiche depuis son site d'origine : si celui-ci bloque l'affichage externe, le lien « Ouvrir l'image en grand » reste disponible. Un lien de partage qui n'est pas un accès direct (page d'aperçu d'un service de stockage, par exemple) s'ouvre dans un nouvel onglet mais ne s'affiche pas dans la page.
- Les leçons ajoutées après la fin d'un cours ne réouvrent pas les inscriptions déjà terminées (le certificat reste valable).
- **1.3.0 — à vérifier sur votre site** : (1) dans Snapify, l'envoi Brevo appelle un service externe : le manifeste du module doit déclarer la permission réseau, comme le fait le module newsletter (`snapify.module.json` ne l'ajoute pas, son nom exact n'est pas dans le SDK fourni) ; (2) la lecture de gros fichiers passe par des appels JSON (256 Kio par morceau) : prévoir un stockage objet (S3, R2…) au-delà de quelques dizaines de Mo ; (3) pas de conversion fidèle `.docx` → PDF (nécessite LibreOffice côté serveur) ni de transcodage vidéo ; (4) pas de mot de passe temporaire dans Snapify (voir « Invitations ») ; (5) l'état « e-mail délivré / ouvert » n'est pas suivi (il faudrait les webhooks Brevo). Le cœur, la migration `004`, l'API autonome (connexion, changement de mot de passe, téléversement, invitations, avec un faux Brevo) ont été testés sur PostgreSQL 16 ; les **nouveaux écrans** (téléversement, quiz par chapitre, page Invitations) compilent mais n'ont pas été rendus dans un navigateur.
- Les interfaces (5 pages d'administration, 4 pages publiques) avaient été rendues dans jsdom avec des composants et des API simulés (parcours complet, visiteur anonyme et connecté), pas dans un navigateur ni sur un vrai site Snapify.

## Sécurité et robustesse (1.5.0)

- **Secret des jetons** : l'API autonome refuse de démarrer si `LMS_JWT_SECRET` est vide, trop court ou reprend une valeur d'exemple.
- **Sessions** : à chaque requête, le compte est relu en base — un compte annulé ou dont le rôle change perd ses droits immédiatement (le jeton, valable 8 h, ne suffit plus).
- **Connexion** : temps de réponse identique que l'e-mail existe ou non ; `scrypt` asynchrone (ne bloque plus le serveur) ; limites de débit par (IP + e-mail), par IP et par e-mail. Derrière un reverse proxy, définir `LMS_TRUST_PROXY=1`. La vérification publique d'un certificat est limitée à 20 essais par minute et par adresse.
- **Mots de passe** : 8 caractères minimum avec une lettre et un chiffre pour un compte créé par un administrateur (10 pour un mot de passe choisi par la personne).
- **PowerPoint** : `.pptx` limité à 25 Mo, accepté comme contenu principal d'une leçon (migration `007_pptx_files.sql`).
- **Téléversements** : seul l'auteur d'un envoi (ou un administrateur) peut le terminer.
- **Texte des leçons et des quiz** : seules les vraies balises HTML sont retirées ; « a < b » ou « x > 3 » restent intacts. Les titres et noms gardent le nettoyage strict.
- **Écritures** : sérialisées aussi en API autonome (comme `ctx.lock` dans Snapify).
- **Création de cours en 4 étapes** : *Informations → Contenu → Quiz (facultatif) → Publication*. « Nouveau cours » ouvre l'étape 1 ; les autres sont verrouillées (cadenas) et une étape ne s'ouvre que lorsque **toutes les précédentes sont terminées** : cours créé et informations enregistrées, puis au moins un chapitre avec une leçon, puis l'étape Quiz ouverte (elle peut être passée), puis publication. On ne peut pas quitter une étape avec des modifications non enregistrées ni une leçon en cours d'édition. Le verrouillage est dans l'interface d'administration ; le serveur, lui, accepte toujours les mêmes appels.
- **Limites connues** : le hash d'un certificat est une empreinte d'intégrité non secrète (elle détecte une modification accidentelle, pas une falsification par quelqu'un qui écrit en base) ; les fichiers sont stockés en base (base64) — au-delà de quelques dizaines de gigaoctets, prévoir un stockage objet.
