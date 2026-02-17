import type { Command } from 'commander';
import { getProjectPaths } from '@agent-relay/config';
import { RelayClient } from '@agent-relay/sdk';
import { DEFAULT_DASHBOARD_PORT } from '../helpers.js';
import { logger } from '../logger.js';

export function registerReleaseCommand(program: Command): void {
  program
    .command('release')
    .description('Release a spawned agent via API (no terminal required)')
    .argument('<name>', 'Agent name to release')
    .option('--port <port>', 'Dashboard port', DEFAULT_DASHBOARD_PORT)
    .action(async (name: string, options: { port?: string }) => {
      const port = options.port || DEFAULT_DASHBOARD_PORT;

      // Try daemon socket first (preferred - no dashboard required)
      const paths = getProjectPaths();
      let daemonReleaseSucceeded = false;

      try {
        const client = new RelayClient({
          socketPath: paths.socketPath,
          agentName: '__cli_releaser__',
          quiet: true,
          reconnect: false,
          maxReconnectAttempts: 0,
          reconnectDelayMs: 0,
          reconnectMaxDelayMs: 0,
        });

        await client.connect();

        const result = await client.release(name);

        // Set success flag BEFORE disconnect - disconnect errors shouldn't mask release success
        daemonReleaseSucceeded = true;
        await client.disconnect();

        if (result.success) {
          logger.info(`Released agent: ${name}`);
          process.exit(0);
        } else {
          logger.error(`Failed to release ${name}: ${result.error || 'Unknown error'}`);
          process.exit(1);
        }
      } catch (daemonErr: unknown) {
        // If daemon connection failed, try HTTP API as fallback
        const errMsg = daemonErr instanceof Error ? daemonErr.message : String(daemonErr);
        const errCode = (daemonErr as NodeJS.ErrnoException)?.code;
        if (errMsg?.includes('ENOENT') || errMsg?.includes('ECONNREFUSED') || errCode === 'ENOENT') {
          // Socket doesn't exist or daemon not running - try HTTP API
        } else if (!daemonReleaseSucceeded) {
          // Other error during release - report it
          logger.error(`Failed to release ${name}: ${errMsg}`);
          process.exit(1);
        }
      }

      // Fall back to HTTP API (dashboard) if daemon not available
      try {
        const response = await fetch(`http://localhost:${port}/api/spawned/${encodeURIComponent(name)}`, {
          method: 'DELETE',
        });

        const result = await response.json() as { success: boolean; error?: string };

        if (result.success) {
          logger.info(`Released agent: ${name}`);
          process.exit(0);
        } else {
          logger.error(`Failed to release ${name}: ${result.error || 'Unknown error'}`);
          process.exit(1);
        }
      } catch (err: unknown) {
        // If API call fails, try to provide helpful error message
        if (err instanceof Error && (err as NodeJS.ErrnoException).code === 'ECONNREFUSED') {
          logger.error('Cannot connect to daemon. Is it running?');
          logger.info("Run 'agent-relay up' to start the daemon.");
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          logger.error(`Failed to release ${name}: ${msg}`);
        }
        process.exit(1);
      }
    });
}
