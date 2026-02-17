/**
 * Zod Schemas for Agent Relay Protocol
 *
 * Provides runtime validation for all protocol envelope types.
 * TypeScript types are derived from Zod schemas via z.infer<> where possible.
 *
 * Usage at trust boundaries:
 *   const result = validateEnvelope(untrustedData);
 *   if (!result.success) {
 *     console.error('Validation failed', result.error.issues);
 *   } else {
 *     const envelope = result.data; // fully typed
 *   }
 */

import { z } from 'zod';
import { PROTOCOL_VERSION } from './types.js';
import type { Envelope, MessageType } from './types.js';

// =============================================================================
// Shared Primitives
// =============================================================================

export const MessageTypeSchema = z.enum([
  'HELLO',
  'WELCOME',
  'SEND',
  'DELIVER',
  'ACK',
  'NACK',
  'PING',
  'PONG',
  'ERROR',
  'BUSY',
  'RESUME',
  'BYE',
  'STATE',
  'SYNC',
  'SYNC_SNAPSHOT',
  'SYNC_DELTA',
  'SUBSCRIBE',
  'UNSUBSCRIBE',
  'SHADOW_BIND',
  'SHADOW_UNBIND',
  'LOG',
  'CHANNEL_JOIN',
  'CHANNEL_LEAVE',
  'CHANNEL_MESSAGE',
  'CHANNEL_INFO',
  'CHANNEL_MEMBERS',
  'CHANNEL_TYPING',
  'SPAWN',
  'SPAWN_RESULT',
  'RELEASE',
  'RELEASE_RESULT',
  'SEND_INPUT',
  'SEND_INPUT_RESULT',
  'SET_MODEL',
  'SET_MODEL_RESULT',
  'LIST_WORKERS',
  'LIST_WORKERS_RESULT',
  'AGENT_READY',
  'STATUS',
  'STATUS_RESPONSE',
  'INBOX',
  'INBOX_RESPONSE',
  'LIST_AGENTS',
  'LIST_AGENTS_RESPONSE',
  'LIST_CONNECTED_AGENTS',
  'LIST_CONNECTED_AGENTS_RESPONSE',
  'REMOVE_AGENT',
  'REMOVE_AGENT_RESPONSE',
  'HEALTH',
  'HEALTH_RESPONSE',
  'METRICS',
  'METRICS_RESPONSE',
  'MESSAGES_QUERY',
  'MESSAGES_RESPONSE',
  'PROPOSAL_CREATE',
  'VOTE',
]);

export const PayloadKindSchema = z.enum(['message', 'action', 'state', 'thinking']);
export const EntityTypeSchema = z.enum(['agent', 'user']);
export const ErrorCodeSchema = z.enum([
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'NOT_FOUND',
  'INTERNAL',
  'RESUME_TOO_OLD',
  'DUPLICATE_CONNECTION',
  'TIMEOUT',
]);
export const NackCodeSchema = z.enum(['BUSY', 'INVALID', 'FORBIDDEN', 'STALE']);
export const NackReasonSchema = z.enum(['busy', 'invalid', 'forbidden']);
export const SpeakOnTriggerSchema = z.enum([
  'SESSION_END',
  'CODE_WRITTEN',
  'REVIEW_REQUEST',
  'EXPLICIT_ASK',
  'ALL_MESSAGES',
]);

// =============================================================================
// Payload Schemas
// =============================================================================

export const HelloPayloadSchema = z.object({
  agent: z.string(),
  capabilities: z.object({
    ack: z.boolean(),
    resume: z.boolean(),
    max_inflight: z.number(),
    supports_topics: z.boolean(),
  }),
  entityType: EntityTypeSchema.optional(),
  cli: z.string().optional(),
  program: z.string().optional(),
  model: z.string().optional(),
  task: z.string().optional(),
  workingDirectory: z.string().optional(),
  team: z.string().optional(),
  displayName: z.string().optional(),
  avatarUrl: z.string().optional(),
  session: z
    .object({
      resume_token: z.string().optional(),
    })
    .optional(),
  _isSystemComponent: z.boolean().optional(),
});

export const WelcomePayloadSchema = z.object({
  session_id: z.string(),
  resume_token: z.string().optional(),
  server: z.object({
    max_frame_bytes: z.number(),
    heartbeat_ms: z.number(),
  }),
});

export const SendPayloadSchema = z.object({
  kind: PayloadKindSchema,
  body: z.string(),
  data: z.record(z.unknown()).optional(),
  thread: z.string().optional(),
});

export const SyncMetaSchema = z.object({
  correlationId: z.string(),
  timeoutMs: z.number().optional(),
  blocking: z.boolean(),
});

export const SendMetaSchema = z.object({
  requires_ack: z.boolean().optional(),
  ttl_ms: z.number().optional(),
  importance: z.number().optional(),
  replyTo: z.string().optional(),
  sync: SyncMetaSchema.optional(),
});

export const DeliveryInfoSchema = z.object({
  seq: z.number(),
  session_id: z.string(),
  originalTo: z.string().optional(),
});

export const AckPayloadSchema = z.object({
  ack_id: z.string(),
  seq: z.number(),
  cumulative_seq: z.number().optional(),
  sack: z.array(z.number()).optional(),
  correlationId: z.string().optional(),
  response: z.string().optional(),
  responseData: z.unknown().optional(),
});

export const NackPayloadSchema = z.object({
  ack_id: z.string(),
  code: NackCodeSchema.optional(),
  reason: NackReasonSchema.optional(),
  message: z.string().optional(),
});

export const BusyPayloadSchema = z.object({
  retry_after_ms: z.number(),
  queue_depth: z.number(),
});

export const PingPayloadSchema = z.object({
  nonce: z.string(),
});

export const PongPayloadSchema = z.object({
  nonce: z.string(),
});

export const ErrorPayloadSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string(),
  fatal: z.boolean(),
});

export const LogPayloadSchema = z.object({
  data: z.string(),
  timestamp: z.number().optional(),
});

export const SyncStreamSchema = z.object({
  topic: z.string(),
  peer: z.string(),
  last_seq: z.number(),
  server_last_seq: z.number().optional(),
});

export const SyncPayloadSchema = z.object({
  session_id: z.string(),
  streams: z.array(SyncStreamSchema),
});

// Channel payloads
export const MessageAttachmentSchema = z.object({
  id: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  size: z.number().optional(),
  url: z.string().optional(),
  data: z.string().optional(),
});

export const ChannelJoinPayloadSchema = z.object({
  channel: z.string(),
  displayName: z.string().optional(),
  avatarUrl: z.string().optional(),
  member: z.string().optional(),
});

export const ChannelLeavePayloadSchema = z.object({
  channel: z.string(),
  reason: z.string().optional(),
  member: z.string().optional(),
});

export const ChannelMessagePayloadSchema = z.object({
  channel: z.string(),
  body: z.string(),
  thread: z.string().optional(),
  mentions: z.array(z.string()).optional(),
  attachments: z.array(MessageAttachmentSchema).optional(),
  data: z.record(z.unknown()).optional(),
});

// Shadow payloads
export const ShadowBindPayloadSchema = z.object({
  primaryAgent: z.string(),
  speakOn: z.array(SpeakOnTriggerSchema).optional(),
  receiveIncoming: z.boolean().optional(),
  receiveOutgoing: z.boolean().optional(),
});

export const ShadowUnbindPayloadSchema = z.object({
  primaryAgent: z.string(),
});

// Spawn/release payloads
export const SpawnPayloadSchema = z.object({
  name: z.string(),
  cli: z.string(),
  task: z.string(),
  team: z.string().optional(),
  cwd: z.string().optional(),
  model: z.string().optional(),
  socketPath: z.string().optional(),
  spawnerName: z.string().optional(),
  interactive: z.boolean().optional(),
  shadowMode: z.enum(['subagent', 'process']).optional(),
  shadowOf: z.string().optional(),
  shadowAgent: z.string().optional(),
  shadowTriggers: z.array(SpeakOnTriggerSchema).optional(),
  shadowSpeakOn: z.array(SpeakOnTriggerSchema).optional(),
  userId: z.string().optional(),
  includeWorkflowConventions: z.boolean().optional(),
});

export const SpawnResultPayloadSchema = z.object({
  replyTo: z.string(),
  success: z.boolean(),
  name: z.string(),
  pid: z.number().optional(),
  error: z.string().optional(),
  policyDecision: z
    .object({
      allowed: z.boolean(),
      reason: z.string().optional(),
      quotaRemaining: z.number().optional(),
    })
    .optional(),
});

export const ReleasePayloadSchema = z.object({
  name: z.string(),
  reason: z.string().optional(),
});

export const ReleaseResultPayloadSchema = z.object({
  replyTo: z.string(),
  success: z.boolean(),
  name: z.string(),
  error: z.string().optional(),
});

// Worker management payloads
export const SendInputPayloadSchema = z.object({
  name: z.string(),
  data: z.string(),
});

export const SendInputResultPayloadSchema = z.object({
  replyTo: z.string(),
  success: z.boolean(),
  name: z.string(),
  error: z.string().optional(),
});

export const SetModelPayloadSchema = z.object({
  name: z.string(),
  model: z.string(),
  timeoutMs: z.number().optional(),
});

export const SetModelResultPayloadSchema = z.object({
  replyTo: z.string(),
  success: z.boolean(),
  name: z.string(),
  model: z.string(),
  previousModel: z.string().optional(),
  error: z.string().optional(),
});

export const ListWorkersPayloadSchema = z.object({}).passthrough();

export const ListWorkersResultPayloadSchema = z.object({
  replyTo: z.string(),
  workers: z.array(
    z.object({
      name: z.string(),
      cli: z.string(),
      task: z.string(),
      team: z.string().optional(),
      spawnerName: z.string().optional(),
      spawnedAt: z.number(),
      pid: z.number().optional(),
      model: z.string().optional(),
    })
  ),
  error: z.string().optional(),
});

// Agent lifecycle payloads
export const AgentReadyPayloadSchema = z.object({
  name: z.string(),
  cli: z.string().optional(),
  task: z.string().optional(),
  connectedAt: z.number(),
});

// Query payloads
export const StatusPayloadSchema = z.object({}).passthrough();

export const StatusResponsePayloadSchema = z.object({
  version: z.string().optional(),
  uptime: z.number().optional(),
  cloudConnected: z.boolean().optional(),
  agentCount: z.number().optional(),
  storage: z
    .object({
      persistent: z.boolean(),
      driver: z.enum(['sqlite', 'jsonl', 'memory']),
      canWrite: z.boolean(),
      canRead: z.boolean(),
      error: z.string().optional(),
    })
    .optional(),
});

export const InboxPayloadSchema = z.object({
  agent: z.string(),
  limit: z.number().optional(),
  unreadOnly: z.boolean().optional(),
  from: z.string().optional(),
  channel: z.string().optional(),
});

export const InboxResponsePayloadSchema = z.object({
  messages: z.array(
    z.object({
      id: z.string(),
      from: z.string(),
      body: z.string(),
      channel: z.string().optional(),
      thread: z.string().optional(),
      timestamp: z.number(),
    })
  ),
});

export const MessagesQueryPayloadSchema = z.object({
  limit: z.number().optional(),
  sinceTs: z.number().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  thread: z.string().optional(),
  order: z.enum(['asc', 'desc']).optional(),
});

export const MessagesResponsePayloadSchema = z.object({
  messages: z.array(
    z.object({
      id: z.string(),
      from: z.string(),
      to: z.string(),
      body: z.string(),
      channel: z.string().optional(),
      thread: z.string().optional(),
      timestamp: z.number(),
      status: z.string().optional(),
      isBroadcast: z.boolean().optional(),
      replyCount: z.number().optional(),
      data: z.record(z.unknown()).optional(),
    })
  ),
});

export const ListAgentsPayloadSchema = z.object({
  includeIdle: z.boolean().optional(),
  project: z.string().optional(),
});

export const ListAgentsResponsePayloadSchema = z.object({
  agents: z.array(
    z.object({
      name: z.string(),
      cli: z.string().optional(),
      idle: z.boolean().optional(),
      parent: z.string().optional(),
      team: z.string().optional(),
      pid: z.number().optional(),
    })
  ),
});

export const ListConnectedAgentsPayloadSchema = z.object({
  project: z.string().optional(),
});

export const ListConnectedAgentsResponsePayloadSchema = z.object({
  agents: z.array(
    z.object({
      name: z.string(),
      cli: z.string().optional(),
      idle: z.boolean().optional(),
      parent: z.string().optional(),
      team: z.string().optional(),
      pid: z.number().optional(),
    })
  ),
});

export const RemoveAgentPayloadSchema = z.object({
  name: z.string(),
  removeMessages: z.boolean().optional(),
});

export const RemoveAgentResponsePayloadSchema = z.object({
  success: z.boolean(),
  removed: z.boolean(),
  message: z.string().optional(),
});

export const HealthPayloadSchema = z.object({
  includeCrashes: z.boolean().optional(),
  includeAlerts: z.boolean().optional(),
});

export const HealthResponsePayloadSchema = z.object({
  healthScore: z.number(),
  summary: z.string(),
  issues: z.array(z.object({ severity: z.string(), message: z.string() })),
  recommendations: z.array(z.string()),
  crashes: z.array(
    z.object({
      id: z.string(),
      agentName: z.string(),
      crashedAt: z.string(),
      likelyCause: z.string(),
      summary: z.string().optional(),
    })
  ),
  alerts: z.array(
    z.object({
      id: z.string(),
      agentName: z.string(),
      alertType: z.string(),
      message: z.string(),
      createdAt: z.string(),
    })
  ),
  stats: z.object({
    totalCrashes24h: z.number(),
    totalAlerts24h: z.number(),
    agentCount: z.number(),
  }),
});

export const MetricsPayloadSchema = z.object({
  agent: z.string().optional(),
});

export const MetricsResponsePayloadSchema = z.object({
  agents: z.array(
    z.object({
      name: z.string(),
      pid: z.number().optional(),
      status: z.string(),
      rssBytes: z.number().optional(),
      cpuPercent: z.number().optional(),
      trend: z.string().optional(),
      alertLevel: z.string().optional(),
      highWatermark: z.number().optional(),
      uptimeMs: z.number().optional(),
    })
  ),
  system: z.object({
    totalMemory: z.number(),
    freeMemory: z.number(),
    heapUsed: z.number(),
  }),
});

// =============================================================================
// Envelope Schemas (discriminated union by "type")
// =============================================================================

/**
 * Base envelope fields shared by all message types.
 * "payload" is defined per-variant in the discriminated union.
 */
const baseEnvelopeFields = {
  v: z.number(),
  id: z.string(),
  ts: z.number(),
  from: z.string().optional(),
  to: z.union([z.string(), z.literal('*')]).optional(),
  topic: z.string().optional(),
};

export const HelloEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('HELLO'),
  payload: HelloPayloadSchema,
});

export const WelcomeEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('WELCOME'),
  payload: WelcomePayloadSchema,
});

export const SendEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('SEND'),
  payload: SendPayloadSchema,
  payload_meta: SendMetaSchema.optional(),
});

export const DeliverEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('DELIVER'),
  payload: SendPayloadSchema,
  delivery: DeliveryInfoSchema,
  payload_meta: SendMetaSchema.optional(),
});

export const AckEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('ACK'),
  payload: AckPayloadSchema,
});

export const NackEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('NACK'),
  payload: NackPayloadSchema,
});

export const PingEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('PING'),
  payload: PingPayloadSchema,
});

export const PongEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('PONG'),
  payload: PongPayloadSchema,
});

export const ErrorEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('ERROR'),
  payload: ErrorPayloadSchema,
});

export const BusyEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('BUSY'),
  payload: BusyPayloadSchema,
});

export const LogEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('LOG'),
  payload: LogPayloadSchema,
});

export const SyncEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('SYNC'),
  payload: SyncPayloadSchema,
});

export const ShadowBindEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('SHADOW_BIND'),
  payload: ShadowBindPayloadSchema,
});

export const ShadowUnbindEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('SHADOW_UNBIND'),
  payload: ShadowUnbindPayloadSchema,
});

export const ChannelJoinEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('CHANNEL_JOIN'),
  payload: ChannelJoinPayloadSchema,
});

export const ChannelLeaveEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('CHANNEL_LEAVE'),
  payload: ChannelLeavePayloadSchema,
});

export const ChannelMessageEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('CHANNEL_MESSAGE'),
  payload: ChannelMessagePayloadSchema,
});

export const SpawnEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('SPAWN'),
  payload: SpawnPayloadSchema,
});

export const SpawnResultEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('SPAWN_RESULT'),
  payload: SpawnResultPayloadSchema,
});

export const ReleaseEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('RELEASE'),
  payload: ReleasePayloadSchema,
});

export const ReleaseResultEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('RELEASE_RESULT'),
  payload: ReleaseResultPayloadSchema,
});

export const SendInputEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('SEND_INPUT'),
  payload: SendInputPayloadSchema,
});

export const SendInputResultEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('SEND_INPUT_RESULT'),
  payload: SendInputResultPayloadSchema,
});

export const SetModelEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('SET_MODEL'),
  payload: SetModelPayloadSchema,
});

export const SetModelResultEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('SET_MODEL_RESULT'),
  payload: SetModelResultPayloadSchema,
});

export const ListWorkersEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('LIST_WORKERS'),
  payload: ListWorkersPayloadSchema,
});

export const ListWorkersResultEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('LIST_WORKERS_RESULT'),
  payload: ListWorkersResultPayloadSchema,
});

export const AgentReadyEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('AGENT_READY'),
  payload: AgentReadyPayloadSchema,
});

export const StatusEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('STATUS'),
  payload: StatusPayloadSchema,
});

export const StatusResponseEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('STATUS_RESPONSE'),
  payload: StatusResponsePayloadSchema,
});

export const InboxEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('INBOX'),
  payload: InboxPayloadSchema,
});

export const InboxResponseEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('INBOX_RESPONSE'),
  payload: InboxResponsePayloadSchema,
});

export const MessagesQueryEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('MESSAGES_QUERY'),
  payload: MessagesQueryPayloadSchema,
});

export const MessagesResponseEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('MESSAGES_RESPONSE'),
  payload: MessagesResponsePayloadSchema,
});

export const ListAgentsEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('LIST_AGENTS'),
  payload: ListAgentsPayloadSchema,
});

export const ListAgentsResponseEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('LIST_AGENTS_RESPONSE'),
  payload: ListAgentsResponsePayloadSchema,
});

export const ListConnectedAgentsEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('LIST_CONNECTED_AGENTS'),
  payload: ListConnectedAgentsPayloadSchema,
});

export const ListConnectedAgentsResponseEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('LIST_CONNECTED_AGENTS_RESPONSE'),
  payload: ListConnectedAgentsResponsePayloadSchema,
});

export const RemoveAgentEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('REMOVE_AGENT'),
  payload: RemoveAgentPayloadSchema,
});

export const RemoveAgentResponseEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('REMOVE_AGENT_RESPONSE'),
  payload: RemoveAgentResponsePayloadSchema,
});

export const HealthEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('HEALTH'),
  payload: HealthPayloadSchema,
});

export const HealthResponseEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('HEALTH_RESPONSE'),
  payload: HealthResponsePayloadSchema,
});

export const MetricsEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('METRICS'),
  payload: MetricsPayloadSchema,
});

export const MetricsResponseEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: z.literal('METRICS_RESPONSE'),
  payload: MetricsResponsePayloadSchema,
});

// Catch-all for message types we don't have specific payload schemas for
// (BYE, RESUME, STATE, SYNC_SNAPSHOT, SYNC_DELTA, SUBSCRIBE, UNSUBSCRIBE,
//  CHANNEL_INFO, CHANNEL_MEMBERS, CHANNEL_TYPING, PROPOSAL_CREATE, VOTE)
const GenericEnvelopeSchema = z.object({
  ...baseEnvelopeFields,
  type: MessageTypeSchema,
  payload: z.unknown(),
});

// =============================================================================
// Discriminated Union
// =============================================================================

/**
 * Full discriminated union of all known envelope types.
 * Uses `type` field as discriminator.
 */
export const EnvelopeSchema = z.discriminatedUnion('type', [
  HelloEnvelopeSchema,
  WelcomeEnvelopeSchema,
  SendEnvelopeSchema,
  DeliverEnvelopeSchema,
  AckEnvelopeSchema,
  NackEnvelopeSchema,
  PingEnvelopeSchema,
  PongEnvelopeSchema,
  ErrorEnvelopeSchema,
  BusyEnvelopeSchema,
  LogEnvelopeSchema,
  SyncEnvelopeSchema,
  ShadowBindEnvelopeSchema,
  ShadowUnbindEnvelopeSchema,
  ChannelJoinEnvelopeSchema,
  ChannelLeaveEnvelopeSchema,
  ChannelMessageEnvelopeSchema,
  SpawnEnvelopeSchema,
  SpawnResultEnvelopeSchema,
  ReleaseEnvelopeSchema,
  ReleaseResultEnvelopeSchema,
  SendInputEnvelopeSchema,
  SendInputResultEnvelopeSchema,
  SetModelEnvelopeSchema,
  SetModelResultEnvelopeSchema,
  ListWorkersEnvelopeSchema,
  ListWorkersResultEnvelopeSchema,
  AgentReadyEnvelopeSchema,
  StatusEnvelopeSchema,
  StatusResponseEnvelopeSchema,
  InboxEnvelopeSchema,
  InboxResponseEnvelopeSchema,
  MessagesQueryEnvelopeSchema,
  MessagesResponseEnvelopeSchema,
  ListAgentsEnvelopeSchema,
  ListAgentsResponseEnvelopeSchema,
  ListConnectedAgentsEnvelopeSchema,
  ListConnectedAgentsResponseEnvelopeSchema,
  RemoveAgentEnvelopeSchema,
  RemoveAgentResponseEnvelopeSchema,
  HealthEnvelopeSchema,
  HealthResponseEnvelopeSchema,
  MetricsEnvelopeSchema,
  MetricsResponseEnvelopeSchema,
]);

// =============================================================================
// Validation Result Type
// =============================================================================

export type EnvelopeParseResult = z.SafeParseReturnType<unknown, z.infer<typeof EnvelopeSchema>>;

// =============================================================================
// Loose Envelope Schema (for trust boundaries)
// =============================================================================

/**
 * A looser envelope schema that validates the base structure (v, type, id, ts, payload)
 * but accepts any MessageType (including ones without specific payload schemas).
 * Use this at frame-parsing trust boundaries where the frame could contain
 * any valid message type, including those without specialized schemas.
 */
export const LooseEnvelopeSchema = z.object({
  v: z.number(),
  type: MessageTypeSchema,
  id: z.string(),
  ts: z.number(),
  from: z.string().optional(),
  to: z.union([z.string(), z.literal('*')]).optional(),
  topic: z.string().optional(),
  payload: z.unknown(),
}).passthrough();

export type LooseEnvelopeParseResult = z.SafeParseReturnType<unknown, z.infer<typeof LooseEnvelopeSchema>>;

// =============================================================================
// Validation Functions
// =============================================================================

/**
 * Validate an unknown value as a protocol envelope using the discriminated union.
 * Returns a SafeParseReturnType (never throws).
 *
 * For typed variants (HELLO, SEND, ACK, etc.), the payload is fully validated.
 * For unknown types, validation will fail -- use `validateLooseEnvelope` instead
 * if you need to accept message types without dedicated payload schemas.
 */
export function validateEnvelope(data: unknown): EnvelopeParseResult {
  return EnvelopeSchema.safeParse(data);
}

/**
 * Validate an unknown value as a protocol envelope with loose payload checking.
 * Validates the envelope structure (v, type, id, ts) but allows any payload shape.
 * Use this at frame-level trust boundaries where you need to accept all message types.
 */
export function validateLooseEnvelope(data: unknown): LooseEnvelopeParseResult {
  return LooseEnvelopeSchema.safeParse(data);
}

/**
 * Validate a specific payload type against its schema.
 * Use after extracting envelope.type to validate just the payload.
 *
 * @example
 * ```ts
 * if (envelope.type === 'HELLO') {
 *   const result = HelloPayloadSchema.safeParse(envelope.payload);
 *   if (!result.success) { ... }
 * }
 * ```
 */

// =============================================================================
// Daemon-specific validation schemas for JSON.parse sites
// =============================================================================

/**
 * Schema for auth.json config file content.
 */
export const AuthConfigFileSchema = z.object({
  enabled: z.boolean().optional(),
  teams: z
    .array(
      z.object({
        name: z.string(),
        uids: z.array(z.number()).optional(),
        gids: z.array(z.number()).optional(),
        agentPrefix: z.string().optional(),
        allowAnyName: z.boolean().optional(),
      })
    )
    .optional(),
  defaultTeam: z.string().optional(),
  tls: z
    .object({
      enabled: z.boolean(),
      certPath: z.string(),
      keyPath: z.string(),
      caPath: z.string().optional(),
      requireClientCert: z.boolean().optional(),
      allowedClientCNs: z.array(z.string()).optional(),
    })
    .optional(),
});

/**
 * Schema for agent key pair JSON file.
 */
export const AgentKeyPairSchema = z.object({
  agentName: z.string(),
  publicKey: z.string(),
  privateKey: z.string(),
  algorithm: z.string(),
  createdAt: z.number(),
  expiresAt: z.number().optional(),
});

/**
 * Schema for agent signing config file.
 */
export const AgentSigningConfigSchema = z.object({
  enabled: z.boolean().optional(),
  algorithm: z.string().optional(),
  keyRotationMs: z.number().optional(),
  requireSignatures: z.boolean().optional(),
});

/**
 * Schema for repos.json config file.
 */
export const ReposConfigSchema = z.object({
  version: z.number(),
  workspaceDir: z.string(),
  repos: z.record(z.unknown()),
  lastUpdated: z.string(),
});

/**
 * Schema for active-daemon.json marker file.
 */
export const ActiveDaemonMarkerSchema = z.object({
  socketPath: z.string(),
  projectRoot: z.string().optional(),
  pid: z.number(),
  startedAt: z.string(),
});

/**
 * Schema for agents.json registry file.
 */
export const AgentsRegistryFileSchema = z.object({
  agents: z.union([
    z.array(z.object({ name: z.string() }).passthrough()),
    z.record(z.object({ name: z.string() }).passthrough()),
  ]),
});

/**
 * Schema for workspaces.json data file.
 */
export const WorkspacesFileSchema = z.object({
  workspaces: z.array(z.object({
    id: z.string(),
    createdAt: z.string(),
    lastActiveAt: z.string(),
  }).passthrough()).optional(),
  activeWorkspaceId: z.string().optional(),
});

/**
 * Schema for WebSocket messages from dashboard clients.
 */
export const WebSocketMessageSchema = z.object({
  type: z.string(),
  data: z.unknown().optional(),
});

/**
 * Schema for HTTP request body (must be a valid JSON value).
 */
export const HttpRequestBodySchema = z.unknown();

/**
 * Schema for CLI credential files (generic JSON object).
 */
export const CliCredentialSchema = z.record(z.unknown());
