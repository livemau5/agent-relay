import type { Command } from 'commander';
import fs from 'node:fs';
import { getProjectPaths } from '@agent-relay/config';
import { RelayClient } from '@agent-relay/sdk';
import { discoverRelaySessions, logRelaySessions, handleCommandError } from '../helpers.js';
import { logger } from '../logger.js';

export function registerStatusCommand(program: Command): void {
  program
    .command('status')
    .description('Check daemon status')
    .action(async () => {
      try {
        const paths = getProjectPaths();
        const relaySessions = await discoverRelaySessions();

        if (!fs.existsSync(paths.socketPath)) {
          logger.info('Status: STOPPED');
          logRelaySessions(relaySessions);
          return;
        }

        const client = new RelayClient({
          agentName: '__status__',
          socketPath: paths.socketPath,
          reconnect: false,
        });

        try {
          await client.connect();
          logger.info('Status: RUNNING');
          logger.info(`Socket: ${paths.socketPath}`);
          try {
            const status = await client.getStatus();
            if (status.storage) {
              const storage = status.storage;
              const healthPrefix = storage.persistent ? '\u2705 Persistent' : '\u26a0\ufe0f  Non-persistent';
              const driver = storage.driver || 'unknown';
              logger.info(`Storage: ${healthPrefix} (${driver})`);
              if (!storage.persistent) {
                const fix = driver === 'memory'
                  ? 'npm rebuild better-sqlite3'
                  : 'Check storage configuration';
                logger.info(`         To fix: ${fix}`);
              }
              if (storage.error) {
                logger.info(`         Note: ${storage.error}`);
              }
            }
          } catch (err) {
            logger.warn(`failed to read storage health: ${(err as Error).message}`);
          }
          logRelaySessions(relaySessions);
          client.disconnect();
        } catch {
          logger.info('Status: STOPPED');
          logRelaySessions(relaySessions);
        }
      } catch (err: unknown) {
        handleCommandError(err);
      }
    });
}
