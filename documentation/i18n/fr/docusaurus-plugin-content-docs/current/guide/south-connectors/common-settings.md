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

## Éléments {#items}

Un élément lit un point de données, une requête ou un ensemble de fichiers depuis la source de données. Les éléments
sont listés sur la page du connecteur, où ils peuvent être créés, modifiés, copiés, activés/désactivés, supprimés,
déplacés vers un groupe, importés et exportés. Plutôt que de les créer un par un, les éléments peuvent aussi être
[ajoutés depuis la fenêtre d'exploration](./explore-and-sync.md#exploring-the-data-source) ou tenus à jour par une
[synchronisation des points](./explore-and-sync.md#items-synchronisation).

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
| **Si aucune donnée n'est trouvée** | Nom et planification | _(connecteurs compatibles historique)_ Indique si une période sans données est réinterrogée par la prochaine exécution (par défaut) ou ignorée. Voir [Si aucune donnée n'est trouvée](../data-flow/history-tuning.md#when-no-data-is-found-sparse-sources). | `Réinterroger la même période la prochaine fois` |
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
> [Ajuster les paramètres de temporisation des requêtes d'historique South](../data-flow/history-tuning.md).

### Tester un élément {#testing-an-item}

L'étape **Paramètres** contient le panneau de test, de sorte que les paramètres de l'élément peuvent être modifiés et
testés à nouveau sans quitter l'étape. **Lancer le test** interroge la source de données avec les paramètres tels
qu'ils sont en cours de modification — enregistrés ou non — et affiche le résultat brut. Pour les connecteurs
compatibles historique, **Interroger les données depuis** / **Interroger les données jusqu'à** définissent la plage
temporelle de la requête de test.

Le test de l'étape **Paramètres** n'affiche que le résultat brut. Pour prévisualiser ce que reçoit un connecteur North,
testez l'élément depuis l'[étape **North**](#where-the-data-of-an-item-is-sent), via le transformateur de ce connecteur
North — ou voir
[Tester un transformateur sur un élément South réel](../data-flow/transformers.mdx#testing-a-transformer-against-a-real-south-item).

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
