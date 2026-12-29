---
sidebar_position: 5
---

# Certificats

Le magasin de certificats (la carte **Magasin de certificats** dans les paramètres généraux de la page **Moteur**) contient les certificats qu'OIBus présente, avec
leur clé privée, ainsi que les certificats et les clés d'hôte SSH qu'il approuve pour valider l'identité des serveurs
auxquels il se connecte. Les connecteurs, les requêtes d'historique, le serveur web (HTTPS) et l'enregistrement auprès
d'OIAnalytics y sélectionnent leurs certificats.

## Usages {#purposes}

Chaque entrée du magasin a un ou plusieurs usages, qui déterminent où elle peut être sélectionnée :

| Usage                        | Affiché à l'ajout comme                                   | Entrées                                                                                                       | Sélectionnée par                                                                                                                                                                                                |
| ---------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Confiance**                | **Approuver un serveur ou une autorité de certification** | Une autorité de certification, le certificat d'un serveur ou la clé d'hôte d'un serveur SSH, sans clé privée. | Le **Certificat approuvé** des connecteurs TLS et de l'enregistrement, le **Certificat serveur approuvé** des connecteurs OPC UA, la **Clé d'hôte approuvée** des connecteurs SFTP.                             |
| **Authentification serveur** | **OIBus en tant que serveur**                             | Un certificat avec sa clé privée, présenté par OIBus aux clients qui s'y connectent.                          | Le [serveur web](../administration/engine-settings.mdx#https) (HTTPS).                                                                                                                                          |
| **Authentification client**  | **OIBus en tant que client**                              | Un certificat avec sa clé privée, présenté par OIBus aux serveurs auxquels il se connecte.                    | Le **Certificat** et le **Certificat utilisateur** des connecteurs OPC UA, le **Certificat client** des connecteurs MQTT, l'authentification par certificat des connecteurs OIAnalytics et Azure Data Explorer. |

Un certificat avec sa clé privée peut avoir à la fois les usages authentification serveur et authentification client,
jamais l'usage confiance ; un certificat ou une clé d'hôte approuvés n'ont que l'usage confiance. Les usages d'un
certificat avec sa clé privée se modifient depuis sa boîte de dialogue de modification, sauf si quelque chose le
sélectionne encore pour un usage qu'il perdrait.

Un champ de certificat ne propose que les entrées de son usage (et de son format : un connecteur SFTP ne propose que des
clés d'hôte SSH). À l'enregistrement, OIBus refuse un connecteur, une requête d'historique, le serveur web ou
l'enregistrement qui sélectionne un certificat inexistant, révoqué, ou qui n'a pas l'usage (ou le format) de son champ.

## Page du magasin {#store-page}

La page du magasin liste les entrées avec leur type (paire de clés, autorité de certification, certificat de serveur ou
clé d'hôte SSH), leurs usages, leur expiration et leurs utilisations. Elles peuvent être recherchées par nom, sujet,
émetteur ou empreinte, filtrées par usage, format (certificat X.509 ou clé d'hôte SSH), statut (actif ou révoqué),
[validité](#validity), utilisation (utilisé ou inutilisé) et type de clé, et triées par nom, par expiration ou par date de
modification. Les
filtres sont conservés dans l'adresse de la page, pour qu'une vue filtrée puisse être mise en favori ou partagée.

Sélectionner une entrée affiche son détail : sujet et émetteur, noms alternatifs du sujet, empreinte SHA-256, chaîne de
certificats, les connecteurs et requêtes d'historique qui l'utilisent, et qui l'a créée, modifiée ou révoquée, et quand.
Le bouton **Modifier** du détail permet de la modifier.

Sous le magasin, une liste repliée affiche les
[autorités de certification de Node.js et du système d'exploitation](#certification-authorities), qu'OIBus peut
seulement révoquer.

## Ajouter un certificat {#adding-a-certificate}

Cliquez sur **Ajouter**, choisissez à quoi sert le certificat (son [usage](#purposes)), puis comment l'ajouter :

| Usage                                                     | Méthodes                                                                                                                                                       |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Approuver un serveur ou une autorité de certification** | [Importer un certificat approuvé](#importing-a-trusted-certificate), ou [ajouter une clé d'hôte SSH](#adding-an-ssh-host-key).                                 |
| **OIBus en tant que serveur**                             | [Générer un certificat auto-signé](#generating-a-self-signed-certificate), ou [l'importer avec sa clé privée](#importing-a-certificate-signed-by-your-own-ca). |
| **OIBus en tant que client**                              | [Générer un certificat auto-signé](#generating-a-self-signed-certificate), ou [l'importer avec sa clé privée](#importing-a-certificate-signed-by-your-own-ca). |

Un champ de certificat d'un connecteur, du serveur web ou de l'enregistrement permet aussi de créer un certificat depuis
son sélecteur, avec l'usage du champ.

### Générer un certificat auto-signé {#generating-a-self-signed-certificate}

Renseignez les champs du sujet (nom commun, pays, état/province, localité, organisation), le type de clé, le nombre de
jours avant expiration et les usages. OIBus génère la paire de clés, signe lui-même le certificat et stocke la clé privée
chiffrée. Le type de clé est :

- **RSA**, de la taille de clé choisie (4096 bits par défaut, de 2048 à 16384 bits) ;
- **EC (ECDSA)**, sur la courbe **P-256** ou **P-384** : plus petite et plus rapide que RSA pour une même sécurité, pour
  HTTPS et les connexions TLS (MQTT, REST...).

OPC UA et l'authentification Azure (connecteurs Azure Data Explorer et OIAnalytics) n'acceptent que les certificats RSA :
leurs champs de certificat ne proposent que les certificats RSA du magasin, et un certificat créé depuis ces champs est un
certificat RSA. Régénérer un certificat conserve par défaut son type et sa taille de clé.

L'expiration affichée est la date `notAfter` réelle du certificat.

### Importer un certificat avec sa clé privée {#importing-a-certificate-signed-by-your-own-ca}

Pour présenter un certificat émis par votre propre autorité de certification, importez-le avec sa clé privée. Vous devez
fournir :

- **Certificat** (obligatoire) — le certificat feuille, encodé en PEM (`.pem`, `.crt`, `.cer`) ou en DER
  (`.der`, `.cer`).
- **Clé privée** (obligatoire) — la clé privée correspondante, PKCS#1 (`-----BEGIN RSA PRIVATE KEY-----`)
  ou PKCS#8 (`-----BEGIN PRIVATE KEY-----`), encodée en PEM ou en DER. Les clés chiffrées sont acceptées — indiquez la
  phrase secrète dans le champ **Phrase secrète de la clé privée**. Une clé chiffrée avec un algorithme ancien (DES,
  RC2) est refusée : chiffrez-la d'abord à nouveau avec AES
  (`openssl pkcs8 -topk8 -v2 aes-256-cbc -in private-key.pem -out private-key-aes.pem`).
- **Chaîne de certificats** (facultatif) — les certificats CA intermédiaires et racine. Comme un fichier DER ne peut
  contenir qu'un seul certificat, une chaîne à plusieurs certificats doit être fournie sous forme de paquet PEM
  concaténé.
- **Usages** — l'usage choisi est coché ; cochez l'autre si le certificat est aussi présenté en tant que serveur (ou en
  tant que client).

Chacun est choisi ou déposé sous forme de fichier, ou collé sous forme de texte PEM avec son interrupteur **Coller** (un
contenu DER ne peut être fourni que sous forme de fichier).

OIBus vérifie que la clé privée correspond à la clé publique du certificat et rejette l'import dans le cas contraire.
L'expiration est lue depuis le certificat lui-même. Les clés RSA et EC sont prises en charge. La chaîne CA est stockée
telle que fournie ; OIBus ne vérifie pas qu'elle remonte effectivement jusqu'au certificat feuille.

:::info
Les paquets PKCS#12 / `.pfx` ne sont pas pris en charge. Extrayez d'abord le certificat et la clé :

```bash
openssl pkcs12 -in bundle.pfx -clcerts -nokeys -out certificate.pem
openssl pkcs12 -in bundle.pfx -nocerts -nodes -out private-key.pem
```

:::

### Importer un certificat approuvé {#importing-a-trusted-certificate}

Le magasin contient les certificats qu'OIBus **approuve**, sans clé privée, pour valider le certificat que présente un
serveur utilisant un certificat interne ou auto-signé :

- une **autorité de certification** (une CA interne) : les certificats qu'elle a émis sont validés avec elle, nom d'hôte
  compris pour les connecteurs TLS ;
- le **certificat d'un serveur** (auto-signé, ou tout certificat approuvé tel quel) : le serveur doit présenter exactement
  ce certificat, quel que soit son nom d'hôte.

Choisissez le fichier du certificat (PEM, CRT, CER ou DER) ou collez son texte PEM. Un certificat approuvé est importé
seul, sans chaîne : importez chaque certificat à approuver. OIBus distingue une autorité de certification d'un certificat
de serveur par son contenu, et affiche son type dans la liste. Un certificat approuvé n'est jamais proposé là où OIBus
présente son propre certificat (HTTPS, OPC UA), et il ne peut être ni régénéré ni exporté avec une clé privée.

Le certificat que présente un serveur peut aussi être approuvé en testant la connexion d'un connecteur : voir
[Identité des serveurs](./overview.md#server-identity).

Une autorité de certification interne à laquelle le système d'exploitation fait déjà confiance (déployée par stratégie
de groupe sous Windows, dans un trousseau macOS, ou dans `/etc/ssl/certs` sous Linux) n'a pas besoin d'être importée :
la [validation standard](../administration/engine-settings.mdx#standard-certificate-validation) lui fait confiance, et les connecteurs
gardent la validation **Standard**. Importez-la pour lui faire confiance sur cet OIBus seulement, quelle que soit la
machine, ou pour valider un connecteur avec elle seule.

### Ajouter une clé d'hôte SSH {#adding-an-ssh-host-key}

Les connecteurs SFTP approuvent la clé d'hôte de leur serveur, elle aussi une entrée du magasin. Collez la clé d'hôte du
serveur SSH, sur une ligne, telle que dans son fichier `.pub` (`ssh-ed25519 AAAA...`, le commentaire étant ignoré), ou
une ligne d'un fichier `known_hosts` (`sftp.example.com ssh-ed25519 AAAA...`). Les lignes `@cert-authority` et
`@revoked` d'un fichier `known_hosts` sont refusées. Une clé d'hôte n'expire pas, et n'est ajoutée qu'une fois au
magasin.

## Validité {#validity}

Chaque entrée est :

- **Valide** : elle expire dans plus de 30 jours ;
- **Expire bientôt** : elle expire dans les 30 jours ;
- **Expiré** : sa date d'expiration est passée ;
- **Sans expiration** : une clé d'hôte SSH.

Un certificat utilisé qui expire bientôt ou a expiré est signalé dans la liste avec ce qui l'utilise, et la page
d'accueil affiche un bandeau listant ces certificats, avec un lien vers le magasin filtré sur eux. Renouvelez-les
(régénérez un certificat généré, importez sinon le nouveau) ou sélectionnez-en d'autres avant que les connexions
échouent : OIBus refuse un serveur dont le certificat, ou l'autorité qui l'a émis, a expiré, et un serveur n'accepte pas un
certificat expiré de la part d'OIBus. Seule exception : un connecteur OPC UA qui approuve le certificat du serveur lui-même
l'accepte encore une fois expiré, et journalise un avertissement à chaque connexion. OIBus journalise aussi un avertissement
à son démarrage, puis chaque jour, pour chacun de ces certificats utilisé par un composant actif (pas par un connecteur
désactivé, par exemple). Les connexions déjà ouvertes continuent : le premier échec
peut survenir bien après l'expiration. Le connecteur indique alors dans ses journaux le certificat à renouveler et continue
d'essayer : il se connecte de lui-même une fois que le serveur présente un certificat valide. Le test de connexion donne la
même raison. Si le certificat présenté par OIBus a expiré, l'erreur de connexion le nomme aussi. Ce qui présente un certificat régénéré redémarre pour présenter aussitôt le nouveau : les
connecteurs et requêtes d'historique, l'export des journaux vers syslog, le serveur web et le serveur proxy.

## Utilisations {#usages}

La colonne **Utilisé par** de la liste indique combien de connecteurs South, de connecteurs North, de requêtes
d'historique et de parties du moteur (le serveur web, l'enregistrement auprès d'OIAnalytics, et l'envoi des journaux à
Loki en `https://` ou à syslog en TLS) sélectionnent chaque entrée ; la sélectionner, ou le détail de l'entrée, les liste, chacun avec un lien vers sa page. Le filtre **Utilisation** affiche les entrées utilisées, ou celles
inutilisées pour faire le ménage dans le magasin.

## Révoquer un certificat {#revoking-a-certificate}

Révoquez un certificat lorsque sa clé privée a pu fuiter, ou lorsqu'un certificat de serveur, une autorité de
certification ou une clé d'hôte ne doit plus être approuvé. Cliquez sur le bouton **révoquer** de sa ligne, et indiquez
une raison si besoin. Une entrée révoquée reste dans le magasin, mais :

- elle n'est plus jamais présentée ni approuvée : les connecteurs et requêtes d'historique qui l'utilisent sont
  redémarrés, et refusent de se connecter tant qu'un autre certificat n'est pas sélectionné, de même que l'export des
  journaux vers Loki ou syslog qui l'utilise ;
- un serveur qui la présente (son certificat, un certificat de sa chaîne ou sa clé d'hôte) est refusé, même par les
  connecteurs qui le valident avec la validation standard ;
- elle ne peut plus être importée, ajoutée ni approuvée, sous aucun nom, ni sélectionnée dans un champ de certificat, où
  elle est affichée comme révoquée.

Les certificats du serveur web (HTTPS) et de l'enregistrement auprès d'OIAnalytics ne peuvent pas être révoqués : OIBus
ne servirait plus en HTTPS, ou ne joindrait plus OIAnalytics. Sélectionnez-y d'abord un autre certificat.

Un certificat révoqué ne peut pas être régénéré : créez-en un nouveau. Chaque révocation et chaque rétablissement est
journalisé, et enregistré dans la [piste d'audit](../administration/audit-trail.mdx) avec l'utilisateur qui l'a effectué.

### Rétablir un certificat {#reinstating-a-certificate}

Un certificat révoqué par erreur se rétablit avec le bouton **rétablir** de sa ligne : il est de nouveau actif, ce qui le
sélectionne encore est redémarré pour l'utiliser, et un serveur qui le présente n'est plus refusé.

## Autorités de certification de Node.js et du système d'exploitation {#certification-authorities}

La [validation standard](./overview.md#standard-validation) fait confiance aux autorités de certification
fournies avec Node.js, et à [celles du système d'exploitation](../administration/engine-settings.mdx#standard-certificate-validation). Ce ne sont pas des
entrées du magasin : la liste **Autorités de certification de Node.js et du système d'exploitation** de la page du
magasin les affiche, repliée au départ. Une autorité des deux est listée une seule fois. Chacune affiche son sujet, sa
source (**Node.js**, **Système** ou les deux), son expiration, son empreinte SHA-256, son statut (**De confiance**, **Pas
de confiance** si celles du système d'exploitation n'ont pas pu être lues, ou **Révoquée**) et les serveurs
qu'OIBus a atteints par elle depuis son démarrage (les connecteurs, l'enregistrement auprès d'OIAnalytics, un proxy...).

OIBus ne modifie jamais ces listes, ni le système d'exploitation. Les seules actions sont :

- **Télécharger** : le certificat de l'autorité, en PEM.
- **Révoquer** : OIBus ne lui fait plus confiance. La validation standard l'écarte, pour que les clients Amazon S3, Azure
  Data Explorer et MongoDB la refusent aussi, et toute validation refuse un serveur qu'elle a certifié, même par un
  certificat approuvé du magasin. Un certificat réémis ou certifié croisé avec la même clé est refusé aussi. Les
  connecteurs qui vérifient le certificat de leur serveur se reconnectent. Une autorité de certification par laquelle
  l'enregistrement a atteint OIAnalytics à sa dernière connexion, même avant un redémarrage, ne peut pas être révoquée : OIBus serait coupé
  d'OIAnalytics, qui ne pourrait alors plus la rétablir.
- **Rétablir** : une autorité révoquée est de nouveau de confiance.

Une révocation est conservée dans le magasin comme une entrée révoquée, que la liste du magasin n'affiche pas et qui est
exportée avec la [configuration](../administration/config-export-import.mdx) : un OIBus qui l'importe refuse la même autorité de
certification. Une autorité révoquée qui n'est plus dans les listes de cette machine (retirée de Node.js, ou révoquée
dans une configuration importée) reste listée, pour être rétablie. La rétablir supprime cette entrée. Chaque révocation et chaque rétablissement est journalisé, et
enregistré dans la [piste d'audit](../administration/audit-trail.mdx).

## Télécharger un certificat {#downloading-a-certificate}

Le bouton **télécharger** sur une ligne de certificat ouvre une boîte de dialogue proposant :

- **Format** — **PEM** (`.pem`) ou **DER** (`.cer`). DER est le format attendu par les serveurs OPC UA® tels que
  Kepware, il peut donc être fourni directement sans passer par une conversion `openssl`.
- **Inclure la chaîne CA** — ajoute la chaîne stockée au fichier exporté. Disponible uniquement avec PEM, car un
  fichier DER ne contient qu'un seul certificat.
- **Inclure la clé privée** — voir ci-dessous.

## Télécharger la clé privée {#downloading-the-private-key}

La clé privée ne peut être téléchargée que sous forme chiffrée. Cochez **Inclure la clé privée** et saisissez une
phrase secrète (au moins 8 caractères, répétée pour confirmation). OIBus produit un fichier PEM chiffré PKCS#8
(`-----BEGIN ENCRYPTED PRIVATE KEY-----`, PBES2 avec PBKDF2-HMAC-SHA256 et AES-256-CBC), téléchargé en tant que
fichier séparé aux côtés du certificat.

La phrase secrète n'est jamais stockée par OIBus — si vous la perdez, le fichier téléchargé devient inutilisable.
Chaque export de clé privée est enregistré dans les journaux OIBus avec l'utilisateur qui l'a demandé.

Vous pouvez inspecter ou convertir la clé téléchargée avec :

```bash
openssl pkcs8 -in private-key.pem -passin pass:yourpassphrase -noout
```

## Supprimer un certificat {#deleting-a-certificate}

Un certificat utilisé par un connecteur, une requête d'historique, le serveur web (HTTPS), l'enregistrement ou l'envoi
des journaux ne peut pas être supprimé : OIBus indique ce qui l'utilise, pour qu'un autre certificat y soit d'abord sélectionné.

Un certificat révoqué reste dans le magasin jusqu'à son expiration, pour ne plus pouvoir être importé ni approuvé : il ne
peut être supprimé qu'une fois expiré, ou après avoir été rétabli. Une clé d'hôte SSH révoquée, qui n'expire pas, reste
dans le magasin pour de bon, sauf si elle est rétablie.
