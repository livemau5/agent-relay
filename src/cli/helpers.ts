/**
 * Shared CLI helpers — utility functions, types, and constants used by multiple commands.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { promisify } from 'node:util';
import { exec, execSync, spawn as spawnProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getTmuxPath } from '@agent-relay/wrapper';
import { logger } from './logger.js';

// ──────────────────────────────────────────────────────────────────
// Shared constants
// ──────────────────────────────────────────────────────────────────

export const DEFAULT_DASHBOARD_PORT = process.env.AGENT_RELAY_DASHBOARD_PORT || '3888';

export const STALE_THRESHOLD_MS = 30_000;

/** Internal agents hidden from `agents` and `who` by default. */
export const INTERNAL_AGENTS = new Set(['Dashboard']);

// ──────────────────────────────────────────────────────────────────
// Shared types
// ──────────────────────────────────────────────────────────────────

export interface RelaySessionInfo {
  sessionName: string;
  agentName?: string;
  cwd?: string;
}

export interface RegistryAgent {
  id?: string;
  name?: string;
  cli?: string;
  workingDirectory?: string;
  firstSeen?: string;
  lastSeen?: string;
  messagesSent?: number;
  messagesReceived?: number;
}

// ──────────────────────────────────────────────────────────────────
// execAsync helper
// ──────────────────────────────────────────────────────────────────

export const execAsync = promisify(exec);

// ──────────────────────────────────────────────────────────────────
// Shared error handler for command actions
// ──────────────────────────────────────────────────────────────────

/**
 * Shared error handler for CLI command actions.
 * Logs the error message (and stack in debug mode) then exits.
 */
export function handleCommandError(err: unknown): never {
  const msg = err instanceof Error ? err.message : String(err);
  logger.error(msg);
  if (process.env.AGENT_RELAY_DEBUG && err instanceof Error && err.stack) {
    logger.debug(err.stack);
  }
  process.exit(1);
}

// ──────────────────────────────────────────────────────────────────
// Version helpers
// ──────────────────────────────────────────────────────────────────

const __filename_helpers = fileURLToPath(import.meta.url);
const __dirname_helpers = path.dirname(__filename_helpers);

/**
 * Find package.json by walking up from the given directory.
 * Works for both src/cli/ and dist/src/cli/ locations.
 */
export function findPackageJson(startDir: string): string {
  let dir = startDir;
  while (dir !== path.dirname(dir)) {
    const candidate = path.join(dir, 'package.json');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    dir = path.dirname(dir);
  }
  throw new Error('Could not find package.json');
}

/**
 * Get version: prefer build-time injected version (for standalone binaries), fall back to package.json.
 */
export const VERSION: string = (() => {
  const envVersion = process.env.AGENT_RELAY_VERSION;
  if (envVersion) return envVersion;
  try {
    const packageJsonPath = findPackageJson(__dirname_helpers);
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
    return packageJson.version as string;
  } catch {
    return 'unknown';
  }
})();

// ──────────────────────────────────────────────────────────────────
// Dashboard helpers
// ──────────────────────────────────────────────────────────────────

/**
 * Find the dashboard binary if installed as standalone.
 * Checks PATH and common installation locations.
 */
export function findDashboardBinary(): string | null {
  const binaryName = 'relay-dashboard-server';
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';

  // Check explicit install locations FIRST (before PATH) so the bash installer
  // version takes precedence over stale package-manager installs in PATH
  const searchPaths = [
    path.join(homeDir, '.local', 'bin', binaryName),
    path.join(homeDir, '.agent-relay', 'bin', binaryName),
    '/usr/local/bin/' + binaryName,
    // Fall back to PATH lookup
    binaryName,
  ];

  for (const searchPath of searchPaths) {
    try {
      // For absolute paths, check if file exists and is executable
      if (path.isAbsolute(searchPath)) {
        if (fs.existsSync(searchPath)) {
          fs.accessSync(searchPath, fs.constants.X_OK);
          return searchPath;
        }
      } else {
        // For relative paths (just binary name), check if it's in PATH
        const result = execSync(`which ${searchPath} 2>/dev/null || where ${searchPath} 2>nul`, { encoding: 'utf8' }).trim();
        if (result) {
          return result.split('\n')[0]; // Take first result
        }
      }
    } catch {
      // Continue to next path
    }
  }

  return null;
}

/**
 * Start dashboard (prefers standalone binary, falls back to npx).
 * Returns the spawned child process, port, and a promise that resolves when ready.
 */
export function startDashboardViaNpx(options: {
  port: number;
  dataDir: string;
  teamDir: string;
  projectRoot: string;
  verbose?: boolean;
}): { process: ReturnType<typeof spawnProcess>; port: number; ready: Promise<void> } {
  const dashboardBinary = findDashboardBinary();

  let dashboardProcess: ReturnType<typeof spawnProcess>;
  const args = [
    '--integrated',
    '--port', String(options.port),
    '--data-dir', options.dataDir,
    '--team-dir', options.teamDir,
    '--project-root', options.projectRoot,
  ];
  if (options.verbose) {
    args.push('--verbose');
  }

  if (dashboardBinary) {
    logger.info(`Starting dashboard using binary: ${dashboardBinary}`);
    dashboardProcess = spawnProcess(dashboardBinary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
  } else {
    logger.info('Starting dashboard via npx (this may take a moment on first run)...');
    dashboardProcess = spawnProcess('npx', [
      '--yes',
      '@agent-relay/dashboard-server',
      ...args,
    ], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
  }

  // Promise that resolves when dashboard is ready (or after timeout)
  let resolveReady: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
    // Fallback timeout in case we miss the ready signal
    setTimeout(resolve, 30000);
  });

  // Forward dashboard output with prefix
  dashboardProcess.stdout?.on('data', (data: Buffer) => {
    const lines = data.toString().split('\n').filter(Boolean);
    for (const line of lines) {
      // Detect when dashboard is ready (listening message)
      if (line.includes('Dashboard:') || line.includes('listening') || line.includes('ready')) {
        resolveReady();
      }
      // Don't duplicate the "Dashboard:" line
      if (!line.includes('Dashboard:')) {
        console.log(`[dashboard] ${line}`);
      }
    }
  });

  dashboardProcess.stderr?.on('data', (data: Buffer) => {
    const lines = data.toString().split('\n').filter(Boolean);
    for (const line of lines) {
      logger.error(`[dashboard] ${line}`);
    }
  });

  dashboardProcess.on('error', (err) => {
    logger.error(`Failed to start dashboard via npx: ${err.message}`);
    resolveReady(); // Resolve to not block forever
  });

  dashboardProcess.on('exit', (code) => {
    resolveReady(); // Resolve on exit to not block forever
    if (code !== 0 && code !== null) {
      logger.error(`Dashboard process exited with code ${code}`);
    }
  });

  return { process: dashboardProcess, port: options.port, ready };
}

// ──────────────────────────────────────────────────────────────────
// Relay snippet installer
// ──────────────────────────────────────────────────────────────────

/**
 * Install agent-relay-snippet to markdown files using prpm.
 * Installs to CLAUDE.md, GEMINI.md, and AGENTS.md.
 * prpm handles idempotency - won't duplicate if already installed.
 */
export async function installRelaySnippets(options?: { silent?: boolean }): Promise<{ success: boolean; installed: string[] }> {
  const installed: string[] = [];
  const targets = [
    { location: 'CLAUDE.md', name: 'CLAUDE.md' },
    { location: 'GEMINI.md', name: 'GEMINI.md' },
    { location: undefined, name: 'AGENTS.md' }, // Default location
  ];

  for (const target of targets) {
    try {
      const args = ['npx', 'prpm', 'install', '@agent-relay/agent-relay-snippet'];
      if (target.location) {
        args.push('--location', target.location);
      }

      await execAsync(args.join(' '), { timeout: 60000 });
      installed.push(target.name);

      if (!options?.silent) {
        console.log(`    \u2713  Installed to ${target.name}`);
      }
    } catch (err: unknown) {
      // prpm exits with error if already installed or other issues
      // Check if it's an "already exists" situation by looking at stderr
      const execErr = err as { stderr?: string; stdout?: string; message?: string };
      if (execErr.stderr?.includes('already') || execErr.stdout?.includes('already')) {
        if (!options?.silent) {
          console.log(`    \u2713  ${target.name} (already installed)`);
        }
        installed.push(target.name);
      } else if (!options?.silent) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.warn(`Failed to install to ${target.name}: ${msg}`);
      }
    }
  }

  return { success: installed.length > 0, installed };
}

// ──────────────────────────────────────────────────────────────────
// PID file helper
// ──────────────────────────────────────────────────────────────────

export function pidFilePathForSocket(socketPath: string): string {
  return `${socketPath}.pid`;
}

// ──────────────────────────────────────────────────────────────────
// tmux session discovery
// ──────────────────────────────────────────────────────────────────

export async function discoverRelaySessions(): Promise<RelaySessionInfo[]> {
  // Skip tmux discovery in test environments to avoid hangs
  if (process.env.AGENT_RELAY_SKIP_TMUX === '1') {
    return [];
  }

  try {
    const tmuxPath = getTmuxPath();
    const { stdout } = await execAsync(`"${tmuxPath}" list-sessions -F "#{session_name}"`);
    const sessionNames = stdout
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean);

    const relaySessions = sessionNames
      .map(name => {
        const match = name.match(/^relay-(.+)$/);
        if (!match) return undefined;
        return { sessionName: name, agentName: match[1] };
      })
      .filter((s): s is { sessionName: string; agentName: string } => Boolean(s));

    return await Promise.all(
      relaySessions.map(async (session) => {
        let cwd: string | undefined;
        try {
          const { stdout: cwdOut } = await execAsync(
            `"${tmuxPath}" display-message -t ${session.sessionName} -p '#{pane_current_path}'`
          );
          cwd = cwdOut.trim() || undefined;
        } catch {
          cwd = undefined;
        }
        return { ...session, cwd };
      })
    );
  } catch {
    return [];
  }
}

export function logRelaySessions(sessions: RelaySessionInfo[]): void {
  if (!sessions.length) {
    logger.info('Relay tmux sessions: none detected');
    return;
  }

  logger.info('Relay tmux sessions:');
  sessions.forEach((session) => {
    const parts = [
      `agent: ${session.agentName ?? 'unknown'}`,
      session.cwd ? `cwd: ${session.cwd}` : undefined,
    ].filter(Boolean);
    logger.info(`- ${session.sessionName}${parts.length ? ` (${parts.join(', ')})` : ''}`);
  });
}

// ──────────────────────────────────────────────────────────────────
// Agent registry helpers
// ──────────────────────────────────────────────────────────────────

export function loadAgents(agentsPath: string): RegistryAgent[] {
  if (!fs.existsSync(agentsPath)) {
    return [];
  }

  try {
    const raw = JSON.parse(fs.readFileSync(agentsPath, 'utf-8'));
    const agentsArray = Array.isArray(raw?.agents)
      ? raw.agents
      : raw?.agents
        ? Object.values(raw.agents)
        : [];

    return (agentsArray as Record<string, unknown>[])
      .filter((a) => a?.name)
      .map((a) => ({
        id: a.id as string | undefined,
        name: a.name as string,
        cli: a.cli as string | undefined,
        workingDirectory: a.workingDirectory as string | undefined,
        firstSeen: a.firstSeen as string | undefined,
        lastSeen: a.lastSeen as string | undefined,
        messagesSent: typeof a.messagesSent === 'number' ? a.messagesSent : 0,
        messagesReceived: typeof a.messagesReceived === 'number' ? a.messagesReceived : 0,
      }));
  } catch (err) {
    logger.error(`Failed to read agents.json: ${(err as Error).message}`);
    return [];
  }
}

export function isInternalAgent(name: string | undefined): boolean {
  if (!name) return true;
  if (name.startsWith('__')) return true;
  return INTERNAL_AGENTS.has(name);
}

export function getAgentStatus(agent: RegistryAgent): 'ONLINE' | 'STALE' | 'UNKNOWN' {
  if (!agent.lastSeen) return 'UNKNOWN';
  const ts = Date.parse(agent.lastSeen);
  if (Number.isNaN(ts)) return 'UNKNOWN';
  return Date.now() - ts < STALE_THRESHOLD_MS ? 'ONLINE' : 'STALE';
}

export function isAgentOnline(agent: RegistryAgent): boolean {
  return getAgentStatus(agent) === 'ONLINE';
}

/** Visible agents: not internal and not stale (used by `agents` command). */
export function isVisibleAgent(agent: RegistryAgent): boolean {
  if (isInternalAgent(agent.name)) return false;
  if (getAgentStatus(agent) === 'STALE') return false;
  return true;
}

// ──────────────────────────────────────────────────────────────────
// Time formatting helpers
// ──────────────────────────────────────────────────────────────────

export function formatRelativeTime(iso?: string): string {
  if (!iso) return 'unknown';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 'unknown';
  const diffMs = Date.now() - ts;
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 48) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

export function parseSince(input?: string): number | undefined {
  if (!input) return undefined;
  const trimmed = String(input).trim();
  if (!trimmed) return undefined;

  const durationMatch = trimmed.match(/^(-?\d+)([smhd])$/i);
  if (durationMatch) {
    const value = Number(durationMatch[1]);
    const unit = durationMatch[2].toLowerCase();
    const multipliers: Record<string, number> = {
      s: 1000,
      m: 60_000,
      h: 3_600_000,
      d: 86_400_000,
    };
    return Date.now() - value * multipliers[unit];
  }

  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return undefined;
  return parsed;
}

// ──────────────────────────────────────────────────────────────────
// Init wizard (shared by init and setup commands)
// ──────────────────────────────────────────────────────────────────

export async function runInit(options: { yes?: boolean; skipDaemon?: boolean; skipMcp?: boolean }): Promise<void> {
  const { spawn: spawnProcess } = await import('node:child_process');

  // Helper to prompt user
  const prompt = async (question: string, defaultYes = true): Promise<boolean> => {
    if (options.yes) return true;
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const suffix = defaultYes ? '[Y/n]' : '[y/N]';
    const answer = await new Promise<string>((resolve) => {
      rl.question(`${question} ${suffix} `, resolve);
    });
    rl.close();
    const normalized = answer.toLowerCase().trim();
    if (!normalized) return defaultYes;
    return normalized === 'y' || normalized === 'yes';
  };

  // Banner
  console.log('');
  console.log('  \u256d\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u256e');
  console.log('  \u2502                                     \u2502');
  console.log('  \u2502   \ud83d\ude80 Agent Relay - First Time Setup \u2502');
  console.log('  \u2502                                     \u2502');
  console.log('  \u2502   Real-time AI agent communication  \u2502');
  console.log('  \u2502                                     \u2502');
  console.log('  \u2570\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u256f');
  console.log('');

  // Step 1: Detect environment
  const isCloud = !!process.env.WORKSPACE_ID;
  if (isCloud) {
    console.log('  \u2139  Detected: Cloud workspace');
    console.log('     MCP tools are pre-configured in cloud environments.');
    console.log('');
    return;
  }

  console.log('  \u2139  Detected: Local environment');
  console.log('');

  // Step 2: Check daemon status
  let daemonRunning = false;
  const socketPath = process.env.RELAY_SOCKET;
  if (socketPath && fs.existsSync(socketPath)) {
    daemonRunning = true;
  } else {
    // Check default locations
    const { homedir } = await import('node:os');
    const platform = process.platform;
    let dataDir: string;
    if (platform === 'darwin') {
      dataDir = path.join(homedir(), 'Library', 'Application Support', 'agent-relay');
    } else if (platform === 'win32') {
      dataDir = path.join(process.env.APPDATA || homedir(), 'agent-relay');
    } else {
      dataDir = path.join(process.env.XDG_DATA_HOME || path.join(homedir(), '.local', 'share'), 'agent-relay');
    }
    const defaultSocket = path.join(dataDir, 'projects', 'default', 'daemon.sock');
    if (fs.existsSync(defaultSocket)) {
      daemonRunning = true;
    }
  }

  if (daemonRunning) {
    console.log('  \u2713  Daemon is already running');
  } else {
    console.log('  \u25cb  Daemon is not running');
  }
  console.log('');

  // Step 1: Install MCP for editors (only if RELAY_MCP_AUTO_INSTALL=1)
  let mcpInstalled = false;
  const mcpAutoInstallEnabled = process.env.RELAY_MCP_AUTO_INSTALL === '1';
  if (!options.skipMcp && mcpAutoInstallEnabled) {
    console.log('  \u250c\u2500 MCP Server for AI Editors \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2510');
    console.log('  \u2502                                                          \u2502');
    console.log('  \u2502  MCP (Model Context Protocol) gives AI editors native    \u2502');
    console.log('  \u2502  tools for agent communication:                          \u2502');
    console.log('  \u2502                                                          \u2502');
    console.log('  \u2502    \u2022 relay_send    - Send messages to agents/channels    \u2502');
    console.log('  \u2502    \u2022 relay_spawn   - Create worker agents                \u2502');
    console.log('  \u2502    \u2022 relay_inbox   - Check for messages                  \u2502');
    console.log('  \u2502    \u2022 relay_who     - List online agents                  \u2502');
    console.log('  \u2502                                                          \u2502');
    console.log('  \u2502  Supported editors: Claude Code, Cursor, VS Code         \u2502');
    console.log('  \u2502                                                          \u2502');
    console.log('  \u2514\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2518');
    console.log('');

    const shouldInstallMcp = await prompt('  Install MCP server for your AI editors?');

    if (shouldInstallMcp) {
      console.log('');
      console.log('  Installing MCP server...');
      try {
        const { runInstall } = await import('@agent-relay/mcp/install');
        runInstall({ editor: undefined });
        mcpInstalled = true;
      } catch (err: unknown) {
        if (err instanceof Error && (err as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND') {
          console.log('  \u26a0  MCP package not bundled. Install separately:');
          console.log('     npm install -g @agent-relay/mcp');
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          logger.error(`MCP install failed: ${msg}`);
        }
      }
      console.log('');
    }
  }

  // Start daemon
  if (!daemonRunning && !options.skipDaemon) {
    console.log('  \u250c\u2500 Start the Relay Daemon \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2510');
    console.log('  \u2502                                                          \u2502');
    console.log('  \u2502  The daemon manages agent connections and message        \u2502');
    console.log('  \u2502  routing. It runs in the background.                     \u2502');
    console.log('  \u2502                                                          \u2502');
    console.log('  \u2514\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2518');
    console.log('');

    const shouldStartDaemon = await prompt('  Start the relay daemon now?');

    if (shouldStartDaemon) {
      console.log('');
      console.log('  Starting daemon...');

      // Start daemon in background
      const daemonProcess = spawnProcess(process.execPath, [process.argv[1], 'up', '--background'], {
        detached: true,
        stdio: 'ignore',
      });
      daemonProcess.unref();

      // Wait a moment for it to start
      await new Promise((resolve) => setTimeout(resolve, 2000));

      console.log('  \u2713  Daemon started in background');
      console.log('');
      daemonRunning = true;
    }
  }

  // Summary
  console.log('  \u256d\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u256e');
  console.log('  \u2502                    Setup Complete!                      \u2502');
  console.log('  \u2570\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u256f');
  console.log('');

  if (mcpInstalled || daemonRunning) {
    console.log('  Status:');
    if (mcpInstalled) console.log('    \u2713  MCP server configured for editors');
    if (daemonRunning) console.log('    \u2713  Daemon running');
    console.log('');
  }

  console.log('  Quick Start:');
  console.log('');
  console.log('    1. Open Claude Code (or Cursor)');
  console.log('');
  console.log('    2. The relay tools are ready! Try asking Claude:');
  console.log('       "Use relay_who to see online agents"');
  console.log('');
  console.log('    3. Spawn a worker agent:');
  console.log('       "Spawn a worker named TestRunner to run the tests"');
  console.log('');

  console.log('  Commands:');
  console.log('    agent-relay up        Start daemon with dashboard');
  console.log('    agent-relay status    Check daemon status');
  console.log('    agent-relay who       List online agents');
  console.log('');

  console.log('  Dashboard: http://localhost:3888 (when daemon is running)');
  console.log('');
}
