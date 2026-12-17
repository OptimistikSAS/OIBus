# OPC UA®

Le **connecteur North OPC UA®** permet à OIBus d'**écrire des données vers des serveurs OPC UA**, ce qui permet une
intégration transparente avec les systèmes industriels, les automates (PLC) et d'autres appareils compatibles OPC UA.
Contrairement au [connecteur South OPC UA](../south-connectors/opcua.mdx) qui lit des données depuis des serveurs OPC
UA, ce connecteur North **envoie des données** depuis OIBus vers des serveurs OPC UA.

**Exemples de cas d'usage**

- **Contrôle de processus** : écrire des consignes vers les automates
- **Gestion de la configuration** : mettre à jour les paramètres des appareils depuis des systèmes centralisés

## Paramètres spécifiques {#specific-settings}

### Configuration de la connexion {#connection-configuration}

| Paramètre                            | Description                                                                                                            | Exemple de valeur          |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| **URL**                              | URL du serveur OPC UA.                                                                                                 | `opc.tcp://localhost:4840` |
| **Maintenir la session active**      | Interroger régulièrement le serveur afin qu'il ne supprime pas la session lorsqu'elle est inactive. Activé par défaut. | Activé/Désactivé           |
| **Délai de connexion**               | Temps maximal en millisecondes pour se connecter au serveur : connexion TCP, canal sécurisé et création de la session. | `15000`                    |
| **Délai d'écriture**                 | Temps maximal en millisecondes d'attente de la réponse à une requête de lecture ou d'écriture.                         | `15000`                    |
| **Intervalle de nouvelle tentative** | Délai entre les tentatives (en millisecondes). Par défaut : `10000`.                                                   | `10000`                    |

### Paramètres de sécurité {#security-settings}

| Paramètre                       | Description                                                                                                                                                                                                                                                                                                                                                   | Exemple de valeur                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **Mode de sécurité**            | Mode de sécurité de la connexion, `Signer et chiffrer` pour un nouveau connecteur.                                                                                                                                                                                                                                                                            | `Aucun`, `Signer`, `Signer et chiffrer`               |
| **Politique de sécurité**       | Politique de sécurité de la connexion, `Basic256-SHA256` pour un nouveau connecteur. Affichée uniquement lorsque **Mode de sécurité** est `Signer` ou `Signer et chiffrer` — non utilisée lorsque Mode de sécurité est `Aucun`. Voir la remarque ci-dessous pour la liste complète.                                                                           | `Aucune`, `Basic256-SHA256`, `AES128-SHA256-RSA-OAEP` |
| **Certificat**                  | Certificat d'OIBus présenté au serveur, sélectionné dans le [magasin de certificats](../engine/certificates.md). Affiché, et à sélectionner, uniquement lorsque **Mode de sécurité** est `Signer` ou `Signer et chiffrer`. Le serveur doit lui faire confiance : voir [Certificat de communication](../south-connectors/opcua.mdx#communication-certificate). | `OIBus OPC UA`                                        |
| **Certificat serveur approuvé** | Certificat du [magasin de certificats](../engine/certificates.md#importing-a-trusted-certificate) avec lequel OIBus valide le certificat du serveur : une autorité de certification, ou le certificat du serveur lui-même. Affiché uniquement lorsque **Mode de sécurité** est `Signer` ou `Signer et chiffrer`.                                              | `Serveur OPC UA`                                      |

Gardez `Signer et chiffrer` et une politique récente, sauf si le serveur ne les propose pas.

:::warning Mode de sécurité Aucun

Avec le mode de sécurité `Aucun`, les messages ne sont ni signés ni chiffrés, et OIBus n'authentifie pas le serveur :
n'importe qui sur le réseau peut lire et modifier les données, et se faire passer pour le serveur. Un mot de passe envoyé
par l'authentification **Basic** n'est protégé que si la politique de jeton utilisateur du serveur le chiffre. OIBus en
avertit dans le formulaire, dans ses journaux lorsque le connecteur se connecte, et sur la page d'accueil (voir
[Avertissements de sécurité](../advanced/oibus-security.md#security-warnings)).

:::

:::note Valeurs de la politique de sécurité

| Valeur                 | Description                                                                                                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Aucune                 | Aucune sécurité. Les données sont transmises non chiffrées, sans authentification des messages.                                                                                                             |
| Basic256               | ⚠️ **Obsolète.** Chiffrement AES-256, signature HMAC-SHA1. À éviter — SHA-1 est cryptographiquement faible.                                                                                                 |
| Basic128-RSA15         | ⚠️ **Obsolète.** Chiffrement AES-128, signature HMAC-SHA1, remplissage RSA PKCS#1 v1.5. À éviter — SHA-1 et RSA-1.5 sont tous deux faibles.                                                                 |
| Basic256-SHA256        | Chiffrement AES-256, signature HMAC-SHA256, remplissage RSA-OAEP. **Recommandé** pour la plupart des déploiements.                                                                                          |
| AES128-SHA256-RSA-OAEP | Chiffrement AES-128, signature SHA-256, remplissage RSA-OAEP. Standard moderne (OPC UA Part 2 rev. 1.05).                                                                                                   |
| AES256-SHA256-RSA-PSS  | Chiffrement AES-256, signature HMAC-SHA256, signatures RSA-PSS, remplissage RSA-OAEP-SHA256. La politique RSA la plus robuste (OPC UA Part 7 rev. 1.04) : à utiliser lorsque le serveur la prend en charge. |

OIBus avertit des politiques obsolètes comme du mode de sécurité `Aucun` : n'en gardez une que pour un serveur qui n'en
propose pas d'autre.

:::

En mode `Sign` ou `Sign and encrypt`, OIBus vérifie aussi le certificat du serveur, et ne se connecte qu'à un serveur
dont le certificat est validé avec le **Certificat serveur approuvé** : voir
[Certificat du serveur](../south-connectors/opcua.mdx#server-certificate) et
[Identité des serveurs](../advanced/oibus-security.md#server-identity).

### Authentification {#authentication}

| Paramètre                  | Description                                                                                                                                                   | Exemple de valeur                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| **Authentification**       | Méthode d'authentification.                                                                                                                                   | `Aucune`, `Nom d'utilisateur/Mot de passe`, `Certificat` |
| **Nom d'utilisateur**      | Nom d'utilisateur pour l'authentification par nom d'utilisateur/mot de passe.                                                                                 | `opc_user`                                               |
| **Mot de passe**           | Mot de passe pour l'authentification par nom d'utilisateur/mot de passe.                                                                                      | `••••••••`                                               |
| **Certificat utilisateur** | Certificat identifiant l'utilisateur, sélectionné dans le [magasin de certificats](../engine/certificates.md). Requis pour l'authentification par certificat. | `OIBus user`                                             |
