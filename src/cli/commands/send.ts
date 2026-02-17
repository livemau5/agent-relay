import type { Command } from 'commander';
import { getProjectPaths } from '@agent-relay/config';
import { RelayClient } from '@agent-relay/sdk';
import { logger } from '../logger.js';

export function registerSendCommand(program: Command): void {
  program
    .command('send')
    .description('Send a message to an agent')
    .argument('<agent>', 'Target agent name (or * for broadcast, #channel for channel)')
    .argument('<message>', 'Message to send')
    .option('--from <name>', 'Sender name', '__cli_sender__')
    .option('--thread <id>', 'Thread identifier')
    .action(async (agent: string, message: string, options: { from: string; thread?: string }) => {
      const paths = getProjectPaths();

      const client = new RelayClient({
        socketPath: paths.socketPath,
        agentName: options.from,
        entityType: 'user',
        quiet: true,
        reconnect: false,
        maxReconnectAttempts: 0,
        reconnectDelayMs: 0,
        reconnectMaxDelayMs: 0,
      });

      try {
        await client.connect();

        const sent = client.sendMessage(agent, message, 'message', undefined, options.thread);
        if (sent) {
          logger.info(`Message sent to ${agent}`);
        } else {
          logger.error('Failed to send message');
          process.exit(1);
        }

        client.disconnect();
      } catch (err: unknown) {
        const errCode = (err as NodeJS.ErrnoException)?.code;
        const errMsg = err instanceof Error ? err.message : String(err);
        if (errCode === 'ECONNREFUSED' || errCode === 'ENOENT' || errMsg.includes('Cannot connect')) {
          logger.error('Cannot connect to daemon. Is it running?');
          logger.info("Run 'agent-relay up' to start the daemon.");
        } else {
          logger.error(`Failed to send message: ${errMsg}`);
        }
        process.exit(1);
      }
    });
}
