import type { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import { getProjectPaths } from '@agent-relay/config';
import { generateAgentName } from '@agent-relay/utils';
import { logger } from '../logger.js';
import { RelayPtyOrchestrator } from '@agent-relay/wrapper';

export function registerProfileCommand(program: Command): void {
  program
    .command('profile')
    .description('Run an agent with memory profiling enabled')
    .argument('<command...>', 'Command to profile')
    .option('-n, --name <name>', 'Agent name')
    .option('--heap-snapshot-interval <ms>', 'Take heap snapshots at interval (ms)', '60000')
    .option('--output-dir <dir>', 'Directory for profile output', './profiles')
    .option('--expose-gc', 'Expose garbage collector for manual GC')
    .action(async (commandParts: string[], options: {
      name?: string;
      heapSnapshotInterval?: string;
      outputDir?: string;
      exposeGc?: boolean;
    }) => {

      if (!commandParts || commandParts.length === 0) {
        logger.error('No command specified');
        process.exit(1);
      }

      const [cmd, ...args] = commandParts;
      const agentName = options.name ?? generateAgentName();
      const outputDir = options.outputDir || './profiles';
      const snapshotInterval = parseInt(options.heapSnapshotInterval || '60000', 10);

      // Create output directory
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }

      console.log('');
      console.log('\ud83d\udd2c Agent Relay Profiler');
      console.log('');
      console.log(`  Agent: ${agentName}`);
      console.log(`  Command: ${cmd} ${args.join(' ')}`);
      console.log(`  Output: ${outputDir}`);
      console.log(`  Heap snapshots: every ${snapshotInterval}ms`);
      console.log('');

      // Build Node.js flags for profiling
      const nodeFlags: string[] = [
        '--inspect',  // Enable inspector
        '--inspect-brk=0',  // Don't actually break, just enable
      ];

      if (options.exposeGc) {
        nodeFlags.push('--expose-gc');
      }

      // Set environment variables for profiling
      const profileEnv = {
        ...process.env,
        NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} ${nodeFlags.join(' ')}`.trim(),
        AGENT_RELAY_PROFILE_ENABLED: '1',
        AGENT_RELAY_PROFILE_OUTPUT: outputDir,
        AGENT_RELAY_PROFILE_INTERVAL: snapshotInterval.toString(),
      };

      console.log('Starting profiled agent...');
      console.log('');

      // Use the regular wrapper but with profiling environment
      const paths = getProjectPaths();

      const wrapper = new RelayPtyOrchestrator({
        name: agentName,
        command: cmd,
        args,
        socketPath: paths.socketPath,
        cwd: paths.projectRoot,
        env: profileEnv,
        streamLogs: true,
      });

      // Start memory sampling
      const sampleInterval = setInterval(() => {
        const memUsage = process.memoryUsage();
        const timestamp = new Date().toISOString();
        const sample = {
          timestamp,
          heapUsed: memUsage.heapUsed,
          heapTotal: memUsage.heapTotal,
          external: memUsage.external,
          rss: memUsage.rss,
        };

        // Append to samples file
        const samplesFile = path.join(outputDir, `${agentName}-memory.jsonl`);
        fs.appendFileSync(samplesFile, JSON.stringify(sample) + '\n');
      }, 5000);

      process.on('SIGINT', async () => {
        clearInterval(sampleInterval);
        console.log('\n');
        console.log('Profiling stopped.');
        console.log('');
        console.log(`Profile data saved to: ${outputDir}/`);
        console.log(`  - ${agentName}-memory.jsonl  (memory samples)`);
        console.log('');
        console.log('To analyze:');
        console.log(`  1. Open chrome://inspect in Chrome`);
        console.log(`  2. Load CPU/heap profiles from ${outputDir}/`);
        console.log('');
        wrapper.stop();
        process.exit(0);
      });

      await wrapper.start();
      console.log(`Profiling ${agentName}... Press Ctrl+C to stop.`);
    });
}
