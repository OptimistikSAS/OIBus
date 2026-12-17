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
sur ses clients : chacun utilise les valeurs par défaut de Node.js, sauf indication contraire du tableau. Ses
[serveurs](#servers) fixent les leurs.

| Paramètre                     | Valeur par défaut de Node.js 26                                                                                                                                                                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Versions de TLS               | TLS 1.2 et TLS 1.3. TLS 1.0 et TLS 1.1 sont refusés, par les serveurs comme par les clients.                                                                                                                                                                                                           |
| Suites de chiffrement TLS 1.3 | `TLS_AES_256_GCM_SHA384`, `TLS_CHACHA20_POLY1305_SHA256`, `TLS_AES_128_GCM_SHA256`                                                                                                                                                                                                                     |
| Suites de chiffrement TLS 1.2 | ECDHE avec AES-GCM ou ChaCha20-Poly1305 d'abord, puis ECDHE avec AES-CBC (SHA-256, SHA-384 et SHA-1), et l'échange de clés RSA avec AES-GCM ou AES-CBC. Aucune suite RC4, DES, 3DES, MD5, export, anonyme ou NULL.                                                                                     |
| Validation du certificat      | Activée : la chaîne de certificats, sa période de validité et le nom d'hôte sont vérifiés                                                                                                                                                                                                              |
| Autorités de certification    | Les autorités de certification fournies avec Node.js (la liste de Mozilla). Le magasin de certificats du système d'exploitation n'est **pas** lu : importez une autorité de certification interne dans le [magasin de certificats](../engine/certificates.md#importing-a-trusted-certificate) d'OIBus. |

Ces valeurs par défaut ne peuvent être abaissées que depuis l'extérieur d'OIBus, par des options de Node.js (comme
`--tls-min-v1.0` dans la variable d'environnement `NODE_OPTIONS`) ou par la configuration OpenSSL de l'hôte. OIBus ne
les fixe jamais, et les serveurs d'OIBus gardent les leurs quelles qu'elles soient.

## Serveurs {#servers}

| Composant                                                         | Versions de TLS  | Suites de chiffrement   | Certificat client | Remarques                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------- | ---------------- | ----------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Serveur web](../engine/engine-settings.mdx#https) (port 2223)    | TLS 1.2, TLS 1.3 | ECDHE + AEAD uniquement | Non demandé       | HTTPS par défaut pour un nouvel OIBus, avec un certificat auto-signé (RSA 2048) généré à son premier démarrage ; un OIBus mis à jour depuis une version antérieure à 4.0 continue de servir en HTTP. Sert en HTTP tant que son certificat ne peut pas être chargé, pour que ses paramètres restent accessibles. [`Strict-Transport-Security`](../engine/engine-settings.mdx#strict-transport-security) lorsqu'il est activé (désactivé par défaut), avec un certificat non auto-signé uniquement. [Avertissements](./oibus-security.md#security-warnings) pour HTTP et les certificats auto-signés. |
| [Serveur proxy](../engine/engine-settings.mdx#proxy-server-https) | TLS 1.2, TLS 1.3 | ECDHE + AEAD uniquement | Non demandé       | HTTP par défaut, HTTPS avec un certificat du magasin. Ne démarre pas tant que son certificat ne peut pas être chargé. Les tunnels `CONNECT` qu'il ouvre transportent le TLS de ses clients de bout en bout ; les requêtes `https://` qu'il transmet lui-même sont validées avec les valeurs par défaut de Node.js. [Avertissements](./oibus-security.md#security-warnings) pour HTTP et les certificats auto-signés.                                                                                                                                                                                |

Les deux serveurs acceptent tout certificat du magasin avec sa clé privée (RSA ou EC). Quelles que soient les options de
Node.js, ils refusent TLS 1.0 et TLS 1.1 et, en TLS 1.2, n'acceptent que les suites avec confidentialité persistante
(ECDHE) et chiffrement authentifié, dans cet ordre : `ECDHE-ECDSA-AES128-GCM-SHA256`, `ECDHE-RSA-AES128-GCM-SHA256`,
`ECDHE-ECDSA-AES256-GCM-SHA384`, `ECDHE-RSA-AES256-GCM-SHA384`, `ECDHE-ECDSA-CHACHA20-POLY1305`,
`ECDHE-RSA-CHACHA20-POLY1305`. TLS 1.3 garde ses trois suites.

## Clients TLS {#tls-clients}

Les composants de ce tableau valident le certificat de leur serveur avec un paramètre **Validation du certificat
serveur** : **Standard** (les autorités fournies avec Node.js) ou **Certificat approuvé**, une autorité de
certification ou le certificat du serveur lui-même, sélectionné dans le magasin de certificats. Un certificat révoqué
dans le magasin est refusé quelle que soit la validation. Lorsque le certificat ne se valide pas, le test de connexion
l'affiche pour qu'il puisse être approuvé depuis le formulaire, et l'identité du serveur attend une revue sur la page
d'accueil. Voir [Identité du serveur](./oibus-security.md#server-identity).

| Composant                                                                | Versions de TLS      | Suites de chiffrement | Validation par défaut | Remarques                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------ | -------------------- | --------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enregistrement auprès d'OIAnalytics, et export des logs vers OIAnalytics | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS avec un hôte `https://` uniquement : un hôte `http://` est accepté, sans TLS, avec un [avertissement](./oibus-security.md#security-warnings). OIBus n'installe une mise à jour que depuis un OIAnalytics joint en `https://` avec son certificat validé.                                                                                                                                            |
| South et North OIAnalytics                                               | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | Utilisent la validation de l'enregistrement lorsqu'ils se connectent par lui.                                                                                                                                                                                                                                                                                                                           |
| South et North REST                                                      | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS avec un endpoint `https://` uniquement. [Avertissement](./oibus-security.md#credentials-sent-in-clear) pour des identifiants envoyés à un hôte `http://`.                                                                                                                                                                                                                                           |
| South et North MQTT                                                      | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS avec `mqtts://`, `tls://` et `wss://` uniquement. [Avertissement](./oibus-security.md#credentials-sent-in-clear) pour des identifiants envoyés sans TLS. Le certificat client de l'authentification par certificat, et sa clé privée, proviennent du magasin de certificats (usage authentification client, révocable).                                                                             |
| South PostgreSQL                                                         | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS uniquement lorsque **SSL** est activé ; il est désactivé par défaut.                                                                                                                                                                                                                                                                                                                                |
| South MSSQL                                                              | TLS 1.2              | Par défaut (Node.js)  | Standard              | **Utiliser le chiffrement** est activé par défaut pour un nouveau connecteur ; sans lui, l'authentification traverse elle aussi le réseau en clair. Une troisième validation, **Aucune validation**, signalée comme non sécurisée, accepte tout certificat : les connecteurs qui faisaient confiance au certificat du serveur avant la 4.0 l'utilisent. TDS 8 (chiffrement `strict`) n'est pas utilisé. |
| South MySQL / MariaDB                                                    | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | **SSL** est activé par défaut pour un nouveau connecteur, et désactivé pour les connecteurs créés avant la 4.0.                                                                                                                                                                                                                                                                                         |
| South Oracle                                                             | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | **SSL (TCPS)** est désactivé par défaut : le listener de la base de données doit être configuré pour cela. En mode thick, l'Oracle Client valide le certificat avec son propre wallet, et ces paramètres ne s'appliquent pas.                                                                                                                                                                           |
| South FTP                                                                | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | **Chiffrement** : FTPS explicite (`AUTH TLS`), FTPS implicite ou aucun. FTPS explicite par défaut pour un nouveau connecteur ; les connecteurs créés avant la 4.0 gardent le FTP simple. Les connexions de données sont chiffrées elles aussi, en réutilisant la session TLS de la connexion de contrôle.                                                                                               |
| South InfluxDB                                                           | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS avec le protocole `https` (v1) ou une URL `https://` (v2, v3) uniquement ; `http` par défaut. [Avertissement](./oibus-security.md#credentials-sent-in-clear) pour des identifiants envoyés sans TLS.                                                                                                                                                                                                |
| North Azure Blob                                                         | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | La validation s'applique à l'endpoint du stockage, celui d'Azure ou une **URL personnalisée** (Azure Stack Hub, Azurite, un endpoint privé). Une URL personnalisée peut être une URL `http://`, avec un [avertissement](./oibus-security.md#credentials-sent-in-clear) pour un jeton SAS envoyé en clair.                                                                                               |
| Export des logs vers Loki                                                | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS avec une adresse `https://` uniquement. Le test dans les paramètres des logs affiche un certificat qui ne se valide pas, pour qu'il puisse être approuvé : l'export lui-même s'exécute dans un worker thread et ne garde aucune identité à revoir. [Avertissement](./oibus-security.md#security-warnings) pour des identifiants envoyés à une adresse `http://`.                                    |
| Proxies des connecteurs et de l'enregistrement                           | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS avec un proxy `https://` uniquement, avec sa propre **Validation du certificat du proxy**. Voir [Proxy HTTPS](./oibus-security.md#https-proxy).                                                                                                                                                                                                                                                     |
| Proxy amont du serveur proxy                                             | Par défaut (Node.js) | Par défaut (Node.js)  | Standard              | TLS avec un proxy amont `https://` uniquement.                                                                                                                                                                                                                                                                                                                                                          |

## Autres clients {#other-clients}

Ces clients utilisent TLS avec la validation standard de leur bibliothèque, ou avec leurs propres paramètres.

| Composant                 | Versions de TLS        | Suites de chiffrement  | Validation du certificat        | Remarques                                                                                                                                                                                                                        |
| ------------------------- | ---------------------- | ---------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| South MongoDB             | Par défaut (Node.js)   | Par défaut (Node.js)   | Activée lorsque TLS est utilisé | TLS et sa validation sont définis dans la chaîne de connexion (`tls=true`, `tlsCAFile`, ...) : ses options peuvent aussi désactiver la validation (`tlsAllowInvalidCertificates`, `tlsInsecure`).                                |
| South ODBC, South OLE DB  | Définies par le pilote | Définies par le pilote | Définie par le pilote           | Définies dans la chaîne de connexion et dans la configuration du pilote (par exemple `Encrypt` et `TrustServerCertificate`).                                                                                                     |
| North Amazon S3           | Par défaut (Node.js)   | Par défaut (Node.js)   | Standard                        | Toujours HTTPS vers les endpoints d'AWS.                                                                                                                                                                                         |
| North Azure Data Explorer | Par défaut (Node.js)   | Par défaut (Node.js)   | Standard                        | HTTPS vers l'URL du cluster. Son ingestion en file d'attente envoie les données vers des URL de stockage que le cluster fournit, qu'aucun paramètre d'OIBus n'atteint : un certificat approuvé du magasin ne les couvrirait pas. |
| Export des logs Syslog    | Pas de TLS             | –                      | –                               | UDP ou TCP, sans TLS.                                                                                                                                                                                                            |

## SSH {#ssh}

| Composant           | Algorithmes                                                                                                                                                                                                                                            | Identité du serveur                                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| South et North SFTP | Valeurs par défaut de la bibliothèque `ssh2` : échange de clés avec Curve25519, ECDH ou les groupes Diffie-Hellman 14 à 18 (SHA-2) ; AES-GCM, ChaCha20-Poly1305 ou AES-CTR ; HMAC-SHA2 ou HMAC-SHA1. Clés d'hôte Ed25519, ECDSA, RSA (SHA-2 ou SHA-1). | La clé d'hôte doit être la **Clé d'hôte approuvée** sélectionnée dans le magasin : le connecteur refuse toute autre clé avant d'envoyer ses identifiants. Cette vérification ne peut pas être désactivée. |

## OPC UA {#opc-ua}

Les connecteurs South et North OPC UA sécurisent leur canal avec les modes et les politiques de sécurité d'OPC UA, et
non avec TLS.

| Paramètre             | Valeurs proposées                                                                                                                                                                                     | Par défaut pour un nouveau connecteur |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Mode de sécurité      | `Aucun`, `Signer`, `Signer et chiffrer`                                                                                                                                                               | `Signer et chiffrer`                  |
| Politique de sécurité | `Aucune`, `Basic256`, `Basic128Rsa15`, `Basic256Sha256`, `Aes128_Sha256_RsaOaep`, `Aes256_Sha256_RsaPss`                                                                                              | `Basic256Sha256`                      |
| Certificat            | Un certificat du magasin avec une clé RSA, présenté par OIBus au serveur. À sélectionner avec `Signer` et `Signer et chiffrer` ; sinon un certificat généré en mémoire, qui change à chaque démarrage | –                                     |

- Les connecteurs créés avant la 4.0 gardent leur mode et leur politique de sécurité.
- Avec le mode de sécurité `Aucun`, rien n'est signé ni chiffré, et le certificat du serveur n'est pas vérifié. Un mot
  de passe n'est protégé que si la politique de jeton utilisateur du serveur le chiffre. OIBus
  [en avertit](./oibus-security.md#security-warnings) dans le formulaire, dans les logs et sur la page d'accueil.
- Avec `Signer` ou `Signer et chiffrer`, le certificat du serveur doit être le **Certificat serveur approuvé**
  sélectionné dans le magasin, ou être émis par lui : le connecteur refuse tout autre serveur. Voir
  [Identité du serveur](./oibus-security.md#server-identity).
- `Basic256` et `Basic128Rsa15` sont dépréciées par l'OPC Foundation (SHA-1, RSA PKCS #1 v1.5), et OIBus en avertit
  comme du mode de sécurité `Aucun`. Elles ne sont conservées que pour les serveurs qui ne proposent aucune autre
  politique : préférez `Basic256Sha256`, `Aes128_Sha256_RsaOaep` ou `Aes256_Sha256_RsaPss`.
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
  navigateurs, et activez HTTPS sur le serveur proxy. Envoyez ensuite **Strict-Transport-Security**, sauf si d'autres
  services partagent le nom d'hôte d'OIBus en HTTP.
- Utilisez TLS partout où le connecteur le propose : URL `https://`, `mqtts://` ou `wss://`, **Utiliser le
  chiffrement** sur MSSQL, **SSL** sur PostgreSQL, MySQL et Oracle, FTPS sur FTP, un hôte OIAnalytics, une adresse Loki
  et un proxy en `https://`.
- Validez les serveurs internes avec un **Certificat approuvé** du magasin plutôt que de leur faire confiance par
  d'autres moyens, et remplacez **Aucune validation** sur les connecteurs MSSQL qui l'utilisent encore.
- Ne désactivez pas la validation dans les chaînes de connexion de MongoDB, ODBC et OLE DB.
- Utilisez le mode de sécurité OPC UA `Signer et chiffrer` avec `Basic256Sha256` ou une politique plus récente, et
  sélectionnez le certificat qu'OIBus présente au serveur.
- Ne définissez pas d'options de Node.js abaissant les versions de TLS ou les suites de chiffrement (`NODE_OPTIONS`).
- Gardez les connexions qui ne peuvent pas être chiffrées (syslog et les protocoles industriels) sur un réseau segmenté,
  ou derrière un VPN ou un tunnel chiffré.
