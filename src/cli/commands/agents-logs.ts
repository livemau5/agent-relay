import type { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import { spawn as spawnProcess } from 'node:child_process';
import { getProjectPaths } from '@agent-relay/config';
import { getWorkerLogsDir } from '@agent-relay/bridge';
import { execAsync } from '../helpers.js';
import { logger } from '../logger.js';

export function registerAgentsLogsCommand(program: Command): void {
  program
    .command('agents:logs')
    .description('Show recent output from a spawned agent')
    .argument('<name>', 'Agent name')
    .option('-n, --lines <n>', 'Number of lines to show', '50')
    .option('-f, --follow', 'Follow output (like tail -f)')
    .action(async (name: string, options: { lines?: string; follow?: boolean }) => {
      const paths = getProjectPaths();
      const logsDir = getWorkerLogsDir(paths.projectRoot);
      const logFile = path.join(logsDir, `${name}.log`);

      if (!fs.existsSync(logFile)) {
        logger.error(`No logs found for agent "${name}"`);
        logger.info(`Log file not found: ${logFile}`);
        logger.info("Run 'agent-relay agents' to see available agents");
        process.exit(1);
      }

      if (options.follow) {
        logger.info(`Following logs for ${name} (Ctrl+C to stop)...`);
        console.log('\u2500'.repeat(50));

        // Use tail -f approach
        const child = spawnProcess('tail', ['-f', logFile], {
          stdio: ['ignore', 'inherit', 'inherit'],
        });

        process.on('SIGINT', () => {
          child.kill();
          logger.info('Stopped following');
          process.exit(0);
        });

        child.on('exit', () => {
          process.exit(0);
        });
      } else {
        try {
          const lines = parseInt(options.lines || '50', 10);
          const { stdout } = await execAsync(`tail -n ${lines} "${logFile}"`);
          logger.info(`Logs for ${name} (last ${lines} lines):`);
          console.log('\u2500'.repeat(50));
          console.log(stdout || '(empty)');
        } catch (err) {
          logger.error(`Failed to read logs: ${(err as Error).message}`);
        }
      }
    });
}
