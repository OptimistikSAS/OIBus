# Azure Blob Storage™

Le **connecteur North Azure Blob Storage™** vous permet de stocker des fichiers dans **Microsoft Azure Blob Storage™** ou
**Azure Data Lake Storage**. Ce connecteur est idéal pour le stockage cloud, les data lakes ou l'intégration avec les
services Azure.

**Exemples de cas d'usage** :

- **Stockage de données cloud** : stocker de gros volumes de données non structurées de manière économique.
- **Sauvegarde et archivage** : archiver de manière sécurisée les données OIBus dans Azure Blob Storage.
- **Intégration à l'écosystème Azure** : utiliser les données stockées avec des services Azure comme Azure Functions,
  Logic Apps ou Power BI.

## Paramètres spécifiques {#specific-settings}

Configurez les paramètres suivants pour vous connecter à votre Azure Blob Storage :

| Paramètre                          | Description                                                                                           | Exemple de valeur |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------- |
| **Azure Data Lake Storage**        | Activer pour utiliser **Azure Data Lake Storage** au lieu du Azure Blob Storage standard.             | Activé/Désactivé  |
| **Utiliser une URL personnalisée** | Utiliser une URL de point de terminaison personnalisée au lieu de l'URL standard basée sur le compte. | Activé/Désactivé  |

### Paramètres de connexion {#connection-settings}

| Paramètre             | Description                                                                                                                  | Exemple de valeur                                |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **Compte**            | Nom du compte de stockage Azure. Utilisé lorsque **Utiliser une URL personnalisée** est désactivé.                           | `mystorageaccount`                               |
| **URL personnalisée** | URL complète du point de terminaison du service de stockage. Utilisée lorsque **Utiliser une URL personnalisée** est activé. | `https://mystorageaccount.blob.core.windows.net` |
| **Conteneur**         | Conteneur Azure Blob dans lequel les fichiers seront stockés.                                                                | `oibus-data`                                     |
| **Chemin**            | Chemin du dossier au sein du conteneur où les fichiers doivent être stockés.                                                 | `factory/line1`                                  |

### Authentification {#authentication}

| Paramètre            | Description                                                                                                          | Exemple de valeur                                                           |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| **Authentification** | Méthode d'authentification.                                                                                          | `Clé d'accès`, `Jeton SAS`, `AAD - Application Active Directory`, `Externe` |
| **Clé d'accès**      | Clé d'accès du compte. Requise pour l'authentification par clé d'accès.                                              | `••••••••`                                                                  |
| **Jeton SAS**        | Jeton de signature d'accès partagé pour un accès limité dans le temps. Requis pour l'authentification par jeton SAS. | `sv=2021-06-08&...`                                                         |
| **ID du locataire**  | ID du locataire Azure Active Directory. Requis pour l'authentification AAD.                                          | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`                                      |
| **ID client**        | ID de l'application (client). Requis pour l'authentification AAD.                                                    | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`                                      |
| **Secret client**    | Secret client de l'application. Requis pour l'authentification AAD.                                                  | `••••••••`                                                                  |

Avec l'authentification **Externe**, OIBus utilise le `DefaultAzureCredential` d'Azure : les identifiants sont pris dans
l'environnement du processus OIBus (variables d'environnement, identité managée, connexion Azure CLI, …), si bien
qu'aucun secret n'est stocké dans OIBus.

### Validation du certificat {#certificate-validation}

OIBus valide le certificat du point de terminaison du stockage (l'URL personnalisée lorsqu'elle commence par `https://`,
ou l'URL du compte sur Azure) selon la **Validation du certificat du stockage** :

- **Standard** : le certificat est validé comme le fait un navigateur, avec les autorités de certification publiques.
- **Certificat approuvé** : le certificat doit être émis par le **Certificat approuvé** du
  [magasin de certificats](../engine/certificates.md#importing-a-trusted-certificate) sélectionné (une autorité de
  certification interne, comme celle d'un Azure Stack Hub, d'Azurite ou d'un proxy d'inspection TLS), ou être ce
  certificat lui-même.

Un certificat révoqué dans le magasin est refusé quelle que soit la validation. Lorsque le certificat du point de
terminaison du stockage n'est pas valide, le connecteur n'envoie rien et conserve le certificat présenté pour revue : le
test de connexion l'affiche, pour le comparer au certificat du point de terminaison du stockage et lui faire confiance.
Une URL personnalisée commençant par `http://` envoie les identifiants et les fichiers sans TLS.

Les identifiants des authentifications **AAD** et **Externe** sont demandés à Microsoft Entra ID, dont le certificat est
toujours validé avec la validation standard.

### Configuration du proxy {#proxy-configuration}

Si votre infrastructure réseau exige que les requêtes passent par un serveur proxy pour atteindre Azure Blob Storage,
activez **Utiliser un proxy** et configurez le proxy ci-dessous. Avec un proxy `https://`, OIBus se connecte au proxy
lui-même en TLS et valide son certificat : voir [Proxy HTTPS](../advanced/oibus-security.md#https-proxy).

| Paramètre                             | Description                                                                                                                                                                                                                                                                                                                  | Exemple de valeur               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **Utiliser un proxy**                 | Faire transiter les requêtes par un serveur proxy.                                                                                                                                                                                                                                                                           | Activé/Désactivé                |
| **URL du proxy**                      | URL du serveur proxy, commençant par `http://` ou `https://`. Requis lorsque **Utiliser un proxy** est activé.                                                                                                                                                                                                               | `http://proxy.example.com:8080` |
| **Nom d'utilisateur**                 | Nom d'utilisateur pour l'authentification du proxy (si requis).                                                                                                                                                                                                                                                              | `proxy_user`                    |
| **Mot de passe**                      | Mot de passe pour l'authentification du proxy (si requis).                                                                                                                                                                                                                                                                   | `••••••••`                      |
| **Validation du certificat du proxy** | Avec un proxy `https://` uniquement. **Standard** : le certificat du proxy est validé comme le fait un navigateur, avec les autorités de certification publiques. **Certificat approuvé** : il est validé avec un certificat du [magasin de certificats](../engine/certificates.md#importing-a-trusted-certificate) d'OIBus. | Standard                        |
| **Certificat approuvé** (proxy)       | Avec la validation **Certificat approuvé** du proxy, le certificat approuvé par OIBus pour le proxy. Importez une autorité de certification interne ou un certificat auto-signé depuis le sélecteur.                                                                                                                         | `AC du proxy`                   |

## Bonnes pratiques {#best-practices}

- **Surveillance** : utilisez Azure Monitor pour suivre l'utilisation du stockage, les performances et les coûts.
