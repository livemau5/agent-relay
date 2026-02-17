import type { Command } from 'commander';
import { getProjectPaths } from '@agent-relay/config';
import { readWorkersMetadata } from '@agent-relay/bridge';
import { logger } from '../logger.js';

export function registerAgentsKillCommand(program: Command): void {
  program
    .command('agents:kill')
    .description('Kill a spawned agent')
    .argument('<name>', 'Agent name')
    .option('--force', 'Skip graceful shutdown, kill immediately')
    .action(async (name: string, options: { force?: boolean }) => {
      const paths = getProjectPaths();
      const workers = readWorkersMetadata(paths.projectRoot);
      const worker = workers.find(w => w.name === name);

      if (!worker) {
        logger.error(`Spawned agent "${name}" not found`);
        logger.info("Run 'agent-relay agents' to see available agents");
        process.exit(1);
      }

      if (!worker.pid) {
        logger.error(`Agent "${name}" has no PID recorded`);
        process.exit(1);
      }

      try {
        if (!options.force) {
          // Try graceful shutdown first (SIGTERM)
          logger.info(`Sending SIGTERM to ${name} (pid: ${worker.pid})...`);
          process.kill(worker.pid, 'SIGTERM');
          // Wait for graceful shutdown
          await new Promise(r => setTimeout(r, 2000));

          // Check if still running
          try {
            process.kill(worker.pid, 0); // Check if process exists
            logger.info('Agent still running, sending SIGKILL...');
            process.kill(worker.pid, 'SIGKILL');
          } catch {
            // Process no longer exists, graceful shutdown worked
          }
        } else {
          // Force kill immediately
          logger.info(`Force killing ${name} (pid: ${worker.pid})...`);
          process.kill(worker.pid, 'SIGKILL');
        }

        logger.info(`Killed agent: ${name}`);
      } catch (err: unknown) {
        if (err instanceof Error && (err as NodeJS.ErrnoException).code === 'ESRCH') {
          logger.info(`Agent ${name} is no longer running (pid: ${worker.pid})`);
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          logger.error(`Failed to kill ${name}: ${msg}`);
          process.exit(1);
        }
      }
    });
}
