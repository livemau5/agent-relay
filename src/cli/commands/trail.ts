import type { Command } from 'commander';
import { spawn as spawnProcess } from 'node:child_process';
import { getProjectPaths } from '@agent-relay/config';
import { logger } from '../logger.js';

export function registerTrailCommand(program: Command): void {
  program
    .command('trail')
    .description('Trajectory tracking commands (proxies to trail CLI)')
    .argument('[args...]', 'Arguments to pass to trail CLI')
    .allowUnknownOption()
    .action(async (args: string[]) => {
      const { getPrimaryTrajectoriesDir, ensureTrajectoriesDir } = await import('@agent-relay/config/trajectory-config');

      const paths = getProjectPaths();

      // Check if trail is available
      const trailCheck = spawnProcess('which', ['trail'], { stdio: 'pipe' });
      const trailExists = await new Promise<boolean>((resolve) => {
        trailCheck.on('close', (code) => resolve(code === 0));
        trailCheck.on('error', () => resolve(false));
      });

      if (!trailExists) {
        logger.error('trail CLI not found. Install the trail CLI to use trajectory tracking.');
        console.log('');
        console.log('The trail CLI provides trajectory tracking for agent work:');
        console.log('  trail start "<task>"         Start tracking a new trajectory');
        console.log('  trail status                 Show current trajectory status');
        console.log('  trail phase <phase>          Transition to PDERO phase');
        console.log('  trail decision "<choice>"    Record a decision');
        console.log('  trail complete               Complete the trajectory');
        console.log('  trail list                   List all trajectories');
        console.log('');
        console.log('PDERO phases: plan, design, execute, review, observe');
        process.exit(1);
      }

      // Get trajectory storage path based on config (respects opt-in/opt-out)
      // Uses TRAJECTORIES_DATA_DIR env var which trail CLI reads
      const trajectoriesDir = getPrimaryTrajectoriesDir(paths.projectRoot);
      ensureTrajectoriesDir(paths.projectRoot);

      // Spawn trail with the provided arguments
      const trailProc = spawnProcess('trail', args, {
        cwd: paths.projectRoot,
        stdio: 'inherit',
        env: {
          ...process.env,
          // Trajectory env vars override parent shell settings
          // This ensures config-based TRAJECTORIES_DATA_DIR takes precedence
          TRAJECTORIES_PROJECT: paths.projectId,
          TRAJECTORIES_DATA_DIR: trajectoriesDir,
        },
      });

      trailProc.on('close', (code) => {
        process.exit(code ?? 0);
      });

      trailProc.on('error', (err) => {
        logger.error(`Failed to run trail: ${err.message}`);
        process.exit(1);
      });
    });
}
