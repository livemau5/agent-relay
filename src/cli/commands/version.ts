import type { Command } from 'commander';
import { VERSION, execAsync, handleCommandError } from '../helpers.js';
import { logger } from '../logger.js';
import { checkForUpdates } from '@agent-relay/utils';

export function registerVersionCommand(program: Command): void {
  program
    .command('version')
    .description('Show version information')
    .action(() => {
      console.log(`agent-relay v${VERSION}`);
    });
}

export function registerUpdateCommand(program: Command): void {
  program
    .command('update')
    .description('Check for updates and install if available')
    .option('--check', 'Only check for updates, do not install')
    .action(async (options: { check?: boolean }) => {
      try {
        logger.info(`Current version: ${VERSION}`);
        logger.info('Checking for updates...');

        const info = await checkForUpdates(VERSION);

        if (info.error) {
          logger.error(`Failed to check for updates: ${info.error}`);
          process.exit(1);
        }

        if (!info.updateAvailable) {
          logger.info('You are running the latest version.');
          return;
        }

        logger.info(`New version available: ${info.latestVersion}`);

        if (options.check) {
          logger.info('Run `agent-relay update` to install.');
          return;
        }

        logger.info('Installing update...');
        const { stdout, stderr } = await execAsync('npm install -g agent-relay@latest');
        if (stdout) console.log(stdout);
        if (stderr) console.error(stderr);
        logger.info(`Successfully updated to ${info.latestVersion}`);
      } catch (err) {
        logger.error(`Failed to install update: ${(err as Error).message}`);
        logger.info('Try running manually: npm install -g agent-relay@latest');
        process.exit(1);
      }
    });
}
