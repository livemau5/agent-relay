import type { Command } from 'commander';
import path from 'node:path';
import { getProjectPaths } from '@agent-relay/config';
import {
  loadAgents,
  isInternalAgent,
  isAgentOnline,
  getAgentStatus,
  formatRelativeTime,
  handleCommandError,
} from '../helpers.js';
import { logger } from '../logger.js';

export function registerWhoCommand(program: Command): void {
  program
    .command('who')
    .description('Show currently active agents (last seen within 30 seconds)')
    .option('--all', 'Include internal/CLI agents')
    .option('--json', 'Output as JSON')
    .action(async (options) => {
      try {
        const paths = getProjectPaths();
        const agentsPath = path.join(paths.teamDir, 'agents.json');

        const allAgents = loadAgents(agentsPath);
        const visibleAgents = options.all
          ? allAgents
          : allAgents.filter(a => !isInternalAgent(a.name));

        const onlineAgents = visibleAgents.filter(isAgentOnline);

        if (options.json) {
          console.log(JSON.stringify(onlineAgents.map(a => ({ ...a, status: getAgentStatus(a) })), null, 2));
          return;
        }

        if (!onlineAgents.length) {
          const hint = options.all ? '' : ' (use --all to include internal/cli agents)';
          logger.info(`No active agents found${hint}.`);
          return;
        }

        console.log('NAME            STATUS   CLI       LAST SEEN');
        console.log('---------------------------------------------');
        onlineAgents.forEach((agent) => {
          const name = (agent.name ?? 'unknown').padEnd(15);
          const status = getAgentStatus(agent).padEnd(8);
          const cli = (agent.cli ?? '-').padEnd(8);
          const lastSeen = formatRelativeTime(agent.lastSeen);
          console.log(`${name} ${status} ${cli} ${lastSeen}`);
        });
      } catch (err: unknown) {
        handleCommandError(err);
      }
    });
}
