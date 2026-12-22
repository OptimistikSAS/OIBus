---
sidebar_position: 0
---

# Paramètres communs

Un **connecteur South** récupère les données depuis une source spécifique (par exemple un broker MQTT, une base de
données MSSQL) et les transmet aux caches North. Chaque connecteur gère un ou plusieurs **éléments** — les points de
données ou requêtes individuels à collecter. Les éléments peuvent éventuellement être organisés en **groupes** pour
partager une planification et une configuration de limitation (throttling) communes.

## Ajouter un connecteur South {#adding-a-south-connector}

1. Accédez à la page **South**.
2. Cliquez sur le bouton **+**.
3. Sélectionnez un type de connecteur et configurez ses paramètres.
4. Surveillez ou ajustez les paramètres depuis la page d'affichage du connecteur.

## Paramètres généraux {#general-settings}

| Paramètre       | Description                                                                          | Exemple de valeur     |
| --------------- | ------------------------------------------------------------------------------------ | --------------------- |
| **Nom**         | Libellé convivial pour une identification facile.                                    | `My MSSQL Connector`  |
| **Description** | Contexte optionnel (détails de connexion, droits d'accès, caractéristiques uniques). | `Production database` |
| **Statut**      | Active/désactive le connecteur depuis la liste ou sa page d'affichage.               | Activé/Désactivé      |

## Section spécifique {#specific-section}

Reportez-vous à la documentation de chaque connecteur pour les paramètres spécifiques à son type.

### Test de connexion {#testing-connection}

Utilisez le bouton **Tester les paramètres** pour vérifier votre configuration de connexion.

---

## Groupes {#groups}

Un groupe regroupe des éléments qui partagent la même planification de collecte. Chaque groupe possède :

| Paramètre         | Description                                                                                                                                                              | Exemple de valeur |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| **Nom**           | Libellé unique pour le groupe au sein de ce connecteur.                                                                                                                  | `Group A`         |
| **Mode de scan**  | Planification utilisée pour collecter les données de tous les éléments du groupe.                                                                                        | `Every 1 min`     |
| **Limitation**    | _(connecteurs compatibles historique uniquement)_ Paramètres de limitation utilisés par tous les éléments du groupe.                                                     | `3600, 200, 0`    |
| **Mise en cache** | _(connecteurs de la famille IoT uniquement)_ Paramètres de mise en cache utilisés par tous les éléments du groupe. Voir [Stratégie de mise en cache](#caching-strategy). | `On change`       |

Les éléments assignés à un groupe sont toujours lus avec son mode de scan, avec ses paramètres de limitation pour les
connecteurs compatibles historique (intervalle de lecture maximum, délai de lecture, décalage de l'heure de début,
décalage de l'heure de fin, stratégie de récupération, si aucune donnée n'est trouvée) et avec ses paramètres de mise en
cache pour les connecteurs de la famille IoT : pour les changer, modifiez le groupe. Un élément peut tout de même
surcharger le seuil, la plage basse et la plage haute de son groupe (voir [Stratégie de mise en cache](#caching-strategy)).
Pour lire un élément avec d'autres paramètres, placez-le dans un autre groupe ou dans aucun. Un élément qui quitte son
groupe pour aucun (ou dont le groupe est supprimé) garde comme siens le mode de scan, les paramètres de limitation et
les paramètres de mise en cache du groupe, hormis le seuil et la plage qu'il surchargeait.

Les éléments qui ne sont **assignés à aucun groupe** définissent leur propre mode de scan directement sur l'élément.

Les groupes ont également une importance au-delà de la planification : côté North, un transformateur peut être
assigné au niveau du groupe, de sorte que chaque élément du groupe soit transformé de la même façon sans configurer
chaque élément individuellement. Cela s'applique quel que soit le fait que le connecteur South soit compatible
historique ou non.

:::note Modèle d'exécution pour les connecteurs SQL et REST
Pour les connecteurs basés sur SQL et REST, les éléments au sein d'un même groupe sont tout de même récupérés **un à
un** de manière séquentielle. Le groupe fournit une planification et des paramètres de limitation partagés, mais
chaque élément exécute sa propre requête indépendante.
:::

### Actions sur les groupes {#group-actions}

Les groupes peuvent être créés, modifiés et supprimés directement depuis le formulaire d'édition d'élément ou depuis
le menu déroulant des groupes dans la liste des éléments. La suppression d'un groupe ne supprime pas ses éléments —
ils deviennent non assignés, et gardent comme siens le mode de scan, les paramètres de limitation et les paramètres de
mise en cache du groupe (hormis le seuil et la plage qu'ils surchargeaient).

### Import/Export des groupes {#importexport-groups}

Le menu de la liste des groupes (**Autres actions sur les groupes**) importe et exporte les groupes dans un fichier CSV,
une ligne par groupe :

- **Exporter** : téléchargez tous les groupes au format CSV. Les colonnes sont `name`, `scanMode` (le nom du mode de
  scan), puis `startTimeOffset`, `endTimeOffset`, `maxReadInterval`, `readDelay`, `recoveryStrategy`,
  `emptyIntervalStrategy` (connecteurs compatibles avec l'historique uniquement), puis `caching` (connecteurs de la
  famille IoT uniquement) : les paramètres de mise en cache, sous forme d'objet JSON (voir
  [Import/Export des éléments](#importexport-items)).
- **Importer** : chargez un CSV pour créer des groupes en masse. Chaque ligne crée un groupe : elle doit avoir un nom
  qu'aucun groupe n'a encore (sans tenir compte de la casse) et le nom d'un mode de scan existant. Une cellule vide prend
  la valeur par défaut (intervalle de lecture maximal de 3600 s, délai de lecture de 200 ms, stratégie de récupération
  `oldest`, `keep` quand aucune donnée n'est trouvée, aucune stratégie de mise en cache, les éléments mettant alors en
  cache toutes leurs valeurs), et une valeur qui n'est pas un nombre dans une colonne de nombres rejette la ligne, de
  même que des paramètres de mise en cache invalides ou une stratégie de mise en cache que le connecteur ne prend pas
  en charge (`threshold` pour MQTT). Les colonnes des paramètres que le connecteur n'a pas sont ignorées. Les lignes qui ne peuvent pas être
  importées sont listées avec leur raison ; les autres sont créées. Les groupes existants ne sont jamais modifiés.

---

## Exécution concurrente {#concurrent-execution}

Par défaut, un connecteur South traite un élément (ou un groupe d'éléments) à la fois : même si plusieurs modes de
scan se déclenchent en même temps, une seule requête s'exécute à un instant donné, et les autres attendent leur tour.

Si un mode de scan se déclenche à nouveau alors que l'élément ou le groupe qu'il cible est encore en cours d'exécution
— ou déjà en attente — depuis un cycle précédent, cette nouvelle exécution est ignorée plutôt que de s'accumuler. Un
avertissement est journalisé lorsque cela se produit, limité à une fois par heure et par élément/groupe, afin qu'un
mode de scan configuré de manière trop agressive pour la charge de travail actuelle n'inonde pas les journaux tout en
vous informant que cela se produit.

Certains types de connecteurs peuvent exécuter en toute sécurité plus d'une requête à la fois, selon le comportement
de leur modèle de connexion sous-jacent, et exposent cela sous forme d'un paramètre **Nombre maximum de requêtes
parallèles** dans leur propre configuration — voir la documentation de ce connecteur (par exemple [OPC UA®](./opcua.mdx#parallel-queries))
pour plus de détails. Pour tous les autres types de connecteurs, l'exécution reste entièrement séquentielle et n'est
pas configurable.

---

## Éléments {#items}

Un élément lit un point de données, une requête ou un ensemble de fichiers depuis la source de données. Les éléments
sont listés sur la page du connecteur, où ils peuvent être créés, modifiés, copiés, activés/désactivés, supprimés,
déplacés vers un groupe, importés et exportés. Plutôt que de les créer un par un, les éléments peuvent aussi être
[ajoutés depuis la fenêtre d'exploration](#exploring-the-data-source) ou tenus à jour par une
[synchronisation des points](#items-synchronisation).

### Créer et modifier un élément {#creating-and-editing-an-item}

La fenêtre de l'élément se parcourt en quatre étapes, affichées dans une barre d'étapes en haut de la fenêtre. Les
paramètres viennent en premier, pour être testés avant de nommer et de planifier l'élément, et les connecteurs North
auxquels ses données sont envoyées viennent une fois son groupe choisi :

| Étape                              | Contenu                                                                                                                                                                                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Paramètres**                     | Les paramètres d'élément propres au connecteur (voir la page de chaque connecteur), avec le [panneau de test](#testing-an-item) juste en dessous, pour essayer les paramètres au fil de leur modification.                     |
| **Nom et planification**           | Nom, description, **Statut** (activé ou désactivé), groupe et planification, puis les **Paramètres d'historique** (connecteurs compatibles historique) et les paramètres de **Mise en cache** (connecteurs de la famille IoT). |
| **North**                          | Les connecteurs North auxquels les données de l'élément sont envoyées, et le transformateur par lequel elles passent — voir [Où sont envoyées les données d'un élément](#where-the-data-of-an-item-is-sent).                   |
| **Vérification et enregistrement** | Un récapitulatif en lecture seule de l'élément complet : paramètres généraux, d'historique et de mise en cache, ses paramètres de connecteur, puis les transformateurs à rattacher aux connecteurs North.                      |

**Suivant** ne passe à l'étape suivante qu'une fois l'étape courante valide. Un nouvel élément s'enregistre depuis la
dernière étape ; un élément en cours de modification ou de copie peut être enregistré depuis n'importe quelle étape.
Lorsqu'un enregistrement échoue sur un champ invalide, la fenêtre ouvre la première étape en erreur, et chaque étape
en erreur est signalée dans la barre d'étapes.

Pour créer plusieurs éléments similaires à la suite, utilisez **Enregistrer et en ajouter un autre** (**OK et en
ajouter un autre** sur la page de création/modification du connecteur) : l'élément est enregistré, et la fenêtre se
rouvre pour le suivant, avec le même groupe, la même planification et les mêmes paramètres d'historique.

Sur la page de création/modification du connecteur, les éléments (comme les groupes et les synchronisations des
points) sont conservés dans la page et enregistrés avec le connecteur, d'où le bouton **OK** au lieu de
**Enregistrer**.

### Champs d'un élément {#item-fields}

| Paramètre                          | Étape                | Description                                                                                                                                                                                                                                                      | Exemple de valeur                                |
| ---------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **Nom**                            | Nom et planification | Référence unique utilisée par les connecteurs North et les transformateurs pour identifier ce point de données.                                                                                                                                                  | `Temperature_Sensor1`                            |
| **Description**                    | Nom et planification | Texte libre optionnel sur l'élément. Affiché sous son nom au survol du nom dans la liste des éléments, et en haut de la vue de l'élément.                                                                                                                        | `Reactor inlet temperature`                      |
| **Groupe**                         | Nom et planification | Le groupe auquel cet élément appartient. Laissez sur **Aucun** pour un élément autonome avec sa propre planification.                                                                                                                                            | `Group A`                                        |
| **Planification**                  | Nom et planification | Mode de scan qui détermine quand OIBus collecte les données. Affiché uniquement lorsque l'élément n'a pas de groupe (la planification du groupe est affichée sinon).                                                                                             | `Every 1 min`                                    |
| **Statut**                         | Nom et planification | Indique si l'élément est actif.                                                                                                                                                                                                                                  | Activé/Désactivé                                 |
| **Intervalle de lecture maximal**  | Nom et planification | _(connecteurs compatibles historique)_ Durée maximale d'une sous-requête en secondes.                                                                                                                                                                            | `3600`                                           |
| **Délai de lecture**               | Nom et planification | _(connecteurs compatibles historique)_ Pause en millisecondes entre les sous-requêtes consécutives.                                                                                                                                                              | `200`                                            |
| **Décalage de l'heure de début**   | Nom et planification | _(connecteurs compatibles historique)_ Millisecondes ajoutées à `@StartTime`. Des valeurs négatives l'avancent pour capturer les données arrivées en retard.                                                                                                     | `-60000`                                         |
| **Décalage de l'heure de fin**     | Nom et planification | _(connecteurs compatibles historique)_ Millisecondes ajoutées à `@EndTime`. Des valeurs négatives l'avancent.                                                                                                                                                    | `0`                                              |
| **Stratégie de récupération**      | Nom et planification | _(connecteurs compatibles historique)_ Ordre dans lequel un arriéré de sous-intervalles non interrogés est rattrapé : du plus ancien au plus récent (par défaut) ou l'inverse.                                                                                   | `Du plus ancien au plus récent`                  |
| **Si aucune donnée n'est trouvée** | Nom et planification | _(connecteurs compatibles historique)_ Indique si une période sans données est réinterrogée par la prochaine exécution (par défaut) ou ignorée. Voir [Si aucune donnée n'est trouvée](../advanced/history-query-timing.md#when-no-data-is-found-sparse-sources). | `Réinterroger la même période la prochaine fois` |
| **Stratégie de mise en cache**     | Nom et planification | _(connecteurs de la famille IoT uniquement)_ Filtre les valeurs collectées qui sont effectivement mises en cache et transmises. Voir [Stratégie de mise en cache](#caching-strategy).                                                                            | `On change`                                      |
| **Paramètres spécifiques**         | Paramètres           | Varie selon le type de connecteur — voir la documentation de chaque connecteur.                                                                                                                                                                                  | —                                                |

Une fois un groupe sélectionné, l'élément est lu avec la planification, les paramètres d'historique et les paramètres de
mise en cache du groupe : la planification du groupe est affichée, et les paramètres d'historique et de mise en cache
affichent les valeurs du groupe, désactivées, avec la note « Les paramètres du groupe _groupe_ s'appliquent à ses
items : modifiez-les dans le groupe ». Pour les changer, modifiez le groupe. Le seuil, la plage basse et la plage haute
restent modifiables, vides, avec les valeurs du groupe en indication : renseignez-les pour surcharger celles du groupe
pour cet élément. Un élément qui rejoint un groupe démarre sans surcharge.

> Pour des conseils sur le dimensionnement de **l'intervalle de lecture maximal**, du **délai de lecture**, du
> **décalage de l'heure de début** et du **décalage de l'heure de fin** — avec des exemples concrets pour de gros
> arriérés et des sources qui ne valident pas tous les éléments à la fois — voir
> [Ajuster les paramètres de temporisation des requêtes d'historique South](../advanced/history-query-timing.md).

### Tester un élément {#testing-an-item}

L'étape **Paramètres** contient le panneau de test, de sorte que les paramètres de l'élément peuvent être modifiés et
testés à nouveau sans quitter l'étape. **Lancer le test** interroge la source de données avec les paramètres tels
qu'ils sont en cours de modification — enregistrés ou non — et affiche le résultat brut. Pour les connecteurs
compatibles historique, **Interroger les données depuis** / **Interroger les données jusqu'à** définissent la plage
temporelle de la requête de test.

Le test de l'étape **Paramètres** n'affiche que le résultat brut. Pour prévisualiser ce que reçoit un connecteur North,
testez l'élément depuis l'[étape **North**](#where-the-data-of-an-item-is-sent), via le transformateur de ce connecteur
North — ou voir
[Tester un transformateur sur un élément South réel](../engine/transformers.mdx#testing-a-transformer-against-a-real-south-item).

Un fichier de plus de 1 Mo (un fichier téléchargé par le connecteur REST, ou le fichier que les connecteurs Folder
scanner, FTP et SFTP transmettent à un transformateur à tester) est testé à partir de son premier mégaoctet seulement :
OIBus cesse de le lire ou de le télécharger, et le panneau de test indique quelle partie du fichier est affichée, sur sa
taille lorsqu'elle est connue.

> **Astuce** : utilisez d'abord **Tester les paramètres** sur le connecteur, pour vérifier la connexion avant de
> tester les éléments individuels.

### Où sont envoyées les données d'un élément {#where-the-data-of-an-item-is-sent}

Les données d'un élément n'arrivent à un connecteur North que par un transformateur qui lui est rattaché pour le South
de l'élément. L'étape **North** de la fenêtre de l'élément, et la section **North** de la vue de l'élément, listent
chaque connecteur North avec le transformateur par lequel passent les données de l'élément, et ce à quoi ce
transformateur est rattaché : l'élément lui-même, son groupe, ou tous les éléments du South. Un transformateur rattaché
à l'élément prend le pas sur celui de son groupe, qui prend le pas sur celui de tout le South. Les connecteurs North qui
ne reçoivent pas les données de l'élément affichent **Non envoyé**.

Sélectionnez un connecteur North pour voir son transformateur et tester l'élément à travers lui : le panneau de test
lance l'élément et affiche le résultat brut et la sortie du transformateur.

**Rattacher un transformateur** (**Envoyer via un autre transformateur** lorsque l'élément passe déjà par le
transformateur de son groupe ou de son South) rattache un nouveau transformateur au connecteur North sélectionné :
choisissez ce à quoi il s'applique — **Cet item**, **Son groupe** (lorsque l'élément en a un) ou **Tous les items du
south** —, puis le transformateur et ses options. Seules les portées qui prennent le pas sur le transformateur actuel
sont proposées : un transformateur déjà rattaché à l'élément lui-même se modifie depuis les
[transformateurs du connecteur North](../north-connectors/common-settings.md). Pour un groupe ou tout le South, l'étape
indique combien d'autres éléments le transformateur enverrait aussi.

Les transformateurs à rattacher sont listés à l'étape **Vérification et enregistrement**, et enregistrés avec l'élément,
en une seule opération : si l'élément ne peut pas être enregistré, aucun d'eux n'est rattaché. Sur la page de
création/modification du connecteur, ils sont enregistrés avec le connecteur.

### Actions sur les éléments {#item-actions}

- **Désactiver/Activer** : basculez depuis la fenêtre de l'élément ou directement depuis la page d'affichage du
  connecteur. Plusieurs éléments sélectionnés peuvent être activés ou désactivés en une seule fois.
- **Copier** : ouvre la fenêtre de l'élément pré-remplie avec les paramètres de l'élément, pour créer un élément
  similaire.
- **Voir et tester** : ouvre un panneau en lecture seule affichant l'état de la dernière récupération de l'élément,
  depuis son nom ou le menu **…** de sa ligne. Voir [Inspecter la dernière valeur récupérée](#inspecting-the-last-retrieved-value) pour plus de
  détails.
- **Déplacer vers le groupe** : sélectionnez plusieurs éléments et utilisez le menu d'actions groupées pour les
  réassigner à un groupe en une seule fois.

### Import/Export des éléments {#importexport-items}

- **Exporter** : téléchargez tous les éléments au format CSV. Les colonnes sont `name`, `description`, `enabled`,
  `scanMode`, `group`, puis `maxReadInterval`, `readDelay`, `startTimeOffset`, `endTimeOffset`, `recoveryStrategy`,
  `emptyIntervalStrategy` (connecteurs compatibles historique uniquement), puis `caching` (connecteurs de la famille IoT
  uniquement), et les colonnes `settings_*` spécifiques au connecteur. La colonne `caching` contient les paramètres de
  mise en cache sous forme d'objet JSON : la stratégie de mise en cache (`strategy`) et les paramètres qu'elle utilise,
  par exemple `{"strategy":"threshold","thresholdType":"percentage","threshold":5,"rangeLow":0,"rangeHigh":100,"maxCachingInterval":60000}`
  ou `{"strategy":"onChange"}` ; vide sans stratégie de mise en cache. Les éléments d'un groupe sont exportés avec le
  mode de scan, les paramètres d'historique et les paramètres de mise en cache du groupe, avec le seuil et la plage que
  l'élément surcharge.
- **Importer** : téléversez un CSV pour créer ou mettre à jour des éléments en masse. Exportez une liste existante
  pour obtenir un modèle valide avec les noms de colonnes corrects. Une cellule vide laisse le paramètre non défini.
  Un groupe nommé dans le fichier qui n'existe pas encore est créé à partir de la première de ses lignes qui a un mode
  de scan, avec les paramètres d'historique et les paramètres de mise en cache de cette ligne ; l'import échoue si
  aucune de ses lignes n'a de mode de scan. Un élément d'un groupe garde comme surcharges le seuil, la plage basse et la
  plage haute de sa cellule `caching` qui diffèrent de ceux du groupe. Une cellule `caching` qui n'est pas un objet
  JSON, qui a une clé inconnue ou une valeur du mauvais type fait échouer l'import.
  > **Remarque** : le système vérifie les doublons et le bon formatage avant d'appliquer l'import.

---

## Explorer la source de données {#exploring-the-data-source}

Les connecteurs capables de parcourir leur source de données affichent un bouton **Explorer** dans la section des
éléments de leur page (**Explorer et synchroniser** pour les connecteurs avec [découverte](#items-synchronisation), qui
tiennent aussi les éléments à jour : voir [Explorer et synchroniser](#explore-and-sync)). Il ouvre la fenêtre
**Explorer la source de données** : une arborescence de ce que contient la source de données, chargée niveau par niveau
au fil du dépliage des nœuds.

| Connecteur                                                | Ce que montre l'arborescence                                                                                  | Actions sur les nœuds sélectionnés                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| [OPC UA](./opcua.mdx#node-metadata)                       | L'espace d'adressage du serveur, avec les métadonnées des nœuds (ID du nœud, type, description, unité…)       | **Ajouter comme points**, **Synchroniser…**                 |
| [BACnet/IP](./bacnet.mdx#discovering-devices-and-objects) | Les appareils, puis les objets de chaque appareil                                                             | **Ajouter comme points**, **Synchroniser…**                 |
| [EtherNet/IP](./ethernet-ip.mdx#exploring-the-tags)       | Les programmes et les tags de portée contrôleur, puis les tags de chaque programme, avec leur type de données | **Ajouter comme points**, **Synchroniser…**                 |
| MSSQL, MySQL, PostgreSQL, Oracle, SQLite                  | Les tables (avec leur nombre de colonnes et de lignes lorsque disponible), puis les colonnes de chaque table  | **Ajouter dans un point**, **Synchroniser les métadonnées** |
| [Folder Scanner](./folder-scanner.mdx)                    | Les dossiers et fichiers du dossier d'entrée, avec leur taille et leurs dates                                 | — (navigation uniquement)                                   |

Cliquez sur un nœud pour afficher ses détails (les métadonnées que la source de données fournit pour lui) dans un
panneau latéral, chaque valeur avec un bouton de copie. L'exploration utilise les paramètres tels qu'ils sont en cours
de modification, elle fonctionne donc depuis la page de création/modification du connecteur avant que celui-ci ne
soit enregistré.

:::tip L'exploration et la connexion propre au connecteur
Un connecteur en cours d'exécution avec les mêmes paramètres est exploré via sa connexion ouverte, plutôt qu'une
seconde — les serveurs qui limitent le nombre de sessions par client (par ex. OPC UA) ne la refusent pas. Un
connecteur désactivé ou non enregistré est exploré via une instance temporaire, libérée à la fermeture de la fenêtre,
de sorte que l'exploration ne démarre jamais la collecte propre au connecteur.
:::

### Sélectionner des nœuds {#selecting-nodes}

Pour les connecteurs proposant des actions sur les nœuds sélectionnés, chaque nœud possède une case à cocher. Un nœud
qui a des enfants propose aussi **Sélectionner tous les sous-nœuds**, qui charge et coche ses enfants directs en une
fois (et les décoche lorsqu'ils sont déjà tous cochés). Le nombre de nœuds sélectionnés est affiché en bas de la
fenêtre, à côté des actions. Choisir une action passe à l'étape suivante de la même fenêtre ; les étapes sont listées
sous son titre, et l'étape **Explorer** reste à un clic pour changer les nœuds sélectionnés ou l'action :

- **Ajouter comme points** crée des éléments une fois à partir des nœuds sélectionnés — voir
  [ci-dessous](#adding-explored-nodes-as-items).
- **Synchroniser…** crée une [synchronisation des points](#items-synchronisation) qui découvre à partir des nœuds
  sélectionnés : les étapes de l'assistant de synchronisation suivent, avec ces nœuds comme périmètre de découverte, et
  les [valeurs par défaut de découverte](#discovery-defaults) du connecteur. Contrairement à **Ajouter comme points**,
  la synchronisation tient les éléments à jour à chaque exécution : les nouveaux points obtiennent un élément, et les
  éléments des points disparus sont désactivés.

Ce que représente un nœud sélectionné dépend de sa nature : un point (une variable OPC UA, un objet BACnet, une
colonne SQL) vaut pour lui-même, tout autre nœud (un dossier, un appareil, une table) pour tout ce qu'il contient.

### Ajouter des nœuds explorés comme éléments {#adding-explored-nodes-as-items}

**Ajouter comme points** passe à l'étape **Ajouter comme points** de la fenêtre d'exploration, pour vérifier les
éléments avant leur création. Elle contient la **Correspondance des champs des points** d'une
[synchronisation des points](#items-synchronisation), remplie à partir des
[valeurs par défaut de découverte](#discovery-defaults) du connecteur, dans les sections de la fenêtre de l'élément :
**Nom et planification** (nom, description, activé, groupe, planification et, lorsque le connecteur prend en charge
l'historique, les paramètres d'historique) et les paramètres du connecteur. Choisir un groupe
masque la planification et les paramètres d'historique : les éléments sont lus avec ceux du groupe, comme dans la
fenêtre de l'élément. Les éléments sont
activés, et les paramètres d'historique démarrent avec les valeurs de la fenêtre de l'élément (intervalle de lecture
maximal 3600 s, délai de lecture 200 ms, stratégie de récupération du plus ancien, instant suivi conservé si aucune
donnée n'est trouvée, décalages à 0). Chaque champ est une constante ou une expression de l'enregistrement découvert :
les champs des enregistrements du connecteur sont listés au-dessus de la correspondance (la même liste se trouve à
l'étape Points d'une synchronisation), et un clic sur l'un d'eux insère `{{field}}` là où vous saisissiez — ou le copie
lorsque vous ne saisissiez pas dans un champ qui accepte une expression. En dessous, les points sous les nœuds
sélectionnés sont découverts avec cette correspondance et listés ; ils sont découverts à nouveau peu après une
modification de la correspondance (ou avec **Actualiser l'aperçu**), et les éléments ne peuvent pas être ajoutés tant
qu'ils ne l'ont pas été :

- Chaque ligne est un élément, avec son nom (modifiable) et ses principaux paramètres. Décochez une ligne pour
  l'écarter, ou utilisez la case à cocher de l'en-tête pour tout sélectionner ou rien.
- Une ligne dont les paramètres sont déjà lus par un élément existant est signalée **Déjà lu par** _cet élément_, et
  laissée décochée. Un nom déjà utilisé par un autre élément ou une autre ligne est signalé **Nom déjà utilisé**.

**Ajouter les points** crée les lignes cochées : la fenêtre se ferme une fois qu'ils sont créés, et reste ouverte avec
eux, en indiquant pourquoi, quand ils ne peuvent pas l'être. Les éléments sont nommés et configurés à partir des
[valeurs par défaut de découverte](#discovery-defaults) du connecteur ; chaque paramètre d'élément qu'elles ne
couvrent pas reçoit sa valeur par défaut habituelle, comme dans la fenêtre de l'élément.

#### Tables SQL dans un élément {#sql-tables-as-items}

Pour les connecteurs SQL, **Ajouter dans un point** donne **un seul élément** pour tout ce qui est coché : sa requête
est écrite à partir des tables et colonnes cochées, et la fenêtre de l'élément s'ouvre avec elle, pour compléter (nom,
planification, groupe…) et enregistrer. Rien n'est créé avant l'enregistrement.

- Une table sélectionnée lit toutes ses colonnes (`SELECT *`) ; des colonnes sélectionnées ne lisent que ces
  colonnes.
- OIBus choisit une **colonne date/heure** pour suivre la table : parmi les colonnes date/heure de la table, il
  privilégie un nom usuel (`timestamp`, `time`, `date`, `datetime`, ou se terminant par `_at`, `_time`, `_date`,
  `timestamp`), sinon la première. Cette colonne est toujours lue, même si elle n'est pas sélectionnée, et la requête
  ne lit que les lignes de la plage temporelle de chaque exécution. Par exemple, avec les colonnes `tag` et `value`
  d'une table MSSQL sélectionnées :

  ```sql
  SELECT [timestamp], [tag], [value] FROM [dbo].[measures] WHERE [timestamp] > @StartTime AND [timestamp] <= @EndTime
  ```

  **Suivre l'instant** est activé sur cette colonne pour l'élément, avec le type date/heure correspondant à son type
  SQL, de sorte que chaque exécution reprend là où la précédente s'est arrêtée.

- Une table sans aucune colonne date/heure est lue entièrement à chaque exécution, sans suivi : vérifiez sa requête
  avant de l'activer.
- **Plusieurs tables** sont lues par une seule requête qui joint chaque table à une table précédente. La jointure
  privilégie une clé étrangère nommée d'après la table qu'elle référence (`orders.customer_id` vers la clé primaire
  `id` de `customers`), puis une colonne qu'elles partagent et qui est la clé primaire de l'une d'elles
  (`[measures].[tag_id] = [tags].[tag_id]`), puis toute autre colonne qu'elles partagent. Deux clés primaires ne sont
  jamais jointes entre elles. Deux tables sans une telle colonne sont jointes sur une condition à compléter
  (`ON 1 = 1 /* join condition to complete */`) : c'est une suggestion, à vérifier et terminer dans l'élément. Une
  colonne dont le nom est déjà porté par une table précédente est renommée d'après sa table (`tags_value`, ou
  `tags_value_2` si ce nom est lui aussi pris), et la plage temporelle est celle de la première table qui a une colonne
  date/heure.

Les noms de tables et de colonnes sont mis entre guillemets selon le dialecte SQL propre au connecteur. La requête
générée est un point de départ : modifiez ensuite l'élément pour filtrer les lignes ou renommer les colonnes.

Pendant l'écriture de la requête d'un élément SQL, **Parcourir les tables** (à l'étape Paramètres de la fenêtre de
l'élément) ouvre le navigateur de la base de données pour retrouver une table ou une colonne, sans quitter l'élément.
Chaque table liste sa requête `SELECT` parmi ses détails, avec un bouton de copie, ainsi que les noms et types de ses
colonnes.

---

## Stratégie de mise en cache {#caching-strategy}

Pour les **connecteurs de la famille IoT** (OPC UA, Modbus, ADS, OPC Classic, S7, EtherNet/IP, MQTT, BACnet/IP), chaque élément peut filtrer
les valeurs collectées qui sont effectivement mises en cache et transmises aux connecteurs North, au lieu de mettre
en cache chaque valeur lue ou reçue. Cela réduit la taille du cache et la charge sur le connecteur North pour les
points stables ou qui évoluent lentement.

| Paramètre                               | Description                                                                                                                                                                                                                                                                                                                                                                                                                     | Exemple de valeur |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **Stratégie de mise en cache**          | `All values` (par défaut) : met en cache chaque valeur. `On change` : ne met en cache que lorsque la valeur diffère de la dernière valeur mise en cache. `Threshold` : ne met en cache que lorsque la valeur varie de plus d'un montant configuré.                                                                                                                                                                              | `On change`       |
| **Type de seuil**                       | _(stratégie Threshold uniquement)_ `Absolute` : compare la différence numérique brute. `Percentage` : compare la différence sous forme de pourcentage d'une plage configurée.                                                                                                                                                                                                                                                   | `Percentage`      |
| **Seuil**                               | _(stratégie Threshold uniquement)_ Le changement minimal requis pour mettre en cache une nouvelle valeur — interprété comme une différence absolue ou un pourcentage de la plage, selon le **Type de seuil**.                                                                                                                                                                                                                   | `5`               |
| **Plage basse** / **Plage haute**       | _(stratégie Threshold, type pourcentage uniquement)_ La borne inférieure/supérieure attendue de la valeur, utilisée pour calculer l'étendue en pourcentage par rapport à laquelle le seuil est mesuré.                                                                                                                                                                                                                          | `0` / `100`       |
| **Intervalle de mise en cache maximum** | _(non affiché pour « All values »)_ Signal de vie (heartbeat) optionnel, en millisecondes. Même si une valeur ne remplit pas les conditions de **On change** ou **Threshold**, elle est tout de même mise en cache une fois ce délai écoulé depuis la dernière valeur mise en cache — de sorte qu'un point stable produit tout de même des données périodiques prouvant qu'il est toujours actif. Laisser vide pour désactiver. | `3600000`         |

:::note Non disponible pour tous les connecteurs
La stratégie **Threshold** n'est pas proposée pour les éléments MQTT, car les payloads MQTT ne sont pas garantis
d'être numériques. **On change** compare les valeurs par égalité profonde à la place, ce qui fonctionne pour
n'importe quelle forme de payload.
:::

:::tip La première valeur est toujours mise en cache
La première valeur collectée pour un élément — ou la première collectée à nouveau après la disparition de son état
de comparaison en cache (par exemple, l'élément a été supprimé puis recréé) — est toujours mise en cache, puisqu'il
n'y a encore rien avec quoi la comparer. Cet état de comparaison est persisté, il survit donc aux redémarrages
d'OIBus au lieu d'être réinitialisé à chaque reconnexion.
:::

Les groupes ont les mêmes paramètres de mise en cache, que tous les éléments du groupe utilisent. Un élément d'un groupe
peut surcharger le **Seuil**, la **Plage basse** et la **Plage haute** de son groupe, par exemple pour donner à chaque
élément d'un groupe à seuil en pourcentage sa propre plage : ceux qu'il laisse vides sont ceux du groupe. Sa stratégie
de mise en cache, son type de seuil et son intervalle de mise en cache maximum sont toujours ceux du groupe.

---

## Suivi de l'instant maximum {#max-instant-tracking}

Les connecteurs South compatibles historique suivent le dernier horodatage récupéré avec succès (l'_instant
maximum_) afin que chaque exécution ne récupère que les nouvelles données. Avec **Si aucune donnée n'est trouvée** réglé
sur **Ignorer cette période la prochaine fois**, un intervalle interrogé sans nouvelles données le déplace aussi, jusqu'à la fin de cet
intervalle. Le fait que cet instant soit suivi par
élément ou partagé au sein d'un groupe dépend de la façon dont le groupe est réellement interrogé :

- Si le connecteur regroupe les éléments d'un groupe en une seule requête (c'est-à-dire qu'il ne s'agit _pas_ de
  l'un des connecteurs qui interrogent toujours un élément à la fois : Folder Scanner, FTP, SFTP, InfluxDB,
  OIAnalytics, REST et les connecteurs SQL), tous les éléments d'un groupe sont lus ensemble et l'ensemble du groupe
  partage **un seul** instant suivi — puisque le groupe est interrogé comme une seule unité, il n'y a pas de valeur
  par élément significative à suivre séparément.
- Sinon (pas de groupe, ou connecteur interrogeant un élément à la fois), chaque élément suit son propre
  instant indépendamment, même s'il appartient à un groupe.

:::tip Quitter un groupe partagé conserve l'instant suivi, pas la valeur en cache
Lorsqu'un élément cesse d'être adossé à un instant de groupe partagé — son groupe est réglé sur aucun, ou le groupe
lui-même est supprimé — il reprend l'_instant suivi_ du groupe pour son propre suivi désormais indépendant, et reprend
donc à partir de là au lieu de réinterroger toute une fenêtre de rattrapage. La dernière _valeur_ en cache du groupe
n'est **pas** reprise ; la propre valeur de l'élément est simplement repeuplée lors de sa prochaine requête autonome.
Un élément qui rejoint un groupe reprend à partir de l'instant suivi du groupe ; un groupe qui n'en a encore suivi
aucun démarre au plus ancien instant suivi des éléments qui le rejoignent, afin qu'aucun d'eux ne manque de données.
:::

### Comportement lors des changements de configuration {#behaviour-when-configuration-changes}

| Action                            | Effet sur l'instant maximum                                                                                                                                                                                                   |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Changer le groupe de l'élément    | Un élément quittant un groupe partagé pour aucun reprend l'instant suivi de ce groupe pour son propre suivi. Un élément rejoignant un groupe partagé reprend à partir de l'instant suivi du groupe (voir l'astuce ci-dessus). |
| Changer le mode de scan du groupe | Le(s) instant(s) suivi(s) — par élément ou partagé — sont conservés sous le nouveau mode de scan.                                                                                                                             |
| Supprimer un groupe               | Les éléments deviennent non assignés. Un élément qui suivait son propre instant le conserve ; un élément qui partageait l'instant suivi du groupe le reprend pour son propre suivi.                                           |
| Supprimer un élément              | Son propre instant suivi est supprimé ; un instant de groupe partagé n'est pas affecté tant que d'autres éléments restent dans le groupe.                                                                                     |
| Supprimer le connecteur           | Tous les éléments, groupes et instants suivis sont supprimés.                                                                                                                                                                 |

:::warning Écarts et doublons de données lors du changement des paramètres de limitation
Si vous modifiez l'intervalle de lecture maximum, le décalage de l'heure de début ou le décalage de l'heure de fin
d'un groupe ou d'un élément, la prochaine requête utilisera les nouveaux paramètres à partir de l'instant suivi
actuel. Un décalage significativement différent peut provoquer de petits écarts ou doublons à la frontière.
:::

### Inspecter la dernière valeur récupérée {#inspecting-the-last-retrieved-value}

Cliquez sur le nom d'un élément, ou sur **Voir et tester** dans le menu **…** de sa ligne, pour ouvrir le panneau
**Dernière valeur récupérée**. Il affiche :

| Paramètre               | Description                                                                                                                                                                                                                                                              | Exemple de valeur             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| **Nom de l'élément**    | Nom de l'élément.                                                                                                                                                                                                                                                        | `Temperature_Sensor1`         |
| **Groupe**              | Groupe auquel appartient cet élément, le cas échéant.                                                                                                                                                                                                                    | `Group A`                     |
| **Heure de la requête** | Horodatage de la dernière exécution de la requête pour cet élément.                                                                                                                                                                                                      | `2024-01-15T10:30:00.000Z`    |
| **Instant suivi**       | L'_instant maximum_ stocké pour cet élément — utilisé comme `@StartTime` dans la prochaine requête. Vide si aucune requête n'a encore été exécutée.                                                                                                                      | `2024-01-15T10:29:55.000Z`    |
| **Valeur**              | Le dernier résultat en cache. Pour les connecteurs basés sur fichiers : une liste de noms de fichiers et d'heures de modification. Pour les connecteurs d'historique : le payload JSON brut de la dernière sous-requête. Vide si aucune donnée n'a encore été récupérée. | `[{"file": "data.csv", ...}]` |

Ce panneau est utile pour :

- Vérifier qu'un nouvel élément a commencé à collecter des données (vérifiez que **Instant suivi** est renseigné).
- Diagnostiquer des écarts de données — comparez l'instant suivi à l'heure actuelle pour voir le retard d'un
  élément.
- Confirmer le fichier ou l'enregistrement exact vu en dernier par les connecteurs basés sur fichiers.

---

## Synchronisation des points {#items-synchronisation}

Plutôt que de créer et maintenir les éléments à la main, une **synchronisation des points** parcourt ou interroge la
source de données, conserve ce qui mérite d'être traité, puis en crée/met à jour des éléments ou le transmet à
OIAnalytics — exécutée une fois à la demande, ou selon une planification comme toute autre collecte.

Chaque synchronisation appartient à un connecteur South et s'exécute dans l'un de deux modes :

- **Créer/mettre à jour les points localement** — la synchronisation possède les éléments qu'elle crée, les met à
  jour lors des exécutions suivantes, et désactive (sans jamais les supprimer) ceux dont le point n'est plus trouvé.
- **Envoyer à OIAnalytics** — chaque exécution transmet les enregistrements découverts à OIAnalytics — tous leurs
  champs, ou seulement ceux que vous choisissez — sans correspondance de champs, sans élément local, et sans comparaison avec une exécution précédente. C'est le seul mode
  des connecteurs SQL (voir [Mode](#mode)).

Connecteurs pris en charge, et ce à partir de quoi ils découvrent :

| Famille de connecteurs                                 | Périmètre de découverte                                                                                        | Modes                            |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| **Arborescents** (OPC UA, BACnet/IP)                   | Les nœuds choisis dans l'arborescence d'exploration — ou toute la source de données lorsqu'aucun n'est choisi. | Local ou Envoyer à OIAnalytics   |
| **SQL** (MSSQL, MySQL, PostgreSQL, Oracle, SQLite)     | Une requête de métadonnées : chaque ligne qu'elle retourne est un enregistrement découvert.                    | Envoyer à OIAnalytics uniquement |
| Tout autre type de connecteur (Folder Scanner compris) | Pas encore pris en charge : l'étape Source affiche un court message à la place.                                | —                                |

:::tip Synchronisation des points ou Ajouter comme points ?
Pour créer des éléments une seule fois à partir de ce que contient la source de données, sélectionnez les nœuds dans
la fenêtre d'exploration et utilisez [Ajouter comme points](#adding-explored-nodes-as-items). Utilisez une
synchronisation des points lorsque la source de données évolue dans le temps (nouveaux points, points supprimés) et
que les éléments doivent suivre.
:::

### Explorer et synchroniser {#explore-and-sync}

Pour un connecteur avec découverte, le bouton **Explorer et synchroniser** ouvre un écran d'accueil, dans une fenêtre
dédiée :

- **Explorer la source de données** démarre la [fenêtre d'exploration](#selecting-nodes) : sélectionnez des nœuds, puis
  **Ajouter comme points** ou **Synchroniser…**.
- Les synchronisations du connecteur sont listées en dessous, avec leur périmètre de découverte (leurs nœuds, toute la
  source de données, ou une requête), leur planification, leur mode et si elles sont activées (un tiret pour une
  synchronisation sans planification, qui ne s'exécute qu'à la demande). **Nouvelle synchronisation** en crée une (pour
  un connecteur SQL, depuis son étape Source, où la requête est écrite).
- Pour un connecteur SQL, l'accueil propose plutôt de **Parcourir la base de données**, et liste les
  **Synchronisations de métadonnées** : les enregistrements de leur requête sont envoyés à OIAnalytics. À l'étape
  Explorer, **Synchroniser les métadonnées** en démarre une à partir des tables cochées (sa requête est écrite pour
  vous, sans plage temporelle, et l'étape Points est sautée puisqu'il n'y a rien à faire correspondre), et **Ajouter
  dans un point** démarre un élément, voir [Tables SQL dans un élément](#sql-tables-as-items).

Chaque synchronisation de la liste dispose de ces actions :

| Action                      | Description                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Exécuter maintenant** (▶) | Déclenche immédiatement une exécution réelle — voir [Exécuter une synchronisation des points](#running-an-items-synchronisation).    |
| **Exécutions passées**      | Les exécutions, avec leur statut et leurs compteurs — voir [Historique des exécutions](#run-history).                                |
| **Modifier** (✏️)           | Ouvre la synchronisation dans l'assistant, à son étape Explorer avec ses nœuds cochés.                                               |
| **Dupliquer**               | Ouvre l'assistant pré-rempli avec les paramètres de cette synchronisation (nom suffixé par `-copy`), enregistrée comme une nouvelle. |
| **Supprimer**               | Supprime la synchronisation. Les éléments qu'elle a créés et les métadonnées qu'elle a envoyées ne sont **pas** supprimés.           |

À l'étape Explorer, une ligne au-dessus de l'arborescence nomme les synchronisations qui tiennent déjà des nœuds à
jour, et les nœuds qu'elles couvrent sont marqués du nom de leur synchronisation (une synchronisation de toute la source
de données n'est nommée que dans la ligne). Sous l'arborescence, les nœuds sélectionnés peuvent être ajoutés à une
synchronisation existante plutôt qu'à une nouvelle (**Synchroniser…** poursuit alors avec les paramètres propres à cette
synchronisation et ses nœuds plus ceux sélectionnés, et l'enregistrement la met à jour). Décocher des nœuds d'une
synchronisation en cours de modification avertit que les éléments qu'ils donnaient sont désactivés à sa prochaine
exécution. **Ajouter comme points** sur des nœuds qu'une synchronisation tient déjà à jour le signale au-dessus de la
correspondance, puisque les deux peuvent créer les mêmes éléments.

Le même bouton se trouve sur la page de création/modification du connecteur. Là, les modifications sont conservées dans
la page et enregistrées avec le connecteur (comme les éléments et les groupes), et les aperçus s'exécutent avec les
paramètres du connecteur tels qu'ils sont en cours de modification — une synchronisation peut donc être essayée avant
que le connecteur lui-même ne soit enregistré. **Exécuter maintenant** et **Exécutions passées** ne sont disponibles que
depuis la page du connecteur, une fois celui-ci enregistré.

### L'assistant {#the-wizard}

Une synchronisation se crée et se modifie dans un assistant. Pour un connecteur arborescent, il démarre à
l'[étape Explorer](#selecting-nodes), où ses nœuds sont cochés, puis passe par quatre étapes ; un connecteur SQL a
d'abord une étape **Source**, pour sa requête. La barre d'étapes en haut indique où vous en êtes, et un clic sur une
étape l'ouvre.

| Étape                    | Ce qu'elle définit                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| **Source**               | Connecteurs SQL uniquement : la requête de métadonnées à partir de laquelle découvrir.                     |
| **Filtre**               | Comment les enregistrements découverts sont traités, lesquels traiter, avec un aperçu.                     |
| **Points**               | Le mode, et pour le mode local, la façon dont un enregistrement devient un élément.                        |
| **Nom et planification** | Le nom et la description, quand exécuter, et si les exécutions planifiées sont activées.                   |
| **Vérification**         | Un récapitulatif, ce qu'il faut corriger avant d'enregistrer, et un aperçu de ce que ferait une exécution. |

**Suivant** quitte l'étape Source dès qu'elle a une requête. Une nouvelle synchronisation s'enregistre depuis l'étape
Vérification ; une synchronisation en cours de modification peut être enregistrée depuis n'importe quelle étape.
L'assistant se ferme une fois la synchronisation enregistrée : quand elle ne peut pas l'être, il reste ouvert avec ce qui
a été modifié et indique pourquoi, pour corriger et enregistrer à nouveau.

#### Source {#source}

Pour les connecteurs SQL, écrivez une requête de métadonnées dans l'éditeur SQL — indépendante de la requête propre à
chaque élément, chaque ligne qu'elle retourne devient un enregistrement découvert (par ex.
`SELECT tag, description, unit FROM tag_list`). Démarrée depuis **Synchroniser les métadonnées** à l'étape Explorer,
elle est déjà écrite à partir des tables cochées, et la synchronisation est nommée d'après elles. Lorsque le connecteur
peut être exploré, ses tables et colonnes sont affichées au-dessus de l'éditeur pour référence. **Tester la requête**
exécute la requête et affiche ses lignes brutes, sous forme de tableau ou de JSON.

Un connecteur arborescent n'a pas d'étape Source : il découvre à partir des nœuds cochés à l'étape Explorer. Un point
vaut pour lui-même, tout autre nœud (un dossier, un appareil) pour tout ce qu'il contient, et sans aucun nœud, toute la
source de données est découverte. L'étape Filtre rappelle les nœuds ; pour les changer, revenez à l'étape Explorer.

#### Filtre {#filter}

##### Traitement des champs {#field-processing}

Le **Traitement des champs** transforme des champs de chaque enregistrement découvert avant toute autre lecture : le
filtre d'éligibilité, les clés d'identité, la correspondance des points et l'envoi à OIAnalytics utilisent tous les
valeurs traitées. Configurez le traitement d'un champ avec le bouton baguette de sa colonne dans le tableau des
enregistrements, ou saisissez n'importe quel nom de champ sous **Traitement des champs** et cliquez sur **+** — par
exemple un champ que le filtre d'éligibilité exclut du tableau. Chaque champ reçoit une liste d'opérations, appliquées
dans l'ordre, chacune au résultat de la précédente :

| Opération                 | Description                                                                                                                                                                                                                                                   | Exemple                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Convertir**             | Convertit la valeur en texte, nombre, booléen, ou en l'objet ou le tableau d'un texte JSON.                                                                                                                                                                   | En nombre : `"12.5"` → `12.5`             |
| **Majuscules**            | Écrit la valeur en majuscules.                                                                                                                                                                                                                                | `temp` → `TEMP`                           |
| **Minuscules**            | Écrit la valeur en minuscules.                                                                                                                                                                                                                                | `TEMP` → `temp`                           |
| **Supprimer les espaces** | Supprime les espaces de début et de fin.                                                                                                                                                                                                                      | `temp` → `temp`                           |
| **Sous-chaîne**           | Garde les caractères de **Début** à **Fin** (exclue). Une position négative compte depuis la fin, une Fin vide va jusqu'à la fin.                                                                                                                             | Début `-4` : `Plant/Flow` → `Flow`        |
| **Ajouter du texte**      | Ajoute un **Préfixe** avant la valeur et un **Suffixe** après.                                                                                                                                                                                                | Préfixe `site1.` : `Flow` → `site1.Flow`  |
| **Remplacer du texte**    | Remplace chaque occurrence d'un texte.                                                                                                                                                                                                                        | `/` par `.` : `Plant/Flow` → `Plant.Flow` |
| **Opération numérique**   | Ajoute, soustrait, multiplie ou divise un nombre (ou un texte qui en contient un) par une opérande.                                                                                                                                                           | Multiplier par `0.001` : `1500` → `1.5`   |
| **Arrondir**              | Arrondit un nombre à un nombre de décimales.                                                                                                                                                                                                                  | 2 décimales : `3.14159` → `3.14`          |
| **Conversion de date**    | Convertit une date d'un type à un autre : chaîne ISO, epoch Unix (s ou ms), ou chaîne avec un format, un fuseau et une locale ; sa **Précision** l'arrondit à la seconde, minute, heure ou jour inférieur (en UTC, ou dans le fuseau de sortie d'une chaîne). | Epoch Unix (ms) → chaîne ISO              |

Pour construire une valeur à partir de plusieurs champs, ajoutez plutôt un champ (voir [Champs ajoutés](#added-fields)).

**Tester** applique les opérations aux cinq premières valeurs découvertes pour le champ (telles que découvertes, avant
tout traitement ; pour un champ ajouté, telles qu'ajoutées) et affiche chaque résultat, ou pourquoi une opération échoue sur une valeur. Une valeur absente ou vide
est laissée telle quelle. Lors d'une exécution, une valeur sur laquelle une opération échoue devient vide, et un
avertissement est journalisé une fois par champ. Enregistrer le traitement d'un champ découvre à nouveau les
enregistrements, traités et filtrés.

:::caution
Traiter un champ utilisé comme clé d'identité change les clés : les points des exécutions précédentes sont alors vus
comme manquants, et de nouveaux sont créés.
:::

##### Champs ajoutés {#added-fields}

**Champs ajoutés** ajoute des champs à chaque enregistrement découvert, après le traitement des champs découverts.
Saisissez le nom du champ et sa valeur, puis cliquez sur **+** :

- une constante, écrite telle quelle : `Lyon` ;
- une combinaison de champs de l'enregistrement, chacun écrit `{{field}}` : `{{plant}}.{{name}}`. **Insérer un champ**
  ajoute l'un des champs des enregistrements de l'aperçu. Les champs sont lus avec leurs valeurs traitées, et un champ
  peut utiliser ceux ajoutés avant lui. Un champ absent donne un texte vide ; une valeur qui est un seul champ
  (`{{max}}`) garde le type de sa valeur (un nombre reste un nombre).

Sinon, un champ ajouté est un texte : traitez-le comme tout autre champ — il a une colonne dans le tableau des
enregistrements, avec son bouton baguette — par exemple pour le convertir en nombre. Son traitement s'applique une fois
le champ ajouté. Un champ ajouté portant le nom d'un champ découvert le remplace. Modifiez ou supprimez un champ ajouté
avec ses icônes crayon et corbeille : un champ renommé garde son traitement, un champ supprimé le perd. Le filtre
d'éligibilité, les clés d'identité, la correspondance des points et l'envoi à OIAnalytics voient les champs ajoutés comme
les champs découverts.

##### Filtre d'éligibilité {#eligibility-filter}

Le **Filtre d'éligibilité** liste les conditions qu'un enregistrement découvert doit **toutes** satisfaire (ET
logique) pour être traité — laissez-le vide pour rendre tous les enregistrements éligibles. Il compare les valeurs
traitées, et lit les champs ajoutés. Chaque condition possède :

| Paramètre     | Description                                                                                                                             | Exemple de valeur |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **Champ**     | Un champ de l'enregistrement découvert. Les champs des enregistrements de l'aperçu sont suggérés.                                       | `type`            |
| **Opérateur** | `égal à`, `différent de`, `contient`, `commence par`, `se termine par`, `correspond à (regex)`, `existe`, `supérieur à`, `inférieur à`. | `égal à`          |
| **Valeur**    | La valeur de comparaison — non utilisée pour `existe`.                                                                                  | `Variable`        |

Ajoutez une condition avec les champs sous le tableau ; modifiez-en ou supprimez-en une avec ses icônes crayon et
corbeille.

L'ouverture de l'étape découvre la source de données et affiche **Enregistrements correspondants : _éligibles_ sur
_découverts_**, avec les enregistrements correspondants dans un tableau, pour voir quels champs ils possèdent et leurs
valeurs. Le tableau est paginé, défile horizontalement quand les enregistrements ont plus de champs que l'assistant
n'est large, et sa zone de recherche cherche un texte dans les valeurs de chaque champ. Cliquez sur **Actualiser l'aperçu** après avoir modifié les conditions. La découverte est un véritable
aller-retour vers la source de données : prévisualiser une source volumineuse coûte autant qu'une exécution, les
écritures en moins.

#### Points {#items-step}

L'étape Points liste les mêmes enregistrements correspondants, avec la même recherche et la même pagination, sous
**Enregistrements découverts**, de sorte que les valeurs de leurs champs sont sous vos yeux pendant que vous écrivez la
correspondance. Ils ne sont pas découverts à nouveau lorsque les nœuds et le filtre sont les mêmes qu'à l'étape Filtre.

##### Mode {#mode}

Choisissez **Créer/mettre à jour les points localement** ou **Envoyer à OIAnalytics**. Passer de l'un à l'autre
efface ce qui avait été configuré pour l'autre.

- **Envoyer à OIAnalytics** transmet à OIAnalytics les enregistrements éligibles de chaque exécution, tels que traités.
  L'enregistrement et l'exécution ne sont jamais bloqués par le statut d'enregistrement, mais l'envoi n'a lieu qu'une
  fois OIBus [enregistré auprès d'OIAnalytics](../installation/oianalytics.mdx) : d'ici là, un avertissement est
  affiché dans l'assistant, et chaque exécution journalise un avertissement et n'envoie rien.

  **Champs à envoyer** liste les champs des enregistrements découverts (et ceux ajoutés) : cochez ceux à envoyer à
  OIAnalytics, envoyés dans l'ordre de la liste après les [champs de clé d'identité](#identity-key-fields). Si aucun
  n'est coché, tous les champs sont envoyés. Un champ coché qui n'est plus découvert reste listé, et un enregistrement
  sans l'un des champs cochés est envoyé sans lui.

- **Créer/mettre à jour les points localement** affiche la **Correspondance des champs des points** ci-dessous.

:::note Les connecteurs SQL envoient uniquement à OIAnalytics
Pour un connecteur SQL, un élément est une requête libre, et une requête peut retourner plusieurs points distincts à
la fois — élément et point n'y sont pas la même chose. Une synchronisation ne crée ni ne met jamais à jour d'éléments
pour ces connecteurs, et le choix du mode est remplacé par une note. Pour créer un élément à partir de tables SQL,
utilisez [Ajouter dans un point](#sql-tables-as-items) dans la fenêtre d'exploration.
:::

##### Correspondance des champs d'élément {#item-field-mapping}

Chaque champ des éléments du connecteur peut être associé à :

- **Non associé** — un nouvel élément reçoit la valeur par défaut habituelle du champ, comme dans la fenêtre de
  l'élément (un élément mis à jour conserve sa propre valeur),
- une constante (une liste déroulante pour les champs oui/non, à choix, de planification et de groupe ; du texte libre
  sinon), ou
- une expression `{{field}}` prenant une valeur dans l'enregistrement découvert — voir
  [Expressions de correspondance](#mapping-expressions).

Les [champs de clé d'identité](#identity-key-fields) viennent en premier, puis la correspondance, dans les sections de
la fenêtre de l'élément (le même formulaire que [Ajouter comme points](#adding-explored-nodes-as-items)) : **Nom et
planification** — nom, description, activé, groupe, planification et, lorsque le connecteur prend en charge
l'historique, les paramètres d'historique — puis les paramètres du connecteur. Au-dessus de la correspondance, les
champs des enregistrements découverts sont listés : cliquez sur l'un d'eux pour insérer `{{field}}` là où vous
saisissez. En dessous, **Exemples de noms de points** montre les noms que donneraient les premiers enregistrements
correspondants.

Comme dans la fenêtre de l'élément, la liste déroulante **Groupe** vaut **Aucun** par défaut et permet de créer,
modifier ou supprimer des groupes. Choisir un groupe masque la planification et les paramètres d'historique : les
éléments sont lus avec ceux du groupe. Une nouvelle correspondance démarre avec les éléments activés et les paramètres
d'historique de la fenêtre de l'élément (intervalle de lecture maximal 3600 s, délai de lecture 200 ms, stratégie de
récupération du plus ancien, instant suivi conservé si aucune donnée n'est trouvée, décalages à 0) et avec les
[valeurs par défaut de découverte](#discovery-defaults) du connecteur, lorsqu'il en a.

Un badge **Requis** guide la correspondance :

- **Requis** — le champ doit être associé pour que l'élément soit valide, compte tenu des autres champs actuellement
  affichés. L'enregistrement est bloqué sinon. La planification en est dispensée dès que l'élément est associé à un
  groupe. **Activé** est toujours requis : un élément est activé ou non à dessein (il démarre associé à oui dans une
  nouvelle correspondance). Notez que pour une synchronisation, un **Activé** associé s'applique aussi aux éléments
  qu'elle met à jour, alors qu'un **Activé** non associé les laisse tels quels.

Le groupe, la planification et chaque paramètre d'historique (intervalle de lecture maximal, délai de lecture, décalages
horaires, stratégie de récupération, si aucune donnée n'est trouvée) ne prennent qu'une
constante, puisqu'ils ne peuvent pas varier d'un enregistrement à l'autre : les autres champs acceptent aussi une
expression `{{field}}`.

##### Champs de clé d'identité {#identity-key-fields}

Les **Champs de clé d'identité** désignent le ou les champs de l'enregistrement dont la valeur combinée identifie un
enregistrement d'une exécution à l'autre — par ex. `id` pour OPC UA et BACnet. Au moins un est requis, quel que soit le
mode. Ils se définissent dans l'étape Points (dans l'étape Filtre pour un connecteur SQL, voir ci-dessous), au-dessus des
**Champs à envoyer** ou du mapping des champs de point, et les champs des enregistrements prévisualisés sont suggérés :

- Une synchronisation locale redécouvre la source de données à chaque exécution, et rapproche les enregistrements de
  ceux de l'exécution précédente par cette clé : un enregistrement est nouveau, modifié ou inchangé, et une clé qui ne
  revient plus est manquante (voir [Exécuter une synchronisation des points](#running-an-items-synchronisation)). Si
  deux enregistrements d'une même exécution partagent une clé, le dernier l'emporte.
- **Envoyer à OIAnalytics** ne compare pas lui-même les exécutions : chaque enregistrement est envoyé avec sa clé, et
  OIAnalytics compare les enregistrements d'une exécution à ceux des précédentes par cette clé. Les champs de clé
  d'identité sont toujours envoyés, quels que soient les champs à envoyer, et si deux enregistrements d'une même
  exécution partagent une clé, le dernier est envoyé. Pour un connecteur SQL, qui n'a pas d'étape Points, ils se
  règlent à l'étape Filtre, sous les enregistrements correspondants.

##### Expressions de correspondance {#mapping-expressions}

Les champs d'élément utilisent une syntaxe de substitution `{{field}}` :

- Une valeur qui est **exactement** une substitution (par ex. `{{nodeId}}`) prend la valeur brute de ce champ, en
  conservant son type — un champ numérique de l'enregistrement arrive intact sur un paramètre numérique, sans être
  converti en texte.
- Une substitution au sein d'un autre texte (par ex. `Sensor {{nodeId}}`) est une interpolation de chaîne — le
  résultat est toujours du texte.
- Un champ absent de l'enregistrement donne une valeur vide plutôt que de faire échouer l'exécution.

##### Valeurs par défaut de découverte {#discovery-defaults}

Les connecteurs dont les enregistrements découverts ont toujours la même forme sont fournis avec des valeurs par
défaut de découverte : une nouvelle synchronisation (et [Ajouter comme points](#adding-explored-nodes-as-items))
démarre avec ces champs de clé d'identité et cette correspondance, qui peuvent ensuite être modifiés.

| Connecteur | Clé d'identité | Correspondance des champs d'élément                                                                                                                                                                                                   |
| ---------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OPC UA     | `id`           | Nom `{{path}}` (les noms d'affichage depuis le dossier `Objects`, joints par `/`), ID du nœud `{{nodeId}}`, mode `HA` avec l'agrégat `Raw`, origine de l'horodatage `OIBus`. Voir [Métadonnées des nœuds](./opcua.mdx#node-metadata). |
| BACnet/IP  | `id`           | Nom `{{deviceName}} - {{name}}`, adresse et instance de l'appareil, type et instance de l'objet, routage (`{{routed}}`, numéro de réseau, adresse MAC) issus de l'enregistrement ; propriété `present-value`, fuseau horaire `UTC`.   |

#### Nom et planification {#schedule}

- **Nom** — unique parmi les synchronisations du connecteur.
- **Description** — texte libre optionnel sur la synchronisation, affiché sous son nom au survol du nom dans la liste
  des synchronisations.
- **Planification** — le mode de scan qui pilote les exécutions planifiées (l'abonnement n'en fait pas partie : c'est
  une planification réservée aux éléments). Laissez-le sur **Manuel uniquement** pour n'exécuter la synchronisation
  qu'avec **Exécuter maintenant**.
- **Activé** — indique si les exécutions planifiées se déclenchent. Il ne s'affiche qu'une fois une planification
  choisie : avec **Manuel uniquement**, rien ne se déclenche. **Exécuter maintenant** fonctionne même lorsque la
  synchronisation est désactivée.

En mode local, un rappel indique que lorsqu'un point n'est plus trouvé, l'élément créé pour lui est désactivé.

#### Vérification {#review}

L'étape Vérification récapitule la synchronisation (nom, périmètre de découverte, champs traités et ajoutés, nombre de
conditions, champs de clé d'identité, mode, planification) et prévisualise ce que ferait une exécution — l'ouverture de l'étape lance l'aperçu, **Actualiser
l'aperçu** le relance. Tant que quelque chose l'empêche (un nom ou une requête manquants, aucun champ de clé
d'identité, un champ d'élément obligatoire non associé…), l'étape liste ce qu'il faut corriger, chacun avec un bouton
vers l'étape où le corriger, et aucun aperçu ne s'exécute :

- **Créer/mettre à jour les points localement** : chaque enregistrement est classé par rapport à l'exécution
  précédente comme **Nouveau**, **Modifié**, **Inchangé**, **Réactivé** ou **Manquant**, avec sa clé d'identité et ses
  champs. Un enregistrement modifié met en évidence les champs qui diffèrent, avec la valeur précédente au survol ; un
  enregistrement manquant affiche les valeurs de l'exécution précédente, estompées.
- **Envoyer à OIAnalytics** : les enregistrements qui seraient envoyés, traités et complétés par les champs ajoutés,
  avec seulement les champs à envoyer.

Une zone de recherche au-dessus du tableau cherche un texte dans la clé d'identité, le statut et les valeurs des lignes
(en mémoire, sur tout l'aperçu), et le tableau est paginé. **Exporter en CSV** télécharge toutes les lignes de
l'aperçu, quelle que soit la recherche, dans un fichier UTF-8 que les tableurs lisent comme tel. Un aperçu n'écrit rien.

### Exécuter une synchronisation des points {#running-an-items-synchronisation}

Une exécution découvre toujours la source de données (telle que définie par le périmètre de découverte), traite les
champs des enregistrements, ajoute les champs ajoutés et conserve les éligibles, puis agit selon le mode :

- **Créer/mettre à jour les points localement** rapproche les enregistrements éligibles de l'exécution précédente par
  clé d'identité : elle crée ou met à jour un élément pour chaque enregistrement nouveau, modifié ou réactivé, ignore
  les inchangés, et désactive — sans jamais le supprimer — l'élément de chaque enregistrement manquant, avec le motif
  "Configuration workflow no longer discovers this entry". Un nouvel élément reçoit la valeur par défaut habituelle de
  chaque champ que la correspondance ne couvre pas, lorsqu'elle s'applique.
- **Envoyer à OIAnalytics** transmet les enregistrements éligibles, tels que traités et avec seulement les champs à
  envoyer, à OIAnalytics, sous la forme d'un message par exécution. Chaque exécution envoie tous ses enregistrements,
  et OIAnalytics ne garde que la plus récente : une exécution encore en attente d'envoi est abandonnée dès qu'une
  exécution plus récente de la même synchronisation est prête. Rien n'est créé, mis à jour ni désactivé.

:::tip Exécuter maintenant fonctionne sur un connecteur désactivé
Construire et tester une synchronisation ne nécessite pas d'activer d'abord le connecteur : **Exécuter maintenant**
fonctionne sur un connecteur désactivé, comme l'exploration. Une exécution **planifiée**, en revanche, est ignorée
tant que le connecteur South est désactivé.
:::

### Historique des exécutions {#run-history}

Chaque exécution — manuelle ou planifiée, réussie ou non — est enregistrée. La page **Historique des exécutions**,
ouverte avec **Exécutions passées** depuis la liste des synchronisations, commence par un formulaire de recherche :

- **Démarré après / Démarré avant** — une plage de dates sur le démarrage de l'exécution.
- **Statut** et **Type de déclencheur** — des puces de filtre (cliquez à nouveau pour en retirer une, ou sur
  **Effacer** pour toutes les retirer). Chaque puce de statut a sa propre icône en plus de sa couleur (un indicateur de
  chargement pour En cours, une coche pour Terminé, une croix pour En erreur).

Le tableau affiche, par exécution :

| Colonne               | Description                                                                             |
| --------------------- | --------------------------------------------------------------------------------------- |
| **Statut**            | `En cours`, `Terminé` ou `En erreur`.                                                   |
| **Déclencheur**       | `Manuel` (Exécuter maintenant) ou `Planifié`.                                           |
| **Démarré / Terminé** | Quand l'exécution a démarré, et quand elle s'est terminée (le cas échéant).             |
| **Déclenché par**     | L'utilisateur qui a cliqué sur Exécuter maintenant ; vide pour une exécution planifiée. |
| **Découverts**        | Le nombre d'enregistrements découverts par l'exécution, avant le filtre d'éligibilité.  |
| **Erreur**            | Le message d'échec, si l'exécution est en erreur — **Ø** sinon.                         |

**Voir la charge utile** (👁) sur une ligne ouvre ce que l'exécution a fait, tel que l'étape Vérification le
prévisualise : les enregistrements classés **Nouveau**, **Modifié**, **Inchangé**, **Réactivé** ou **Manquant** (mode
local) ou les enregistrements envoyés (Envoyer à OIAnalytics), avec les compteurs créés / mis à jour / désactivés /
envoyés et **Exporter en CSV**. Ce sont les données sur lesquelles l'exécution a agi, stockées au moment de
l'exécution — pas une nouvelle requête — elles restent donc exactes même si la source de données a changé depuis.
Indisponible tant que l'exécution est encore `En cours`.
