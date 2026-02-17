/**
 * Structured logger for CLI commands.
 *
 * Levels:
 *   info  — user-facing output (stdout)
 *   warn  — warnings (stderr, prefixed)
 *   error — errors (stderr, prefixed)
 *   debug — verbose output, only shown when AGENT_RELAY_DEBUG=1 or DEBUG=1 (stderr)
 *
 * For formatted data output (tables, JSON), keep using console.log directly.
 */
export const logger = {
  info: (msg: string): void => {
    console.log(msg);
  },
  warn: (msg: string): void => {
    console.error(`warning: ${msg}`);
  },
  error: (msg: string): void => {
    console.error(`error: ${msg}`);
  },
  debug: (msg: string): void => {
    if (process.env.AGENT_RELAY_DEBUG || process.env.DEBUG) {
      console.error(`debug: ${msg}`);
    }
  },
};
