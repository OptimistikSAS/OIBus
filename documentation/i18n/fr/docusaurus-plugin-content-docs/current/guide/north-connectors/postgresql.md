# PostgreSQL

Le **connecteur North PostgreSQL** écrit les données collectées par OIBus dans les tables d'une **base de données
PostgreSQL**, une ligne par enregistrement ou par ligne d'un fichier.

**Exemples de cas d'usage** :

- **Base de données d'usine** : rassembler les valeurs de plusieurs automates et serveurs dans une table interrogée par des
  applications locales.
- **Réplication de bases de données** : copier les lignes d'une base dans une autre, quel que soit le type de la source.
- **Rapports** : alimenter la base de données de Grafana, de Power BI ou d'un tableau de bord spécifique.

:::info Notes de compatibilité

- Prend en charge PostgreSQL 9.6 et versions ultérieures

:::

## Paramètres spécifiques {#specific-settings}

| Paramètre                             | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Exemple de valeur |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **Hôte**                              | Adresse IP ou nom d'hôte du serveur PostgreSQL.                                                                                                                                                                                                                                                                                                                                                                                                                        | `192.168.1.10`    |
| **Port**                              | Numéro de port du serveur. Par défaut : `5432`.                                                                                                                                                                                                                                                                                                                                                                                                                        | `5432`            |
| **SSL**                               | Active la connexion chiffrée. Recommandé en production.                                                                                                                                                                                                                                                                                                                                                                                                                | Activé/Désactivé  |
| **Validation du certificat serveur**  | Avec SSL. **Standard** : le certificat du serveur est validé comme le fait un navigateur, avec les autorités de certification publiques. **Certificat approuvé** : il est validé avec un certificat du [magasin de certificats](../security/certificates.md#importing-a-trusted-certificate) d'OIBus : une autorité de certification, avec laquelle le certificat et le nom d'hôte sont validés, ou le certificat du serveur lui-même, qui doit correspondre exactement. | Standard          |
| **Certificat approuvé**               | Avec la validation **Certificat approuvé**, le certificat approuvé par OIBus. Importez une autorité de certification interne ou un certificat serveur auto-signé depuis le sélecteur, ou approuvez le certificat présenté par le serveur depuis le test de connexion.                                                                                                                                                                                                  | `Mon AC`          |
| **Base de données**                   | Nom de la base de données à laquelle se connecter.                                                                                                                                                                                                                                                                                                                                                                                                                     | `production`      |
| **Délai de connexion**                | Temps maximal en millisecondes pour établir la connexion. Par défaut : `10000`.                                                                                                                                                                                                                                                                                                                                                                                        | `10000`           |
| **Nom d'utilisateur**                 | Nom d'utilisateur d'authentification.                                                                                                                                                                                                                                                                                                                                                                                                                                  | `db_user`         |
| **Mot de passe**                      | Mot de passe d'authentification.                                                                                                                                                                                                                                                                                                                                                                                                                                       | `••••••••`        |
| **Délai d'inactivité des connexions** | Temps en millisecondes pendant lequel une connexion inutilisée du pool reste ouverte avant d'être fermée. Par défaut : `30000`.                                                                                                                                                                                                                                                                                                                                        | `30000`           |
| **Délai de requête**                  | Temps maximal en millisecondes de chaque requête écrivant des lignes. Par défaut : `15000`.                                                                                                                                                                                                                                                                                                                                                                            | `15000`           |

:::tip Bonnes pratiques de sécurité

- Utiliser un utilisateur de base de données autorisé uniquement à écrire dans les tables nécessaires (`INSERT`, plus
  `SELECT` et `UPDATE` pour mettre à jour des lignes)

:::

## Tables et colonnes {#tables-and-columns}

La table, ses colonnes et le mode d'écriture sont définis dans le [transformateur](../data-flow/transformers.mdx) de chaque
source : le connecteur accepte les transformateurs **Lignes SQL**, pour les
[listes d'enregistrements](../data-flow/transformers.mdx#sql-rows) et pour les
[fichiers](../data-flow/transformers.mdx#sql-rows-from-file). Un connecteur peut écrire dans plusieurs tables, avec un
transformateur pour chacune.

La table doit déjà exister : OIBus ne crée ni ne modifie de table. Les noms de la table et des colonnes sont sensibles à la
casse : `Measures` et `measures` sont deux tables différentes. PostgreSQL convertit en minuscules les noms donnés sans
guillemets : une table créée avec `CREATE TABLE Measures` se nomme `measures`.

### Insérer ou mettre à jour {#insert-or-update}

- **Insérer** ajoute toutes les lignes à la table.
- **Insérer ou mettre à jour** ajoute les lignes dont la clé n'est pas encore dans la table, et met à jour les autres. Les
  colonnes cochées comme **Clé** doivent être la clé primaire de la table, ou avoir une contrainte ou un index d'unicité
  portant exactement sur ces colonnes. Quand un contenu a plusieurs fois la même clé, sa dernière ligne est écrite. Une
  ligne dont la clé est vide n'est pas écrite, avec un avertissement dans les logs.

:::caution Lignes écrites deux fois
Quand la connexion est perdue au moment où des lignes sont écrites, OIBus ne peut pas savoir si PostgreSQL les a gardées,
et les envoie de nouveau. Avec **Insérer**, elles peuvent alors être deux fois dans la table. Utilisez **Insérer ou mettre à
jour** avec une clé, par exemple la référence et l'horodatage d'une valeur, pour ne pas avoir de doublons.
:::

### Valeurs {#values}

PostgreSQL convertit chaque valeur dans le type de sa colonne, et refuse celles qu'il ne peut pas convertir, comme un texte
dans une colonne numérique, ou `true` dans une colonne d'entiers. Convertissez-les avec le **Traitement du champ** de la
colonne, dates comprises :

| Type de colonne                 | Quoi écrire                                                                                                                                                                                                                         |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timestamptz`                   | Une date au format ISO (`2024-01-15T10:00:00.000Z`), comme dans les enregistrements des connecteurs South : aucun traitement nécessaire                                                                                             |
| `timestamp`, `date`             | PostgreSQL ignore le fuseau horaire d'une date au format ISO : l'heure UTC est écrite. Pour une heure locale, ajoutez une **Conversion de date** en texte dans votre fuseau horaire, avec un format comme `yyyy-MM-dd HH:mm:ss.SSS` |
| `time`                          | Une **Conversion de date** en texte avec un format comme `HH:mm:ss.SSS` : PostgreSQL refuse une date au format ISO                                                                                                                  |
| `bigint`, `double precision`... | Une **Conversion de date** en epoch UNIX, si les dates sont stockées comme des nombres                                                                                                                                              |
| `json`, `jsonb`                 | Un objet ou un tableau est écrit comme son texte JSON. Un texte seul doit être un texte JSON valide                                                                                                                                 |

Une valeur vide, ou un champ absent d'un enregistrement, est écrit comme `NULL`. Les caractères NUL d'un texte, que
PostgreSQL ne peut pas stocker, sont retirés.

## Erreurs {#errors}

Les lignes d'un contenu sont écrites dans une seule transaction : toutes, ou aucune.

- Quand le serveur est injoignable, ne répond pas à temps ou ne peut pas écrire pour le moment (serveur qui redémarre, table
  verrouillée, trop de connexions, disque plein...), le contenu reste dans le cache et est envoyé de nouveau jusqu'à être
  écrit.
- Quand PostgreSQL refuse une ligne (table ou colonne absente, valeur du mauvais type, contrainte non respectée, permission
  refusée...), le contenu est réessayé autant de fois que défini dans les
  [paramètres d'erreur](./common-settings.md#errors), puis déplacé dans le dossier d'erreur avec toutes ses
  lignes. Une fois la cause corrigée, réessayez-le depuis l'explorateur de cache.
