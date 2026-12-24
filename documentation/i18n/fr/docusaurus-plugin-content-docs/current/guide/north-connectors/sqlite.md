# SQLite™

Le **connecteur North SQLite** écrit les données collectées par OIBus dans les tables d'un **fichier de base de données
SQLite**, une ligne par enregistrement ou par ligne d'un fichier.

**Exemples de cas d'usage** :

- **Historique local** : garder les valeurs collectées dans un fichier interrogé par une application de la même machine.
- **Réplication de bases de données** : copier les lignes d'un serveur de bases de données dans un fichier, quel que soit le
  type de la source.

## Paramètres spécifiques {#specific-settings}

| Paramètre                        | Description                                                                                                                                                                 | Exemple de valeur                |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| **Chemin de la base de données** | Chemin du fichier de base de données. Un chemin relatif part du dossier de données d'OIBus.                                                                                 | `C:\databases\production.sqlite` |
| **Délai d'attente du verrou**    | Temps maximal en millisecondes pour attendre une autre application qui verrouille la base de données, avant d'envoyer de nouveau le contenu plus tard. Par défaut : `5000`. | `5000`                           |

Le fichier doit déjà exister : OIBus ne le crée pas. Les bases de données qu'OIBus utilise lui-même (`oibus.db`, `crypto.db`,
`logs.db`, `metrics.db`, et tout le contenu des dossiers `cache`, `certs` et `helpers` du dossier de données) sont refusées.

:::tip Bonnes pratiques

- Placez la base de données sur un disque local et rapide : SQLite ne verrouille pas de façon fiable les fichiers d'un partage
  réseau
- Utilisez le mode WAL (`PRAGMA journal_mode=WAL`) quand d'autres applications lisent la base de données pendant qu'OIBus
  l'écrit

:::

## Tables et colonnes {#tables-and-columns}

La table, ses colonnes et le mode d'écriture sont définis dans le [transformateur](../data-flow/transformers.mdx) de chaque
source : le connecteur accepte les transformateurs **Lignes SQL**, pour les
[listes d'enregistrements](../data-flow/transformers.mdx#sql-rows) et pour les
[fichiers](../data-flow/transformers.mdx#sql-rows-from-file). Un connecteur peut écrire dans plusieurs tables, avec un
transformateur pour chacune.

La table doit déjà exister : OIBus ne crée ni ne modifie de table. N'ajoutez pas les colonnes générées, ni la colonne
`INTEGER PRIMARY KEY` quand SQLite numérote les lignes.

### Insérer ou mettre à jour {#insert-or-update}

- **Insérer** ajoute toutes les lignes à la table.
- **Insérer ou mettre à jour** ajoute les lignes dont la clé n'est pas encore dans la table, et met à jour les autres. Les
  colonnes cochées comme **Clé** doivent être exactement celles de la clé primaire de la table ou d'un index unique : sinon,
  les lignes sont refusées. Quand un contenu a plusieurs fois la même clé, sa dernière ligne est écrite. Une ligne dont la clé est vide
  n'est pas écrite, avec un avertissement dans les logs.

### Valeurs {#values}

Toute valeur peut être écrite dans toute colonne : SQLite convertit seulement les textes contenant un nombre dans une colonne
numérique, et ne refuse les autres valeurs que dans une table `STRICT`. Convertissez-les avec le **Traitement du champ** de la
colonne pour que toutes ses lignes aient le même type :

| Valeur         | Ce qui est écrit                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Date           | La date au format ISO (`2024-01-15T10:00:00.000Z`) des enregistrements des connecteurs South, que les fonctions de date de SQLite lisent. Ajoutez une **Conversion de date** pour un autre format ou un epoch UNIX |
| Booléen        | `1` ou `0`                                                                                                                                                                                                         |
| Objet, tableau | Son texte JSON                                                                                                                                                                                                     |

Une valeur vide, ou un champ absent d'un enregistrement, est écrit comme `NULL`.

## Erreurs {#errors}

Les lignes d'un contenu sont écrites dans une seule transaction : toutes, ou aucune.

- Quand le fichier est absent, ou ne peut pas être écrit pour le moment (verrouillé par une autre application, disque
  plein...), le contenu reste dans le cache et est envoyé de nouveau jusqu'à être écrit.
- Quand SQLite refuse une ligne (table ou colonne absente, contrainte non respectée...), le contenu est réessayé autant de fois
  que défini dans les [paramètres d'erreur](./common-settings.md#errors), puis déplacé dans le dossier d'erreur avec toutes
  ses lignes. Une fois la cause corrigée, réessayez-le depuis l'explorateur de cache.
