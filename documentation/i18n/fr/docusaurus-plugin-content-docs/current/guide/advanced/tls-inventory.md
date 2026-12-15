---
sidebar_position: 3.5
---

# Inventaire TLS

Cette page liste chaque connexion qu'OIBus accepte ou ouvre, et la façon dont chacune est sécurisée : les versions de
TLS et les suites de chiffrement qu'elle autorise, la façon dont elle valide le certificat de l'autre partie, et ce
qu'un utilisateur peut modifier. Elle est destinée à l'évaluation de la sécurité d'une installation d'OIBus ; la page
[Sécurité d'OIBus](./oibus-security.md) décrit les fonctionnalités de sécurité elles-mêmes.

## Valeurs par défaut de Node.js {#defaults-of-nodejs}

OIBus s'exécute sur Node.js 26, avec OpenSSL 3.5. OIBus ne fixe aucune version de TLS ni aucune suite de chiffrement
sur ses serveurs et ses clients : chacun utilise les valeurs par défaut de Node.js, sauf indication contraire des
tableaux.

| Paramètre                     | Valeur par défaut de Node.js 26                                                                                                                                                                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Versions de TLS               | TLS 1.2 et TLS 1.3. TLS 1.0 et TLS 1.1 sont refusés, par les serveurs comme par les clients.                                                                                                                                                                                                           |
| Suites de chiffrement TLS 1.3 | `TLS_AES_256_GCM_SHA384`, `TLS_CHACHA20_POLY1305_SHA256`, `TLS_AES_128_GCM_SHA256`                                                                                                                                                                                                                     |
| Suites de chiffrement TLS 1.2 | ECDHE avec AES-GCM ou ChaCha20-Poly1305 d'abord, puis ECDHE avec AES-CBC (SHA-256, SHA-384 et SHA-1), et l'échange de clés RSA avec AES-GCM ou AES-CBC. Aucune suite RC4, DES, 3DES, MD5, export, anonyme ou NULL.                                                                                     |
| Validation du certificat      | Activée : la chaîne de certificats, sa période de validité et le nom d'hôte sont vérifiés                                                                                                                                                                                                              |
| Autorités de certification    | Les autorités de certification fournies avec Node.js (la liste de Mozilla). Le magasin de certificats du système d'exploitation n'est **pas** lu : importez une autorité de certification interne dans le [magasin de certificats](../engine/certificates.md#importing-a-trusted-certificate) d'OIBus. |

Ces valeurs par défaut ne peuvent être abaissées que depuis l'extérieur d'OIBus, par des options de Node.js (comme
`--tls-min-v1.0` dans la variable d'environnement `NODE_OPTIONS`) ou par la configuration OpenSSL de l'hôte. OIBus ne
les fixe jamais.

## Serveurs {#servers}

| Composant                                                         | Versions de TLS      | Suites de chiffrement | Certificat client | Remarques                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------- | -------------------- | --------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Serveur web](../engine/engine-settings.mdx#https) (port 2223)    | Par défaut (Node.js) | Par défaut (Node.js)  | Non demandé       | HTTPS par défaut pour un nouvel OIBus, avec un certificat auto-signé (RSA 2048) généré à son premier démarrage ; un OIBus mis à jour depuis une version antérieure à 4.0 continue de servir en HTTP. Sert en HTTP tant que son certificat ne peut pas être chargé, pour que ses paramètres restent accessibles. Pas d'en-tête `Strict-Transport-Security`. [Avertissements](./oibus-security.md#security-warnings) pour HTTP et les certificats auto-signés. |
| [Serveur proxy](../engine/engine-settings.mdx#proxy-server-https) | Par défaut (Node.js) | Par défaut (Node.js)  | Non demandé       | HTTP par défaut, HTTPS avec un certificat du magasin. Ne démarre pas tant que son certificat ne peut pas être chargé. Les tunnels `CONNECT` qu'il ouvre transportent le TLS de ses clients de bout en bout ; les requêtes `https://` qu'il transmet lui-même sont validées avec les valeurs par défaut de Node.js. [Avertissements](./oibus-security.md#security-warnings) pour HTTP et les certificats auto-signés.                                         |

Les deux serveurs acceptent tout certificat du magasin avec sa clé privée (RSA ou EC).

## Clients TLS {#tls-clients}

Les connecteurs de ce tableau valident le certificat de leur serveur avec un paramètre **Validation du certificat
serveur** : **Standard** (les autorités fournies avec Node.js) ou **Certificat approuvé**, une autorité de
certification ou le certificat du serveur lui-même, sélectionné dans le magasin de certificats. Un certificat révoqué
dans le magasin est refusé quelle que soit la validation. La validation du certificat ne peut pas être désactivée. Voir
[Identité du serveur](./oibus-security.md#server-identity).

| Composant                                                                | Versions de TLS      | Suites de chiffrement | Validation par défaut | Remarques                                                                                                                                                                             |
| ------------------------------------------------------------------------ | -------------------- | --------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enregistrement auprès d'OIAnalytics, et export des logs vers OIAnalytics | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS avec un hôte `https://` uniquement : un hôte `http://` est accepté, sans TLS.                                                                                                     |
| South et North OIAnalytics                                               | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | Utilisent la validation de l'enregistrement lorsqu'ils se connectent par lui.                                                                                                         |
| South et North REST                                                      | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS avec un endpoint `https://` uniquement.                                                                                                                                           |
| South et North MQTT                                                      | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS avec `mqtts://`, `tls://` et `wss://` uniquement. Le certificat client et sa clé, pour l'authentification par certificat, sont lus depuis des fichiers, et non depuis le magasin. |
| South PostgreSQL                                                         | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS uniquement lorsque **SSL** est activé ; il est désactivé par défaut.                                                                                                              |
| Proxies des connecteurs et de l'enregistrement                           | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS avec un proxy `https://` uniquement, avec sa propre **Validation du certificat du proxy**. Voir [Proxy HTTPS](./oibus-security.md#https-proxy).                                   |
| Proxy amont du serveur proxy                                             | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS avec un proxy amont `https://` uniquement.                                                                                                                                        |

## Autres clients {#other-clients}

Ces clients utilisent TLS avec la validation standard de leur bibliothèque, ou avec leurs propres paramètres.

| Composant                 | Versions de TLS        | Suites de chiffrement  | Validation du certificat                                                 | Remarques                                                                                                                                                                                                                                                                     |
| ------------------------- | ---------------------- | ---------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| South MSSQL               | Par défaut (Node.js)   | Par défaut (Node.js)   | Activée, sauf si **Faire confiance au certificat du serveur** est activé | TLS uniquement lorsque **Utiliser le chiffrement** est activé ; il est désactivé par défaut, et l'authentification traverse alors elle aussi le réseau sans TLS. **Faire confiance au certificat du serveur** accepte tout certificat. Pas de certificat approuvé du magasin. |
| South MySQL / MariaDB     | Pas de TLS             | –                      | –                                                                        | Le connecteur ne propose pas TLS : les identifiants et les données traversent le réseau en clair.                                                                                                                                                                             |
| South Oracle              | Pas de TLS             | –                      | –                                                                        | Le connecteur ne propose pas TLS (TCPS).                                                                                                                                                                                                                                      |
| South MongoDB             | Par défaut (Node.js)   | Par défaut (Node.js)   | Activée lorsque TLS est utilisé                                          | TLS et sa validation sont définis dans la chaîne de connexion (`tls=true`, `tlsCAFile`, ...) : ses options peuvent aussi désactiver la validation (`tlsAllowInvalidCertificates`, `tlsInsecure`).                                                                             |
| South ODBC, South OLE DB  | Définies par le pilote | Définies par le pilote | Définie par le pilote                                                    | Définies dans la chaîne de connexion et dans la configuration du pilote (par exemple `Encrypt` et `TrustServerCertificate`).                                                                                                                                                  |
| South InfluxDB            | Par défaut (Node.js)   | Par défaut (Node.js)   | Standard                                                                 | TLS avec le protocole `https` (v1) ou une URL `https://` (v2, v3) uniquement ; `http` par défaut. Pas de certificat approuvé du magasin.                                                                                                                                      |
| North Amazon S3           | Par défaut (Node.js)   | Par défaut (Node.js)   | Standard                                                                 | Toujours HTTPS vers les endpoints d'AWS.                                                                                                                                                                                                                                      |
| North Azure Blob          | Par défaut (Node.js)   | Par défaut (Node.js)   | Standard                                                                 | HTTPS vers Azure ; une **URL personnalisée** peut être une URL `http://`.                                                                                                                                                                                                     |
| North Azure Data Explorer | Par défaut (Node.js)   | Par défaut (Node.js)   | Standard                                                                 | HTTPS vers l'URL du cluster.                                                                                                                                                                                                                                                  |
| Export des logs vers Loki | Par défaut (Node.js)   | Par défaut (Node.js)   | Standard                                                                 | TLS avec une adresse `https://` uniquement. Pas de certificat approuvé du magasin.                                                                                                                                                                                            |
| Export des logs Syslog    | Pas de TLS             | –                      | –                                                                        | UDP ou TCP, sans TLS.                                                                                                                                                                                                                                                         |
| South FTP                 | Pas de TLS             | –                      | –                                                                        | FTP simple uniquement (pas de FTPS) : les identifiants et les fichiers traversent le réseau en clair.                                                                                                                                                                         |

## SSH {#ssh}

| Composant           | Algorithmes                                                                                                                                                                                                                                            | Identité du serveur                                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| South et North SFTP | Valeurs par défaut de la bibliothèque `ssh2` : échange de clés avec Curve25519, ECDH ou les groupes Diffie-Hellman 14 à 18 (SHA-2) ; AES-GCM, ChaCha20-Poly1305 ou AES-CTR ; HMAC-SHA2 ou HMAC-SHA1. Clés d'hôte Ed25519, ECDSA, RSA (SHA-2 ou SHA-1). | La clé d'hôte doit être la **Clé d'hôte approuvée** sélectionnée dans le magasin : le connecteur refuse toute autre clé avant d'envoyer ses identifiants. Cette vérification ne peut pas être désactivée. |

## OPC UA {#opc-ua}

Les connecteurs South et North OPC UA sécurisent leur canal avec les modes et les politiques de sécurité d'OPC UA, et
non avec TLS.

| Paramètre             | Valeurs proposées                                                                                            | Par défaut |
| --------------------- | ------------------------------------------------------------------------------------------------------------ | ---------- |
| Mode de sécurité      | `Aucun`, `Signer`, `Signer et chiffrer`                                                                      | `Aucun`    |
| Politique de sécurité | `Aucune`, `Basic256`, `Basic128Rsa15`, `Basic256Sha256`, `Aes128_Sha256_RsaOaep`, `Aes256_Sha256_RsaPss`     | `Aucune`   |
| Certificat client     | Un certificat du magasin avec une clé RSA, ou un certificat généré en mémoire lorsqu'aucun n'est sélectionné | –          |

- Avec le mode de sécurité `Aucun`, rien n'est signé ni chiffré, et le certificat du serveur n'est pas vérifié. Un mot
  de passe n'est protégé que si la politique de jeton utilisateur du serveur le chiffre.
- Avec `Signer` ou `Signer et chiffrer`, le certificat du serveur doit être le **Certificat serveur approuvé**
  sélectionné dans le magasin, ou être émis par lui : le connecteur refuse tout autre serveur. Voir
  [Identité du serveur](./oibus-security.md#server-identity).
- `Basic256` et `Basic128Rsa15` sont dépréciées par l'OPC Foundation (SHA-1, RSA PKCS #1 v1.5), et marquées comme
  obsolètes dans les paramètres. Elles ne sont conservées que pour les serveurs qui ne proposent aucune autre politique :
  préférez `Basic256Sha256`, `Aes128_Sha256_RsaOaep` ou `Aes256_Sha256_RsaPss`.
- OIBus 4.0 a supprimé les politiques que node-opcua ne prend pas en charge (`Basic128`, `Basic192`, `Basic192Rsa15`,
  `Basic256Rsa15`, `PubSub_Aes128_CTR`, `PubSub_Aes256_CTR`) : les connecteurs et les requêtes d'historique qui les
  utilisent passent à `Basic256Sha256` lors de la mise à jour d'OIBus.

## Connexions sans chiffrement {#connections-without-encryption}

Ces connecteurs utilisent des protocoles industriels qu'OIBus ne sécurise pas : gardez-les sur un réseau segmenté.

- South Modbus et North Modbus (Modbus TCP, sans Modbus/TCP Security)
- South S7, South ADS, South BACnet, South EtherNet/IP
- South OPC (OPC Classic, par DCOM sous Windows) et South PI (par le PI AF SDK sous Windows) : sécurisés par Windows et
  par ces produits

## Recommandations de durcissement {#hardening-recommendations}

- Servez le serveur web en HTTPS, avec un certificat émis par une autorité de certification reconnue par vos
  navigateurs, et activez HTTPS sur le serveur proxy.
- Utilisez TLS partout où le connecteur le propose : URL `https://`, `mqtts://` ou `wss://`, **Utiliser le
  chiffrement** sur MSSQL, **SSL** sur PostgreSQL, un hôte OIAnalytics, une adresse Loki et un proxy en `https://`.
- Laissez **Faire confiance au certificat du serveur** du connecteur MSSQL désactivé, et ne désactivez pas la
  validation dans les chaînes de connexion de MongoDB, ODBC et OLE DB.
- Validez les serveurs internes avec un **Certificat approuvé** du magasin plutôt que de leur faire confiance par
  d'autres moyens.
- Utilisez le mode de sécurité OPC UA `Signer et chiffrer` avec `Basic256Sha256` ou une politique plus récente.
- Ne définissez pas d'options de Node.js abaissant les versions de TLS ou les suites de chiffrement (`NODE_OPTIONS`).
- Gardez les connexions qui ne peuvent pas être chiffrées (MySQL, MariaDB, Oracle, FTP, syslog et les protocoles
  industriels) sur un réseau segmenté, ou derrière un VPN ou un tunnel chiffré.
