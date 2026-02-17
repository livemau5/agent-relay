import type { Command } from 'commander';
import path from 'node:path';
import { getProjectPaths } from '@agent-relay/config';
import { getTmuxPath } from '@agent-relay/wrapper';
import {
  execAsync,
  discoverRelaySessions,
  loadAgents,
  handleCommandError,
} from '../helpers.js';
import { logger } from '../logger.js';

export function registerGcCommand(program: Command): void {
  program
    .command('gc', { hidden: true })
    .description('Clean up orphaned tmux sessions (sessions with no connected agent)')
    .option('--dry-run', 'Show what would be cleaned without actually doing it')
    .option('--force', 'Kill all relay sessions regardless of connection status')
    .action(async (options: { dryRun?: boolean; force?: boolean }) => {
      try {
        const paths = getProjectPaths();
        const agentsPath = path.join(paths.teamDir, 'agents.json');

        // Get all relay tmux sessions
        const sessions = await discoverRelaySessions();
        if (!sessions.length) {
          logger.info('No relay tmux sessions found.');
          return;
        }

        // Get connected agents
        const connectedAgents = new Set<string>();
        if (!options.force) {
          const agents = loadAgents(agentsPath);
          // Consider an agent "connected" if last seen within 30 seconds
          const staleThresholdMs = 30_000;
          const now = Date.now();
          agents.forEach(a => {
            if (a.name && a.lastSeen) {
              const lastSeenTs = Date.parse(a.lastSeen);
              if (!Number.isNaN(lastSeenTs) && now - lastSeenTs < staleThresholdMs) {
                connectedAgents.add(a.name);
              }
            }
          });
        }

        // Find orphaned sessions
        const orphaned = sessions.filter(s =>
          options.force || (s.agentName && !connectedAgents.has(s.agentName))
        );

        if (!orphaned.length) {
          logger.info(`All ${sessions.length} session(s) have active agents.`);
          return;
        }

        logger.info(`Found ${orphaned.length} orphaned session(s):`);
        for (const session of orphaned) {
          console.log(`  - ${session.sessionName} (agent: ${session.agentName ?? 'unknown'})`);
        }

        if (options.dryRun) {
          logger.info('\nDry run - no sessions killed.');
          return;
        }

        // Kill orphaned sessions
        let killed = 0;
        const tmuxPath = getTmuxPath();
        for (const session of orphaned) {
          try {
            await execAsync(`"${tmuxPath}" kill-session -t ${session.sessionName}`);
            killed++;
            logger.info(`Killed: ${session.sessionName}`);
          } catch (err) {
            logger.error(`Failed to kill ${session.sessionName}: ${(err as Error).message}`);
          }
        }

        logger.info(`\nCleaned up ${killed}/${orphaned.length} session(s).`);
      } catch (err: unknown) {
        handleCommandError(err);
      }
    });
}
