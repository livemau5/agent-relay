import type { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import { spawn as spawnProcess } from 'node:child_process';
import { Daemon } from '@agent-relay/daemon';
import { AgentSpawner } from '@agent-relay/bridge';
import {
  DEFAULT_DASHBOARD_PORT,
  pidFilePathForSocket,
  installRelaySnippets,
  startDashboardViaNpx,
} from '../helpers.js';
import { logger } from '../logger.js';

export function registerUpCommand(program: Command): void {
  program
    .command('up')
    .description('Start daemon (use --dashboard to enable web dashboard)')
    .option('--dashboard', 'Enable web dashboard (disabled by default)')
    .option('--port <port>', 'Dashboard port (requires --dashboard)', DEFAULT_DASHBOARD_PORT)
    .option('--storage <type>', 'Storage type: jsonl (default), sqlite, sqlite-batched, memory', 'jsonl')
    .option('--spawn', 'Force spawn all agents from teams.json')
    .option('--no-spawn', 'Do not auto-spawn agents (just start daemon)')
    .option('--watch', 'Auto-restart daemon on crash (supervisor mode)')
    .option('--max-restarts <n>', 'Max restarts in 60s before giving up (default: 5)', '5')
    .option('--verbose', 'Enable verbose logging (show debug output in console)')
    .action(async (options) => {
      // If --watch is specified, run in supervisor mode
      if (options.watch) {
        const maxRestarts = parseInt(options.maxRestarts, 10) || 5;
        const restartWindow = 60_000; // 60 seconds
        const restartTimes: number[] = [];
        let child: ReturnType<typeof spawnProcess> | null = null;
        let shuttingDown = false;

        const startDaemon = (): void => {
          // Build args without --watch to prevent infinite recursion
          const args = ['up'];
          if (options.dashboard === true) {
            args.push('--dashboard');
            if (options.port) args.push('--port', options.port);
          }
          if (options.storage) args.push('--storage', options.storage);
          if (options.spawn === true) args.push('--spawn');
          if (options.spawn === false) args.push('--no-spawn');
          if (options.verbose) args.push('--verbose');

          logger.info('[supervisor] Starting daemon...');
          child = spawnProcess(process.execPath, [process.argv[1], ...args], {
            stdio: 'inherit',
            env: { ...process.env, AGENT_RELAY_SUPERVISED: '1' },
          });

          child.on('exit', (code, signal) => {
            if (shuttingDown) {
              process.exit(0);
              return;
            }

            const now = Date.now();
            restartTimes.push(now);

            // Remove restarts outside the window
            while (restartTimes.length > 0 && restartTimes[0] < now - restartWindow) {
              restartTimes.shift();
            }

            if (restartTimes.length >= maxRestarts) {
              logger.error(`[supervisor] Daemon crashed ${maxRestarts} times in ${restartWindow / 1000}s, giving up`);
              process.exit(1);
            }

            const exitReason = signal ? `signal ${signal}` : `code ${code}`;
            logger.info(`[supervisor] Daemon exited (${exitReason}), restarting in 2s... (${restartTimes.length}/${maxRestarts} restarts)`);
            setTimeout(startDaemon, 2000);
          });
        };

        process.on('SIGINT', () => {
          logger.info('\n[supervisor] Stopping...');
          shuttingDown = true;
          if (child) child.kill('SIGINT');
        });

        process.on('SIGTERM', () => {
          shuttingDown = true;
          if (child) child.kill('SIGTERM');
        });

        startDaemon();
        return;
      }
      const { ensureProjectDir, findProjectRoot } = await import('@agent-relay/config');
      const { loadTeamsConfig } = await import('@agent-relay/config');

      // Warn if not a git repository
      const projectRoot = findProjectRoot();
      if (!fs.existsSync(path.join(projectRoot, '.git'))) {
        logger.warn('No git repository found. Some features may not work.');
        logger.warn(`Project root: ${projectRoot} (searched from: ${process.cwd()})`);
      }

      const paths = ensureProjectDir();
      const socketPath = paths.socketPath;
      const dbPath = paths.dbPath;
      const pidFilePath = pidFilePathForSocket(socketPath);

      // Auto-install relay protocol snippets if not already present
      // Check if the snippet marker exists in any of the target files
      const snippetTargets = ['CLAUDE.md', 'GEMINI.md', 'AGENTS.md'];
      const snippetMarker = '<!-- prpm:snippet:start @agent-relay/agent-relay-snippet';

      const hasSnippetInstalled = snippetTargets.some(file => {
        const filePath = path.join(paths.projectRoot, file);
        if (!fs.existsSync(filePath)) return false;
        try {
          const content = fs.readFileSync(filePath, 'utf-8');
          return content.includes(snippetMarker);
        } catch {
          return false;
        }
      });

      if (!hasSnippetInstalled) {
        logger.info('Installing relay protocol snippets...');
        try {
          const result = await installRelaySnippets({ silent: false });
          if (result.success) {
            logger.info(`Installed snippets to: ${result.installed.join(', ')}`);
          }
        } catch (err: unknown) {
          // Non-fatal - continue even if snippet install fails
          const msg = err instanceof Error ? err.message : String(err);
          logger.info(`Note: Could not auto-install snippets: ${msg}`);
        }
        console.log('');
      }

      // Set up log file to avoid console output polluting TUI terminals
      // Only set if not already configured via environment
      // Skip if --verbose is set (logs go to console in verbose mode)
      if (!process.env.AGENT_RELAY_LOG_FILE && !options.verbose) {
        const logFile = path.join(paths.dataDir, 'daemon.log');
        process.env.AGENT_RELAY_LOG_FILE = logFile;
      }

      // In verbose mode, also set DEBUG level for more detailed output
      if (options.verbose && !process.env.AGENT_RELAY_LOG_LEVEL) {
        process.env.AGENT_RELAY_LOG_LEVEL = 'DEBUG';
      }

      logger.info(`Project: ${paths.projectRoot}`);
      logger.info(`Socket:  ${socketPath}`);

      // Load teams.json if present
      const teamsConfig = loadTeamsConfig(paths.projectRoot);
      if (teamsConfig) {
        logger.info(`Team: ${teamsConfig.team} (${teamsConfig.agents.length} agents defined)`);
      }

      // Determine storage type from CLI option (defaults to 'jsonl')
      const storageType = options.storage || 'jsonl';
      logger.info(`Storage: ${storageType}`);

      const daemon = new Daemon({
        socketPath,
        pidFilePath,
        storagePath: dbPath,
        storageConfig: { type: storageType },
        teamDir: paths.teamDir,
        // Enable protocol-based spawning via SPAWN/RELEASE messages
        spawnManager: {
          projectRoot: paths.projectRoot,
          socketPath,
        },
      });

      // Create spawner for auto-spawn (will be initialized after dashboard starts)
      let spawner: InstanceType<typeof AgentSpawner> | null = null;

      // Track if we're already shutting down to prevent double-cleanup
      let isShuttingDown = false;

      const gracefulShutdown = async (reason: string): Promise<void> => {
        if (isShuttingDown) return;
        isShuttingDown = true;
        logger.info(`\n[daemon] ${reason}, shutting down...`);
        try {
          if (spawner) await spawner.releaseAll();
          await daemon.stop();
        } catch (err) {
          logger.error(`[daemon] Error during shutdown: ${err}`);
        }
        process.exit(1);
      };

      // Handle uncaught exceptions - log and exit (supervisor will restart)
      process.on('uncaughtException', (err) => {
        logger.error(`[daemon] Uncaught exception: ${err}`);
        gracefulShutdown('Uncaught exception');
      });

      // Handle unhandled promise rejections
      process.on('unhandledRejection', (reason, promise) => {
        logger.error(`[daemon] Unhandled rejection at: ${promise} reason: ${reason}`);
        // Don't exit on unhandled rejections - just log them
        // Most are recoverable (e.g., failed message delivery)
      });

      process.on('SIGINT', async () => {
        logger.info('\nStopping...');
        if (spawner) {
          await spawner.releaseAll();
        }
        await daemon.stop();
        process.exit(0);
      });

      process.on('SIGTERM', async () => {
        if (spawner) {
          await spawner.releaseAll();
        }
        await daemon.stop();
        process.exit(0);
      });

      try {
        await daemon.start();
        logger.info('Daemon started.');

        let dashboardPort: number | undefined = undefined;

        // Try to start dashboard if --dashboard flag is set OR if package is available (auto-detect)
        // --no-dashboard explicitly disables dashboard
        const wantsDashboard = options.dashboard !== false;
        const dashboardRequested = options.dashboard === true;

        if (wantsDashboard) {
          const port = parseInt(options.port, 10);
          try {
            // Dynamic import - works with both local packages and npm installed
            // Use string variable to prevent TypeScript from requiring the module at compile time
            const moduleName = '@agent-relay/dashboard-server';
            const dashboardServer = await import(/* webpackIgnore: true */ moduleName) as {
              startDashboard: (opts: {
                port: number;
                dataDir: string;
                teamDir: string;
                projectRoot: string;
                dbPath?: string;
                enableSpawner?: boolean;
                onMarkSpawning?: (name: string) => void;
                onClearSpawning?: (name: string) => void;
                verbose?: boolean;
                spawnManager?: unknown;
              }) => Promise<number>;
            };
            const { startDashboard } = dashboardServer;
            dashboardPort = await startDashboard({
              port,
              dataDir: paths.dataDir,
              teamDir: paths.teamDir,
              projectRoot: paths.projectRoot,
              // Use the same database as the daemon for message persistence
              dbPath: paths.dbPath,
              enableSpawner: true,
              onMarkSpawning: (name: string) => daemon.markSpawning(name),
              onClearSpawning: (name: string) => daemon.clearSpawning(name),
              verbose: options.verbose,
              // Pass daemon's SpawnManager for read operations (logs, worker listing)
              // Spawn/release go through SDK -> daemon socket instead of local AgentSpawner
              spawnManager: daemon.getSpawnManager(),
            });
            logger.info(`Dashboard: http://localhost:${dashboardPort}`);

            // Hook daemon log output to dashboard WebSocket broadcast
            daemon.onLogOutput = (agentName: string, data: string) => {
              const broadcast = (global as unknown as Record<string, unknown>).__broadcastLogOutput as ((agentName: string, data: string) => void) | undefined;
              if (broadcast) {
                broadcast(agentName, data);
              }
            };
          } catch (err: unknown) {
            const errCode = (err as NodeJS.ErrnoException)?.code;
            if (errCode === 'ERR_MODULE_NOT_FOUND' || errCode === 'MODULE_NOT_FOUND') {
              // Dashboard package not installed as a dependency - use binary or npx fallback
              if (dashboardRequested) {
                // User explicitly asked for dashboard - start via binary or npx
                const { process: dashboardProcess, port: npxPort, ready } = startDashboardViaNpx({
                  port,
                  dataDir: paths.dataDir,
                  teamDir: paths.teamDir,
                  projectRoot: paths.projectRoot,
                  verbose: options.verbose,
                });
                dashboardPort = npxPort;

                // Clean up dashboard process on exit
                const cleanupDashboard = () => {
                  if (dashboardProcess && !dashboardProcess.killed) {
                    dashboardProcess.kill('SIGTERM');
                  }
                };
                process.on('SIGINT', cleanupDashboard);
                process.on('SIGTERM', cleanupDashboard);
                process.on('exit', cleanupDashboard);

                // Wait for dashboard to be ready
                await ready;
                logger.info(`Dashboard: http://localhost:${dashboardPort}`);
              }
              // Silent if user didn't explicitly request dashboard
            } else {
              const errMsg = err instanceof Error ? err.message : String(err);
              logger.error(`Failed to start dashboard: ${errMsg}`);
            }
          }
        }

        // Determine if we should auto-spawn agents
        // --spawn: force spawn
        // --no-spawn: never spawn
        // Neither: check teamsConfig.autoSpawn
        const shouldSpawn = options.spawn === true
          ? true
          : options.spawn === false
            ? false
            : teamsConfig?.autoSpawn ?? false;

        if (shouldSpawn && teamsConfig && teamsConfig.agents.length > 0) {
          console.log('');
          logger.info('Auto-spawning agents from teams.json...');

          spawner = new AgentSpawner({
            projectRoot: paths.projectRoot,
            dashboardPort,
            onMarkSpawning: (name) => daemon.markSpawning(name),
            onClearSpawning: (name) => daemon.clearSpawning(name),
          });

          for (const agent of teamsConfig.agents) {
            logger.info(`  Spawning ${agent.name} (${agent.cli})...`);
            const result = await spawner.spawn({
              name: agent.name,
              cli: agent.cli,
              task: agent.task ?? '',
              team: teamsConfig.team,
            });

            if (result.success) {
              logger.info(`  \u2713 ${agent.name} started [pid: ${result.pid}]`);
            } else {
              logger.error(`  \u2717 ${agent.name} failed: ${result.error}`);
            }
          }
          console.log('');
        } else if (options.spawn === true && !teamsConfig) {
          logger.warn('--spawn specified but no teams.json found');
        }

        logger.info('Press Ctrl+C to stop.');
        await new Promise(() => {});
      } catch (err) {
        logger.error(`Failed: ${err}`);
        process.exit(1);
      }
    });
}
