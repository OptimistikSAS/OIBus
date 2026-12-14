import type { Stats } from 'node:fs';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * The account a launcher started as root switches to: `OIBUS_RUN_AS`, set by the Docker image (`65532:65532`)
 */
export const RUN_AS_VARIABLE = 'OIBUS_RUN_AS';
/**
 * Set to `true` to give an existing data folder of another owner (the volume of an image running as root) to the
 * account of `OIBUS_RUN_AS`
 */
export const RUN_AS_MIGRATE_VARIABLE = 'OIBUS_RUN_AS_MIGRATE';

export interface RunAsAccount {
  uid: number;
  gid: number;
}

/**
 * The account of `OIBUS_RUN_AS`: `uid:gid`, or `uid` alone for the group of the same id. Empty or not set: none, the
 * launcher keeps its account.
 * @throws Error for another value: running as root by mistake would be worse than not starting
 */
export const parseRunAs = (value: string | undefined): RunAsAccount | null => {
  if (value === undefined || value.trim() === '') {
    return null;
  }
  const match = /^(\d+)(?::(\d+))?$/.exec(value.trim());
  if (!match) {
    throw new Error(`${RUN_AS_VARIABLE} must be uid or uid:gid (numbers), not "${value}"`);
  }
  const uid = Number(match[1]);
  return { uid, gid: match[2] === undefined ? uid : Number(match[2]) };
};

const isTrue = (value: string | undefined): boolean => ['true', '1', 'yes', 'y'].includes((value ?? '').trim().toLowerCase());

/**
 * Gives a folder and everything it holds to an account, leaving out what it already owns. Links are changed themselves,
 * never what they point to, and a mount inside the folder (a host folder bind-mounted in the data folder) is left as it
 * is: it is not the launcher's to give.
 * @returns how many files and folders were given
 */
export const chownRecursive = async (folder: string, account: RunAsAccount): Promise<number> => {
  const root = await fs.lstat(folder);
  let changed = 0;
  const visit = async (entryPath: string, stats: Stats): Promise<void> => {
    if (stats.uid !== account.uid || stats.gid !== account.gid) {
      await fs.lchown(entryPath, account.uid, account.gid);
      changed++;
    }
    if (!stats.isDirectory()) {
      return;
    }
    for (const name of await fs.readdir(entryPath)) {
      const childPath = path.join(entryPath, name);
      const childStats = await fs.lstat(childPath);
      if (childStats.dev === root.dev) {
        await visit(childPath, childStats);
      }
    }
  };
  await visit(folder, root);
  return changed;
};

/**
 * The home folder of the account switched to: pkg extracts the native modules of OIBus in `$HOME/.cache`, which was the
 * home of root. The home of the account when it has a writable one (`/home/nonroot` in the image), a folder of the
 * temporary folder otherwise.
 */
const useHomeOf = async (account: RunAsAccount): Promise<void> => {
  try {
    const home = os.userInfo().homedir;
    await fs.access(home, constants.W_OK);
    process.env.HOME = home;
  } catch {
    process.env.HOME = path.join(os.tmpdir(), `oibus-${account.uid}`);
    await fs.mkdir(process.env.HOME, { recursive: true, mode: 0o700 });
  }
};

/**
 * Switches the launcher, and so OIBus, to the account of `OIBUS_RUN_AS` when it runs as root (in the Docker image).
 * An existing instance keeps its account: the account switches only when the data folder is new (no `oibus.db` yet: it
 * is then given to the account), when its `oibus.db` already belongs to the account (what other owners wrote in it is
 * then given back to the account), or when `OIBUS_RUN_AS_MIGRATE` is
 * `true` (the data folder is then given to the account). Otherwise, the launcher stays root and says how to move. A
 * launcher that is not root (`--user`, `runAsUser` of Kubernetes) or on Windows keeps its account.
 * @returns what was done, to log
 */
export const switchAccountIfAsked = async (dataFolder: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> => {
  const account = parseRunAs(env[RUN_AS_VARIABLE]);
  if (!account || typeof process.getuid !== 'function' || process.getuid() !== 0) {
    return null;
  }

  await fs.mkdir(dataFolder, { recursive: true, mode: 0o700 });
  // The owner of the configuration tells who ran OIBus: the folder itself may come from the image, owned by the account,
  // with the files of an OIBus running as root
  let owner: number | null = null;
  try {
    owner = (await fs.stat(path.join(dataFolder, 'oibus.db'))).uid;
  } catch {
    // no configuration yet: a new data folder
  }
  let message: string;
  if (owner === null) {
    await chownRecursive(dataFolder, account);
    message = `Running as ${account.uid}:${account.gid}, to which the new data folder ${dataFolder} was given`;
  } else if (owner === account.uid) {
    // What OIBus wrote while it ran as root (OIBUS_RUN_AS= or --user 0 for a while) would stop it once switched
    const given = await chownRecursive(dataFolder, account);
    message =
      `Running as ${account.uid}:${account.gid}, the owner of the data folder ${dataFolder}` +
      (given > 0 ? ` (${given} files and folders of other owners given back to it)` : '');
  } else if (isTrue(env[RUN_AS_MIGRATE_VARIABLE])) {
    await chownRecursive(dataFolder, account);
    message = `Running as ${account.uid}:${account.gid}, to which the data folder ${dataFolder} was given (${RUN_AS_MIGRATE_VARIABLE})`;
  } else {
    return (
      `Running as root: the data folder ${dataFolder} belongs to ${owner}. Set ${RUN_AS_MIGRATE_VARIABLE}=true to give it to ` +
      `${account.uid}:${account.gid} and run as that account, or ${RUN_AS_VARIABLE}= (empty) to hide this message.`
    );
  }
  process.setgroups!([account.gid]);
  process.setgid!(account.gid);
  process.setuid!(account.uid);
  await useHomeOf(account);
  return message;
};
