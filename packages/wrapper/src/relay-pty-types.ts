/**
 * Types and constants for the relay-pty socket protocol.
 * Extracted from RelayPtyOrchestrator to reduce file size.
 *
 * @see docs/RUST_WRAPPER_DESIGN.md for protocol details
 */

import { createHash } from 'node:crypto';
import type { BaseWrapperConfig } from './base-wrapper.js';

// ============================================================================
// Constants
// ============================================================================

export const MAX_SOCKET_PATH_LENGTH = 107;

/**
 * Maximum size for output buffers (rawBuffer, outputBuffer) in bytes.
 * Prevents RangeError: Invalid string length when agents produce lots of output.
 * Set to 10MB - enough to capture context but won't exhaust memory.
 */
export const MAX_OUTPUT_BUFFER_SIZE = 10 * 1024 * 1024; // 10MB

// ============================================================================
// Activity Verification Constants
// ============================================================================

/**
 * Activity patterns used to verify that a CLI has received and started processing
 * an injected task. These patterns work across Claude Code, Codex, and Droid/Gemini.
 *
 * The problem we're solving: Rust confirms "delivered to PTY" but that doesn't mean
 * the CLI processed it. The T-003 failure showed the CLI wasn't ready when input arrived.
 */
export const ACTIVITY_VERIFICATION = {
  /** Time to wait for activity patterns after injection (ms) */
  TIMEOUT_MS: 5000,
  /** How often to check for activity patterns (ms) */
  POLL_INTERVAL_MS: 200,
  /** Maximum retries when no activity is detected */
  MAX_RETRIES: 3,
  /** Delay between retries (ms) */
  RETRY_DELAY_MS: 500,

  /**
   * Patterns indicating the task was received and displayed.
   * These are the primary verification patterns.
   */
  TASK_RECEIVED_PATTERNS: [
    /\[Pasted text #\d+/,              // Claude Code shows "[Pasted text #1 +95 lines]"
    /› Relay message from/,             // Codex shows "› Relay message from"
    /Relay message from \w+ \[[\w-]+\]/, // Droid/Gemini shows "Relay message from Agent [id]:"
  ],

  /**
   * Patterns indicating the CLI is thinking/processing.
   * Secondary verification - proves the CLI is active.
   */
  THINKING_PATTERNS: [
    /\(.*esc to (?:interrupt|stop)\)/i,  // All CLIs: "(esc to interrupt)" or "(Press ESC to stop)"
    /[✻✶✳✢·✽⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/,               // Spinner characters (Claude + Droid)
    /Thinking\.\.\./,                    // Droid: "Thinking..."
    /Working/,                           // Codex: "Working"
    /Forming|Noodling|Manifesting/i,     // Claude Code thinking states
  ],

  /**
   * Patterns indicating tool execution started.
   * Tertiary verification - proves the CLI is working.
   */
  TOOL_EXECUTION_PATTERNS: [
    /⏺\s*(Bash|Read|Write|Edit|Glob|Grep|Task|WebFetch)/, // Claude Code tool markers
    /•\s*Running/,                       // Codex: "• Running: command"
  ],
} as const;

// ============================================================================
// Utility Functions
// ============================================================================

export function hashWorkspaceId(workspaceId: string): string {
  return createHash('sha256').update(workspaceId).digest('hex').slice(0, 12);
}

// ============================================================================
// Socket Protocol Request Types
// ============================================================================

export interface InjectRequest {
  type: 'inject';
  id: string;
  from: string;
  body: string;
  priority: number;
}

export interface StatusRequest {
  type: 'status';
}

export interface ShutdownRequest {
  type: 'shutdown';
}

/**
 * Send just Enter key (for stuck input recovery)
 * Used when message was written to PTY but Enter wasn't processed
 */
export interface SendEnterRequest {
  type: 'send_enter';
  /** Message ID this is for (for tracking) */
  id: string;
}

export type RelayPtyRequest = InjectRequest | StatusRequest | ShutdownRequest | SendEnterRequest;

// ============================================================================
// Socket Protocol Response Types
// ============================================================================

export interface InjectResultResponse {
  type: 'inject_result';
  id: string;
  status: 'queued' | 'injecting' | 'delivered' | 'failed';
  timestamp: number;
  error?: string;
}

export interface StatusResponse {
  type: 'status';
  agent_idle: boolean;
  queue_length: number;
  cursor_position?: [number, number];
  last_output_ms: number;
}

export interface BackpressureResponse {
  type: 'backpressure';
  queue_length: number;
  accept: boolean;
}

export interface ErrorResponse {
  type: 'error';
  message: string;
}

export interface ShutdownAckResponse {
  type: 'shutdown_ack';
}

/**
 * Response for SendEnter request (stuck input recovery)
 */
export interface SendEnterResultResponse {
  type: 'send_enter_result';
  /** Message ID this is for */
  id: string;
  /** Whether Enter was sent successfully */
  success: boolean;
  /** Unix timestamp in milliseconds */
  timestamp: number;
}

export type RelayPtyResponse =
  | InjectResultResponse
  | StatusResponse
  | BackpressureResponse
  | ErrorResponse
  | ShutdownAckResponse
  | SendEnterResultResponse;

// ============================================================================
// Configuration
// ============================================================================

/**
 * Configuration for RelayPtyOrchestrator
 */
export interface RelayPtyOrchestratorConfig extends BaseWrapperConfig {
  /** Path to relay-pty binary (default: searches PATH and ./relay-pty/target/release) */
  relayPtyPath?: string;
  /** Socket connect timeout in ms (default: 5000) */
  socketConnectTimeoutMs?: number;
  /** Socket reconnect attempts (default: 3) */
  socketReconnectAttempts?: number;
  /** Callback when agent exits */
  onExit?: (code: number) => void;
  /** Callback when injection fails after retries */
  onInjectionFailed?: (messageId: string, error: string) => void;
  /** Enable debug logging (default: false) */
  debug?: boolean;
  /** Force headless mode (use pipes instead of inheriting TTY) */
  headless?: boolean;
  /** CPU limit percentage per agent (1-100 per core, e.g., 50 = 50% of one core). Requires cgroups v2. */
  cpuLimitPercent?: number;
}

/**
 * Events emitted by RelayPtyOrchestrator
 */
export interface RelayPtyOrchestratorEvents {
  output: (data: string) => void;
  exit: (code: number) => void;
  error: (error: Error) => void;
  'injection-failed': (event: { messageId: string; from: string; error: string }) => void;
  'backpressure': (event: { queueLength: number; accept: boolean }) => void;
  'summary': (event: { agentName: string; summary: unknown }) => void;
  'session-end': (event: { agentName: string; marker: unknown }) => void;
}
