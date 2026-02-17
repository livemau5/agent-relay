import type { Command } from 'commander';
import { handleCommandError } from '../helpers.js';
import { logger } from '../logger.js';

export function registerCheckTmuxCommand(program: Command): void {
  program
    .command('check-tmux', { hidden: true })
    .description('Check tmux availability and version')
    .action(async () => {
      try {
        const { resolveTmux, checkTmuxVersion } = await import('@agent-relay/wrapper');

        const info = resolveTmux();
        if (!info) {
          logger.info('tmux: NOT FOUND');
          console.log('');
          console.log('Install tmux, then reinstall agent-relay:');
          console.log('  brew install tmux          # macOS');
          console.log('  apt install tmux           # Ubuntu/Debian');
          console.log('  npm install agent-relay    # Reinstall to bundle tmux');
          process.exit(1);
        }

        console.log(`tmux: ${info.path}`);
        console.log(`Version: ${info.version}`);
        console.log(`Source: ${info.isBundled ? 'bundled' : 'system'}`);

        const versionCheck = checkTmuxVersion();
        if (!versionCheck.ok) {
          logger.warn(`tmux ${versionCheck.minimum}+ recommended`);
        }
      } catch (err: unknown) {
        handleCommandError(err);
      }
    });
}
