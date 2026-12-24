# Oracle Database™

Le **connecteur North Oracle** écrit les données collectées par OIBus dans les tables d'une **base de données Oracle**, une
ligne par enregistrement ou par ligne d'un fichier.

**Exemples de cas d'usage** :

- **Base de données d'usine** : rassembler les valeurs de plusieurs automates et serveurs dans une table interrogée par des
  applications locales.
- **Réplication de bases de données** : copier les lignes d'une base dans une autre, quel que soit le type de la source.
- **Rapports** : alimenter la base de données de Grafana, de Power BI ou d'un tableau de bord spécifique.

:::info Notes de compatibilité

- Prend en charge Oracle Database 12.1 et versions ultérieures en mode thin, 11.2 et versions ultérieures en mode thick
- Le mode thick nécessite Oracle Instant Client 18.5 ou une version ultérieure (voir les
  [modes de connexion](../south-connectors/oracle.mdx#connection-modes))

:::

## Paramètres spécifiques {#specific-settings}

| Paramètre                             | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Exemple de valeur              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| **Mode thick**                        | Utiliser la bibliothèque cliente Oracle pour l'accès à la base de données. Nécessite l'installation d'Instant Client.                                                                                                                                                                                                                                                                                                                                                                | Activé/Désactivé               |
| **Bibliothèque cliente Oracle**       | Chemin vers Oracle Instant Client. Requis quand le mode thick est activé.                                                                                                                                                                                                                                                                                                                                                                                                            | `C:\oracle\instantclient_23_5` |
| **Hôte**                              | Adresse IP ou nom d'hôte du serveur Oracle.                                                                                                                                                                                                                                                                                                                                                                                                                                          | `192.168.1.10`                 |
| **Port**                              | Port du serveur. Par défaut : `1521`.                                                                                                                                                                                                                                                                                                                                                                                                                                                | `1521`                         |
| **Délai de connexion**                | Temps maximal en millisecondes pour établir la connexion. Par défaut : `15000`.                                                                                                                                                                                                                                                                                                                                                                                                      | `15000`                        |
| **SSL (TCPS)**                        | Chiffre la connexion avec TLS (TCPS), identifiants compris. Par défaut : désactivé. Le listener de la base de données doit accepter TCPS sur le port ci-dessus, en général `2484`.                                                                                                                                                                                                                                                                                                   | Activé/Désactivé               |
| **Validation du certificat serveur**  | Avec SSL, en mode thin. **Standard** : le certificat du serveur est validé comme le fait un navigateur, avec les autorités de certification publiques. **Certificat approuvé** : il est validé avec un certificat du [magasin de certificats](../security/certificates.md#importing-a-trusted-certificate) d'OIBus : une autorité de certification, avec laquelle le certificat et le nom d'hôte sont validés, ou le certificat du serveur lui-même, qui doit correspondre exactement. | Standard                       |
| **Certificat approuvé**               | Avec la validation **Certificat approuvé**, le certificat approuvé par OIBus. Importez une autorité de certification interne ou un certificat serveur depuis le sélecteur, ou approuvez le certificat présenté par le serveur depuis le test de connexion.                                                                                                                                                                                                                           | `Mon AC`                       |
| **Base de données**                   | Nom du service de la base de données cible (format Oracle Easy Connect : `host:port/service_name` ; la forme SID classique n'est pas prise en charge).                                                                                                                                                                                                                                                                                                                               | `ORCL`                         |
| **Nom d'utilisateur**                 | Nom d'utilisateur d'authentification.                                                                                                                                                                                                                                                                                                                                                                                                                                                | `oibus`                        |
| **Mot de passe**                      | Mot de passe d'authentification.                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `••••••••`                     |
| **Délai d'inactivité des connexions** | Temps en millisecondes pendant lequel une connexion inutilisée du pool reste ouverte avant d'être fermée. Par défaut : `30000`.                                                                                                                                                                                                                                                                                                                                                      | `30000`                        |
| **Délai de requête**                  | Temps maximal en millisecondes de chaque requête écrivant des lignes. Par défaut : `15000`.                                                                                                                                                                                                                                                                                                                                                                                          | `15000`                        |

:::info TLS (TCPS)
Un listener Oracle n'accepte TLS qu'une fois configuré pour : un wallet contenant le certificat du serveur, et un point
d'accès TCPS dans son `listener.ora`, en général sur le port `2484`. Indiquez le port de ce point d'accès en activant
**SSL**. Testez la connexion : OIBus affiche le certificat présenté par le serveur, et **Vérifier et approuver**
l'ajoute au magasin de certificats et le sélectionne comme certificat approuvé (la validation **Standard** refuse un
certificat signé par une autorité qui vous est propre, comme un certificat créé avec `orapki`). Quelle que soit la
validation, un certificat révoqué dans le magasin est refusé avant l'envoi des identifiants.

En mode thick, le client Oracle valide le certificat du serveur avec son propre wallet (`WALLET_LOCATION` dans son
`sqlnet.ora`) : la validation du certificat serveur d'OIBus ne s'applique qu'au mode thin.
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

La table doit déjà exister : OIBus ne crée ni ne modifie de table. Une table d'un autre schéma que celui de l'utilisateur est
nommée avec lui, comme `PLANT.MEASURES`. N'ajoutez pas les colonnes qu'Oracle remplit lui-même : colonnes d'identité et
virtuelles.

:::caution Noms en majuscules
Écrivez les noms du schéma, de la table et des colonnes exactement comme Oracle les stocke : en majuscules, sauf s'ils ont été
créés entre guillemets doubles. `measures` n'est pas trouvée quand la table est `MEASURES`.
:::

### Insérer ou mettre à jour {#insert-or-update}

- **Insérer** ajoute toutes les lignes à la table.
- **Insérer ou mettre à jour** ajoute les lignes dont la clé n'est pas encore dans la table, et met à jour les autres. Les
  colonnes cochées comme **Clé** devraient être la clé primaire de la table, ou avoir un index unique : sans index, chaque ligne lit toute la table. Quand un contenu a plusieurs fois la même clé, sa dernière ligne est écrite. Une
  ligne dont la clé est vide n'est pas écrite, avec un avertissement dans les logs.

:::caution Lignes écrites deux fois
Quand la connexion est perdue au moment où des lignes sont écrites, OIBus ne peut pas savoir si Oracle les a gardées,
et les envoie de nouveau. Avec **Insérer**, elles peuvent alors être deux fois dans la table. Utilisez **Insérer ou mettre à
jour** avec une clé, par exemple la référence et l'horodatage d'une valeur, pour ne pas avoir de doublons.
:::

### Valeurs {#values}

Oracle convertit chaque valeur dans le type de sa colonne, et refuse celles qu'il ne peut pas convertir, comme un texte dans une
colonne numérique, ou un texte trop long. Convertissez-les avec le **Traitement du champ** de la colonne, dates comprises :

| Type de colonne              | Quoi écrire                                                                                                                                                                                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATE`                       | Une **Conversion de date** en texte avec le format `yyyy-MM-dd HH:mm:ss` : le type n'a pas de fraction de seconde                                                                                                                            |
| `TIMESTAMP`                  | Une **Conversion de date** en texte avec le format `yyyy-MM-dd HH:mm:ss.SSS`                                                                                                                                                                 |
| `TIMESTAMP WITH TIME ZONE`   | Une **Conversion de date** en texte avec le format `yyyy-MM-dd HH:mm:ss.SSSZZ`                                                                                                                                                               |
| `NUMBER`, `BINARY_DOUBLE`... | Un nombre, ou un texte contenant un nombre avec un point. Un booléen est écrit comme `1` ou `0`. Une **Conversion de date** en epoch UNIX, si les dates sont stockées comme des nombres                                                      |
| `VARCHAR2`, `CLOB`           | Toute valeur, un objet ou un tableau étant écrit comme son texte JSON, `true` comme `1` et `false` comme `0`. Quand le jeu de caractères de la base n'est pas Unicode, les caractères qui n'y sont pas sont remplacés : préférez `NVARCHAR2` |
| `NVARCHAR2`, `NCLOB`         | Les mêmes valeurs, avec tous leurs caractères, quel que soit le jeu de caractères de la base. Nommez la table elle-même, pas un synonyme                                                                                                     |
| `RAW`, `BLOB`                | Non pris en charge                                                                                                                                                                                                                           |

Les dates au format ISO des enregistrements des connecteurs South (`2024-01-15T10:00:00.000Z`) sont refusées dans les colonnes
de dates : convertissez-les comme ci-dessus.

Une valeur vide, ou un champ absent d'un enregistrement, est écrit comme `NULL`. Un texte vide aussi, qu'Oracle n'en distingue
pas.

:::note Colonnes clés de type CHAR
Oracle complète les valeurs d'une colonne `CHAR` avec des espaces, et ne retrouve pas les valeurs plus courtes d'un contenu.
Utilisez une colonne `VARCHAR2` comme clé.
:::

## Erreurs {#errors}

Les lignes d'un contenu sont écrites dans une seule transaction : toutes, ou aucune.

- Quand le serveur est injoignable, ne répond pas à temps ou ne peut pas écrire pour le moment (serveur qui redémarre, table
  verrouillée, trop de connexions, disque plein...), le contenu reste dans le cache et est envoyé de nouveau jusqu'à être
  écrit.
- Quand Oracle refuse une ligne (table ou colonne absente, valeur du mauvais type, contrainte non respectée, permission
  refusée...), le contenu est réessayé autant de fois que défini dans les
  [paramètres d'erreur](./common-settings.md#errors), puis déplacé dans le dossier d'erreur avec toutes ses
  lignes. Une fois la cause corrigée, réessayez-le depuis l'explorateur de cache.
