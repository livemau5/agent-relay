import type { Command } from 'commander';
import type { SpawnRequest, SpawnResult } from '@agent-relay/bridge';
import { getProjectPaths } from '@agent-relay/config';
import { RelayClient } from '@agent-relay/sdk';
import { DEFAULT_DASHBOARD_PORT } from '../helpers.js';
import { logger } from '../logger.js';

export function registerSpawnCommand(program: Command): void {
  program
    .command('spawn')
    .description('Spawn an agent via daemon (recommended for programmatic use, no TTY or dashboard required)')
    .argument('<name>', 'Agent name')
    .argument('<cli>', 'CLI to use (claude, codex, gemini, etc.)')
    .argument('[task]', 'Task description (can also be piped via stdin)')
    .option('--port <port>', 'Dashboard port', DEFAULT_DASHBOARD_PORT)
    .option('--team <team>', 'Team name for the agent')
    .option('--spawner <name>', 'Name of the agent requesting the spawn (for policy enforcement)')
    .option('--interactive', 'Disable auto-accept of permission prompts (for auth setup flows)')
    .option('--cwd <path>', 'Working directory for the agent')
    .option('--shadow-mode <mode>', 'Shadow execution mode: subagent or process')
    .option('--shadow-of <name>', 'Primary agent to shadow (if this agent is a shadow)')
    .option('--shadow-agent <profile>', 'Shadow agent profile to use')
    .option('--shadow-triggers <triggers>', 'When to trigger shadow (comma-separated: SESSION_END,CODE_WRITTEN,REVIEW_REQUEST,EXPLICIT_ASK,ALL_MESSAGES)')
    .option('--shadow-speak-on <triggers>', 'When shadow should speak (comma-separated, same values as --shadow-triggers)')
    .option('--model <model>', 'Model override (e.g., opus, sonnet, haiku, o3, gemini-2.5-pro)')
    .action(async (name: string, cli: string, task: string | undefined, options: {
      port?: string;
      team?: string;
      spawner?: string;
      interactive?: boolean;
      cwd?: string;
      model?: string;
      shadowMode?: string;
      shadowOf?: string;
      shadowAgent?: string;
      shadowTriggers?: string;
      shadowSpeakOn?: string;
    }) => {
      const port = options.port || DEFAULT_DASHBOARD_PORT;

      // Read task from stdin if not provided as argument
      let finalTask = task;
      if (!finalTask && !process.stdin.isTTY) {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) {
          chunks.push(chunk);
        }
        finalTask = Buffer.concat(chunks).toString('utf-8').trim();
      }

      if (!finalTask) {
        logger.error('Task description required (as argument or via stdin)');
        process.exit(1);
      }

      // Validate shadow mode if provided
      if (options.shadowMode && !['subagent', 'process'].includes(options.shadowMode)) {
        logger.error('--shadow-mode must be "subagent" or "process"');
        process.exit(1);
      }

      // Parse comma-separated trigger lists
      const parseTriggers = (value: string | undefined) => {
        if (!value) return undefined;
        const validTriggers = ['SESSION_END', 'CODE_WRITTEN', 'REVIEW_REQUEST', 'EXPLICIT_ASK', 'ALL_MESSAGES'];
        const triggers = value.split(',').map(t => t.trim().toUpperCase());
        const invalid = triggers.filter(t => !validTriggers.includes(t));
        if (invalid.length > 0) {
          logger.error(`Invalid triggers: ${invalid.join(', ')}`);
          logger.error(`Valid triggers: ${validTriggers.join(', ')}`);
          process.exit(1);
        }
        return triggers as Array<'SESSION_END' | 'CODE_WRITTEN' | 'REVIEW_REQUEST' | 'EXPLICIT_ASK' | 'ALL_MESSAGES'>;
      };

      // Build spawn request using the SpawnRequest type for consistency
      const spawnRequest: SpawnRequest = {
        name,
        cli,
        task: finalTask,
        team: options.team,
        model: options.model,
        spawnerName: options.spawner,
        interactive: options.interactive,
        cwd: options.cwd,
        shadowMode: options.shadowMode as 'subagent' | 'process' | undefined,
        shadowOf: options.shadowOf,
        shadowAgent: options.shadowAgent,
        shadowTriggers: parseTriggers(options.shadowTriggers),
        shadowSpeakOn: parseTriggers(options.shadowSpeakOn),
      };

      // Try daemon socket first (preferred - no dashboard required)
      const paths = getProjectPaths();
      let daemonSpawnSucceeded = false;

      try {
        const client = new RelayClient({
          socketPath: paths.socketPath,
          agentName: options.spawner || '__cli_spawner__',
          quiet: true,
          reconnect: false,
          maxReconnectAttempts: 0,
          reconnectDelayMs: 0,
          reconnectMaxDelayMs: 0,
        });

        await client.connect();

        const result = await client.spawn({
          name: spawnRequest.name,
          cli: spawnRequest.cli,
          task: spawnRequest.task,
          team: spawnRequest.team,
          model: spawnRequest.model,
          interactive: spawnRequest.interactive,
          cwd: spawnRequest.cwd,
          shadowMode: spawnRequest.shadowMode,
          shadowOf: spawnRequest.shadowOf,
          shadowAgent: spawnRequest.shadowAgent,
          shadowTriggers: spawnRequest.shadowTriggers,
          shadowSpeakOn: spawnRequest.shadowSpeakOn,
        }, 30000);

        // Set success flag BEFORE disconnect - disconnect errors shouldn't mask spawn success
        daemonSpawnSucceeded = true;
        await client.disconnect();

        if (result.success) {
          logger.info(`Spawned agent: ${name} (pid: ${result.pid})`);
          process.exit(0);
        } else {
          if (result.policyDecision) {
            logger.error(`Policy denied spawn: ${result.policyDecision.reason || 'Policy rejected'}`);
          } else {
            logger.error(`Failed to spawn ${name}: ${result.error || 'Unknown error'}`);
          }
          process.exit(1);
        }
      } catch (daemonErr: unknown) {
        // If daemon connection failed, try HTTP API as fallback
        const errMsg = daemonErr instanceof Error ? daemonErr.message : String(daemonErr);
        const errCode = (daemonErr as NodeJS.ErrnoException)?.code;
        if (errMsg?.includes('ENOENT') || errMsg?.includes('ECONNREFUSED') || errCode === 'ENOENT') {
          // Socket doesn't exist or daemon not running - try HTTP API
        } else if (!daemonSpawnSucceeded) {
          // Other error during spawn - report it
          logger.error(`Failed to spawn ${name}: ${errMsg}`);
          process.exit(1);
        }
      }

      // Fall back to HTTP API (dashboard) if daemon not available
      try {
        const response = await fetch(`http://localhost:${port}/api/spawn`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(spawnRequest),
        });

        const result = await response.json() as SpawnResult;

        if (result.success) {
          logger.info(`Spawned agent: ${name} (pid: ${result.pid})`);
          process.exit(0);
        } else {
          if (result.policyDecision) {
            logger.error(`Policy denied spawn: ${result.policyDecision.reason || 'Policy rejected'}`);
          } else {
            logger.error(`Failed to spawn ${name}: ${result.error || 'Unknown error'}`);
          }
          process.exit(1);
        }
      } catch (err: unknown) {
        if (err instanceof Error && (err as NodeJS.ErrnoException).code === 'ECONNREFUSED') {
          logger.error('Cannot connect to daemon. Is it running?');
          logger.info("Run 'agent-relay up' to start the daemon.");
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          logger.error(`Failed to spawn ${name}: ${msg}`);
        }
        process.exit(1);
      }
    });
}
