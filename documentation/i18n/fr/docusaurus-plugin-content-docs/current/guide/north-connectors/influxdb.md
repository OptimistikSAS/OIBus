# InfluxDB

Le **connecteur North InfluxDB** écrit des points dans une base de données de séries temporelles
[InfluxDB](https://www.influxdata.com/), en version 1, 2 ou 3.

## Paramètres spécifiques {#specific-settings}

| Paramètre | Description | Exemple de valeur |
| --- | --- | --- |
| **Version** | Version du serveur InfluxDB : `1`, `2` ou `3`. | `2` |
| **Validation du certificat serveur** | Avec `https`, ou une URL `https://`. **Standard** : le certificat du serveur est validé comme le fait un navigateur, avec les autorités de certification publiques. **Certificat approuvé** : il est validé avec un certificat du [magasin de certificats](../security/certificates.md#importing-a-trusted-certificate) d'OIBus : une autorité de certification, avec laquelle le certificat et le nom d'hôte sont validés, ou le certificat du serveur lui-même, qui doit correspondre exactement. | Standard |
| **Certificat approuvé** | Avec la validation **Certificat approuvé**, le certificat approuvé par OIBus. Importez une autorité de certification interne ou un certificat serveur auto-signé depuis le sélecteur, ou approuvez le certificat présenté par le serveur depuis le test de connexion. | `Mon AC` |
| **Délai de requête** | Temps laissé au serveur pour répondre à une requête. Par défaut : `15000` ms. | `15000` |

### InfluxDB v1 {#influxdb-v1}

| Paramètre | Description | Exemple de valeur |
| --- | --- | --- |
| **Hôte** | Nom d'hôte ou adresse IP du serveur InfluxDB. | `localhost` |
| **Port** | Port du serveur. Par défaut : `8086`. | `8086` |
| **Protocole** | Protocole de transport : `http` ou `https`. | `https` |
| **Base de données** | Nom d'une base de données existante. Les points sont écrits avec sa politique de rétention par défaut. | `telegraf` |
| **Nom d'utilisateur** | Optionnel. Utilisateur ayant le privilège `WRITE` sur la base de données. | `writer` |
| **Mot de passe** | Optionnel. Mot de passe pour l'authentification. | `••••••••` |

### InfluxDB v2 {#influxdb-v2}

| Paramètre | Description | Exemple de valeur |
| --- | --- | --- |
| **URL** | URL complète de l'instance InfluxDB. | `https://influxdb:8086` |
| **Jeton API** | Jeton API avec accès en écriture au bucket. | `••••••••` |
| **Organisation** | Nom de l'organisation InfluxDB propriétaire du bucket. | `my-org` |
| **Bucket** | Nom d'un bucket existant. | `sensors` |

### InfluxDB v3 {#influxdb-v3}

| Paramètre | Description | Exemple de valeur |
| --- | --- | --- |
| **URL** | URL complète de l'instance InfluxDB. | `https://influxdb:8181` |
| **Jeton API** | Jeton API avec accès en écriture à la base de données. | `••••••••` |
| **Base de données** | Nom de la base de données. InfluxDB 3 Core la crée avec les premiers points. | `sensors` |

Le test de connexion vérifie les identifiants et, avec les versions 1 et 2, la base de données ou le bucket et le droit d'y écrire.
Avec la version 3, il ne vérifie pas la base de données, car une écriture, même vide, la créerait.

:::caution Identifiants en clair
Avec le protocole `http` ou une URL `http://`, le nom d'utilisateur et le mot de passe, ou le jeton, traversent le réseau en clair :
OIBus en avertit, sans refuser les paramètres (voir
[Identifiants envoyés en clair](../security/overview.md#credentials-sent-in-clear)).
:::

## Points écrits {#points}

La mesure, les tags, les champs et l'horodatage des points sont définis dans le [transformateur](../data-flow/transformers.mdx) de
chaque source : le connecteur accepte les transformateurs **Points InfluxDB**, pour les
[listes d'enregistrements](../data-flow/transformers.mdx#influxdb-points) et pour les
[fichiers](../data-flow/transformers.mdx#influxdb-points-from-file).

Les points sont envoyés par lots de 10 000 au maximum, leur horodatage en millisecondes. InfluxDB identifie un point par sa mesure,
ses tags et son horodatage : un point déjà présent est mis à jour, un contenu envoyé à nouveau ne duplique donc pas ses points.

Un champ garde le type de sa première valeur : InfluxDB refuse un texte dans un champ contenant des nombres. OIBus écrit chaque
champ avec le type défini dans le transformateur, un nombre par défaut : il est écrit comme un flottant, avec ou sans décimales.

## Erreurs {#errors}

- Tant que le serveur est injoignable, refuse les identifiants, ne connaît pas la base de données ou le bucket, ou est surchargé
  (codes de statut `401`, `403`, `404`, `429`, `5xx`...), les points restent dans le cache et sont envoyés à nouveau.
- Quand le serveur refuse les points (`400`, `422` : mauvais type d'un champ, horodatage hors de la période de rétention...), ils
  sont envoyés à nouveau autant de fois que défini dans la [gestion des erreurs](./common-settings.md#errors) du connecteur, puis
  déplacés dans le dossier d'erreurs. InfluxDB peut avoir écrit les autres points du lot : sa réponse, dans les journaux, en donne la
  raison.
