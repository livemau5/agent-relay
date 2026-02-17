import type { Command } from 'commander';
import { getProjectPaths } from '@agent-relay/config';
import { RelayClient } from '@agent-relay/sdk';
import { logger } from '../logger.js';

export function registerSetModelCommand(program: Command): void {
  program
    .command('set-model')
    .description('Switch the model of a running spawned agent')
    .argument('<name>', 'Agent name')
    .argument('<model>', 'Target model (e.g., opus, sonnet, haiku)')
    .option('--timeout <ms>', 'Idle wait timeout in milliseconds', '30000')
    .action(async (name: string, model: string, options: { timeout?: string }) => {
      const paths = getProjectPaths();
      const timeoutMs = parseInt(options.timeout || '30000', 10);

      try {
        const client = new RelayClient({
          socketPath: paths.socketPath,
          agentName: '__cli_set_model__',
          quiet: true,
          reconnect: false,
          maxReconnectAttempts: 0,
          reconnectDelayMs: 0,
          reconnectMaxDelayMs: 0,
        });

        await client.connect();

        const result = await client.setWorkerModel(name, model, { timeoutMs }, timeoutMs + 15000);

        await client.disconnect();

        if (result.success) {
          logger.info(`Model switched for ${name}: ${result.previousModel || 'unknown'} \u2192 ${result.model || model}`);
          process.exit(0);
        } else {
          logger.error(`Failed to switch model for ${name}: ${result.error}`);
          process.exit(1);
        }
      } catch (err: unknown) {
        const errObj = err as { code?: string; message?: string };
        if (errObj.code === 'ENOENT' || errObj.message?.includes('ECONNREFUSED')) {
          logger.error('Cannot connect to daemon. Is it running?');
          logger.info("Run 'agent-relay up' to start the daemon.");
        } else {
          logger.error(`Failed to switch model for ${name}: ${errObj.message ?? String(err)}`);
        }
        process.exit(1);
      }
    });
}
