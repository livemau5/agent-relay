import type { Command } from 'commander';
import { DEFAULT_DASHBOARD_PORT } from '../helpers.js';
import { logger } from '../logger.js';

export function registerHealthCommand(program: Command): void {
  program
    .command('health')
    .description('Show system health, crash insights, and recommendations')
    .option('--port <port>', 'Dashboard port', DEFAULT_DASHBOARD_PORT)
    .option('--json', 'Output as JSON')
    .option('--crashes', 'Show recent crash history')
    .option('--alerts', 'Show unacknowledged alerts')
    .action(async (options: { port?: string; json?: boolean; crashes?: boolean; alerts?: boolean }) => {
      const port = options.port || DEFAULT_DASHBOARD_PORT;

      try {
        const response = await fetch(`http://localhost:${port}/api/metrics/health`);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json() as {
          healthScore: number;
          summary: string;
          issues: Array<{ severity: string; message: string }>;
          recommendations: string[];
          crashes: Array<{
            id: string;
            agentName: string;
            crashedAt: string;
            likelyCause: string;
            summary: string;
          }>;
          alerts: Array<{
            id: string;
            agentName: string;
            alertType: string;
            message: string;
            createdAt: string;
          }>;
          stats: {
            totalCrashes24h: number;
            totalAlerts24h: number;
            agentCount: number;
          };
        };

        if (options.json) {
          console.log(JSON.stringify(data, null, 2));
          return;
        }

        // Health score with color
        const scoreColor = data.healthScore >= 80 ? '\x1b[32m' : // Green
                           data.healthScore >= 50 ? '\x1b[33m' : // Yellow
                           '\x1b[31m'; // Red
        const resetColor = '\x1b[0m';

        console.log('');
        console.log('\u2550'.repeat(63));
        console.log(`  SYSTEM HEALTH: ${scoreColor}${data.healthScore}/100${resetColor}`);
        console.log('\u2550'.repeat(63));
        console.log('');
        console.log(`  ${data.summary}`);
        console.log('');

        // Show stats
        console.log(`  Agents: ${data.stats.agentCount}`);
        console.log(`  Crashes (24h): ${data.stats.totalCrashes24h}`);
        console.log(`  Alerts (24h): ${data.stats.totalAlerts24h}`);
        console.log('');

        // Show issues
        if (data.issues.length > 0) {
          console.log('  ISSUES:');
          for (const issue of data.issues) {
            const icon = issue.severity === 'critical' ? '\ud83d\udd34' :
                         issue.severity === 'high' ? '\ud83d\udfe0' :
                         issue.severity === 'medium' ? '\ud83d\udfe1' : '\ud83d\udd35';
            console.log(`    ${icon} ${issue.message}`);
          }
          console.log('');
        }

        // Show recommendations
        if (data.recommendations.length > 0) {
          console.log('  RECOMMENDATIONS:');
          for (const rec of data.recommendations) {
            console.log(`    \u2192 ${rec}`);
          }
          console.log('');
        }

        // Show crashes if requested
        if (options.crashes && data.crashes.length > 0) {
          console.log('  RECENT CRASHES:');
          console.log('  \u2500'.repeat(61));
          for (const crash of data.crashes.slice(0, 10)) {
            const time = new Date(crash.crashedAt).toLocaleString();
            console.log(`    ${crash.agentName} - ${time}`);
            console.log(`      Cause: ${crash.likelyCause} | ${crash.summary.slice(0, 60)}...`);
          }
          console.log('');
        }

        // Show alerts if requested
        if (options.alerts && data.alerts.length > 0) {
          console.log('  UNACKNOWLEDGED ALERTS:');
          console.log('  \u2500'.repeat(61));
          for (const alert of data.alerts.slice(0, 10)) {
            const _time = new Date(alert.createdAt).toLocaleString();
            const icon = alert.alertType === 'oom_imminent' ? '\ud83d\udd34' :
                         alert.alertType === 'critical' ? '\ud83d\udfe0' : '\ud83d\udfe1';
            console.log(`    ${icon} ${alert.agentName} - ${alert.alertType}`);
            console.log(`      ${alert.message}`);
          }
          console.log('');
        }

        console.log('\u2550'.repeat(63));
        console.log('');

        if (!options.crashes && data.stats.totalCrashes24h > 0) {
          console.log('  Tip: Run `agent-relay health --crashes` to see crash details');
        }
        if (!options.alerts && data.stats.totalAlerts24h > 0) {
          console.log('  Tip: Run `agent-relay health --alerts` to see alerts');
        }
        console.log('');

      } catch (err: unknown) {
        if (err instanceof Error && (err as NodeJS.ErrnoException).code === 'ECONNREFUSED') {
          logger.error(`Cannot connect to dashboard at port ${port}. Is the daemon running?`);
          logger.info("Run 'agent-relay up' to start the daemon.");
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          logger.error(`Failed to fetch health data: ${msg}`);
        }
        process.exit(1);
      }
    });
}
