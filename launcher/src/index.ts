import path from 'node:path';

import Launcher from './launcher';
import { switchAccountIfAsked } from './run-as';
import UserRepository from './user.repository';
import { readLauncherOptions, removeLauncherOnlyArguments } from './utils';

const workDir = path.resolve(process.cwd(), 'binaries');
const updateDir = path.resolve(process.cwd(), 'update');
const backupDir = path.resolve(process.cwd(), 'backup');

let launcher: Launcher | null = null;

const main = async (): Promise<void> => {
  let options: ReturnType<typeof readLauncherOptions>;
  try {
    options = readLauncherOptions(process.argv.slice(2));
  } catch (error: unknown) {
    console.error(`Invalid command line: ${(error as Error).message}`);
    process.exitCode = 1;
    return;
  }
  const { config: resolvedConfig, version, resetPassword } = options;

  // In the Docker image, before anything is written in the data folder (the password reset included)
  try {
    const accountMessage = await switchAccountIfAsked(resolvedConfig);
    if (accountMessage) {
      console.info(accountMessage);
    }
  } catch (error: unknown) {
    console.error(`Could not switch to the account of OIBUS_RUN_AS: ${(error as Error).message}`);
    process.exitCode = 1;
    return;
  }

  if (resetPassword) {
    try {
      const repository = new UserRepository(path.resolve(resolvedConfig, 'oibus.db'));
      await repository.resetAdmin();
      console.info('Admin user reset to default credentials.');
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Failed to reset admin user: ${message}`);
      process.exitCode = 1;
    }
    return;
  }

  const sanitizedArgs = removeLauncherOnlyArguments(process.argv.slice(1));
  launcher = new Launcher(workDir, updateDir, backupDir, resolvedConfig, version, sanitizedArgs);
  launcher.start();
};

void main();

let stopping = false;
// Catch Ctrl+C and properly stop OIBus and the Launcher
process.on('SIGINT', () => {
  if (stopping) {
    return;
  }

  console.info('SIGINT (Ctrl+C) received. Stopping everything.');
  stopping = true;

  launcher?.stop();
});
