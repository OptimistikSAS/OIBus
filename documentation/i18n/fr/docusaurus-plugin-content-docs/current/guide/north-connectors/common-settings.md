---
sidebar_position: 0
---

# Paramètres communs

Un **connecteur North** envoie des données d'OIBus vers une application cible. Cette page explique comment configurer et
gérer les connecteurs North.

## Ajouter un connecteur North {#adding-a-north-connector}

1. Accédez à la page **North**.
2. Cliquez sur le bouton **+**.
3. Sélectionnez un type de connecteur et configurez ses paramètres.
4. Surveillez ou ajustez les paramètres depuis la page d'affichage du connecteur.

## Paramètres généraux {#general-settings}

| Paramètre       | Description                                                                               | Exemple de valeur   |
| --------------- | ----------------------------------------------------------------------------------------- | ------------------- |
| **Nom**         | Un libellé convivial pour identifier l'objectif du connecteur.                            | `My MQTT Connector` |
| **Description** | Détails facultatifs sur la connexion, les droits d'accès ou les caractéristiques uniques. | `Production broker` |
| **Statut**      | Activer ou désactiver le connecteur (depuis la liste ou sa page d'affichage).             | Activé/Désactivé    |

:::caution Connecteurs North désactivés
Un connecteur North désactivé **ne mettra en cache aucune donnée**.
:::

## Section spécifique {#specific-section}

Reportez-vous à la documentation de chaque connecteur pour les paramètres propres à son type.

### Test de la connexion {#testing-connection}

Utilisez le bouton **Tester les paramètres** pour vérifier votre configuration de connexion.

## Paramètres de cache {#cache-settings}

### Conditions de déclenchement {#trigger-conditions}

Configurez le moment où les données sont envoyées à l'application cible :

| Paramètre              | Description                                                                                                                                                       | Exemple de valeur |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **Planification**      | Définit la fréquence de transmission des données. Configurez à l'aide des [modes de scan](../data-flow/scan-modes.mdx).                                              | `Every 10 s`      |
| **Nombre d'éléments**  | (Listes d'enregistrements) Envoie les données lorsque le nombre d'éléments spécifié est atteint, en contournant la planification. `0` désactive ce déclenchement. | `1000`            |
| **Nombre de fichiers** | (Fichiers) Envoie les données lorsque le nombre de fichiers spécifié est atteint, en contournant la planification. `0` désactive ce déclenchement.                | `10`              |

### Limitation {#throttling}

Contrôlez la transmission des données pour éviter de surcharger la cible ou le réseau :

| Paramètre                                                     | Description                                                                                                                                                                                                                                                                               | Exemple de valeur |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **Délai minimum entre deux transmissions**                    | Temps (en millisecondes) à attendre entre les transmissions.                                                                                                                                                                                                                              | `1000`            |
| **Nombre maximal d'éléments**                                 | Nombre maximum d'éléments envoyés dans une seule transmission. `0` signifie aucune limite. Les contenus en cache de même type et de même source de données sont regroupés dans une transmission, jusqu'à 32 Mo ; un contenu n'est jamais découpé, et les fichiers sont envoyés un par un. | `10000`           |
| **Taille maximale de stockage**                               | Taille maximale (en Mo) pour le cache + les erreurs + l'archive. Les données excédentaires sont supprimées une fois la limite atteinte. `0` signifie aucune limite.                                                                                                                       | `1000`            |
| **Nombre maximal de contenus en attente de mise en cache**    | Nombre maximal de contenus en attente dans la [file](#content-waiting-to-be-cached) du connecteur North.                                                                                                                                                                                  | `100`             |
| **Mémoire maximale des contenus en attente de mise en cache** | Mémoire maximale (en Mio) occupée par les contenus en attente dans la [file](#content-waiting-to-be-cached) du connecteur North.                                                                                                                                                          | `64`              |

### Contenu en attente de mise en cache {#content-waiting-to-be-cached}

Le contenu des connecteurs South attend dans une file de chaque connecteur North jusqu'à ce que celui-ci l'ait
transformé et écrit dans son cache. Un connecteur South n'attend pas les connecteurs North : un connecteur North lent à
transformer ou à mettre en cache son contenu (un transformateur personnalisé qui s'exécute jusqu'à son délai, un gros
fichier à convertir, un disque lent) ne retarde ni les connecteurs South ni les autres connecteurs North.

La file d'un connecteur North contient par défaut au plus 100 contenus et 64 Mio de contenu en mémoire (un fichier lu
sur disque ne compte que pour son nom), fixés par le **Nombre maximal de contenus en attente de mise en cache** et la
**Mémoire maximale des contenus en attente de mise en cache** de ses [paramètres de limitation](#throttling), de 1 à
100000 contenus et de 1 à 16384 Mio (16 Gio). Une
modification s'applique immédiatement, sans redémarrer le connecteur North. Ne les augmentez que si la machine dispose
de la mémoire nécessaire, pour chaque connecteur North. Quand elle est pleine, un nouveau contenu est écrit tel quel
dans le cache du connecteur North, en attente de sa transformation, ainsi que chaque contenu qui le suit, pour les garder
dans l'ordre : le connecteur North les transforme, du plus ancien au plus récent, une fois sa file vide, puis met de
nouveau les contenus suivants en file en mémoire. Il journalise un avertissement quand il commence à écrire du contenu
sur disque. Un tel avertissement signifie que le connecteur North transforme et met en cache le contenu moins vite qu'il
ne le reçoit : vérifiez ses transformateurs et les modes d'acquisition des connecteurs South. Les contenus en attente
d'écriture sur disque sont gardés en mémoire, quel que soit leur nombre, jusqu'à la **Mémoire maximale des contenus en
attente de mise en cache** : au-delà, un nouveau contenu est abandonné, avec un avertissement au plus une fois
par minute donnant le nombre de contenus abandonnés, comme lorsque la **Taille maximale de stockage** est atteinte.

Les contenus écrits sur disque comptent dans la **Taille maximale de stockage**, et l'explorateur de cache
les montre dans le cache, marqués comme non transformés : ils ne sont jamais envoyés tels quels. Celui dont la
transformation échoue est déplacé dans le dossier d'erreurs, comme l'entrée de toute [transformation en échec](#errors).

Un fichier d'un connecteur South est conservé dans le dossier `cache/queue` du dossier de données jusqu'à ce que chaque
connecteur North l'ait mis en cache : le connecteur South supprime ou déplace son propre fichier dès qu'il est mis en
file. Les fichiers en attente dans sa file comptent dans la **Taille maximale de stockage** d'un connecteur North : un
nouveau fichier est abandonné, avec le même avertissement, dès que son cache et les fichiers en attente l'atteignent.
Quand aucun des connecteurs North qui utilisent le fichier ne le prend, le connecteur South le laisse à sa source et
l'envoie de nouveau lors d'un prochain scan. Un fichier pris par au moins l'un d'eux n'est pas envoyé de nouveau aux
autres.

Quand OIBus s'arrête ou redémarre (y compris un redémarrage depuis l'interface web ou OIAnalytics, une mise à jour ou un
import de configuration), les connecteurs North écrivent sur disque le contenu en attente dans leur file, et le contenu
mis en file pendant l'arrêt des connecteurs South : ils le mettent en cache au démarrage suivant, avant le contenu reçu
alors. Le contenu en cours de transformation a au plus 5 secondes en tout pour être mis en cache : sa transformation est
ensuite interrompue, et il est écrit sur disque lui aussi. Le contenu qui n'est pas écrit sur disque à ce moment-là, ou
qui attend en mémoire lors d'un arrêt inattendu d'OIBus, est perdu : les fichiers restés dans `cache/queue` sont
supprimés au démarrage suivant, avec un avertissement qui les liste.

Les requêtes d'historique, l'API OIBus et les consignes OIAnalytics n'utilisent pas cette file. Une requête d'historique
attend que son connecteur North ait mis en cache son contenu, et que son cache repasse sous sa **Taille maximale de
stockage**, au lieu d'abandonner du contenu.

### Erreurs {#errors}

Gérez la manière dont OIBus traite les échecs de transmission :

| Paramètre                                                 | Description                                                                                              | Exemple de valeur |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------- |
| **Délai d'attente avant nouvelle tentative après erreur** | Temps (en millisecondes) à attendre avant de réessayer après un échec.                                   | `5000`            |
| **Nombre de tentatives**                                  | Nombre de tentatives avant de déplacer les données en échec vers le dossier d'erreurs.                   | `3`               |
| **Durée de rétention des données en erreur**              | Durée (en heures) de conservation des données en erreur. Réglez sur `0` pour une conservation illimitée. | `72`              |

:::note Transformations en échec
Un contenu dont la transformation échoue n'est pas perdu : le contenu envoyé par le connecteur South ou la requête
d'historique est conservé tel quel dans le dossier d'erreurs, marqué **Non transformé** dans l'explorateur de cache, avec
l'erreur du transformateur. Une fois la cause corrigée (un transformateur personnalisé corrigé, par exemple), le relancer
depuis l'explorateur de cache le transforme de nouveau avec les transformateurs actuels, et les contenus produits le
remplacent dans le cache. Si sa transformation échoue de nouveau, il reste dans le dossier d'erreurs avec la nouvelle
erreur. Le contenu de l'API OIBus et des consignes d'OIAnalytics n'est pas conservé : son émetteur reçoit l'erreur.
:::

:::tip Envoi avec nouvelles tentatives
Certains connecteurs North, comme le [connecteur North OIAnalytics](./oianalytics.md), **réessaieront indéfiniment**
d'envoyer les données pour certaines erreurs, même après que le nombre de tentatives ait été dépassé. Cela couvre les
défaillances réseau ainsi que certaines réponses d'erreur HTTP (par exemple des erreurs d'authentification ou de
limitation de débit) censées se résoudre une fois le problème sous-jacent — une clé API mal configurée, une panne
temporaire — corrigé, plutôt que de déplacer les données vers le dossier d'erreurs.
:::

:::note Contrôle de taille
OIBus enregistre la taille de chaque contenu mis en cache, et la vérifie avant d'envoyer le contenu. Un contenu dont la
taille a changé depuis sa mise en cache (tronqué par une coupure de courant, modifié) est déplacé immédiatement vers le
dossier d'erreurs, sans nouvelle tentative, et une erreur est journalisée. Remettre un contenu dans le cache depuis
l'explorateur de cache enregistre de nouveau sa taille : un contenu modifié pour le corriger est envoyé tel quel.
:::

### Archive {#archive}

Activez l'archivage pour conserver les données transmises :

| Paramètre                                    | Description                                                                                              | Exemple de valeur |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------- |
| **Activé**                                   | Bascule pour activer ou désactiver l'archivage.                                                          | Activé/Désactivé  |
| **Durée de rétention des données archivées** | Durée (en heures) de conservation des données archivées. Réglez sur `0` pour une conservation illimitée. | `168`             |

:::caution Espace disque
Si les fichiers sont conservés indéfiniment, videz manuellement le dossier d'archive périodiquement pour éviter une
utilisation excessive de l'espace disque.
:::

## Transformateurs {#transformers}

Les transformateurs s'exécutent **avant la mise en cache des données** — ils traitent les données entrantes provenant
des connecteurs South et déterminent ce qui entre réellement dans le cache du connecteur North. Vous pouvez appliquer un
ou plusieurs transformateurs à un connecteur North pour :

- **Filtrer les données** : inclure ou exclure des points de données spécifiques en fonction de leur source.
- **Modifier les données** : changer des valeurs, renommer des champs ou restructurer les données.
- **Enrichir les données** : ajouter du contexte ou des métadonnées supplémentaires.
- **Convertir les formats** : transformer les données entre différents formats (par exemple, de JSON vers CSV).

Chaque transformateur est associé à une **source** (un connecteur South, l'API OIBus ou les consignes OIAnalytics) et,
pour un connecteur South, aux items auxquels il s'applique. Lors de l'ajout d'un transformateur, vous sélectionnez
d'abord la source, puis vous choisissez un transformateur compatible pour ce type de connecteur North. Voir
[Configurer un transformateur](../data-flow/transformers.mdx#configuring-a-transformer).

:::info Transformateurs standard
Les transformateurs standard sont préconstruits et disponibles en fonction de la source et du type de connecteur
North. Ces transformateurs couvrent les cas d'usage courants et peuvent être configurés directement dans l'interface
utilisateur.
:::

:::tip Transformateurs personnalisés
Pour les cas d'usage avancés, vous pouvez créer des transformateurs personnalisés :

- Accédez à la [section transformateurs du moteur](../data-flow/transformers.mdx).
- Créez un nouveau transformateur avec votre propre code.
- Définissez des options configurables pour le transformateur.

Votre transformateur personnalisé sera alors disponible à la sélection dans les paramètres du connecteur North.

:::

## Filtrage des données {#data-filtering}

Les transformateurs constituent également le mécanisme de filtrage des données reçues par un connecteur North : un
connecteur North ne met en cache que les données des sources (et des items) pour lesquelles un transformateur est
configuré. **Les données sans transformateur sont ignorées.**

Pour envoyer les données telles quelles, utilisez un transformateur de passage direct :
[Fichier](../data-flow/transformers.mdx#file-from-file) pour les fichiers
et les charges utiles JSON, ou [Fichier](../data-flow/transformers.mdx#file-from-records) pour les listes d'enregistrements
(consignes OIAnalytics comprises).
