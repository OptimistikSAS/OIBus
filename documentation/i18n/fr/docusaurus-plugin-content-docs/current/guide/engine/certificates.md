---
sidebar_position: 5
---

# Certificats

OIBus conserve un magasin de certificats (**Moteur > Certificats**) utilisé pour authentifier OIBus auprès de systèmes
externes. L'un de ces scénarios consiste à utiliser un certificat dédié pour établir des connexions [OIAnalytics](../north-connectors/oianalytics.md)
via **Azure Active Directory avec certificat**.

Une entrée de certificat peut être soit **générée par OIBus** (auto-signée), soit **importée** depuis une autorité de
certification externe.

## Générer un certificat auto-signé {#generating-a-self-signed-certificate}

Utilisez le bouton **+** et renseignez les champs du sujet (nom commun, pays, état/province, localité, organisation),
la taille de clé et le nombre de jours avant expiration. OIBus génère une paire de clés RSA, signe lui-même le
certificat et stocke la clé privée chiffrée.

L'expiration affichée est la date `notAfter` réelle du certificat.

## Importer un certificat signé par votre propre CA {#importing-a-certificate-signed-by-your-own-ca}

Cliquez sur **Importer** pour importer un certificat existant plutôt que d'en générer un. Vous devez fournir :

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

Chacun est choisi ou déposé sous forme de fichier, ou collé sous forme de texte PEM avec son interrupteur **Coller** (un
contenu DER ne peut être fourni que sous forme de fichier).

OIBus vérifie que la clé privée correspond à la clé publique du certificat et rejette l'import dans le cas contraire.
L'expiration est lue depuis le certificat lui-même. Seules les clés RSA sont prises en charge.

La chaîne CA est stockée telle que fournie ; OIBus ne vérifie pas qu'elle remonte effectivement jusqu'au certificat
feuille.

:::info
Les paquets PKCS#12 / `.pfx` ne sont pas pris en charge. Extrayez d'abord le certificat et la clé :

```bash
openssl pkcs12 -in bundle.pfx -clcerts -nokeys -out certificate.pem
openssl pkcs12 -in bundle.pfx -nocerts -nodes -out private-key.pem
```

:::

## Importer un certificat approuvé {#importing-a-trusted-certificate}

Le magasin contient aussi les certificats qu'OIBus **approuve**, sans clé privée, pour valider le certificat que présente
un serveur utilisant un certificat interne ou auto-signé :

- une **autorité de certification** (une CA interne) : les certificats qu'elle a émis sont validés avec elle, nom d'hôte
  compris ;
- le **certificat d'un serveur** (auto-signé, ou tout certificat approuvé tel quel) : le serveur doit présenter exactement
  ce certificat, quel que soit son nom d'hôte.

Cliquez sur **Importer**, sélectionnez **Certificat approuvé par OIBus**, et choisissez le fichier du certificat (PEM, CRT,
CER ou DER) ou collez son texte PEM. OIBus distingue une autorité de certification d'un certificat de serveur par son contenu, et affiche son
type dans la liste. Un certificat approuvé n'est jamais proposé là où OIBus présente son propre certificat (HTTPS,
OPC UA), et il ne peut être ni régénéré ni exporté avec une clé privée.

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

Un certificat utilisé par un connecteur, une requête d'historique ou le serveur web (HTTPS) ne peut pas être supprimé :
OIBus indique ce qui l'utilise, pour qu'un autre certificat y soit d'abord sélectionné.
