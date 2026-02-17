import type { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { execSync } from 'node:child_process';
import { getProjectPaths } from '@agent-relay/config';
import { pidFilePathForSocket } from '../helpers.js';
import { logger } from '../logger.js';

export function registerUninstallCommand(program: Command): void {
  program
    .command('uninstall')
    .description('Remove agent-relay data, configuration, and global binaries')
    .option('--keep-data', 'Keep message history and database (only remove runtime files)')
    .option('--snippets', 'Also remove agent-relay snippets from CLAUDE.md, GEMINI.md, AGENTS.md')
    .option('--force', 'Skip confirmation prompt')
    .option('--dry-run', 'Show what would be removed without actually removing')
    .action(async (options: { keepData?: boolean; snippets?: boolean; force?: boolean; dryRun?: boolean }) => {
      const paths = getProjectPaths();
      const readline = await import('node:readline');

      const filesToRemove: string[] = [];
      const dirsToRemove: string[] = [];
      const actions: string[] = [];

      // Check if .agent-relay directory exists (still continue for global binary cleanup)
      const hasProjectData = fs.existsSync(paths.dataDir);

      if (hasProjectData) {
        // Stop daemon if running
        const pidPath = pidFilePathForSocket(paths.socketPath);
        if (fs.existsSync(pidPath)) {
          const pid = Number(fs.readFileSync(pidPath, 'utf-8').trim());
          try {
            process.kill(pid, 0); // Check if running
            actions.push(`Stop daemon (pid: ${pid})`);
            if (!options.dryRun) {
              try {
                process.kill(pid, 'SIGTERM');
                // Wait briefly for graceful shutdown
                await new Promise(resolve => setTimeout(resolve, 2000));
              } catch { /* ignore */ }
            }
          } catch { /* not running */ }
        }

        // Collect files to remove
        if (options.keepData) {
          // Only remove runtime files, keep database
          const runtimeFiles = ['relay.sock', 'runtime.json', 'daemon.pid', '.project'];
          for (const file of runtimeFiles) {
            const filePath = path.join(paths.dataDir, file);
            if (fs.existsSync(filePath)) {
              filesToRemove.push(filePath);
            }
          }
          // Remove mcp-identity-* files
          try {
            const files = fs.readdirSync(paths.dataDir);
            for (const file of files) {
              if (file.startsWith('mcp-identity')) {
                filesToRemove.push(path.join(paths.dataDir, file));
              }
            }
          } catch { /* ignore */ }
          actions.push('Remove runtime files (keeping database and message history)');
        } else {
          // Remove entire .agent-relay directory
          dirsToRemove.push(paths.dataDir);
          actions.push(`Remove ${paths.dataDir}/ directory (including message history)`);
        }
      }

      // Snippets
      if (options.snippets) {
        const snippetFiles = ['CLAUDE.md', 'GEMINI.md', 'AGENTS.md'];
        for (const file of snippetFiles) {
          const filePath = path.join(paths.projectRoot, file);
          if (fs.existsSync(filePath)) {
            const content = fs.readFileSync(filePath, 'utf-8');
            if (content.includes('agent-relay-snippet') || content.includes('agent-relay-protocol')) {
              actions.push(`Remove agent-relay snippets from ${file}`);
            }
          }
        }
      }

      // Global install cleanup (bash installer / install.sh artifacts)
      const home = homedir();
      const installDir = process.env.AGENT_RELAY_INSTALL_DIR || path.join(home, '.agent-relay');
      const binDir = process.env.AGENT_RELAY_BIN_DIR || path.join(home, '.local', 'bin');

      // Binaries placed by install.sh into BIN_DIR
      const globalBinaries = [
        path.join(binDir, 'agent-relay'),
        path.join(binDir, 'relay-dashboard-server'),
        path.join(binDir, 'relay-acp'),
      ];
      for (const bin of globalBinaries) {
        if (fs.existsSync(bin)) {
          filesToRemove.push(bin);
          actions.push(`Remove ${bin}`);
        }
      }

      // relay-pty binary in INSTALL_DIR/bin/
      const relayPtyPath = path.join(installDir, 'bin', 'relay-pty');
      if (fs.existsSync(relayPtyPath)) {
        filesToRemove.push(relayPtyPath);
        actions.push(`Remove ${relayPtyPath}`);
      }

      // INSTALL_DIR itself (e.g. ~/.agent-relay) if it exists and is different from project .agent-relay
      if (fs.existsSync(installDir) && path.resolve(installDir) !== path.resolve(paths.dataDir)) {
        dirsToRemove.push(installDir);
        actions.push(`Remove install directory ${installDir}/`);
      }

      // Dashboard UI files (~/.relay/dashboard/)
      const dashboardDir = path.join(home, '.relay', 'dashboard');
      if (fs.existsSync(dashboardDir)) {
        dirsToRemove.push(dashboardDir);
        actions.push(`Remove dashboard UI files from ${dashboardDir}/`);
      }

      // Package manager global install cleanup
      const packagesToCheck = ['agent-relay', '@agent-relay/dashboard-server'];
      const npmGlobalPackages: string[] = [];
      const pnpmGlobalPackages: string[] = [];

      // npm global
      try {
        const npmPrefix = execSync('npm prefix -g', { encoding: 'utf-8', timeout: 5000 }).trim();
        const npmGlobalModules = path.join(npmPrefix, 'lib', 'node_modules');
        for (const pkg of packagesToCheck) {
          if (fs.existsSync(path.join(npmGlobalModules, pkg))) {
            npmGlobalPackages.push(pkg);
          }
        }
        if (npmGlobalPackages.length > 0) {
          actions.push(`npm uninstall -g ${npmGlobalPackages.join(', ')}`);
        }
      } catch { /* npm not available */ }

      // pnpm global
      try {
        const pnpmRoot = execSync('pnpm root -g', { encoding: 'utf-8', timeout: 5000 }).trim();
        for (const pkg of packagesToCheck) {
          if (fs.existsSync(path.join(pnpmRoot, pkg))) {
            pnpmGlobalPackages.push(pkg);
          }
        }
        if (pnpmGlobalPackages.length > 0) {
          actions.push(`pnpm remove -g ${pnpmGlobalPackages.join(', ')}`);
        }
      } catch { /* pnpm not available */ }

      // Nothing to do
      if (actions.length === 0) {
        console.log('Agent Relay is not installed (no project data or global binaries found).');
        return;
      }

      // Show what will be done
      console.log('');
      console.log('Agent Relay Uninstall');
      console.log('=====================');
      console.log('');
      console.log('The following actions will be performed:');
      console.log('');
      for (const action of actions) {
        console.log(`  \u2022 ${action}`);
      }
      console.log('');

      if (options.dryRun) {
        console.log('[dry-run] No changes made.');
        return;
      }

      // Confirm unless --force
      if (!options.force) {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        const answer = await new Promise<string>(resolve => {
          rl.question('Continue? [y/N] ', resolve);
        });
        rl.close();

        if (answer.toLowerCase() !== 'y' && answer.toLowerCase() !== 'yes') {
          console.log('Aborted.');
          return;
        }
      }

      // Perform removal
      console.log('');

      // Helper: display path relative to project if inside it, absolute otherwise
      const displayPath = (p: string): string => {
        const rel = path.relative(paths.projectRoot, p);
        return rel.startsWith('..') ? p : rel;
      };

      // Remove files
      for (const file of filesToRemove) {
        try {
          fs.unlinkSync(file);
          console.log(`  \u2713 Removed ${displayPath(file)}`);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.log(`  \u2717 Failed to remove ${displayPath(file)}: ${msg}`);
        }
      }

      // Remove directories
      for (const dir of dirsToRemove) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
          console.log(`  \u2713 Removed ${displayPath(dir)}/`);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.log(`  \u2717 Failed to remove ${displayPath(dir)}/: ${msg}`);
        }
      }

      // Remove package manager global packages
      for (const pkg of npmGlobalPackages) {
        try {
          execSync(`npm uninstall -g ${pkg}`, { encoding: 'utf-8', timeout: 30000, stdio: 'pipe' });
          console.log(`  \u2713 npm uninstall -g ${pkg}`);
        } catch (err: unknown) {
          const execErr = err as { stderr?: string; message?: string };
          const stderr = execErr.stderr ?? '';
          const hint = stderr.includes('EACCES') ? ' (try with sudo)' : '';
          const msg = err instanceof Error ? err.message : String(err);
          console.log(`  \u2717 Failed to npm uninstall -g ${pkg}${hint}: ${stderr || msg}`);
        }
      }
      for (const pkg of pnpmGlobalPackages) {
        try {
          execSync(`pnpm remove -g ${pkg}`, { encoding: 'utf-8', timeout: 30000, stdio: 'pipe' });
          console.log(`  \u2713 pnpm remove -g ${pkg}`);
        } catch (err: unknown) {
          const execErr = err as { stderr?: string; message?: string };
          const stderr = execErr.stderr ?? '';
          const hint = stderr.includes('EACCES') ? ' (try with sudo)' : '';
          const msg = err instanceof Error ? err.message : String(err);
          console.log(`  \u2717 Failed to pnpm remove -g ${pkg}${hint}: ${stderr || msg}`);
        }
      }

      // Remove snippets
      if (options.snippets) {
        const snippetFiles = ['CLAUDE.md', 'GEMINI.md', 'AGENTS.md'];
        for (const file of snippetFiles) {
          const filePath = path.join(paths.projectRoot, file);
          if (fs.existsSync(filePath)) {
            try {
              let content = fs.readFileSync(filePath, 'utf-8');
              const originalLength = content.length;

              // Remove prpm snippet blocks
              content = content.replace(/<!-- prpm:snippet:start @agent-relay\/agent-relay-snippet.*?<!-- prpm:snippet:end @agent-relay\/agent-relay-snippet[^\n]*\n?/gs, '');
              content = content.replace(/<!-- prpm:snippet:start @agent-relay\/agent-relay-protocol.*?<!-- prpm:snippet:end @agent-relay\/agent-relay-protocol[^\n]*\n?/gs, '');

              if (content.length !== originalLength) {
                fs.writeFileSync(filePath, content);
                console.log(`  \u2713 Removed agent-relay snippets from ${file}`);
              }
            } catch (err: unknown) {
              const msg = err instanceof Error ? err.message : String(err);
              console.log(`  \u2717 Failed to update ${file}: ${msg}`);
            }
          }
        }
      }

      console.log('');
      console.log('Uninstall complete.');
    });
}
