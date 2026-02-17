/**
 * Agent Relay
 * Real-time agent-to-agent communication system.
 */

export * from './protocol/index.js';
export * from './daemon/index.js';
export * from './wrapper/index.js';
export * from './utils/index.js';

// Resolve duplicate export ambiguities:
// SpeakOnTrigger is defined in both protocol and wrapper (Zod-derived)
// SpawnResult is defined in both wrapper and utils (client-helpers)
// Re-export the wrapper versions as canonical
export { type SpeakOnTrigger, SpeakOnTriggerSchema, type SpawnResult } from './wrapper/index.js';

// Storage types for external consumers
export {
  type StoredMessage,
  type MessageQuery,
  type StorageAdapter,
  type StorageConfig,
} from '@agent-relay/storage/adapter';

// Dead Letter Queue adapters
export {
  type DLQStorageAdapter,
  type DeadLetter,
  type DLQConfig,
  type DLQStats,
  type DLQQuery,
  SQLiteDLQAdapter,
  PostgresDLQAdapter,
  InMemoryDLQAdapter,
  createDLQAdapter,
  DEFAULT_DLQ_CONFIG,
} from '@agent-relay/storage/dlq-adapter';
