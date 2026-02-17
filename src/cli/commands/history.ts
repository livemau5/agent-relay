import type { Command } from 'commander';
import { getProjectPaths, loadRuntimeConfig } from '@agent-relay/config';
import { createStorageAdapter } from '@agent-relay/storage/adapter';
import { parseSince, handleCommandError } from '../helpers.js';
import { logger } from '../logger.js';

export function registerHistoryCommand(program: Command): void {
  program
    .command('history')
    .description('Show recent message history')
    .option('-n, --limit <count>', 'Number of messages to show', '50')
    .option('-f, --from <agent>', 'Filter by sender')
    .option('-t, --to <agent>', 'Filter by recipient')
    .option('--thread <id>', 'Filter by thread ID')
    .option('--since <time>', 'Since time (e.g., "1h", "30m", "2024-01-01")')
    .option('--json', 'Output as JSON')
    .option('--storage <type>', 'Storage type override (jsonl, sqlite, memory)')
    .action(async (options: { limit?: string; from?: string; to?: string; thread?: string; since?: string; json?: boolean; storage?: string }) => {
      try {
        const paths = getProjectPaths();
        // Use runtime config to match daemon's storage type, CLI option overrides
        const runtimeConfig = loadRuntimeConfig();
        const storageType = options.storage ?? runtimeConfig?.storageType;
        const adapter = await createStorageAdapter(paths.dbPath, storageType ? { type: storageType } : undefined);
        const limit = Number.parseInt(options.limit ?? '50', 10) || 50;
        const sinceTs = parseSince(options.since);

        try {
          const messages = await adapter.getMessages({
            limit,
            from: options.from,
            to: options.to,
            thread: options.thread,
            sinceTs,
            order: 'desc',
          });

          if (options.json) {
            const payload = messages.map((m) => ({
              id: m.id,
              ts: m.ts,
              timestamp: new Date(m.ts).toISOString(),
              from: m.from,
              to: m.to,
              topic: m.topic,
              thread: m.thread,
              kind: m.kind,
              body: m.body,
              status: m.status,
            }));
            console.log(JSON.stringify(payload, null, 2));
            return;
          }

          if (!messages.length) {
            logger.info('No messages found.');
            return;
          }

          messages.forEach((msg) => {
            const ts = new Date(msg.ts).toISOString();
            const meta: string[] = [];
            if (msg.thread) meta.push(`thread:${msg.thread}`);
            if (msg.status && msg.status !== 'read') meta.push(`status:${msg.status}`);
            if (msg.is_broadcast) meta.push('broadcast');
            const metaStr = meta.length ? ` [${meta.join(', ')}]` : '';
            const body = msg.body.length > 200 ? `${msg.body.slice(0, 197)}...` : msg.body;
            console.log(`[${ts}] ${msg.from} -> ${msg.to}${metaStr}: ${body}`);
          });
        } finally {
          await adapter.close?.();
        }
      } catch (err: unknown) {
        handleCommandError(err);
      }
    });
}
