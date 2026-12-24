# MySQL® / MariaDB™

Le **connecteur North MySQL/MariaDB** écrit les données collectées par OIBus dans les tables d'une **base de données MySQL ou
MariaDB**, une ligne par enregistrement ou par ligne d'un fichier.

**Exemples de cas d'usage** :

- **Base de données d'usine** : rassembler les valeurs de plusieurs automates et serveurs dans une table interrogée par des
  applications locales.
- **Réplication de bases de données** : copier les lignes d'une base dans une autre, quel que soit le type de la source.
- **Rapports** : alimenter la base de données de Grafana, de Power BI ou d'un tableau de bord spécifique.

:::info Notes de compatibilité

- Prend en charge MySQL 5.7 et versions ultérieures
- Prend en charge MariaDB 10.2 et versions ultérieures

:::

## Paramètres spécifiques {#specific-settings}

| Paramètre                             | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Exemple de valeur |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **Hôte**                              | Adresse IP ou nom d'hôte du serveur MySQL/MariaDB.                                                                                                                                                                                                                                                                                                                                                                                                                     | `192.168.1.10`    |
| **Port**                              | Numéro de port du serveur. Par défaut : `3306`.                                                                                                                                                                                                                                                                                                                                                                                                                        | `3306`            |
| **Délai de connexion**                | Temps maximal en millisecondes pour établir la connexion. Par défaut : `5000`.                                                                                                                                                                                                                                                                                                                                                                                         | `5000`            |
| **SSL**                               | Chiffre la connexion avec TLS, identifiants compris. Par défaut : activé. Ne le désactivez que pour un serveur qui n'accepte pas TLS (MariaDB avant 11.4 sans TLS configuré).                                                                                                                                                                                                                                                                                          | Activé/Désactivé  |
| **Validation du certificat serveur**  | Avec SSL. **Standard** : le certificat du serveur est validé comme le fait un navigateur, avec les autorités de certification publiques. **Certificat approuvé** : il est validé avec un certificat du [magasin de certificats](../security/certificates.md#importing-a-trusted-certificate) d'OIBus : une autorité de certification, avec laquelle le certificat et le nom d'hôte sont validés, ou le certificat du serveur lui-même, qui doit correspondre exactement. | Standard          |
| **Certificat approuvé**               | Avec la validation **Certificat approuvé**, le certificat approuvé par OIBus. Importez une autorité de certification interne ou un certificat serveur depuis le sélecteur, ou approuvez le certificat présenté par le serveur depuis le test de connexion.                                                                                                                                                                                                             | `Mon AC`          |
| **Base de données**                   | Nom de la base de données à laquelle se connecter.                                                                                                                                                                                                                                                                                                                                                                                                                     | `production`      |
| **Nom d'utilisateur**                 | Nom d'utilisateur d'authentification.                                                                                                                                                                                                                                                                                                                                                                                                                                  | `oibus`           |
| **Mot de passe**                      | Mot de passe d'authentification.                                                                                                                                                                                                                                                                                                                                                                                                                                       | `••••••••`        |
| **Délai d'inactivité des connexions** | Temps en millisecondes pendant lequel une connexion inutilisée du pool reste ouverte avant d'être fermée. Par défaut : `30000`.                                                                                                                                                                                                                                                                                                                                        | `30000`           |
| **Délai de requête**                  | Temps maximal en millisecondes de chaque requête écrivant des lignes. Par défaut : `15000`.                                                                                                                                                                                                                                                                                                                                                                            | `15000`           |

:::tip Certificat du serveur
MySQL génère son propre certificat quand aucun n'est configuré, émis par une autorité qui lui est propre : la validation
**Standard** le refuse. Testez la connexion : OIBus affiche le certificat présenté par le serveur, et **Vérifier et
approuver** l'ajoute au magasin de certificats et le sélectionne comme certificat approuvé. Quelle que soit la
validation, un certificat révoqué dans le magasin est refusé avant l'envoi des identifiants.
:::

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

La table doit déjà exister : OIBus ne crée ni ne modifie de table. Une table d'une autre base de données que celle de la
connexion est nommée avec elle, comme `production.measures`. N'ajoutez pas les colonnes que MySQL remplit lui-même : colonnes
`AUTO_INCREMENT` et générées.

### Insérer ou mettre à jour {#insert-or-update}

- **Insérer** ajoute toutes les lignes à la table.
- **Insérer ou mettre à jour** ajoute les lignes dont la clé n'est pas encore dans la table, et met à jour les autres. Les
  colonnes cochées comme **Clé** doivent être exactement celles de la clé primaire de la table ou d'un index unique : sinon,
  les lignes sont refusées. Elles le sont aussi quand une ligne a la même valeur qu'une autre ligne dans un autre index unique
  de la table. Quand un contenu a plusieurs fois la même clé, sa dernière ligne est écrite. Une ligne dont la clé est vide
  n'est pas écrite, avec un avertissement dans les logs.

:::caution Lignes écrites deux fois
Quand la connexion est perdue au moment où des lignes sont écrites, OIBus ne peut pas savoir si MySQL les a gardées,
et les envoie de nouveau. Avec **Insérer**, elles peuvent alors être deux fois dans la table. Utilisez **Insérer ou mettre à
jour** avec une clé, par exemple la référence et l'horodatage d'une valeur, pour ne pas avoir de doublons.
:::

### Valeurs {#values}

MySQL convertit chaque valeur dans le type de sa colonne, et refuse celles qu'il ne peut pas convertir, comme un texte dans une
colonne numérique, un texte vide dans une colonne de dates, ou un texte trop long. Convertissez-les avec le **Traitement du
champ** de la colonne, dates comprises :

| Type de colonne                   | Quoi écrire                                                                                                                                                                                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DATETIME`, `TIMESTAMP`, `DATE`   | MySQL refuse les dates au format ISO des enregistrements des connecteurs South (`2024-01-15T10:00:00.000Z`) : ajoutez une **Conversion de date** en texte avec le format `yyyy-MM-dd HH:mm:ss.SSS`. Pour une colonne `TIMESTAMP`, convertissez-la dans le fuseau horaire `UTC` |
| `TIME`                            | Une **Conversion de date** en texte avec le format `HH:mm:ss.SSS`                                                                                                                                                                                                              |
| `BIGINT`, `DOUBLE`...             | Un nombre, ou un texte contenant un nombre. Une **Conversion de date** en epoch UNIX, si les dates sont stockées comme des nombres                                                                                                                                             |
| `INT`, `DECIMAL`...               | Les décimales que la colonne ne peut pas contenir sont arrondies : `1.5` devient `2` dans une colonne `INT`                                                                                                                                                                    |
| `BOOLEAN`, `BIT(1)`               | `true` ou `false`, `1` ou `0`, pas sous forme de textes                                                                                                                                                                                                                        |
| `VARCHAR`, `TEXT`                 | Toute valeur, un objet ou un tableau étant écrit comme son texte JSON, `true` comme `1` et `false` comme `0`                                                                                                                                                                   |
| `JSON`                            | Un objet, un tableau, ou un texte JSON. MySQL refuse un nombre ou un booléen                                                                                                                                                                                                   |
| `DATETIME`, `TIME` sans précision | Les fractions de seconde sont arrondies : utilisez `DATETIME(3)` pour garder les millisecondes                                                                                                                                                                                 |

Une valeur vide, ou un champ absent d'un enregistrement, est écrit comme `NULL`.

## Erreurs {#errors}

Les lignes d'un contenu sont écrites dans une seule transaction : toutes, ou aucune.

- Quand le serveur est injoignable, ne répond pas à temps ou ne peut pas écrire pour le moment (serveur qui redémarre, table
  verrouillée, trop de connexions, disque plein...), le contenu reste dans le cache et est envoyé de nouveau jusqu'à être
  écrit.
- Quand MySQL refuse une ligne (table ou colonne absente, valeur du mauvais type, contrainte non respectée, permission
  refusée...), le contenu est réessayé autant de fois que défini dans les
  [paramètres d'erreur](./common-settings.md#errors), puis déplacé dans le dossier d'erreur avec toutes ses
  lignes. Une fois la cause corrigée, réessayez-le depuis l'explorateur de cache.

:::note Moteur de stockage
Une table qui ne prend pas en charge les transactions, comme une table `MyISAM`, garde les lignes écrites avant celle refusée :
utilisez le moteur par défaut, `InnoDB`.
:::
