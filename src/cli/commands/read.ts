import type { Command } from 'commander';
import { getProjectPaths, loadRuntimeConfig } from '@agent-relay/config';
import { createStorageAdapter } from '@agent-relay/storage/adapter';
import { handleCommandError } from '../helpers.js';
import { logger } from '../logger.js';

export function registerReadCommand(program: Command): void {
  program
    .command('read')
    .description('Read full message by ID (for truncated messages)')
    .argument('<id>', 'Message ID')
    .option('--storage <type>', 'Storage type override (jsonl, sqlite, memory)')
    .action(async (messageId, options: { storage?: string }) => {
      try {
        const paths = getProjectPaths();
        // Use runtime config to match daemon's storage type, CLI option overrides
        const runtimeConfig = loadRuntimeConfig();
        const storageType = options.storage ?? runtimeConfig?.storageType;
        const adapter = await createStorageAdapter(paths.dbPath, storageType ? { type: storageType } : undefined);

        if (!adapter.getMessageById) {
          logger.error('Storage does not support message lookup');
          process.exit(1);
        }

        const msg = await adapter.getMessageById(messageId);
        if (!msg) {
          logger.error(`Message not found: ${messageId}`);
          process.exit(1);
        }

        console.log(`From: ${msg.from}`);
        console.log(`To: ${msg.to}`);
        console.log(`Time: ${new Date(msg.ts).toISOString()}`);
        console.log('---');
        console.log(msg.body);
        await adapter.close?.();
      } catch (err: unknown) {
        handleCommandError(err);
      }
    });
}
