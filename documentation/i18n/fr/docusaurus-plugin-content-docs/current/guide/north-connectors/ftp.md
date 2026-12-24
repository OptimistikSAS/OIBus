# FTP

Le **connecteur North FTP** téléverse des fichiers vers un **serveur FTP**, en FTPS (FTP avec TLS) ou en FTP simple. Si le serveur
propose aussi SFTP, préférez le connecteur [SFTP](./sftp.md).

## Paramètres spécifiques {#specific-settings}

| Paramètre | Description                                | Exemple de valeur |
| --------- | ------------------------------------------ | ----------------- |
| **Hôte**  | Adresse IP ou nom d'hôte du serveur FTP.   | `192.168.1.100`   |
| **Port**  | Port pour la connexion. Par défaut : `21`. | `21`              |

### Chiffrement {#encryption}

| Paramètre                        | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Exemple de valeur |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Chiffrement                      | **FTPS explicite (AUTH TLS)** : OIBus se connecte au port FTP et demande au serveur de passer en TLS (`AUTH TLS`) avant de s'authentifier. **FTPS implicite** : la connexion utilise TLS dès son début, généralement sur le port `990`. **Aucun (FTP en clair)** : le nom d'utilisateur, le mot de passe et les fichiers traversent le réseau en clair. Par défaut : `FTPS explicite (AUTH TLS)`.                                                                       | `FTPS explicite`  |
| Validation du certificat serveur | Avec FTPS. **Standard** : le certificat du serveur est validé comme le fait un navigateur, avec les autorités de certification publiques. **Certificat approuvé** : il est validé avec un certificat du [magasin de certificats](../security/certificates.md#importing-a-trusted-certificate) d'OIBus : une autorité de certification, avec laquelle le certificat et le nom d'hôte sont validés, ou le certificat du serveur lui-même, qui doit correspondre exactement. | Standard          |
| Certificat approuvé              | Avec la validation **Certificat approuvé**, le certificat approuvé par OIBus. Importez une autorité de certification interne ou un certificat serveur auto-signé depuis le sélecteur, ou approuvez le certificat présenté par le serveur depuis le test de connexion.                                                                                                                                                                                                   | `Mon AC`          |

Avec FTPS, les transferts sont chiffrés eux aussi : chaque connexion de données reprend la session TLS de la connexion de contrôle, comme l'exigent la plupart des serveurs FTPS. Le FTPS explicite est la méthode standard : préférez-le quand le serveur propose les deux. Un serveur refusant `AUTH TLS` ne propose pas le FTPS explicite : le test de connexion l'indique. Ne gardez **Aucun** que pour un serveur sans TLS, sur un réseau de confiance.

### Authentification {#authentication}

| Paramètre         | Description                                                                                           | Exemple de valeur           |
| ----------------- | ----------------------------------------------------------------------------------------------------- | --------------------------- |
| Authentification  | Type d'authentification : `None` (connexion anonyme, en tant que `anonymous`) ou `Username/Password`. | `None`, `Username/Password` |
| Nom d'utilisateur | Nom d'utilisateur pour l'authentification au serveur FTP (avec Username/Password).                    | `ftp_user`                  |
| Mot de passe      | Mot de passe pour l'authentification au serveur FTP (avec Username/Password).                         | `••••••••`                  |

### Configuration des fichiers {#file-configuration}

| Paramètre           | Description                                                                                          | Exemple de valeur |
| ------------------- | ---------------------------------------------------------------------------------------------------- | ----------------- |
| **Dossier distant** | Dossier existant du serveur FTP où les fichiers sont stockés, dans lequel l'utilisateur peut écrire. | `/data/oibus`     |

Les fichiers sont écrits avec le nom donné par leur transformateur, sans leur sous-dossier : le **Nom du fichier** des
transformateurs [Fichier](../data-flow/transformers.mdx#file-from-file)
et [Fichier](../data-flow/transformers.mdx#file-from-records) (par exemple `@SourceFilename-@CurrentDate@SourceExtension`).
Un fichier du même nom est remplacé.

Un fichier est envoyé sous un nom temporaire, finissant par `.tmp`, et ne prend son nom définitif qu'une fois complet. Une
application qui lit ce dossier doit ignorer les fichiers `.tmp` : il peut en rester un quand la connexion est perdue, jusqu'à ce que
le fichier soit envoyé à nouveau. L'utilisateur doit avoir le droit de renommer les fichiers du dossier et, pour remplacer un
fichier, de les supprimer.

Certains serveurs refusent de renommer un fichier avec le nom d'un fichier existant. Le fichier existant est alors d'abord renommé,
avec un nom finissant aussi par `.tmp`, puis supprimé une fois le nouveau en place. S'il ne peut pas être supprimé, il reste sous ce
nom, avec un avertissement dans les logs.

## Erreurs {#errors}

- Tant que le serveur est injoignable, refuse l'authentification ou ne peut pas stocker le fichier pour le moment (une réponse
  commençant par `4`), le fichier reste dans le cache et est envoyé à nouveau.
- Quand le serveur refuse le fichier (une réponse commençant par `5` : dossier absent, droits manquants...), il est envoyé à nouveau
  autant de fois que défini dans la [gestion des erreurs](./common-settings.md#errors) du connecteur, puis déplacé dans le dossier
  d'erreurs.
