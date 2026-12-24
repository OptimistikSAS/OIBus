---
sidebar_position: 3
---

# Sécurité d'OIBus

## Stockage des identifiants {#credential-storage}

### Mots de passe de connexion {#login-passwords}

Les mots de passe utilisateurs sont hachés avec **Argon2id** (64 Mio de mémoire, 3 itérations, 4 voies, un sel aléatoire de
16 octets) avant d'être stockés dans `oibus.db`. Le mot de passe en clair n'est jamais persisté — seul le hash l'est. Argon2 est
une fonction de hachage exigeante en mémoire, conçue pour résister aux attaques par force brute et aux attaques accélérées par
GPU. Quand une version plus récente d'OIBus hache les mots de passe avec des paramètres plus forts, un mot de passe est haché à
nouveau avec eux à la connexion suivante de son utilisateur.

### Politique de mot de passe {#password-policy}

Conformément à la [NIST SP 800-63B](https://pages.nist.gov/800-63-4/sp800-63b.html), un mot de passe doit comporter **de 8 à
128 caractères**, de toute nature. OIBus n'impose aucune règle de composition (majuscule, chiffre, caractère spécial…) : une
longue phrase de passe est à la fois plus facile à retenir et plus difficile à deviner.

Changer un mot de passe demande le mot de passe actuel de l'utilisateur qui le change : le sien, et le sien aussi quand il change
le mot de passe d'un autre utilisateur via l'API.

### Compte par défaut {#default-account}

À son premier démarrage, OIBus crée un compte **admin** avec le mot de passe **pass**, sauf si l'installation définit d'autres
identifiants (les options `-u` et `-p` des scripts d'installation, ou les variables d'environnement `ADMIN_USERNAME` et
`ADMIN_PASSWORD`). L'option `--reset-password` du launcher redonne aussi ce mot de passe par défaut au compte **admin**.

Tant qu'un compte a le mot de passe par défaut, OIBus ne le laisse que changer son mot de passe : l'interface web ouvre le
changement de mot de passe dès la connexion, et l'API refuse toute autre requête avec une réponse HTTP 403. Cela s'applique aussi
aux comptes qui ont encore le mot de passe par défaut lors de la mise à jour d'OIBus.

### Secrets des connecteurs {#connector-secrets}

Les mots de passe, jetons et clés API configurés dans les connecteurs South et North, et les options secrètes de leurs
transformateurs personnalisés — ainsi que les jetons et clés de
l'enregistrement OIAnalytics, les mots de passe du proxy de redirection et de Loki, et les clés privées des certificats —
sont chiffrés au repos avec **AES-256-GCM** :

- Une clé de 256 bits est générée avec un générateur de nombres aléatoires cryptographiquement sûr lors de
  l'initialisation d'OIBus, et stockée sous forme de chaîne base64 dans **`crypto.db`** — une base de données SQLite
  distincte de la base de données de configuration principale. La clé de chiffrement en est dérivée avec HKDF-SHA256.
- Chaque secret est chiffré avec son propre nonce aléatoire de 96 bits, de sorte que deux secrets identiques ne donnent
  jamais la même valeur chiffrée, et porte une étiquette d'authentification, de sorte qu'une valeur altérée est rejetée
  au lieu d'être déchiffrée.
- Les secrets chiffrés sont stockés dans **`oibus.db`** et ne peuvent être déchiffrés que lorsque les deux bases de données
  sont présentes.

:::danger Protégez crypto.db
Si `crypto.db` est supprimé ou perdu, OIBus ne peut plus déchiffrer aucun secret de connecteur. Tous les secrets doivent
être ressaisis après le redémarrage d'OIBus. Traitez `crypto.db` avec la même précaution qu'un fichier de clé privée.
:::

### Dumps mémoire {#memory-dumps}

Pour se connecter à ses serveurs, OIBus déchiffre des secrets dans sa mémoire. Les dumps mémoire qu'il écrit, depuis sa page
**Moteur** ou pour [OIAnalytics](../administration/oianalytics-registration.mdx#command-permissions), aident à trouver une fuite mémoire
sans eux :

- Les textes présents en mémoire (secrets, paramètres, données) sont remplacés par `[redacted]` avant l'écriture du fichier.
- La structure de la mémoire est conservée : les objets, leur taille, ce qui les retient, et les noms des classes, des
  fonctions et des propriétés. Un texte servant de clé à un objet, comme un identifiant, fait partie de ces noms : vérifiez
  à qui vous transmettez un dump.

Un dump fait par le système d'exploitation contient toute la mémoire, secrets compris. Sous Linux, l'unité systemd écrite par
`oibus-setup.sh` définit `LimitCORE=0` : aucun core dump n'est écrit quand OIBus plante. Ajoutez cette ligne à la section
`[Service]` d'une unité qui ne l'a pas (`systemctl cat oibus` l'affiche), ou `--ulimit core=0` à la commande Docker. Un dump
demandé par un administrateur (`gcore`, ou le Gestionnaire des tâches de Windows) ne peut pas être empêché : traitez-le comme
`crypto.db`.

### Organisation des bases de données {#database-layout}

OIBus utilise cinq bases de données SQLite :

| Base de données  | Contenu                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`oibus.db`**   | Toute la configuration : connecteurs, éléments, modes de scan, adresses autorisées, utilisateurs (mots de passe hachés), sessions, secrets chiffrés. |
| **`crypto.db`**  | Clé dont est dérivée la clé AES-256-GCM qui chiffre/déchiffre les secrets.                                                                           |
| **`logs.db`**    | Entrées de journal d'exécution. Stockées dans le sous-dossier `logs/`.                                                                               |
| **`metrics.db`** | Métriques d'exécution South/North/requête d'historique, mises à jour à chaque scan et chaque envoi North. Stockées dans le sous-dossier `logs/`.     |
| **`cache.db`**   | Cache du connecteur South (valeurs en attente de transmission vers les connecteurs North). Stocké dans le sous-dossier `cache/`.                     |

Sauvegarder à la fois `oibus.db` et `crypto.db` ensemble est nécessaire pour obtenir un instantané complet et restaurable.

### Compte de service {#service-account}

Une nouvelle installation exécute OIBus sous un compte qui lui est propre, qui ne possède que son dossier de données et
ce que le launcher modifie dans son dossier d'installation pour installer les mises à jour. Une faille dans OIBus ne
donne alors ni les droits d'un administrateur sur la machine, ni l'accès aux données d'une autre instance.

Sous Linux et Windows, une instance existante garde le compte sous lequel elle s'exécute (root, LocalSystem) quand elle
est réinstallée ou mise à jour : ses connecteurs peuvent avoir besoin de fichiers que seul ce compte atteint. Elle ne
passe à un compte qui lui est propre que sur demande. L'image Docker exécute OIBus sous un utilisateur qui lui est
propre.

| Installation                        | Compte d'une nouvelle installation                                                                                                                                       | Pour y passer une instance existante                                               | Pour s'exécuter en root ou LocalSystem                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Linux (`oibus-setup.sh`)            | Un utilisateur système nommé d'après l'unité systemd (`oibus`, `oibus-<nom>`), sans connexion ni dossier personnel, supprimé avec l'instance quand l'installeur l'a créé | `-user <nom de l'unité>` (`-user oibus`), ou `-user <compte>` pour un autre compte | `-user root`                                                                          |
| Windows (installeur, `install.bat`) | Le compte virtuel `NT SERVICE\<nom du service>`                                                                                                                          | Répondre **Oui** quand l'installeur le demande, ou `-account virtual`              | Décocher **Run the service under its own virtual account**, ou `-account LocalSystem` |
| Docker                              | L'utilisateur `nonroot` de l'image (uid et gid `65532`)                                                                                                                  | Démarrer une fois le conteneur avec `--user 0`                                     | `--user 0 -e OIBUS_RUN_AS=` (vide)                                                    |

Dans Docker, OIBus s'exécute sous l'utilisateur `nonroot` de l'image (`65532:65532`). Avant de démarrer OIBus, le
launcher vérifie qu'il peut écrire dans le dossier de données : s'il ne le peut pas (le volume d'une image plus ancienne,
qui s'exécutait en root, ou un dossier de l'hôte appartenant à un autre propriétaire), il s'arrête avec un message
indiquant comment le lui donner.

Un conteneur démarré en root (`--user 0`) donne le dossier de données au compte de `OIBUS_RUN_AS` (`uid` ou `uid:gid`,
`65532:65532` dans l'image), puis exécute OIBus sous ce compte : démarrer une fois avec `--user 0` passe le volume d'une
image plus ancienne. Les dossiers montés dans le dossier de données sont laissés tels quels. Avec `OIBUS_RUN_AS` vide,
OIBus continue de s'exécuter en root.

Un conteneur démarré sous un autre utilisateur (`--user`, `runAsUser` de Kubernetes) s'exécute sous cet utilisateur, qui
doit pouvoir écrire dans le dossier de données. Les dossiers et fichiers montés pour les connecteurs (dossiers scannés ou
écrits, certificats) doivent être lisibles, ou modifiables, par le compte qui exécute OIBus.

La page **À propos** affiche le compte sous lequel OIBus s'exécute (**Compte d'exécution**), et OIBus l'envoie à
OIAnalytics avec sa configuration.

Le compte peut modifier les binaires que le launcher exécute, mais pas les scripts et programmes qu'un administrateur
lance depuis le dossier d'installation (`go.sh`, `oibus-uninstall.sh`, `go.bat`, le désinstalleur). Sous Linux, il peut
toujours écouter sur les ports inférieurs à 1024, sans autre privilège, et deux instances ne partagent jamais le compte
nommé d'après elles. Sous Windows, `go.bat` exécute, en tant que l'administrateur qui le lance, des binaires que le
compte du service peut modifier : réservez-le au dépannage.

Le compte doit atteindre ce que les connecteurs lisent ou écrivent en dehors du dossier de données :

- Les dossiers du connecteur South Folder Scanner et du connecteur North File Writer, et les partages réseau. Sous
  Windows, un compte virtuel accède au réseau en tant que compte ordinateur (`DOMAINE\MACHINE$`), comme LocalSystem.
- Sous Windows, un serveur OPC Classic local dont les permissions DCOM n'autorisent que `SYSTEM` et les administrateurs :
  donnez-en l'accès au compte virtuel dans `dcomcnfg`, ou restez sur LocalSystem.

### Permissions des fichiers {#file-permissions}

Le dossier de données contient la configuration (hash des mots de passe, secrets chiffrés), la clé des secrets et la clé
privée d'OIBus. Les installeurs en restreignent l'accès au compte qui exécute OIBus, et le laissent sinon à
l'administrateur, qui peut le modifier (par exemple pour qu'un agent de sauvegarde puisse le lire) :

- Sous Linux, l'installeur donne le dossier de données, nouveau ou existant, au [compte du service](#service-account),
  avec le mode `700`.
- Sous Windows, les installeurs créent un nouveau dossier de données avec une liste de contrôle d'accès donnant le
  contrôle total à `SYSTEM`, aux administrateurs et au compte virtuel du service uniquement, sans les permissions
  héritées de son dossier parent. À un dossier de données existant, ils ajoutent seulement le compte virtuel.
- Sous Linux et macOS, OIBus crée `oibus.db` et `crypto.db` pour son seul utilisateur (mode `600`). La mise à jour vers
  OIBus 4.0 restreint une fois ceux créés auparavant.

Sous Windows, restreignez de la même façon un dossier de données existant depuis une invite de commandes administrateur :

```bat
icacls "C:\OIBusData" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "NT SERVICE\OIBus:(OI)(CI)F"
```

Exécuter OIBus de manière interactive (`go.bat`) nécessite alors une invite de commandes administrateur.

## Authentification de l'interface web {#web-interface-authentication}

L'interface web et l'API d'OIBus prennent en charge trois méthodes d'authentification :

### Sessions {#sessions}

Se connecter à l'interface web démarre une **session**, enregistrée par OIBus dans `oibus.db`. La connexion est la seule
requête qui prend l'identifiant et le mot de passe d'un utilisateur (avec l'authentification HTTP Basic), qu'elle échange
contre une session : le navigateur reçoit un **JWT signé avec HS256** (HMAC-SHA256), qui ne porte que l'identifiant de la session. Le jeton :

- Est signé avec un secret aléatoire de 256 bits généré par OIBus et stocké dans `crypto.db`, qui ne sert à rien
  d'autre, et vérifié à chaque requête avec ce même secret : un jeton signé autrement, ou avec un autre algorithme, est
  rejeté.
- Est accepté tant que sa session est active. Une session se termine :
  - lorsque son utilisateur **se déconnecte** : son jeton est refusé dès lors, même s'il a été copié avant ;
  - lorsqu'elle **expire**, après la [durée d'authentification](../administration/engine-settings.mdx#authentication-duration)
    (7 jours par défaut, de 1 heure jusqu'à 30 jours) ;
  - lorsque le **mot de passe** de son utilisateur change : toutes les sessions de l'utilisateur se terminent. Chaque
    session conserve une empreinte du hash du mot de passe de son utilisateur (jamais le hash lui-même) ;
  - lorsqu'elle est **terminée** depuis la liste des sessions, ou lorsque son utilisateur est supprimé.

La section **Sessions** de la page **Mon compte** liste les sessions actives de l'utilisateur : le navigateur et le système
d'exploitation depuis lesquels elles ont démarré (la description complète du navigateur s'affiche au survol), quand
elles ont démarré, quand et depuis quelle adresse elles ont été utilisées pour la dernière fois (au plus une fois par
minute), et quand elles expirent. Chacune peut être terminée, y compris la session actuelle, ce qui déconnecte
l'utilisateur : terminez une session que vous ne reconnaissez pas, ou restée ouverte sur un poste partagé.

**Afficher les sessions de tous les utilisateurs** liste les sessions de chaque utilisateur. Comme les utilisateurs
eux-mêmes, que tout utilisateur gère, la session de n'importe quel utilisateur peut être terminée, par exemple pour
déconnecter un utilisateur parti, avant de supprimer son compte.

Terminer une session, ou se déconnecter, est enregistré dans la [piste d'audit](../administration/audit-trail.mdx) avec
l'utilisateur qui l'a terminée. La connexion ne l'est pas. L'adresse affichée est celle qui se connecte à OIBus :
derrière un reverse proxy, l'adresse du proxy.

### Jetons d'API {#api-tokens}

Les scripts et les intégrations appellent l'[API d'OIBus](../../api/index.mdx) (`/api`) avec un **jeton d'API**, plutôt
qu'avec le mot de passe d'un utilisateur. Chaque utilisateur crée et révoque ses propres jetons depuis la section
**Jetons d'API** de la page **Mon compte**. Un jeton :

- **Agit au nom de son utilisateur**, limité à ses **périmètres**, un ou plusieurs parmi :

  | Groupe        | Périmètre                                             | Autorise                                                                                                                                                              |
  | ------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Lecture       | **Configuration** (`read:config`)                     | Lire les connecteurs, requêtes d'historique, items, modes de scan, transformateurs, certificats, paramètres du moteur et l'enregistrement, exporter la configuration. |
  | Lecture       | **Métriques** (`read:metrics`)                        | Lire les métriques du moteur, des connecteurs et des requêtes d'historique, et leur historique.                                                                       |
  | Lecture       | **Données** (`read:data`)                             | Lire les dernières valeurs des items South, qui sont des données de procédé.                                                                                          |
  | Lecture       | **Logs** (`read:logs`)                                | Rechercher dans les logs.                                                                                                                                             |
  | Pilotage      | **Piloter OIBus** (`operate:oibus`)                   | Démarrer et arrêter les connecteurs et les requêtes d'historique, redémarrer OIBus.                                                                                   |
  | Configuration | **Flux de données** (`write:data-flow`)               | Créer, modifier et supprimer les connecteurs, requêtes d'historique, items et modes de scan, faire confiance à l'identité de leurs serveurs.                          |
  | Configuration | **Code personnalisé** (`write:custom-code`)           | Créer, modifier et supprimer les transformateurs personnalisés, qui exécutent du code.                                                                                |
  | Configuration | **Paramètres du moteur** (`write:engine`)             | Modifier les paramètres généraux, de transformation, du proxy et du logger du moteur.                                                                                 |
  | Configuration | **Accès** (`write:access`)                            | Modifier les paramètres du serveur web, qui décident qui peut joindre OIBus.                                                                                          |
  | Configuration | **Certificats** (`write:certificates`)                | Modifier le magasin de certificats, exporter les clés privées de ses certificats.                                                                                     |
  | Configuration | **Enregistrement OIAnalytics** (`write:registration`) | Enregistrer OIBus auprès d'OIAnalytics, modifier ou supprimer son enregistrement.                                                                                     |
  | Envoi         | **Envoi de contenu** (`push:content`)                 | Les [points d'accès de contenu](../administration/engine-settings.mdx#content-endpoints) (`/api/content`) : envoyer des données aux connecteurs North.                        |

  Chaque point d'accès de l'[API d'OIBus](../../api/index.mdx) indique les périmètres qu'il demande, et une requête hors des
  périmètres de son jeton est refusée avec une réponse HTTP 403. Le formulaire propose des préréglages pour les jetons
  courants : **Lecture seule**, **Supervision** (configuration, métriques et logs, et pilotage d'OIBus), **Configuration
  complète** (tous les périmètres sauf **Envoi de contenu**) et **Envoi de contenu**, qui suffit à un connecteur North
  REST d'un autre OIBus envoyant des données à celui-ci. L'import d'une configuration complète et la remise à zéro des
  métriques restent réservés à l'interface web.

- N'est **accepté que sur l'API publique** : l'interface web et son API interne (`/internal/api`) le refusent, si bien
  qu'un jeton ne peut ni se connecter, ni gérer les utilisateurs et leurs mots de passe, ni créer d'autres jetons.
- **Expire** après la durée choisie à sa création (30 jours, 90 jours, 1 an ou une date choisie), ou jamais. Un jeton
  expiré est refusé, et affiché comme expiré jusqu'à sa révocation.
- Est refusé dès la requête suivante une fois **révoqué**, et supprimé avec son utilisateur.
- A un **secret affiché une seule fois**, à sa création : c'est une valeur aléatoire de 256 bits, préfixée par `oibus_`,
  dont OIBus ne stocke qu'un hash SHA-256 et les premiers caractères (pour distinguer les jetons). Un secret perdu ne
  peut pas être retrouvé : révoquez le jeton et créez-en un nouveau.

Le jeton est envoyé dans l'en-tête `Authorization` de chaque requête :

```bash
curl https://localhost:2223/api/engine/info -H "Authorization: Bearer oibus_…"
```

OIBus enregistre quand et depuis quelle adresse chaque jeton a été utilisé pour la dernière fois (au plus une fois par
minute), et la [piste d'audit](../administration/audit-trail.mdx) affiche les modifications faites avec un jeton avec son nom à
côté de son utilisateur, ainsi que la création et la révocation des jetons.

L'API n'accepte pas l'identifiant et le mot de passe d'un utilisateur (authentification HTTP Basic) en dehors de la
connexion à l'interface web : une requête qui les envoie est refusée avec une réponse HTTP 401, qui demande un jeton
`Bearer`.

:::tip
Donnez à un script un jeton avec le moins de périmètres dont il a besoin, et appelez OIBus en HTTPS, ou sur l'hôte OIBus
lui-même (`localhost`), afin que le jeton ne soit pas transmis sur le réseau sans chiffrement.
:::

### Limites des authentifications échouées {#failed-authentication-limits}

Vérifier un mot de passe prend volontairement du temps et de la mémoire : OIBus limite donc les connexions échouées :

- une adresse IP peut échouer **10 fois en 15 minutes** avec le même identifiant, et **50 fois** au total ;
- un identifiant peut échouer **100 fois en 15 minutes**, depuis n'importe quelle adresse.

Au-delà, les authentifications de l'adresse ou de l'identifiant sont refusées avec une réponse HTTP 429 (avec un en-tête
`Retry-After`), sans vérifier le mot de passe, jusqu'à ce que 15 minutes se soient écoulées depuis leur premier échec. Les
authentifications réussies ne sont pas comptées : un utilisateur qui se connecte avec le bon mot de passe n'est jamais
ralenti, sauf si son adresse ou son identifiant est bloqué. La limite plus élevée sur un identifiant arrête une tentative répartie sur de
nombreuses adresses, sans permettre à quelques-unes d'entre elles de bloquer un compte.
Les adresses de l'hôte lui-même (loopback) ne sont limitées que par identifiant, puisque tous les clients d'un proxy inverse
exécuté sur l'hôte en proviennent.
Les deux totaux (50 par adresse, 100 par identifiant) ne s'appliquent pas à un identifiant depuis une adresse où il s'est
déjà connecté : les échecs des autres ne l'y bloquent pas.

Le [serveur proxy](#proxy-server) compte séparément les échecs de ses clients, avec les deux limites par adresse, qui
s'appliquent aussi aux adresses de l'hôte. Enregistrer ses paramètres les réinitialise.

Une authentification échouée prend autant de temps, et reçoit la même réponse, que l'identifiant existe ou non : elle ne révèle
pas quels identifiants existent.

## Adresses autorisées {#allowed-addresses}

OIBus applique un contrôle d'accès basé sur l'IP au niveau des requêtes HTTP, séparément pour chaque service qu'il
expose : le serveur web, les points d'accès de contenu (`/api/content`) et le serveur proxy ont chacun leur propre liste
d'adresses autorisées. Les requêtes provenant d'une adresse non autorisée sur le service reçoivent une réponse HTTP 403
avant toute tentative d'authentification.

Comportements clés :

| Comportement                  | Détail                                                                                                                                              |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Contournement localhost**   | `127.0.0.1`, `::1` et leurs autres notations sont toujours autorisés, quelles que soient les listes.                                                |
| **Listes séparées**           | Une adresse autorisée à envoyer du contenu n'atteint ni l'interface web, ni le serveur proxy, et inversement.                                       |
| **Adresses IP, CIDR**         | Les entrées sont des adresses IP ou des plages CIDR (`192.168.1.0/24`, `fd00::/8`) ; `::/0` autorise toutes les adresses.                           |
| **IPv4 / IPv6**               | Les deux sont pris en charge. Les adresses IPv6 mappées IPv4 (par ex. `::ffff:192.168.1.1`) correspondent de manière transparente aux entrées IPv4. |
| **Pas d'auto-verrouillage**   | Les paramètres du serveur web, ou une configuration importée, qui n'autorisent plus l'adresse de leur utilisateur sont rejetés.                     |
| **Désactiver pour les tests** | Passez `--ignoreIpFilters true` à `oibus-launcher` pour contourner tous les contrôles d'adresse sans modifier la configuration.                     |

Voir [Adresses autorisées](./allowed-addresses.mdx) pour les détails de configuration.

## Serveur proxy {#proxy-server}

Le [serveur proxy](../administration/engine-settings.mdx#proxy-server) d'OIBus relaie les requêtes d'autres machines : activé,
il ne doit laisser personne atteindre n'importe quel hôte du réseau de l'usine. Ses requêtes passent ces contrôles, dans
l'ordre :

| Contrôle                    | Détail                                                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Adresses autorisées**     | Seules les [adresses autorisées](#allowed-addresses) du serveur proxy l'atteignent (HTTP 403 sinon).                               |
| **Authentification**        | Les clients s'authentifient avec le nom d'utilisateur et le mot de passe du serveur proxy (HTTP 407 sinon), requis pour l'activer. |
| **Destinations autorisées** | Les requêtes ne vont qu'aux [destinations autorisées](../administration/engine-settings.mdx#allowed-destinations) (HTTP 403 sinon).        |
| **Hôte d'OIBus**            | `localhost` et les adresses de bouclage ne sont atteints que lorsqu'une destination les nomme, ni avec `*` ni avec un joker.       |

Chaque requête est journalisée au niveau `trace` avec l'adresse du client, l'utilisateur, la destination et le résultat
(voir [Journaux des connexions](../administration/engine-settings.mdx#connection-logs)), jamais avec les identifiants. Servez le
serveur proxy en [HTTPS](../administration/engine-settings.mdx#proxy-server-https) pour que les identifiants de ses clients ne
traversent pas le réseau en clair.

## Échange de secrets OIAnalytics {#oianalytics-secret-exchange}

Lorsque des secrets sont saisis ou mis à jour via OIAnalytics, ils sont chiffrés **dans le navigateur** avant
d'être transmis, en utilisant la clé publique RSA d'OIBus (RSA-OAEP, 4096 bits). Cela signifie que :

- OIAnalytics ne voit ni ne stocke jamais de secrets en clair.
- Seul OIBus, détenant la clé privée correspondante, peut les déchiffrer.
- Lorsque OIBus envoie sa configuration à OIAnalytics, tous les champs de secrets sont retirés avant
  la transmission.

La paire de clés RSA est générée lors de l'enregistrement OIAnalytics, et OIBus la remplace lui-même tous
les 90 jours, en même temps que ses jetons (voir [Jetons d'authentification](../administration/oianalytics-registration.mdx#authentication-tokens)).
OIBus conserve la clé privée précédente, afin de pouvoir encore déchiffrer les secrets saisis via OIAnalytics
juste avant un remplacement.

Le certificat qu'OIBus présente aux serveurs OPC UA® est sélectionné dans chaque connecteur OPC UA, depuis le
[magasin de certificats](./certificates.md), où sa clé privée est chiffrée comme les autres secrets (voir
[Certificat de communication](../south-connectors/opcua.mdx#communication-certificate)). Il est distinct de la paire de
clés utilisée pour l'échange de secrets OIAnalytics, et du secret qui signe les jetons des sessions.

## Sécurité réseau {#network-security}

Un nouvel OIBus sert son interface web en [HTTPS](../administration/engine-settings.mdx#https) (port 2223 par défaut), avec
un certificat auto-signé qu'il génère à son premier démarrage. [Remplacez-le](../administration/engine-settings.mdx#replacing-the-self-signed-certificate)
par un certificat émis par une autorité
reconnue par vos navigateurs pour éviter leurs avertissements, et empêchez l'accès par le réseau à un OIBus mis à jour
depuis une version antérieure à 4.0, qui continue de servir en HTTP, tant que HTTPS n'est pas activé.

Pour les environnements de production où l'interface est accédée à distance :

1. Utilisez les [adresses autorisées](./allowed-addresses.mdx) pour restreindre l'accès au port 2223.
2. Pour terminer le TLS dans un **reverse proxy** (nginx, Apache, Caddy) à la place, faites-lui transmettre ses requêtes
   à OIBus, et empêchez l'accès direct au port 2223 depuis l'extérieur de l'hôte.
3. Pour un accès externe, privilégiez un **VPN** plutôt que d'exposer OIBus ou le reverse proxy à l'internet public.

L'[inventaire TLS](./tls-inventory.md) liste chaque connexion qu'OIBus accepte ou ouvre, avec les versions de TLS, les
suites de chiffrement et la validation du certificat de chacune.

## Avertissements de sécurité {#security-warnings}

OIBus avertit tant que l'un de ses serveurs laisse circuler en clair les identifiants et les données sur le réseau, ou
présente un certificat dont aucune autorité de certification ne se porte garante, tant que lui ou l'un de ses
connecteurs envoie des identifiants ou des jetons sans TLS, tant qu'un connecteur OPC UA® ne sécurise pas sa
connexion ou présente un certificat qui change à chaque démarrage d'OIBus, tant qu'il manque à un connecteur MQTT ou OPC UA le
certificat avec lequel il s'authentifie, et tant que la chaîne de connexion d'un connecteur désactive la validation du
certificat de son serveur, ou le chiffrement :

| Avertissement                                                    | Cause                                                                                                                                                                                                                                                                                  | Correction                                                                                          |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Le serveur web sert en HTTP                                      | HTTPS est désactivé (comme dans un OIBus mis à jour depuis une version antérieure à 4.0), ou son certificat ne peut plus être chargé                                                                                                                                                   | [Activer HTTPS](../administration/engine-settings.mdx#https)                                                |
| Le serveur web sert un certificat auto-signé                     | Son certificat est auto-signé, comme celui qu'OIBus génère à son premier démarrage                                                                                                                                                                                                     | [Le remplacer](../administration/engine-settings.mdx#replacing-the-self-signed-certificate)                 |
| Le serveur proxy sert en HTTP                                    | Le serveur proxy est activé sans HTTPS : ses clients envoient leurs identifiants en clair                                                                                                                                                                                              | [Activer HTTPS](../administration/engine-settings.mdx#proxy-server-https)                                   |
| Le serveur proxy sert un certificat auto-signé                   | Ses clients ne peuvent pas valider le certificat sans lui faire explicitement confiance                                                                                                                                                                                                | [Le remplacer](../administration/engine-settings.mdx#replacing-the-self-signed-certificate)                 |
| Enregistrement OIAnalytics sur un hôte `http://`                 | OIBus est enregistré, ou attend son enregistrement, sur un hôte `http://` : ses jetons et les commandes circulent en clair                                                                                                                                                             | [S'enregistrer sur un hôte `https://`](../administration/oianalytics-registration.mdx#network-configuration)       |
| Export des journaux vers Loki sur une adresse `http://`          | Les journaux sont exportés vers Loki avec un nom d'utilisateur ou un mot de passe sur une adresse `http://`                                                                                                                                                                            | [Utiliser une adresse `https://`](../administration/engine-settings.mdx#loki)                               |
| Un connecteur envoie ses identifiants sans TLS                   | Un connecteur MQTT, REST, InfluxDB, FTP ou MongoDB s'authentifie sans TLS                                                                                                                                                                                                              | [Utiliser une URL avec TLS](#credentials-sent-in-clear)                                             |
| Un connecteur OPC UA utilise le mode de sécurité Aucun           | Ni signature, ni chiffrement, et le serveur n'est pas authentifié                                                                                                                                                                                                                      | [Sélectionner Signer et chiffrer](../south-connectors/opcua.mdx#security-settings)                  |
| Un connecteur OPC UA utilise une politique obsolète              | Basic256 ou Basic128-RSA15, rendues obsolètes par l'OPC Foundation (SHA-1, RSA PKCS#1 v1.5)                                                                                                                                                                                            | [Sélectionner une politique récente](../south-connectors/opcua.mdx#security-settings)               |
| Un connecteur OPC UA ne sélectionne aucun certificat             | Avec le mode de sécurité Signer ou Signer et chiffrer, il ne sélectionne aucun certificat à présenter (par exemple, sa configuration a été importée sans clés privées) : il en présente un généré à chaque démarrage d'OIBus, et le serveur refuse donc OIBus après chaque redémarrage | [Sélectionner son certificat](../south-connectors/opcua.mdx#communication-certificate)              |
| Un connecteur OPC UA ne sélectionne aucun certificat utilisateur | Il authentifie l'utilisateur par certificat mais n'en sélectionne aucun dans le magasin de certificats (par exemple, sa configuration a été importée sans clés privées) : il ne peut pas se connecter                                                                                  | [Sélectionner son certificat utilisateur](../south-connectors/opcua.mdx#authentication-certificate) |
| Un connecteur MQTT ne sélectionne aucun certificat client        | Il s'authentifie par certificat mais n'en sélectionne aucun dans le magasin de certificats (par exemple, sa configuration a été importée sans clés privées) : il ne peut pas se connecter                                                                                              | [Sélectionner son certificat client](../south-connectors/mqtt.mdx#certificate-authentication)       |
| Une chaîne de connexion affaiblit TLS                            | La chaîne de connexion d'un connecteur MongoDB, ODBC ou OLE DB désactive la validation du certificat du serveur, ou le chiffrement                                                                                                                                                     | [Retirer ces options](#connection-strings-weakening-tls)                                            |

OIBus journalise chaque avertissement au démarrage de son serveur, lorsqu'il commence à communiquer avec OIAnalytics ou
à exporter ses journaux vers Loki, ou lorsque le connecteur se connecte, et la liste **À traiter** de la page
d'accueil le signale, avec un lien vers les paramètres et un vers la correction. Les avertissements sur un connecteur sont
signalés pour les connecteurs South et North activés, et les requêtes d'historique en cours. Le formulaire
d'enregistrement et les paramètres des journaux avertissent aussi pendant leur saisie avec une URL `http://` et des
identifiants. La page d'un connecteur ou d'une requête d'historique affiche ses avertissements, et son formulaire
avertit tant que ses paramètres envoient des identifiants sans TLS, ou que sa chaîne de connexion affaiblit TLS.

OIBus ne fait qu'avertir des identifiants envoyés en clair et accepte ces paramètres : OIAnalytics, Loki ou le serveur
d'un connecteur peuvent être joints par un réseau de confiance, ou à travers un proxy ou un tunnel qui chiffre la
connexion.

Un utilisateur peut **Ignorer** un avertissement qui ne s'applique pas, comme l'avertissement HTTP d'un serveur web
joint uniquement à travers un reverse proxy servant HTTPS. L'avertissement n'est masqué que pour cet utilisateur : les
autres utilisateurs le voient toujours, et OIBus le journalise toujours. Un avertissement sur un certificat auto-signé
n'est ignoré que pour ce certificat, et s'affiche à nouveau lorsqu'un autre certificat auto-signé est sélectionné. Un
avertissement sur un connecteur n'est ignoré que pour ce connecteur. Les
avertissements que l'utilisateur ignore restent listés sous la liste de la page d'accueil, derrière **Avertissements de
sécurité ignorés**, où **Afficher à nouveau** en remet un dans la liste.

### Identifiants envoyés en clair {#credentials-sent-in-clear}

Un connecteur envoie ses identifiants en clair lorsqu'il s'authentifie sur une connexion sans TLS :

| Connecteur                                                                                                      | Envoie ses identifiants en clair avec                                                                                                              | Correction                                       |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| [MQTT South](../south-connectors/mqtt.mdx) et [MQTT North](../north-connectors/mqtt.md)                         | Un nom d'utilisateur ou un mot de passe sur une URL `mqtt://`, `ws://` ou `tcp://`                                                                 | Utiliser une URL `mqtts://` ou `wss://`          |
| [REST South](../south-connectors/rest.mdx) et [REST North](../north-connectors/rest.md)                         | Une authentification (basique, jeton bearer ou clé d'API) sur un hôte `http://`                                                                    | Utiliser un hôte `https://`                      |
| InfluxDB [South](../south-connectors/influxdb.mdx) et [North](../north-connectors/influxdb.md), version 1       | Un nom d'utilisateur ou un mot de passe avec le protocole `http`, celui par défaut                                                                 | Sélectionner le protocole `https`                |
| InfluxDB [South](../south-connectors/influxdb.mdx) et [North](../north-connectors/influxdb.md), versions 2 et 3 | Un jeton sur une URL `http://`                                                                                                                     | Utiliser une URL `https://`                      |
| [FTP South](../south-connectors/ftp.mdx) et [FTP North](../north-connectors/ftp.md)                             | Un nom d'utilisateur ou un mot de passe avec le chiffrement `Aucun (FTP en clair)`                                                                 | Sélectionner le FTPS explicite ou implicite      |
| [MongoDB South](../south-connectors/mongodb.mdx)                                                                | Un nom d'utilisateur, dans les paramètres ou la chaîne de connexion, sur une chaîne de connexion `mongodb://` sans `tls=true`, ou avec `tls=false` | Ajouter `tls=true`, ou utiliser `mongodb+srv://` |
| [Azure Blob North](../north-connectors/azure-blob.md)                                                           | Un jeton SAS sur une URL personnalisée `http://`                                                                                                   | Utiliser une URL personnalisée `https://`        |

MongoDB authentifie par défaut avec SCRAM, qui n'envoie pas le mot de passe lui-même : ce qu'il échange peut tout de même
être capturé pour deviner le mot de passe hors ligne, et les requêtes et leurs résultats circulent en clair sur le réseau.

Le connecteur journalise l'avertissement à chacune de ses connexions.

### Chaînes de connexion affaiblissant TLS {#connection-strings-weakening-tls}

Les connecteurs South [MongoDB](../south-connectors/mongodb.mdx), [ODBC](../south-connectors/odbc.mdx) et
[OLE DB](../south-connectors/oledb.mdx) transmettent leur chaîne de connexion telle quelle à leur pilote : le pilote
établit TLS et valide le certificat du serveur avec son propre magasin de confiance, pas avec le magasin de certificats
d'OIBus. OIBus avertit tant que la chaîne de connexion contient l'une de ces options, quelle que soit la casse de la clé
(et, pour ODBC et OLE DB, ses espaces, tirets et tirets bas) et de la valeur :

| Connecteur et base de données                          | Option                                                                                                    | Effet                                                                        |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| MongoDB                                                | `tlsAllowInvalidCertificates=true`, `tlsInsecure=true`                                                    | Le certificat du serveur n'est pas validé                                    |
| MongoDB                                                | `tlsAllowInvalidHostnames=true`                                                                           | Le nom du serveur n'est pas vérifié par rapport à son certificat             |
| MongoDB                                                | `tls=false`, `ssl=false`                                                                                  | Pas de TLS, même avec `mongodb+srv://`                                       |
| ODBC, OLE DB : SQL Server                              | `TrustServerCertificate=yes` (ou `true`, `1`), `Trust Server Certificate=True`                            | Le certificat du serveur n'est pas validé                                    |
| ODBC, OLE DB : SQL Server                              | `Encrypt=no` (ou `false`, `optional`, `0`), `Use Encryption for Data=Optional` (ou `False`)               | Pas de chiffrement, sauf si le serveur l'exige                               |
| ODBC, OLE DB : PostgreSQL, MySQL                       | `SSLMode=disable`, `allow` ou `prefer` (`sslmode`, `SSL Mode`, `SSL-MODE` ; `DISABLED`, `PREFERRED`)      | Pas de TLS, ou TLS seulement si le serveur le propose, sans le valider       |
| ODBC, OLE DB : PostgreSQL, MySQL                       | `SSLMode=require` (`REQUIRED`)                                                                            | TLS, sans valider le certificat du serveur                                   |
| ODBC : pilotes Simba (Databricks, Spark, Hive, Impala) | `AllowSelfSignedServerCert=1`, `AllowHostNameCNMismatch=1`, `CAIssuedCertNamesMismatch=1`                 | Un certificat auto-signé est accepté, ou le nom du serveur n'est pas vérifié |
| ODBC : Snowflake                                       | `insecure_mode=true`                                                                                      | La révocation du certificat du serveur n'est pas vérifiée                    |
| ODBC, OLE DB : Oracle                                  | `SSL_SERVER_DN_MATCH=no` (ou `false`, `off`), dans une chaîne Easy Connect ou un descripteur de connexion | Le nom du serveur n'est pas vérifié par rapport à son certificat             |

Retirez ces options, et faites plutôt confiance au certificat du serveur dans le pilote : installez le certificat de son
autorité de certification dans le magasin de confiance que lit le pilote (le magasin de certificats du système pour les
pilotes SQL Server, celui de Windows sous Windows, `tlsCAFile` pour MongoDB, `sslrootcert` avec `sslmode=verify-full` pour PostgreSQL...). OIBus ne
fait qu'avertir et accepte ces options, car certains sites les utilisent avec un serveur interne sur un réseau de
confiance. Le connecteur journalise l'avertissement, avec les options trouvées, à chacune de ses connexions, et son
formulaire les affiche pendant la saisie de la chaîne de connexion.

Une chaîne de connexion sans aucune de ces options n'est pas vérifiée davantage : OIBus ne détermine pas si le pilote
utilise TLS (une chaîne de connexion `mongodb://` sans `tls=true`, un pilote qui ne chiffre pas par défaut), ni ne lit
les paramètres d'une source de données nommée avec `DSN=`. Pour PostgreSQL, préférez `sslmode=verify-full`, et pour
MySQL `SSLMODE=VERIFY_IDENTITY` : ils valident le certificat du serveur et son nom.

## Identité des serveurs {#server-identity}

Avant d'envoyer le moindre identifiant, les connecteurs OPC UA® (avec le **Mode de sécurité** `Sign` ou
`Sign and encrypt`) et SFTP, South et North, ainsi que les requêtes d'historique qui les utilisent, vérifient l'identité
du serveur auquel ils se connectent : le certificat d'un serveur OPC UA, la clé d'hôte d'un serveur SFTP. Un connecteur
ne se connecte qu'à un serveur présentant l'identité qu'il approuve : une entrée du
[magasin de certificats](./certificates.md), sélectionnée dans son paramètre **Certificat serveur approuvé**
(OPC UA : une autorité de certification, ou le certificat du serveur) ou **Clé d'hôte approuvée** (SFTP). Une autre
machine ne peut ainsi pas se faire passer pour le serveur afin de récupérer les identifiants, ou les données.

- **Approuver une identité** : tester la connexion, ou enregistrer ou démarrer un connecteur dont l'identité du serveur
  n'est pas encore approuvée, affiche l'identité que présente son serveur : son empreinte SHA-256 et, pour un
  certificat, son sujet, son émetteur, sa validité et ses noms. Comparez l'empreinte avec celle qu'affiche le serveur (son
  certificat, ou la sortie de `ssh-keygen -l -f <fichier de clé d'hôte>` sur le serveur SFTP) avant de l'approuver.
  **Approuver cette identité** ajoute le certificat ou la clé d'hôte au magasin de certificats, avec l'usage confiance
  (l'entrée déjà présente dans le magasin est réutilisée), et la sélectionne dans les paramètres du connecteur. Tant que
  l'identité n'est pas approuvée, un test de connexion s'arrête après cette vérification, pour qu'aucun identifiant ne
  soit envoyé au serveur.
- **Enregistrer sans approuver** : un connecteur peut être enregistré, ou démarré, sans approuver l'identité de son
  serveur : il attend alors que son serveur soit approuvé. Un connecteur ou une requête d'historique copié d'un autre
  approuve la même entrée du magasin.
- **Identité refusée** : quand le serveur présente une identité que le connecteur n'approuve pas, ou une autre que
  l'identité approuvée (son certificat ou sa clé d'hôte a été renouvelé, ou un autre serveur se fait passer pour lui), le
  connecteur refuse de se connecter et cesse de réessayer. La page du connecteur ou de la requête d'historique affiche
  l'identité présentée : **Vérifier et approuver** l'approuve et redémarre le connecteur. La page d'accueil liste les
  connecteurs, requêtes d'historique et l'enregistrement qui refusent leur serveur, chacun avec un lien vers sa page.
  OIBus n'approuve jamais une identité de lui-même.
- **Connecteurs TLS** : les connecteurs REST, OIAnalytics, MQTT et Azure Blob, les connecteurs PostgreSQL et MySQL® / MariaDB™ avec SSL, le connecteur Oracle Database™ avec SSL (TCPS, en mode thin), le connecteur InfluxDB en HTTPS, et
  l'enregistrement d'OIBus auprès d'OIAnalytics valident le certificat de leur serveur avec la validation **Standard**
  (les autorités de certification de Node.js et du système d'exploitation, voir [Validation standard](#standard-validation)), ou avec un **Certificat approuvé** du
  [magasin de certificats](./certificates.md#importing-a-trusted-certificate) : une autorité de certification, ou le certificat du serveur lui-même. Approuver
  l'identité présentée par un serveur après un test de connexion ajoute son certificat au magasin et le sélectionne.
  L'identité d'OIAnalytics est vérifiée et approuvée depuis la page d'enregistrement.
- **Envoi des journaux à Loki** : un serveur Loki `https://` est validé de la même façon, dans les
  [paramètres des journaux](../administration/engine-settings.mdx#loki), dont le test affiche son certificat pour lui faire
  confiance. Aucun journal n'est envoyé tant que son certificat n'est pas valide.
- **Identité révoquée** : un certificat ou une clé d'hôte [révoqué](./certificates.md#revoking-a-certificate)
  dans le magasin est refusé, quelle que soit la validation, et ne peut plus être approuvé tant qu'il n'est pas rétabli.
- **Traçabilité** : la page du connecteur indique l'entrée approuvée du magasin, qui l'a ajoutée et quand. L'approbation
  d'une identité est journalisée, et le magasin ainsi que les paramètres qui sélectionnent ses entrées sont conservés
  quand la configuration est [exportée et importée](../administration/config-export-import.mdx).
- **OIAnalytics** : OIAnalytics affiche l'identité du serveur quand il teste une connexion, et ne l'approuve qu'avec les
  [permissions **Flux de données**, **Gérer les certificats** et **Se connecter aux sources de données**](../administration/oianalytics-registration.mdx#command-permissions).

### Validation standard {#standard-validation}

La validation **Standard** vérifie le certificat du serveur, sa chaîne jusqu'à une autorité de certification de
confiance, ses dates de validité et son nom d'hôte, comme un navigateur. Elle fait confiance aux autorités de
certification fournies avec Node.js (la liste de Mozilla, la même sur toutes les machines) et à
[celles du système d'exploitation](../administration/engine-settings.mdx#standard-certificate-validation), lues depuis :

| Système d'exploitation | Où                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows                | Les magasins **Autorités de certification racines de confiance**, **Autorités de certification intermédiaires** et **Personnes autorisées** de l'ordinateur local (y compris les certificats déployés par stratégie de groupe et ceux des magasins d'entreprise), et les autorités racines et intermédiaires de confiance du compte qui exécute OIBus (`LocalSystem` pour le service) |
| macOS                  | Les certificats des trousseaux approuvés pour SSL (**Toujours approuver**)                                                                                                                                                                                                                                                                                                            |
| Linux                  | Le fichier `/etc/ssl/cert.pem` et le répertoire `/etc/ssl/certs` (rempli par `update-ca-certificates` sur Debian et Ubuntu, lié à `/etc/pki/tls/certs` sur Red Hat), ou le fichier et le répertoire des variables d'environnement `SSL_CERT_FILE` et `SSL_CERT_DIR`                                                                                                                   |

- **Quand** : elles sont lues une fois, au démarrage d'OIBus. La page du moteur indique combien ont été chargées, combien
  d'entre elles ne sont pas fournies avec Node.js (les internes), et où elles ont été lues. Quand aucune ne peut être
  lue, OIBus le journalise et fait confiance aux autorités de certification de Node.js seulement.
- **Révocation** : un certificat [révoqué](./certificates.md#revoking-a-certificate) dans le magasin de
  certificats d'OIBus est refusé, quelle que soit l'autorité de certification qui l'a émis. Une autorité de certification
  de Node.js ou du système d'exploitation se [révoque](./certificates.md#certification-authorities) depuis la
  page du magasin : la validation standard ne lui fait plus confiance, et un serveur qu'elle a certifié est refusé. Les
  certificats dont le système d'exploitation se méfie (le magasin **Certificats non autorisés** de Windows, **Ne jamais
  approuver** dans un trousseau) ne sont pas refusés pour autant : révoquez-les là.
- **Certificat approuvé** : la validation **Certificat approuvé** fait confiance au seul certificat sélectionné, jamais
  aux autorités de certification de Node.js ou du système d'exploitation.
- **Environnement** : les autorités de certification de la variable d'environnement `NODE_EXTRA_CA_CERTS` sont
  approuvées aussi. Celles du système d'exploitation sont toujours approuvées, quelle que soit `NODE_USE_SYSTEM_CA` : une
  erreur de certificat conseillant de lancer Node.js avec `--use-system-ca` ne s'applique pas à OIBus, qui le fait
  déjà.

## Proxy {#proxy}

Les connecteurs REST, OIAnalytics, Amazon S3, Azure Blob et Azure Data Explorer, ainsi que
l'[enregistrement d'OIBus auprès d'OIAnalytics](../administration/oianalytics-registration.mdx#network-configuration), peuvent faire
transiter leurs requêtes par un proxy, défini dans leurs paramètres **Proxy** : **Utiliser un proxy**, l'**URL du
proxy**, et le **Nom d'utilisateur** et le **Mot de passe** authentifiant OIBus auprès du proxy quand il les exige.
L'URL du proxy commence par `http://` ou `https://` : une URL avec un autre schéma est refusée à l'enregistrement, et un
connecteur refuse de l'utiliser (`Proxy URL "..." must start with http:// or https://`).

Avec un proxy `http://`, OIBus se connecte au proxy sans TLS. Les requêtes vers un serveur `https://` restent chiffrées
de bout en bout, dans un tunnel ouvert par le proxy (`CONNECT`), mais les identifiants du proxy, et les requêtes vers un
serveur `http://`, traversent le réseau en clair jusqu'au proxy.

### Proxy HTTPS {#https-proxy}

Avec un proxy `https://`, OIBus se connecte au proxy lui-même en TLS : la connexion au proxy est chiffrée, identifiants
compris, et OIBus valide le certificat présenté par le proxy avec la **Validation du certificat du proxy** :

- **Standard** : le certificat du proxy est validé comme le fait un navigateur, avec les autorités de certification de
  la [validation standard](#standard-validation).
- **Certificat approuvé** : il est validé avec le **Certificat approuvé** sélectionné dans le
  [magasin de certificats](./certificates.md#importing-a-trusted-certificate) : une autorité de certification du
  proxy, avec laquelle le certificat et le nom d'hôte du proxy sont validés, ou le certificat du proxy lui-même, qui doit
  correspondre exactement. Importez une autorité de certification interne ou un certificat auto-signé depuis le
  sélecteur.

Le certificat du proxy est validé en plus du certificat du serveur derrière lui, qui garde sa propre validation (la
**Validation du certificat serveur** des connecteurs REST et OIAnalytics et de l'enregistrement, la **Validation du
certificat du stockage** du connecteur Azure Blob, la validation standard des SDK Amazon S3 et Azure Data Explorer). Un proxy présentant un certificat qu'OIBus n'approuve pas, ou un certificat
[révoqué](./certificates.md#revoking-a-certificate), est refusé : les requêtes et les tests de connexion échouent
avec une erreur de certificat. Contrairement au certificat d'un serveur, le certificat d'un proxy n'est pas proposé à
l'approbation par le test de connexion : importez-le dans le magasin de certificats, puis sélectionnez-le.

Un OIBus dont le [serveur proxy sert en HTTPS](../administration/engine-settings.mdx#proxy-server-https) est un proxy
`https://` : les instances d'OIBus qui l'utilisent approuvent son certificat auto-signé, ou l'autorité de certification
qui l'a émis.

## Accès aux sources de données {#data-source-access}

Appliquez le principe du moindre privilège pour chaque système auquel OIBus se connecte :

- Créez un **compte dédié** pour OIBus — ne réutilisez pas de comptes de service partagés avec d'autres outils.
- Accordez des **permissions en lecture seule** pour les connecteurs South qui ne font qu'interroger des données.
- Restreignez le compte aux bases de données, tags ou topics spécifiques dont il a besoin — rien de plus large.
- Privilégiez une **authentification par clé ou par jeton** plutôt que par mot de passe lorsque le protocole le permet.
- Renouvelez les identifiants périodiquement et mettez-les à jour dans les paramètres des connecteurs OIBus.

## Intégrité du logiciel {#software-integrity}

- **Open source** : le code source complet est publiquement disponible sur
  [GitHub](https://github.com/OptimistikSAS/OIBus). Tous les commits passent par une revue d'équipe avant fusion.
- **Builds officiels** : les binaires de release sont construits par GitHub Actions à partir de la source taguée. Le pipeline
  de build est auditable via les workflows Actions du dépôt.
- **Surveillance des dépendances** : [Dependabot](https://github.com/OptimistikSAS/OIBus/security/dependabot)
  analyse en continu les dépendances à la recherche de vulnérabilités connues et ouvre des pull requests pour les mettre à jour.
- **Compilation personnalisée** : la licence open source et le code source public vous permettent de compiler OIBus depuis
  la source et de l'auditer indépendamment avant de le déployer dans des environnements sensibles.
- **Nomenclature logicielle** : chaque release stable livre une SBOM CycloneDX (`oibus-sbom.json`)
  listant tous les composants et leurs versions, prête pour l'analyse de vulnérabilités ou la conformité des licences.
  Voir [Nomenclature logicielle (SBOM)](./sbom.md) pour plus de détails.
- **Mises à jour vérifiées** : chaque archive de release a une [attestation de provenance de build](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds),
  signée avec Sigstore, qui prouve qu'elle a été construite par le workflow de release du dépôt OIBus à partir du tag de
  sa version. OIBus fait confiance à OIAnalytics pour ne proposer que des releases authentiques : avant d'envoyer une
  mise à jour, OIAnalytics vérifie l'attestation de l'archive et envoie son empreinte SHA-256 avec la commande de mise à
  jour. OIBus n'installe l'archive qu'il télécharge que si son empreinte est celle-ci, et seulement depuis un
  OIAnalytics joint sur un hôte `https://` dont il valide le certificat, avec la validation standard ou avec un
  certificat de confiance. Sinon, il refuse la mise à jour, la commande échoue et les logs en donnent la raison.
  Vérifiez vous-même une archive avec `gh attestation verify <archive> --repo OptimistikSAS/OIBus`. Voir
  [Processus de mise à niveau de version](../administration/oianalytics-registration.mdx#version-upgrade-process).

## Signaler une vulnérabilité {#reporting-a-vulnerability}

Signalez une vulnérabilité en privé, jamais dans une issue GitHub publique. Voir
[Signalement des vulnérabilités et mises à jour de sécurité](./vulnerability-disclosure.md) pour savoir comment la
signaler, ce qui se passe ensuite et comment vous êtes informé des correctifs de sécurité.
