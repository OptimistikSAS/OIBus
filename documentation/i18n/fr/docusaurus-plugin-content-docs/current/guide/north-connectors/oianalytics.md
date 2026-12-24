# OIAnalytics®

Le **connecteur North OIAnalytics®** envoie des fichiers et des valeurs à l'**application SaaS OIAnalytics®**, en prenant
en charge à la fois les **charges utiles JSON** et les **données basées sur des fichiers**.

OIAnalytics® peut traiter :

- **Charges utiles JSON de valeurs** : valeurs construites par les transformateurs OIAnalytics à partir des
  enregistrements des connecteurs South (par exemple, OPC UA®, Modbus, SQL).
- **Fichiers** : transmis tels quels (compressés ou non compressés). Les formats pris en charge incluent CSV, TXT et
  XLSX.

OIAnalytics® inclut des **analyseurs de fichiers intégrés**, éliminant le besoin de prétraitement. L'analyse est
configurée directement dans l'application SaaS.

**Exemples de cas d'usage** :

- **Analytique en temps réel** : envoyer des charges utiles JSON pour un traitement immédiat.
- **Stockage de données historiques** : transmettre des fichiers à des fins d'archivage et d'analyse.
- **Intégration** : combiner avec les tableaux de bord, les alertes et les outils d'analyse d'OIAnalytics®.

## Paramètres spécifiques {#specific-settings}

| Paramètre                                 | Description                                                                                                                      | Exemple de valeur |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **Utiliser l'enregistrement OIAnalytics** | Utiliser les paramètres de connexion issus de l'[enregistrement OIAnalytics](../administration/oianalytics-registration.mdx).                   | Activé/Désactivé  |
| **Délai d'expiration**                    | Durée (en secondes) avant qu'un échec de connexion ne soit signalé.                                                              | `30`              |
| **Compresser**                            | Compresser les données si elles ne le sont pas déjà. Ajoute l'extension `.gz` aux fichiers et compresse les charges utiles JSON. | Activé/Désactivé  |

### Configuration manuelle (si l'enregistrement n'est pas utilisé) {#manual-configuration-if-registration-is-not-used}

| Paramètre                            | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Exemple de valeur                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| **URL**                              | URL de l'application SaaS OIAnalytics®.                                                                                                                                                                                                                                                                                                                                                                                                                            | `https://optimistik.oianalytics.com` |
| **Validation du certificat serveur** | **Standard** : le certificat d'OIAnalytics est validé comme le fait un navigateur, avec les autorités de certification publiques. **Certificat approuvé** : il est validé avec un certificat du [magasin de certificats](../security/certificates.md#importing-a-trusted-certificate) d'OIBus : une autorité de certification, avec laquelle le certificat et le nom d'hôte sont validés, ou le certificat d'OIAnalytics lui-même, qui doit correspondre exactement. | Standard                             |
| **Certificat approuvé**              | Avec la validation **Certificat approuvé**, le certificat approuvé par OIBus. Importez une autorité de certification interne ou un certificat auto-signé depuis le sélecteur.                                                                                                                                                                                                                                                                                      | `Mon AC`                             |

#### Authentification {#authentication}

| Paramètre            | Description                                                                            | Exemple de valeur                                                                                           |
| -------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Authentification** | Méthode d'authentification.                                                            | `Clé d'accès/Secret`, `Azure Active Directory avec secret client`, `Azure Active Directory avec certificat` |
| **Clé d'accès**      | Clé d'accès. Requise pour Clé d'accès/Secret.                                          | `my-access-key`                                                                                             |
| **Secret**           | Clé secrète. Requise pour Clé d'accès/Secret.                                          | `••••••••`                                                                                                  |
| **ID du locataire**  | ID du locataire Azure AD. Requis pour les méthodes AAD.                                | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`                                                                      |
| **ID client**        | ID de l'application (client). Requis pour les méthodes AAD.                            | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`                                                                      |
| **Secret client**    | Secret client de l'application. Requis pour Azure Active Directory avec secret client. | `••••••••`                                                                                                  |
| **Certificat**       | Certificat de l'application. Requis pour Azure Active Directory avec certificat.       | (sélectionné dans une liste)                                                                                |
| **Portée**           | Portée OAuth2. Requise pour les méthodes AAD.                                          | `https://example.com/.default`                                                                              |

#### Configuration du proxy {#proxy-configuration}

Si votre infrastructure réseau exige que les requêtes passent par un serveur proxy pour atteindre OIAnalytics®,
activez **Utiliser un proxy** et configurez le proxy ci-dessous. Avec un proxy `https://`, OIBus se connecte au proxy
lui-même en TLS et valide son certificat : voir [Proxy HTTPS](../security/overview.md#https-proxy).

| Paramètre                             | Description                                                                                                                                                                                                                                                                                                                  | Exemple de valeur               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **Utiliser un proxy**                 | Faire transiter les requêtes par un serveur proxy.                                                                                                                                                                                                                                                                           | Activé/Désactivé                |
| **URL du proxy**                      | URL du serveur proxy, commençant par `http://` ou `https://`. Requis lorsque **Utiliser un proxy** est activé.                                                                                                                                                                                                               | `http://proxy.example.com:8080` |
| **Nom d'utilisateur**                 | Nom d'utilisateur pour l'authentification du proxy (si requis).                                                                                                                                                                                                                                                              | `proxy_user`                    |
| **Mot de passe**                      | Mot de passe pour l'authentification du proxy (si requis).                                                                                                                                                                                                                                                                   | `••••••••`                      |
| **Validation du certificat du proxy** | Avec un proxy `https://` uniquement. **Standard** : le certificat du proxy est validé comme le fait un navigateur, avec les autorités de certification publiques. **Certificat approuvé** : il est validé avec un certificat du [magasin de certificats](../security/certificates.md#importing-a-trusted-certificate) d'OIBus. | Standard                        |
| **Certificat approuvé** (proxy)       | Avec la validation **Certificat approuvé** du proxy, le certificat approuvé par OIBus pour le proxy. Importez une autorité de certification interne ou un certificat auto-signé depuis le sélecteur.                                                                                                                         | `AC du proxy`                   |

## Connexion d'OIBus à OIAnalytics® {#connecting-oibus-to-oianalytics}

### Approche recommandée : enregistrement OIAnalytics {#recommended-approach-oianalytics-registration}

1. **Enregistrez OIBus** sur OIAnalytics® pour une intégration transparente et une communication sécurisée.
2. Activez **Utiliser l'enregistrement OIAnalytics** dans les paramètres du connecteur North.
   - Cela élimine le besoin de transférer manuellement les clés API, renforçant la sécurité.

:::tip Enregistrement d'OIBus dans OIAnalytics®
Pour la procédure d'enregistrement complète, reportez-vous au [guide d'enregistrement OIAnalytics](../administration/oianalytics-registration.mdx).
:::

### Approche alternative : authentification par clé API {#alternative-approach-api-key-authentication}

Si vous choisissez de ne pas enregistrer OIBus sur OIAnalytics®, obtenez une clé API :

1. Dans OIAnalytics®, accédez à **Configuration → Utilisateurs**.
2. Sélectionnez l'utilisateur et cliquez sur l'**icône de clé** pour générer une clé API.
3. Copiez et conservez en lieu sûr à la fois la **clé API** et son mot de passe associé.
4. Saisissez la clé API et la clé secrète dans OIBus.

![Génération d'une clé API OIAnalytics](@site/images/guide/north/oianalytics/oia-api-key-gen.png)

:::danger Récupération du mot de passe
Le mot de passe n'est **affiché qu'une seule fois** lors de la génération de la clé API. En cas de perte, vous devez
générer une nouvelle clé API.
:::

:::tip Gestion des utilisateurs API

- Créez un **utilisateur API dédié** dans OIAnalytics® avec un accès API exclusif.
- Attribuez une **clé API unique** à chaque instance OIBus pour faciliter la gestion et la sécurité.

:::

## Format des données {#data-format}

- Les enregistrements sont envoyés sous forme de **charges utiles JSON** à OIAnalytics® via le
  [transformateur OIAnalytics](../data-flow/transformers.mdx#oianalytics-payload), qui lit leurs colonnes d'ID du point,
  d'horodatage et de valeur. Sans transformateur, les listes d'enregistrements ne sont pas envoyées à OIAnalytics®.
- OIAnalytics® référence directement les données externes dans le champ `pointId` (aucun analyseur de fichiers
  nécessaire).
