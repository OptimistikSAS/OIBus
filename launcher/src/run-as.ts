import type { Stats } from 'node:fs';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * The account OIBus runs as in the Docker image (`65532:65532`, the user of the image): a launcher started as root
 * (`--user 0`) gives the data folder to it and switches to it, one that is not root checks it can write the data folder
 */
export const RUN_AS_VARIABLE = 'OIBUS_RUN_AS';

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
 * The home folder of OIBus: pkg extracts its native modules in `$HOME/.cache`. The home of the account when it has a
 * writable one (`/home/nonroot` in the image), a folder of the temporary folder otherwise (root's home after a switch, `/`
 * for a uid with no user, as given by OpenShift).
 */
const useWritableHome = async (uid: number): Promise<void> => {
  try {
    const home = os.userInfo().homedir;
    await fs.access(home, constants.W_OK);
    process.env.HOME = home;
  } catch {
    process.env.HOME = path.join(os.tmpdir(), `oibus-${uid}`);
    await fs.mkdir(process.env.HOME, { recursive: true, mode: 0o700 });
  }
};

/**
 * What OIBus could not write in the data folder: the folder itself and what it holds directly (its databases and folders)
 */
const findUnwritable = async (dataFolder: string): Promise<Array<string>> => {
  const entries = [dataFolder, ...(await fs.readdir(dataFolder)).map(name => path.join(dataFolder, name))];
  const unwritable: Array<string> = [];
  for (const entry of entries) {
    try {
      await fs.access(entry, constants.W_OK);
    } catch {
      unwritable.push(entry);
    }
  }
  return unwritable;
};

/**
 * Sets up the account of OIBus in the Docker image, which sets `OIBUS_RUN_AS` and runs as that account:
 * - started as root (`--user 0`), the launcher gives the data folder to the account (what it holds of other owners, the
 *   volume of an older image running as root included) and switches to it: starting once as root moves an existing
 *   volume. `OIBUS_RUN_AS=` (empty) keeps root.
 * - otherwise, the launcher checks it can write the data folder, and says how to give it when it cannot (the volume of
 *   an older image, a host folder of another owner) instead of letting OIBus fail on its databases.
 *
 * Out of the image (no `OIBUS_RUN_AS`) or on Windows, nothing is done.
 * @returns what was done, to log
 * @throws Error when the data folder cannot be written, with how to fix it
 */
export const switchAccountIfAsked = async (dataFolder: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> => {
  const variable = env[RUN_AS_VARIABLE];
  if (variable === undefined || typeof process.getuid !== 'function') {
    return null;
  }
  const account = parseRunAs(variable);
  const uid = process.getuid();

  if (uid !== 0) {
    let unwritable: Array<string>;
    try {
      await fs.mkdir(dataFolder, { recursive: true, mode: 0o700 });
      unwritable = await findUnwritable(dataFolder);
    } catch {
      unwritable = [dataFolder];
    }
    if (unwritable.length > 0) {
      const gid = process.getgid!();
      const listed = unwritable.slice(0, 3).join(', ') + (unwritable.length > 3 ? ` and ${unwritable.length - 3} more` : '');
      throw new Error(
        `OIBus runs as ${uid}:${gid} and cannot write ${listed} (the volume of an older image, which ran as ` +
          `root, or a host folder of another owner). Start the container once with --user 0 to give the data folder to ` +
          `${account ? `${account.uid}:${account.gid}` : `${uid}:${gid}`}, or give it yourself (chown -R ${uid}:${gid} on the host folder).`
      );
    }
    await useWritableHome(uid);
    return null;
  }

  if (!account) {
    return `Running as root (${RUN_AS_VARIABLE} is empty)`;
  }
  await fs.mkdir(dataFolder, { recursive: true, mode: 0o700 });
  const given = await chownRecursive(dataFolder, account);
  process.setgroups!([account.gid]);
  process.setgid!(account.gid);
  process.setuid!(account.uid);
  await useWritableHome(account.uid);
  return (
    `Started as root, running as ${account.uid}:${account.gid}` +
    (given > 0 ? `, to which the data folder ${dataFolder} was given (${given} files and folders)` : '')
  );
};
