import type { Command } from 'commander';
import { DEFAULT_DASHBOARD_PORT } from '../helpers.js';
import { logger } from '../logger.js';

export function registerMetricsCommand(program: Command): void {
  program
    .command('metrics')
    .description('Show agent memory metrics and resource usage')
    .option('--agent <name>', 'Show metrics for specific agent')
    .option('--port <port>', 'Dashboard port', DEFAULT_DASHBOARD_PORT)
    .option('--json', 'Output as JSON')
    .option('--watch', 'Continuously update metrics')
    .option('--interval <ms>', 'Update interval for watch mode', '5000')
    .action(async (options: { agent?: string; port?: string; json?: boolean; watch?: boolean; interval?: string }) => {
      const port = options.port || DEFAULT_DASHBOARD_PORT;

      const fetchMetrics = async () => {
        try {
          const response = await fetch(`http://localhost:${port}/api/metrics/agents`);
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
          }
          return await response.json() as {
            agents: Array<{
              name: string;
              pid?: number;
              status: string;
              rssBytes?: number;
              cpuPercent?: number;
              trend?: string;
              alertLevel?: string;
              highWatermark?: number;
              uptimeMs?: number;
            }>;
            system: {
              totalMemory: number;
              freeMemory: number;
              heapUsed: number;
            };
          };
        } catch (err: unknown) {
          if (err instanceof Error && (err as NodeJS.ErrnoException).code === 'ECONNREFUSED') {
            logger.error(`Cannot connect to dashboard at port ${port}. Is the daemon running?`);
            logger.info("Run 'agent-relay up' to start the daemon.");
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            logger.error(`Failed to fetch metrics: ${msg}`);
          }
          process.exit(1);
        }
      };

      const formatBytes = (bytes: number): string => {
        if (bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(Math.abs(bytes)) / Math.log(k));
        return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
      };

      const formatUptime = (ms: number): string => {
        if (ms < 60000) return `${Math.floor(ms / 1000)}s`;
        if (ms < 3600000) return `${Math.floor(ms / 60000)}m`;
        return `${Math.floor(ms / 3600000)}h ${Math.floor((ms % 3600000) / 60000)}m`;
      };

      const displayMetrics = (data: Awaited<ReturnType<typeof fetchMetrics>>) => {
        let agents = data.agents;

        if (options.agent) {
          agents = agents.filter(a => a.name === options.agent);
          if (agents.length === 0) {
            logger.error(`Agent "${options.agent}" not found`);
            return;
          }
        }

        if (options.json) {
          console.log(JSON.stringify({ agents, system: data.system }, null, 2));
          return;
        }

        if (options.watch) {
          // Clear screen for watch mode
          console.clear();
          console.log(`Agent Metrics (updating every ${options.interval}ms)  [Ctrl+C to stop]`);
          console.log(`System: ${formatBytes(data.system.heapUsed)} heap / ${formatBytes(data.system.freeMemory)} free`);
          console.log('');
        }

        if (agents.length === 0) {
          logger.info('No agents with memory metrics.');
          logger.info('Ensure agents are running and memory monitoring is enabled.');
          return;
        }

        console.log('AGENT           PID      MEMORY      CPU    TREND       ALERT     UPTIME');
        console.log('\u2500'.repeat(75));

        for (const agent of agents) {
          const name = agent.name.padEnd(15);
          const pid = (agent.pid?.toString() || '-').padEnd(8);
          const memory = formatBytes(agent.rssBytes || 0).padEnd(11);
          const cpu = ((agent.cpuPercent?.toFixed(1) || '0') + '%').padEnd(6);
          const trend = (agent.trend || 'unknown').padEnd(11);
          const alertColors: Record<string, string> = {
            normal: 'normal',
            warning: '\x1b[33mwarning\x1b[0m',
            critical: '\x1b[31mcritical\x1b[0m',
            oom_imminent: '\x1b[31;1mOOM!\x1b[0m',
          };
          const alert = (alertColors[agent.alertLevel || 'normal'] || agent.alertLevel || '-').padEnd(9);
          const uptime = formatUptime(agent.uptimeMs || 0);

          console.log(`${name} ${pid} ${memory} ${cpu} ${trend} ${alert} ${uptime}`);
        }

        if (!options.watch) {
          console.log('');
          console.log(`Total: ${agents.length} agent(s)`);
          if (agents.some(a => a.alertLevel && a.alertLevel !== 'normal')) {
            console.log('');
            console.log('\u26a0\ufe0f  Some agents have elevated memory usage. Run `agent-relay health` for details.');
          }
        }
      };

      if (options.watch) {
        const interval = parseInt(options.interval || '5000', 10);

        const update = async () => {
          try {
            const data = await fetchMetrics();
            displayMetrics(data);
          } catch {
            // Error already logged in fetchMetrics
          }
        };

        process.on('SIGINT', () => {
          logger.info('\nStopped watching metrics.');
          process.exit(0);
        });

        await update();
        setInterval(update, interval);
      } else {
        const data = await fetchMetrics();
        displayMetrics(data);
      }
    });
}
