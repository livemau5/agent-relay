import type { Command } from 'commander';
import { logger } from '../logger.js';

export function registerMcpCommand(program: Command): void {
  program
    .command('mcp')
    .description('Manage MCP server for AI editors')
    .argument('<command>', 'Command to run (install, serve)')
    .option('-e, --editor <name>', 'Editor to configure')
    .option('-g, --global', 'Install globally')
    .action(async (cmd, options) => {
      try {
        if (cmd === 'install') {
          const { runInstall } = await import('@agent-relay/mcp/install');
          runInstall(options);
        } else if (cmd === 'serve') {
          const { createRelayClient, runMCPServer, discoverSocket } = await import('@agent-relay/mcp');
          const discovery = discoverSocket();
          const client = createRelayClient({
            agentName: process.env.RELAY_AGENT_NAME || `mcp-${process.pid}`,
            socketPath: discovery?.socketPath,
            project: discovery?.project,
          });
          await runMCPServer(client);
        } else {
          logger.error(`Unknown mcp command: ${cmd}`);
          process.exit(1);
        }
      } catch (err: unknown) {
        if (err instanceof Error && (err as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND') {
          logger.error('@agent-relay/mcp package not found.');
          logger.error('This command requires the MCP package to be installed.');
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          logger.error(`Error running MCP command: ${msg}`);
        }
        process.exit(1);
      }
    });
}
