#!/usr/bin/env node
/**
 * Agent Relay CLI
 *
 * Commands:
 *   relay up                       - Start daemon
 *   relay up --dashboard           - Start daemon with web dashboard
 *   relay create-agent <cmd>       - Wrap agent with real-time messaging
 *   relay create-agent -n Name cmd - Wrap with specific agent name
 *   relay spawn <name> <cli>       - Spawn a new agent
 *   relay release <name>           - Release an agent
 *   relay agents                   - List connected agents
 *   relay who                      - Show currently active agents
 *   relay read <id>                - Read full message by ID
 *   relay history                  - Show recent message history
 *   relay status                   - Check daemon status
 *   relay down                     - Stop daemon
 */

import { Command } from 'commander';
import { config as dotenvConfig } from 'dotenv';
import { checkForUpdatesInBackground } from '@agent-relay/utils';
import { VERSION } from './helpers.js';

// Command registrations
import { registerCreateAgentCommand } from './commands/create-agent.js';
import { registerUpCommand } from './commands/up.js';
import { registerDownCommand } from './commands/down.js';
import { registerUninstallCommand } from './commands/uninstall.js';
import { registerStatusCommand } from './commands/status.js';
import { registerAgentsCommand } from './commands/agents.js';
import { registerWhoCommand } from './commands/who.js';
import { registerReadCommand } from './commands/read.js';
import { registerHistoryCommand } from './commands/history.js';
import { registerVersionCommand, registerUpdateCommand } from './commands/version.js';
import { registerCheckTmuxCommand } from './commands/check-tmux.js';
import { registerGcCommand } from './commands/gc.js';
import { registerSpawnCommand } from './commands/spawn.js';
import { registerReleaseCommand } from './commands/release.js';
import { registerSetModelCommand } from './commands/set-model.js';
import { registerSendCommand } from './commands/send.js';
import { registerAgentsLogsCommand } from './commands/agents-logs.js';
import { registerAgentsKillCommand } from './commands/agents-kill.js';
import { registerTrailCommand } from './commands/trail.js';
import { registerMetricsCommand } from './commands/metrics.js';
import { registerDoctorCommand } from './commands/doctor.js';
import { registerHealthCommand } from './commands/health.js';
import { registerProfileCommand } from './commands/profile.js';
import { registerInitCommand, registerSetupCommand } from './commands/init.js';
import { registerMcpCommand } from './commands/mcp.js';

// Load .env if present
dotenvConfig({ quiet: true });

// Check for updates in background (non-blocking)
// Only show notification for interactive commands, not when wrapping agents or running update
const interactiveCommands = ['up', 'down', 'status', 'agents', 'who', 'version', '--version', '-V', '--help', '-h', 'create-agent', 'claude', 'codex', 'doctor'];
const shouldCheckUpdates = process.argv.length > 2 &&
  interactiveCommands.includes(process.argv[2]);
if (shouldCheckUpdates) {
  checkForUpdatesInBackground(VERSION);
}

// Set up the program
const program = new Command();

program
  .name('agent-relay')
  .description('Agent-to-agent messaging')
  .version(VERSION, '-V, --version', 'Output the version number');

// Register all commands
registerCreateAgentCommand(program);
registerUpCommand(program);
registerDownCommand(program);
registerUninstallCommand(program);
registerStatusCommand(program);
registerAgentsCommand(program);
registerWhoCommand(program);
registerReadCommand(program);
registerHistoryCommand(program);
registerVersionCommand(program);
registerUpdateCommand(program);
registerCheckTmuxCommand(program);
registerGcCommand(program);
registerSpawnCommand(program);
registerReleaseCommand(program);
registerSetModelCommand(program);
registerSendCommand(program);
registerAgentsLogsCommand(program);
registerAgentsKillCommand(program);
registerTrailCommand(program);
registerMetricsCommand(program);
registerDoctorCommand(program);
registerHealthCommand(program);
registerProfileCommand(program);
registerInitCommand(program);
registerSetupCommand(program);
registerMcpCommand(program);

program.parse();
