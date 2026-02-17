import type { Command } from 'commander';
import { runInit } from '../helpers.js';

export function registerInitCommand(program: Command): void {
  program
    .command('init')
    .description('First-time setup wizard - install MCP and start daemon')
    .option('-y, --yes', 'Accept all defaults (non-interactive)')
    .option('--skip-daemon', 'Skip daemon startup prompt')
    .option('--skip-mcp', 'Skip MCP installation prompt')
    .action(runInit);
}

export function registerSetupCommand(program: Command): void {
  program
    .command('setup')
    .description('Alias for "init" - first-time setup wizard')
    .option('-y, --yes', 'Accept all defaults')
    .option('--skip-daemon', 'Skip daemon startup')
    .option('--skip-mcp', 'Skip MCP installation')
    .action(runInit);
}
