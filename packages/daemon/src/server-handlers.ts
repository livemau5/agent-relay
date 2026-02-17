/**
 * Message type dispatch handlers for the daemon server.
 * Handles the switch/case logic for all incoming message types.
 */

import os from 'node:os';
import {
  PROTOCOL_VERSION,
  type Envelope,
  type SendEnvelope,
  type AckPayload,
  type ErrorPayload,
  type ShadowBindPayload,
  type ShadowUnbindPayload,
  type LogPayload,
  type SpawnPayload,
  type ReleasePayload,
  type StatusResponsePayload,
  type InboxPayload,
  type InboxResponsePayload,
  type MessagesQueryPayload,
  type MessagesResponsePayload,
  type ListAgentsPayload,
  type ListAgentsResponsePayload,
  type ListConnectedAgentsPayload,
  type ListConnectedAgentsResponsePayload,
  type RemoveAgentPayload,
  type RemoveAgentResponsePayload,
  type HealthPayload,
  type HealthResponsePayload,
  type MetricsPayload,
  type MetricsResponsePayload,
  type SendInputPayload,
  type SetModelPayload,
  type ListWorkersPayload,
} from '@agent-relay/protocol/types';
import type { ChannelJoinPayload, ChannelLeavePayload, ChannelMessagePayload } from '@agent-relay/protocol/channels';
import { daemonLog as log } from '@agent-relay/utils/logger';
import { getMemoryMonitor } from '@agent-relay/resiliency';
import type { Connection } from './connection.js';
import type { Router } from './router.js';
import type { SpawnManager } from './spawn-manager.js';
import type { StorageAdapter, StorageHealth } from '@agent-relay/storage/adapter';
import type { AgentRegistry } from './agent-registry.js';

/**
 * Context needed by the message handlers.
 * Provided by the Daemon class to decouple handlers from the class itself.
 */
export interface HandlerContext {
  router: Router;
  storage?: StorageAdapter;
  registry?: AgentRegistry;
  spawnManager?: SpawnManager;
  startTime?: number;
  storageHealth?: StorageHealth;
  daemonVersion: string;
  connections: Set<Connection>;
  onLogOutput?: (agentName: string, data: string, timestamp: number) => void;
  sendErrorEnvelope: (connection: Connection, message: string) => void;
  registerPendingAck: (connection: Connection, correlationId: string, timeoutMs?: number) => boolean;
  writeConnectedAgentsFile: () => void;
  isInternalAgent: (name: string) => boolean;
  setStorageHealth: (health: StorageHealth) => void;
}

/**
 * Handle incoming message from a connection.
 * Dispatches to the appropriate handler based on message type.
 */
export function handleMessage(ctx: HandlerContext, connection: Connection, envelope: Envelope): void {
  switch (envelope.type) {
    case 'SEND': {
      const sendEnvelope = envelope as SendEnvelope;

      const membershipUpdate = (sendEnvelope.payload.data as { _channelMembershipUpdate?: { channel?: string; member?: string; action?: 'join' | 'leave' | 'invite' } })?._channelMembershipUpdate;
      if (membershipUpdate && sendEnvelope.to === '_router') {
        ctx.router.handleMembershipUpdate({
          channel: membershipUpdate.channel ?? '',
          member: membershipUpdate.member ?? '',
          action: membershipUpdate.action ?? 'join',
        });
        return;
      }

      const syncMeta = sendEnvelope.payload_meta?.sync;
      if (syncMeta?.blocking) {
        if (!syncMeta.correlationId) {
          ctx.sendErrorEnvelope(connection, 'Missing sync correlationId for blocking SEND');
          return;
        }
        const registered = ctx.registerPendingAck(connection, syncMeta.correlationId, syncMeta.timeoutMs);
        if (!registered) {
          return;
        }
      }

      ctx.router.route(connection, sendEnvelope);
      break;
    }

    case 'SUBSCRIBE':
      if (connection.agentName && envelope.topic) {
        ctx.router.subscribe(connection.agentName, envelope.topic);
      }
      break;

    case 'UNSUBSCRIBE':
      if (connection.agentName && envelope.topic) {
        ctx.router.unsubscribe(connection.agentName, envelope.topic);
      }
      break;

    case 'SHADOW_BIND':
      if (connection.agentName) {
        const payload = envelope.payload as ShadowBindPayload;
        ctx.router.bindShadow(connection.agentName, payload.primaryAgent, {
          speakOn: payload.speakOn,
          receiveIncoming: payload.receiveIncoming,
          receiveOutgoing: payload.receiveOutgoing,
        });
      }
      break;

    case 'SHADOW_UNBIND':
      if (connection.agentName) {
        const payload = envelope.payload as ShadowUnbindPayload;
        // Verify the shadow is actually bound to the specified primary
        const currentPrimary = ctx.router.getPrimaryForShadow(connection.agentName);
        if (currentPrimary === payload.primaryAgent) {
          ctx.router.unbindShadow(connection.agentName);
        }
      }
      break;

    case 'LOG':
      // Handle log output from daemon-connected agents
      if (connection.agentName) {
        const payload = envelope.payload as LogPayload;
        const timestamp = payload.timestamp ?? envelope.ts;
        // Forward to dashboard via callback
        if (ctx.onLogOutput) {
          ctx.onLogOutput(connection.agentName, payload.data, timestamp);
        }
      }
      break;

    // Channel messaging handlers
    case 'CHANNEL_JOIN': {
      const channelEnvelope = envelope as Envelope<ChannelJoinPayload>;
      log.info(`Channel join: ${connection.agentName} -> ${channelEnvelope.payload.channel}`);
      ctx.router.handleChannelJoin(connection, channelEnvelope);
      break;
    }

    case 'CHANNEL_LEAVE': {
      const channelEnvelope = envelope as Envelope<ChannelLeavePayload>;
      log.info(`Channel leave: ${connection.agentName} <- ${channelEnvelope.payload.channel}`);
      ctx.router.handleChannelLeave(connection, channelEnvelope);
      break;
    }

    case 'CHANNEL_MESSAGE': {
      const channelEnvelope = envelope as Envelope<ChannelMessagePayload>;
      log.info(`CHANNEL_MESSAGE received: from=${connection.agentName} channel=${channelEnvelope.payload.channel}`);
      ctx.router.routeChannelMessage(connection, channelEnvelope);
      break;
    }

    // Spawn/release handlers (protocol-based agent spawning)
    case 'SPAWN': {
      if (!ctx.spawnManager) {
        ctx.sendErrorEnvelope(connection, 'SpawnManager not enabled. Configure spawnManager: true in daemon config.');
        break;
      }
      const spawnEnvelope = envelope as Envelope<SpawnPayload>;
      log.info(`SPAWN request: from=${connection.agentName} agent=${spawnEnvelope.payload.name} cli=${spawnEnvelope.payload.cli}`);
      ctx.spawnManager.handleSpawn(connection, spawnEnvelope);
      break;
    }

    case 'RELEASE': {
      if (!ctx.spawnManager) {
        ctx.sendErrorEnvelope(connection, 'SpawnManager not enabled. Configure spawnManager: true in daemon config.');
        break;
      }
      const releaseEnvelope = envelope as Envelope<ReleasePayload>;
      log.info(`RELEASE request: from=${connection.agentName} agent=${releaseEnvelope.payload.name}`);
      ctx.spawnManager.handleRelease(connection, releaseEnvelope);
      break;
    }

    case 'SEND_INPUT': {
      if (!ctx.spawnManager) {
        ctx.sendErrorEnvelope(connection, 'SpawnManager not enabled. Configure spawnManager: true in daemon config.');
        break;
      }
      const sendInputEnvelope = envelope as Envelope<SendInputPayload>;
      log.info(`SEND_INPUT request: from=${connection.agentName} agent=${sendInputEnvelope.payload.name}`);
      ctx.spawnManager.handleSendInput(connection, sendInputEnvelope);
      break;
    }

    case 'SET_MODEL': {
      if (!ctx.spawnManager) {
        ctx.sendErrorEnvelope(connection, 'SpawnManager not enabled. Configure spawnManager: true in daemon config.');
        break;
      }
      const setModelEnvelope = envelope as Envelope<SetModelPayload>;
      log.info(`SET_MODEL request: from=${connection.agentName} agent=${setModelEnvelope.payload.name} model=${setModelEnvelope.payload.model}`);
      ctx.spawnManager.handleSetModel(connection, setModelEnvelope);
      break;
    }

    case 'LIST_WORKERS': {
      if (!ctx.spawnManager) {
        ctx.sendErrorEnvelope(connection, 'SpawnManager not enabled. Configure spawnManager: true in daemon config.');
        break;
      }
      const listWorkersEnvelope = envelope as Envelope<ListWorkersPayload>;
      log.info(`LIST_WORKERS request: from=${connection.agentName}`);
      ctx.spawnManager.handleListWorkers(connection, listWorkersEnvelope);
      break;
    }

    // Query handlers (MCP/client requests)
    case 'STATUS': {
      handleStatusQuery(ctx, connection, envelope);
      break;
    }

    case 'INBOX': {
      handleInboxQuery(ctx, connection, envelope);
      break;
    }

    case 'MESSAGES_QUERY': {
      handleMessagesQuery(ctx, connection, envelope);
      break;
    }

    case 'LIST_AGENTS': {
      handleListAgents(ctx, connection, envelope);
      break;
    }

    case 'LIST_CONNECTED_AGENTS': {
      handleListConnectedAgents(ctx, connection, envelope);
      break;
    }

    case 'REMOVE_AGENT': {
      handleRemoveAgent(ctx, connection, envelope);
      break;
    }

    case 'HEALTH': {
      handleHealth(ctx, connection, envelope);
      break;
    }

    case 'METRICS': {
      handleMetrics(ctx, connection, envelope);
      break;
    }
  }
}

// ===== Query handler implementations =====

function handleStatusQuery(ctx: HandlerContext, connection: Connection, envelope: Envelope): void {
  const uptimeMs = ctx.startTime ? Date.now() - ctx.startTime : 0;
  const sendStatus = async (): Promise<void> => {
    let storageHealth: StorageHealth | undefined;
    if (ctx.storage?.healthCheck) {
      try {
        storageHealth = await ctx.storage.healthCheck();
        ctx.setStorageHealth(storageHealth);
      } catch (err) {
        log.warn('STATUS: storage health check failed', { error: String(err) });
        storageHealth = ctx.storageHealth;
      }
    }

    const response: Envelope<StatusResponsePayload> = {
      v: PROTOCOL_VERSION,
      type: 'STATUS_RESPONSE',
      id: envelope.id,
      ts: Date.now(),
      payload: {
        version: ctx.daemonVersion,
        uptime: uptimeMs,
        cloudConnected: false,
        agentCount: ctx.router.connectionCount,
        storage: storageHealth,
      },
    };
    connection.send(response);
  };

  sendStatus().catch(err => {
    log.error('Failed to send STATUS response', { error: String(err) });
  });
}

function handleInboxQuery(ctx: HandlerContext, connection: Connection, envelope: Envelope): void {
  const inboxPayload = envelope.payload as InboxPayload;
  const agentName = inboxPayload.agent || connection.agentName;

  // Get messages from storage
  const getInboxMessages = async () => {
    if (!ctx.storage?.getMessages) {
      return [];
    }
    try {
      // If channel is specified, get channel messages; otherwise get DMs to agent
      const toFilter = inboxPayload.channel || agentName;
      const messages = await ctx.storage.getMessages({
        to: toFilter,
        from: inboxPayload.from,
        limit: inboxPayload.limit || 50,
        unreadOnly: inboxPayload.unreadOnly,
      });
      return messages.map(m => ({
        id: m.id,
        from: m.from,
        body: m.body,
        channel: (m.data as { channel?: string })?.channel,
        thread: m.thread,
        timestamp: m.ts,
      }));
    } catch {
      return [];
    }
  };

  getInboxMessages().then(messages => {
    const response: Envelope<InboxResponsePayload> = {
      v: PROTOCOL_VERSION,
      type: 'INBOX_RESPONSE',
      id: envelope.id,
      ts: Date.now(),
      payload: { messages },
    };
    connection.send(response);
  }).catch(err => {
    ctx.sendErrorEnvelope(connection, `Failed to get inbox: ${err.message}`);
  });
}

function handleMessagesQuery(ctx: HandlerContext, connection: Connection, envelope: Envelope): void {
  // Query all messages (used by dashboard) - not filtered by recipient
  const queryPayload = envelope.payload as MessagesQueryPayload;

  const getMessages = async () => {
    if (!ctx.storage?.getMessages) {
      return [];
    }
    try {
      const messages = await ctx.storage.getMessages({
        limit: queryPayload.limit || 100,
        sinceTs: queryPayload.sinceTs,
        from: queryPayload.from,
        to: queryPayload.to,
        thread: queryPayload.thread,
        order: queryPayload.order || 'desc',
      });
      return messages.map(m => ({
        id: m.id,
        from: m.from,
        to: m.to,
        body: m.body,
        channel: (m.data as { channel?: string })?.channel,
        thread: m.thread,
        timestamp: m.ts,
        status: m.status,
        isBroadcast: m.is_broadcast,
        replyCount: m.replyCount,
        data: m.data,
      }));
    } catch {
      return [];
    }
  };

  getMessages().then(messages => {
    const response: Envelope<MessagesResponsePayload> = {
      v: PROTOCOL_VERSION,
      type: 'MESSAGES_RESPONSE',
      id: envelope.id,
      ts: Date.now(),
      payload: { messages },
    };
    connection.send(response);
  }).catch(err => {
    ctx.sendErrorEnvelope(connection, `Failed to get messages: ${err.message}`);
  });
}

function handleListAgents(ctx: HandlerContext, connection: Connection, envelope: Envelope): void {
  const listPayload = envelope.payload as ListAgentsPayload;

  // Get connected agents from router
  const connectedAgents = ctx.router.getAgents();

  // Get all agents from registry for metadata lookup
  const registryAgents = ctx.registry?.getAgents() ?? [];
  const registryMap = new Map(registryAgents.map(a => [a.name, a]));

  // Get active workers from spawn manager for PID lookup
  const activeWorkers = ctx.spawnManager?.getActiveWorkers() ?? [];
  const workerMap = new Map(activeWorkers.map(w => [w.name, w]));

  // Build agent list from connected agents
  const agents = connectedAgents
    .filter(name => !ctx.isInternalAgent(name))
    .map(name => {
      const registryAgent = registryMap.get(name);
      const conn = ctx.router.getConnection(name);
      const worker = workerMap.get(name);
      return {
        name,
        cli: conn?.cli ?? registryAgent?.cli,
        idle: false, // Connected agents are not idle
        parent: worker?.spawnerName,
        team: conn?.team ?? worker?.team,
        pid: worker?.pid,
      };
    });

  // Optionally include idle agents from registry
  if (listPayload.includeIdle && ctx.registry) {
    for (const agent of registryAgents) {
      if (!connectedAgents.includes(agent.name) && !ctx.isInternalAgent(agent.name)) {
        agents.push({
          name: agent.name,
          cli: agent.cli,
          idle: true,
          parent: undefined,
          team: agent.team,
          pid: undefined,
        });
      }
    }
  }

  const response: Envelope<ListAgentsResponsePayload> = {
    v: PROTOCOL_VERSION,
    type: 'LIST_AGENTS_RESPONSE',
    id: envelope.id,
    ts: Date.now(),
    payload: { agents },
  };
  connection.send(response);
}

function handleListConnectedAgents(ctx: HandlerContext, connection: Connection, envelope: Envelope): void {
  // Returns only currently connected agents (not historical/registered agents)
  const connectedAgentNames = ctx.router.getAgents();
  const registryAgents = ctx.registry?.getAgents() ?? [];
  const registryMap = new Map(registryAgents.map(a => [a.name, a]));

  // Get active workers from spawn manager for PID lookup
  const workers = ctx.spawnManager?.getActiveWorkers() ?? [];
  const workersByName = new Map(workers.map(w => [w.name, w]));

  const agents = connectedAgentNames
    .filter(name => !ctx.isInternalAgent(name))
    .map(name => {
      const registryAgent = registryMap.get(name);
      const conn = ctx.router.getConnection(name);
      const worker = workersByName.get(name);
      return {
        name,
        cli: conn?.cli ?? registryAgent?.cli,
        idle: false,
        parent: worker?.spawnerName,
        team: conn?.team ?? worker?.team,
        pid: worker?.pid,
      };
    });

  const connectedResponse: Envelope<ListConnectedAgentsResponsePayload> = {
    v: PROTOCOL_VERSION,
    type: 'LIST_CONNECTED_AGENTS_RESPONSE',
    id: envelope.id,
    ts: Date.now(),
    payload: { agents },
  };
  connection.send(connectedResponse);
}

function handleRemoveAgent(ctx: HandlerContext, connection: Connection, envelope: Envelope): void {
  const removePayload = envelope.payload as RemoveAgentPayload;
  const agentName = removePayload.name;

  // Validate agent name
  if (!agentName || typeof agentName !== 'string' || agentName.length === 0) {
    const errorResponse: Envelope<RemoveAgentResponsePayload> = {
      v: PROTOCOL_VERSION,
      type: 'REMOVE_AGENT_RESPONSE',
      id: envelope.id,
      ts: Date.now(),
      payload: { success: false, removed: false, message: 'Invalid agent name: name is required' },
    };
    connection.send(errorResponse);
    return;
  }

  if (agentName.length > 128) {
    const errorResponse: Envelope<RemoveAgentResponsePayload> = {
      v: PROTOCOL_VERSION,
      type: 'REMOVE_AGENT_RESPONSE',
      id: envelope.id,
      ts: Date.now(),
      payload: { success: false, removed: false, message: 'Invalid agent name: exceeds 128 characters' },
    };
    connection.send(errorResponse);
    return;
  }

  const doRemove = async (): Promise<{ removed: boolean; message: string }> => {
    let removed = false;
    let message = '';

    // Remove from registry (agents.json)
    if (ctx.registry) {
      const wasInRegistry = ctx.registry.getAgents().some(a => a.name === agentName);
      if (wasInRegistry) {
        ctx.registry.remove(agentName);
        removed = true;
        message = `Removed ${agentName} from registry`;
      }
    }

    // Remove from storage (sessions table) if storage is available
    if (ctx.storage?.removeAgent) {
      await ctx.storage.removeAgent(agentName);
      if (!removed) {
        removed = true;
        message = `Removed ${agentName} from storage`;
      } else {
        message += ' and storage';
      }
    }

    // Optionally remove messages
    if (removePayload.removeMessages && ctx.storage?.removeMessagesForAgent) {
      await ctx.storage.removeMessagesForAgent(agentName);
      message += ' (including messages)';
    }

    // Force remove from router if still connected (shouldn't be, but just in case)
    if (ctx.router.forceRemoveAgent(agentName)) {
      message += ', disconnected from router';
      ctx.writeConnectedAgentsFile();
    }

    if (!removed) {
      message = `Agent ${agentName} not found in registry or storage`;
    }

    return { removed, message };
  };

  doRemove().then(({ removed, message }) => {
    const removeResponse: Envelope<RemoveAgentResponsePayload> = {
      v: PROTOCOL_VERSION,
      type: 'REMOVE_AGENT_RESPONSE',
      id: envelope.id,
      ts: Date.now(),
      payload: { success: removed, removed, message },
    };
    connection.send(removeResponse);
  }).catch(err => {
    const removeResponse: Envelope<RemoveAgentResponsePayload> = {
      v: PROTOCOL_VERSION,
      type: 'REMOVE_AGENT_RESPONSE',
      id: envelope.id,
      ts: Date.now(),
      payload: { success: false, removed: false, message: `Error: ${(err as Error).message}` },
    };
    connection.send(removeResponse);
  });
}

function handleHealth(ctx: HandlerContext, connection: Connection, envelope: Envelope): void {
  const _healthPayload = envelope.payload as HealthPayload;

  // Compute health based on available data
  const connectedAgents = ctx.router.getAgents();
  const agentCount = connectedAgents.filter(n => !ctx.isInternalAgent(n)).length;

  // Basic health computation
  const issues: Array<{ severity: string; message: string }> = [];
  const recommendations: string[] = [];
  let healthScore = 100;

  // Check for memory issues via memory monitor
  const memoryMonitor = getMemoryMonitor();
  const memoryMetrics = memoryMonitor.getAll();
  const criticalAgents = memoryMetrics.filter(m => m.alertLevel === 'critical');
  const warningAgents = memoryMetrics.filter(m => m.alertLevel === 'warning');

  if (criticalAgents.length > 0) {
    healthScore -= 30;
    for (const agent of criticalAgents) {
      issues.push({ severity: 'critical', message: `${agent.name} has critical memory usage` });
    }
    recommendations.push('Consider releasing some agents to free memory');
  }

  if (warningAgents.length > 0) {
    healthScore -= 10;
    for (const agent of warningAgents) {
      issues.push({ severity: 'warning', message: `${agent.name} has high memory usage` });
    }
  }

  const summary = healthScore >= 80 ? 'System is healthy' :
                  healthScore >= 50 ? 'System has some issues' :
                  'System needs attention';

  const healthResponse: Envelope<HealthResponsePayload> = {
    v: PROTOCOL_VERSION,
    type: 'HEALTH_RESPONSE',
    id: envelope.id,
    ts: Date.now(),
    payload: {
      healthScore: Math.max(0, healthScore),
      summary,
      issues,
      recommendations,
      crashes: [], // Would need crash tracking implementation
      alerts: [], // Would need alert tracking implementation
      stats: {
        totalCrashes24h: 0,
        totalAlerts24h: 0,
        agentCount,
      },
    },
  };
  connection.send(healthResponse);
}

function handleMetrics(ctx: HandlerContext, connection: Connection, envelope: Envelope): void {
  const metricsPayload = envelope.payload as MetricsPayload;

  // Get metrics from memory monitor
  const memoryMonitor = getMemoryMonitor();
  let metrics = memoryMonitor.getAll();

  // Filter to specific agent if requested
  if (metricsPayload.agent) {
    metrics = metrics.filter(m => m.name === metricsPayload.agent);
  }

  // Convert to response format
  const agents = metrics.map(m => ({
    name: m.name,
    pid: m.pid,
    status: m.alertLevel === 'normal' ? 'running' : m.alertLevel,
    rssBytes: m.current.rssBytes,
    cpuPercent: m.current.cpuPercent,
    trend: m.trend,
    alertLevel: m.alertLevel,
    highWatermark: m.highWatermark,
    uptimeMs: m.uptimeMs,
  }));

  // System metrics
  const system = {
    totalMemory: os.totalmem(),
    freeMemory: os.freemem(),
    heapUsed: process.memoryUsage().heapUsed,
  };

  const metricsResponse: Envelope<MetricsResponsePayload> = {
    v: PROTOCOL_VERSION,
    type: 'METRICS_RESPONSE',
    id: envelope.id,
    ts: Date.now(),
    payload: { agents, system },
  };
  connection.send(metricsResponse);
}
