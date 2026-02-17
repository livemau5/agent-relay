import type { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import { getProjectPaths } from '@agent-relay/config';
import { readWorkersMetadata } from '@agent-relay/bridge';
import {
  loadAgents,
  isVisibleAgent,
  getAgentStatus,
  handleCommandError,
} from '../helpers.js';
import { logger } from '../logger.js';

export function registerAgentsCommand(program: Command): void {
  program
    .command('agents')
    .description('List connected agents and spawned workers')
    .option('--all', 'Include internal/CLI agents')
    .option('--json', 'Output as JSON')
    .action(async (options) => {
      try {
        const paths = getProjectPaths();
        const agentsPath = path.join(paths.teamDir, 'agents.json');
        const connectedAgentsPath = path.join(paths.teamDir, 'connected-agents.json');

        // Load registered agents
        const allAgents = loadAgents(agentsPath);
        const agents = options.all
          ? allAgents
          : allAgents.filter(isVisibleAgent);

        // Load spawned workers
        const workers = readWorkersMetadata(paths.projectRoot);

        // Load currently connected agents (agents with active socket connections)
        let connectedAgentNames: Set<string> = new Set();
        let connectedUpdatedAt = 0;
        try {
          if (fs.existsSync(connectedAgentsPath)) {
            const connectedData = JSON.parse(fs.readFileSync(connectedAgentsPath, 'utf-8'));
            connectedAgentNames = new Set([
              ...(connectedData.agents || []),
              ...(connectedData.users || []),
            ]);
            connectedUpdatedAt = connectedData.updatedAt || 0;
          }
        } catch {
          // If file doesn't exist or is invalid, fall back to registry-based status
        }

        // Check if connected-agents.json is fresh (within 30 seconds)
        const isConnectedAgentsStale = Date.now() - connectedUpdatedAt > 30_000;

        // Merge agents and workers
        interface CombinedAgent {
          name: string;
          status: string;
          cli: string;
          lastSeen?: string;
          team?: string;
          pid?: number;
        }

        const combined: CombinedAgent[] = [];

        // Add registered agents
        agents.forEach((agent) => {
          const worker = workers.find(w => w.name === agent.name);
          // Use connected-agents.json if fresh, otherwise fall back to registry lastSeen
          let status: string;
          if (!isConnectedAgentsStale && connectedAgentNames.size > 0) {
            // We have fresh connected-agents data - use actual connection status
            status = connectedAgentNames.has(agent.name ?? '') ? 'ONLINE' : 'OFFLINE';
          } else {
            // Fall back to registry-based status
            status = getAgentStatus(agent);
          }
          combined.push({
            name: agent.name ?? 'unknown',
            status,
            cli: agent.cli ?? '-',
            lastSeen: agent.lastSeen,
            team: worker?.team,
            pid: worker?.pid,
          });
        });

        // Add workers not in registry (orphaned or not yet registered)
        workers.forEach((worker) => {
          const existsInAgents = agents.some(a => a.name === worker.name);
          if (!existsInAgents) {
            combined.push({
              name: worker.name || 'unknown',
              status: 'ONLINE',
              cli: worker.cli || '-',
              team: worker.team,
              pid: worker.pid,
            });
          }
        });

        if (options.json) {
          console.log(JSON.stringify(combined, null, 2));
          return;
        }

        if (!combined.length) {
          const hint = options.all ? '' : ' (use --all to include internal/cli agents)';
          logger.info(`No agents found. Ensure the daemon is running and agents are connected${hint}.`);
          return;
        }

        console.log('NAME            STATUS   CLI       TEAM');
        console.log('\u2500'.repeat(50));
        combined.forEach((agent) => {
          const name = agent.name.padEnd(15);
          const status = agent.status.padEnd(8);
          const cli = agent.cli.padEnd(9);
          const team = agent.team ?? '-';
          console.log(`${name} ${status} ${cli} ${team}`);
        });

        if (workers.length > 0) {
          console.log('');
          console.log('Commands:');
          console.log('  agent-relay agents:logs <name>   - View spawned agent output');
          console.log('  agent-relay agents:kill <name>   - Kill a spawned agent');
        }
      } catch (err: unknown) {
        handleCommandError(err);
      }
    });
}
