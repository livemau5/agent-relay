export const DEFAULT_CONNECTION_CONFIG = {
  maxFrameBytes: 1024 * 1024,
  heartbeatMs: 5000,
  heartbeatTimeoutMultiplier: 6,
  maxWriteQueueSize: 2000,
  writeQueueHighWaterMark: 1500,
  writeQueueLowWaterMark: 500,
} as const;

export const DEFAULT_TMUX_WRAPPER_CONFIG = {
  pollInterval: 150,
  idleBeforeInjectMs: 800,
  injectRetryMs: 300,
  debug: false,
  debugLogIntervalMs: 0,
  mouseMode: true,
  activityIdleThresholdMs: 30_000,
  outputStabilityTimeoutMs: 800,
  outputStabilityPollMs: 150,
  streamLogs: true,
} as const;

export const DEFAULT_IDLE_BEFORE_INJECT_MS = 800;
export const DEFAULT_IDLE_CONFIDENCE_THRESHOLD = 0.7;

/** Low-latency mode constants for time-critical messaging */
export const LOW_LATENCY_CONFIG = {
  pollInterval: 100,
  idleBeforeInjectMs: 300,
  injectRetryMs: 200,
  outputStabilityTimeoutMs: 300,
  outputStabilityPollMs: 100,
} as const;

/** Default Unix socket path for daemon communication */
export const DEFAULT_SOCKET_PATH = '/tmp/agent-relay.sock';

// ============================================================================
// Router timing constants
// ============================================================================

/** Timeout for processing indicator (after delivering a message, agent has this long to respond) */
export const PROCESSING_TIMEOUT_MS = 30_000;

/** Timeout for spawning agent entries (agent has this long to complete HELLO after spawn) */
export const SPAWNING_TIMEOUT_MS = 60_000;

/** TTL for recently-disconnected user connections (messages to them are persisted during this window) */
export const RECENT_USER_TTL_MS = 5 * 60 * 1000; // 5 minutes

// ============================================================================
// Daemon timing constants
// ============================================================================

/** Interval for broadcasting processing state changes to dashboard */
export const PROCESSING_STATE_INTERVAL_MS = 500;

/** Default timeout for synchronous (await) messages */
export const DEFAULT_SYNC_TIMEOUT_MS = 30_000;

/** Heartbeat interval for agent liveness checks in the orchestrator */
export const HEARTBEAT_INTERVAL_MS = 10_000;

// ============================================================================
// Storage timing constants
// ============================================================================

/** Default interval for storage cleanup (expired messages, old sessions) */
export const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
