import type { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import { generateAgentName } from '@agent-relay/utils';
import { getShadowForAgent } from '@agent-relay/config';
import { installMcpConfig } from '@agent-relay/mcp';
import { RelayPtyOrchestrator } from '@agent-relay/wrapper';
import { AgentSpawner, selectShadowCli, ensureMcpPermissions } from '@agent-relay/bridge';
import { DEFAULT_DASHBOARD_PORT } from '../helpers.js';

export function registerCreateAgentCommand(program: Command): void {
  program
    .command('create-agent')
    .description('Wrap an agent with real-time messaging (requires TTY, use "spawn" for scripts)')
    .option('-n, --name <name>', 'Agent name (auto-generated if not set)')
    .option('-d, --debug', 'Enable debug output')
    .option('--prefix <pattern>', 'Relay prefix pattern (default: ->relay:)')
    .option('--dashboard-port <port>', 'Dashboard port for spawn/release API (auto-detected if not set)')
    .option('--shadow <name>', 'Spawn a shadow agent with this name that monitors the primary')
    .option('--shadow-role <role>', 'Shadow role: reviewer, auditor, or triggers (comma-separated: SESSION_END,CODE_WRITTEN,REVIEW_REQUEST,EXPLICIT_ASK,ALL_MESSAGES)')
    .option('--skip-instructions', 'Skip initial instruction injection (use with --append-system-prompt)')
    .argument('<command...>', 'Command to wrap (e.g., claude)')
    .action(async (commandParts, options) => {

      const { ensureProjectDir } = await import('@agent-relay/config');
      const { findAgentConfig, isClaudeCli, buildClaudeArgs } = await import('@agent-relay/config');
      // ensureProjectDir creates .agent-relay/ and adds to .gitignore on first run
      const paths = ensureProjectDir();

      const [mainCommand, ...commandArgs] = commandParts;
      const agentName = options.name ?? generateAgentName();

      console.error(`Agent: ${agentName}`);
      console.error(`Project: ${paths.projectId}`);

      // Auto-install MCP config if not present (project-local)
      // Uses .mcp.json in the project root - doesn't modify global settings
      // Feature gated: set RELAY_MCP_AUTO_INSTALL=1 to enable
      const mcpAutoInstallEnabled = process.env.RELAY_MCP_AUTO_INSTALL === '1';
      const projectMcpConfigPath = path.join(paths.projectRoot, '.mcp.json');
      const socketPath = path.join(paths.projectRoot, '.agent-relay', 'relay.sock');

      if (!fs.existsSync(projectMcpConfigPath) && mcpAutoInstallEnabled) {
        try {
          const result = installMcpConfig(projectMcpConfigPath, {
            configKey: 'mcpServers',
            // Set RELAY_SOCKET so MCP server finds daemon regardless of CWD
            env: { RELAY_SOCKET: socketPath },
          });
          if (result.success) {
            console.error(`MCP config: ${projectMcpConfigPath} (auto-created)`);
          }
        } catch {
          // Best effort - don't fail the command
        }
      }

      // Ensure MCP tools are auto-approved (creates ~/.claude/settings.local.json for Claude)
      try {
        ensureMcpPermissions(paths.projectRoot, mainCommand, options.debug);
      } catch {
        // Best effort - don't fail the command
      }

      // Auto-detect agent config and inject --model/--agent for Claude CLI
      let finalArgs = commandArgs;
      if (isClaudeCli(mainCommand)) {
        const config = findAgentConfig(agentName, paths.projectRoot);
        if (config) {
          console.error(`Agent config: ${config.configPath}`);
          if (config.model) {
            console.error(`Model: ${config.model}`);
          }
          finalArgs = buildClaudeArgs(agentName, commandArgs, paths.projectRoot);
        }
      }

      // Determine dashboard port for spawn/release API
      // Priority: CLI flag > env var > auto-detect default port
      let dashboardPort: number | undefined;
      if (options.dashboardPort) {
        dashboardPort = parseInt(options.dashboardPort, 10);
      } else {
        // Try to detect if dashboard is running at common ports
        const portsToTry = [
          parseInt(DEFAULT_DASHBOARD_PORT, 10),
          3889, 3890, 3891, // Common fallback ports when default is in use
        ];
        for (const port of portsToTry) {
          try {
            const response = await fetch(`http://localhost:${port}/api/health`, {
              method: 'GET',
              signal: AbortSignal.timeout(300), // Quick timeout for detection
            });
            if (response.ok) {
              const health = await response.json() as { status: string };
              if (health.status === 'healthy') {
                dashboardPort = port;
                console.error(`Dashboard detected: http://localhost:${dashboardPort}`);
                break;
              }
            }
          } catch {
            // Try next port
          }
        }
      }

      // Create spawner as fallback for direct spawn (if dashboard API not available)
      const spawner = new AgentSpawner(paths.projectRoot, undefined, dashboardPort);

      const wrapper = new RelayPtyOrchestrator({
        name: agentName,
        command: mainCommand,
        args: finalArgs,
        socketPath: paths.socketPath,
        cwd: paths.projectRoot,
        relayPrefix: options.prefix,
        skipInstructions: options.skipInstructions,
        streamLogs: true,
        // Use dashboard API for spawn/release when available (preferred - works from any context)
        dashboardPort,
        // Wire up spawn/release callbacks as fallback (if no dashboardPort)
        onSpawn: async (workerName: string, workerCli: string, task: string) => {
          console.error(`[${agentName}] Spawning ${workerName} (${workerCli})...`);
          const result = await spawner.spawn({
            name: workerName,
            cli: workerCli,
            task,
            // No team by default - agents are flat unless team is specified
          });
          if (result.success) {
            console.error(`[${agentName}] \u2713 Spawned ${workerName} [pid: ${result.pid}]`);
          } else {
            console.error(`[${agentName}] \u2717 Failed to spawn ${workerName}: ${result.error}`);
          }
        },
        onRelease: async (workerName: string) => {
          console.error(`[${agentName}] Releasing ${workerName}...`);
          const released = await spawner.release(workerName);
          if (released) {
            console.error(`[${agentName}] \u2713 Released ${workerName}`);
          } else {
            console.error(`[${agentName}] \u2717 Worker ${workerName} not found`);
          }
        },
      });

      process.on('SIGINT', async () => {
        await spawner.releaseAll();
        await wrapper.stop();
        process.exit(0);
      });

      await wrapper.start();

      // Determine shadow configuration - CLI flags take precedence over config file
      type SpeakOnTrigger = 'SESSION_END' | 'CODE_WRITTEN' | 'REVIEW_REQUEST' | 'EXPLICIT_ASK' | 'ALL_MESSAGES';
      let shadowName: string | undefined;
      let shadowRole: string | undefined;
      let speakOn: SpeakOnTrigger[] | undefined;
      let shadowCli: string | undefined;
      let shadowPrompt: string | undefined;

      const rolePresets: Record<string, SpeakOnTrigger[]> = {
        reviewer: ['CODE_WRITTEN', 'REVIEW_REQUEST', 'EXPLICIT_ASK'],
        auditor: ['SESSION_END', 'EXPLICIT_ASK'],
        active: ['ALL_MESSAGES'],
      };

      if (options.shadow) {
        // CLI flags provided
        shadowName = options.shadow;
        const role = options.shadowRole || 'EXPLICIT_ASK';
        shadowRole = role;

        if (rolePresets[role.toLowerCase()]) {
          speakOn = rolePresets[role.toLowerCase()];
        } else {
          speakOn = role.split(',').map((s: string) => s.trim().toUpperCase()) as SpeakOnTrigger[];
        }
      } else {
        // Check config file for shadow configuration
        const shadowConfig = getShadowForAgent(paths.projectRoot, agentName);
        if (shadowConfig) {
          shadowName = shadowConfig.shadowName;
          shadowRole = shadowConfig.roleName;
          speakOn = shadowConfig.speakOn;
          shadowCli = shadowConfig.cli;
          shadowPrompt = shadowConfig.prompt;
          console.error(`Shadow config: ${shadowName} (from .agent-relay.json)`);
        }
      }

      // Spawn shadow if configured
      if (shadowName && speakOn) {
        // Decide how to run the shadow (subagent for Claude/OpenCode primaries)
        let shadowSelection: Awaited<ReturnType<typeof selectShadowCli>> | null = null;
        try {
          shadowSelection = await selectShadowCli(mainCommand, { preferredShadowCli: shadowCli });
          console.error(
            `[shadow] Mode: ${shadowSelection.mode} via ${shadowSelection.command || shadowSelection.cli} (primary: ${mainCommand})`
          );
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`[shadow] Shadow CLI selection failed: ${msg}`);
        }

        // Subagent mode: do not spawn a separate shadow process
        if (shadowSelection?.mode === 'subagent') {
          console.error(
            `[shadow] ${shadowName} will run as ${shadowSelection.cli} subagent inside ${agentName}; no separate process spawned`
          );
          return;
        }

        console.error(`Shadow: ${shadowName} (shadowing ${agentName}, speakOn: ${speakOn.join(',')})`);

        // Wait for primary to register before spawning shadow
        await new Promise(r => setTimeout(r, 3000));

        // Build shadow task prompt
        const defaultPrompt = `You are a shadow agent monitoring "${agentName}". You receive copies of their messages. Your role: ${shadowRole || 'observer'}. Stay passive unless your triggers activate.`;
        const shadowTask = shadowPrompt || defaultPrompt;

        const result = await spawner.spawn({
          name: shadowName,
          cli: shadowSelection?.command || shadowCli || mainCommand,
          task: shadowTask,
          shadowOf: agentName,
          shadowSpeakOn: speakOn,
        });

        if (result.success) {
          console.error(`Shadow ${shadowName} started [pid: ${result.pid}]`);
        } else {
          console.error(`Failed to spawn shadow ${shadowName}: ${result.error}`);
        }
      }
    });
}
