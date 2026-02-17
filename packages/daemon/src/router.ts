/**
 * Message router for the agent relay daemon.
 * Handles routing messages between agents, topic subscriptions, and broadcast.
 */

import { generateId } from '@agent-relay/wrapper';
import {
  type Envelope,
  type SendEnvelope,
  type DeliverEnvelope,
  type AckPayload,
  type ErrorPayload,
  type ShadowConfig,
  type SpeakOnTrigger,
  type EntityType,
  PROTOCOL_VERSION,
} from '@agent-relay/protocol/types';
import type {
  ChannelJoinPayload,
  ChannelLeavePayload,
  ChannelMessagePayload,
} from '@agent-relay/protocol/channels';
import type { StorageAdapter } from '@agent-relay/storage/adapter';
import type { AgentRegistry } from './agent-registry.js';
import { routerLog } from '@agent-relay/utils/logger';
import { RateLimiter, NoOpRateLimiter, type RateLimitConfig } from './rate-limiter.js';
import {
  PROCESSING_TIMEOUT_MS,
  SPAWNING_TIMEOUT_MS,
  RECENT_USER_TTL_MS,
} from '@agent-relay/config/relay-config';
import {
  DeliveryTracker,
  type DeliveryReliabilityOptions,
} from './delivery-tracker.js';
import type { ChannelMembershipStore } from './channel-membership-store.js';
import {
  type ChannelContext,
  removeFromAllChannels as channelRemoveFromAll,
  handleChannelJoin as channelHandleJoin,
  handleChannelLeave as channelHandleLeave,
  routeChannelMessage as channelRouteMessage,
  handleMembershipUpdate as channelHandleMembershipUpdate,
  autoJoinChannel as channelAutoJoin,
  autoRejoinChannelsForAgent as channelAutoRejoin,
  restoreChannelMemberships as channelRestoreMemberships,
} from './router-channels.js';

export interface RoutableConnection {
  id: string;
  agentName?: string;
  /** Entity type: 'agent' (default) or 'user' for human users */
  entityType?: EntityType;
  cli?: string;
  program?: string;
  model?: string;
  task?: string;
  workingDirectory?: string;
  team?: string;
  sessionId: string;
  close(): void;
  send(envelope: Envelope): boolean;
  getNextSeq(topic: string, peer: string): number;
}

interface ProcessingState {
  startedAt: number;
  messageId: string;
  timer?: NodeJS.Timeout;
}

/** Internal shadow relationship with resolved defaults */
interface ShadowRelationship extends ShadowConfig {
  shadowAgent: string;
}

export class Router {
  private storage?: StorageAdapter;
  private channelMembershipStore?: ChannelMembershipStore;
  private connections: Map<string, RoutableConnection> = new Map(); // connectionId -> Connection
  private agents: Map<string, RoutableConnection> = new Map(); // agentName -> Connection
  private subscriptions: Map<string, Set<string>> = new Map(); // topic -> Set<agentName>
  private processingAgents: Map<string, ProcessingState> = new Map(); // agentName -> processing state
  private registry?: AgentRegistry;
  private deliveryTracker: DeliveryTracker;

  /** Shadow relationships: primaryAgent -> list of shadow configs */
  private shadowsByPrimary: Map<string, ShadowRelationship[]> = new Map();
  /** Reverse lookup: shadowAgent -> primaryAgent (for cleanup) */
  private primaryByShadow: Map<string, string> = new Map();

  /** Channel membership: channel -> Set of member names */
  private channels: Map<string, Set<string>> = new Map();
  /** User entities (human users, not agents) - supports multiple connections per user (multi-tab) */
  private users: Map<string, Set<RoutableConnection>> = new Map();
  /** Reverse lookup: member name -> Set of channels they're in */
  private memberChannels: Map<string, Set<string>> = new Map();

  /**
   * Agents that are currently being spawned but haven't completed HELLO yet.
   * Maps agent name to timestamp when spawn started.
   * Messages sent to these agents will be queued for delivery after HELLO completes.
   */
  private spawningAgents: Map<string, number> = new Map();

  /**
   * Recently disconnected user-type connections (e.g., __cli_sender__).
   * Maps agent name to disconnect timestamp.
   * Messages to these users are persisted so they appear in the dashboard.
   */
  private recentlyDisconnectedUsers: Map<string, number> = new Map();
  // Timing constants imported from @agent-relay/config/relay-config

  /** Callback when processing state changes (for real-time dashboard updates) */
  private onProcessingStateChange?: () => void;

  /** Rate limiter for per-agent throttling */
  private rateLimiter: RateLimiter;

  constructor(options: {
    storage?: StorageAdapter;
    delivery?: Partial<DeliveryReliabilityOptions>;
    registry?: AgentRegistry;
    onProcessingStateChange?: () => void;
    /** Rate limit configuration. Set to null to disable rate limiting. */
    rateLimit?: Partial<RateLimitConfig> | null;
    channelMembershipStore?: ChannelMembershipStore;
  } = {}) {
    this.storage = options.storage;
    this.channelMembershipStore = options.channelMembershipStore;
    this.registry = options.registry;
    this.onProcessingStateChange = options.onProcessingStateChange;
    this.deliveryTracker = new DeliveryTracker({
      storage: this.storage,
      delivery: options.delivery,
      getConnection: (id) => this.connections.get(id),
    });
    // Initialize rate limiter (null = disabled)
    this.rateLimiter = options.rateLimit === null
      ? new NoOpRateLimiter()
      : new RateLimiter(options.rateLimit);
  }

  /**
   * Build a ChannelContext for delegation to router-channels functions.
   */
  private getChannelContext(): ChannelContext {
    return {
      storage: this.storage,
      channelMembershipStore: this.channelMembershipStore,
      channels: this.channels,
      memberChannels: this.memberChannels,
      agents: this.agents,
      users: this.users,
      getConnectionByName: (name) => this.getConnectionByName(name),
    };
  }

  /**
   * Restore channel memberships from persisted storage.
   */
  async restoreChannelMemberships(): Promise<void> {
    return channelRestoreMemberships(this.getChannelContext());
  }

  /**
   * Mark an agent as spawning (before HELLO completes).
   * Messages sent to this agent will be queued for delivery after registration.
   */
  markSpawning(agentName: string): void {
    this.spawningAgents.set(agentName, Date.now());
    routerLog.info(`Agent marked as spawning: ${agentName}`, {
      currentSpawning: Array.from(this.spawningAgents.keys()),
    });
    // Clean up stale spawning entries
    this.cleanupStaleSpawning();
  }

  /**
   * Clear the spawning flag for an agent.
   * Called when agent completes registration or spawn fails.
   */
  clearSpawning(agentName: string): void {
    if (this.spawningAgents.delete(agentName)) {
      routerLog.debug(`Agent spawning flag cleared: ${agentName}`);
    }
  }

  /**
   * Check if an agent is currently spawning.
   */
  isSpawning(agentName: string): boolean {
    const timestamp = this.spawningAgents.get(agentName);
    if (!timestamp) return false;
    // Check if spawn has timed out
    if (Date.now() - timestamp > SPAWNING_TIMEOUT_MS) {
      this.spawningAgents.delete(agentName);
      return false;
    }
    return true;
  }

  /**
   * Clean up spawning entries older than SPAWNING_TIMEOUT_MS.
   */
  private cleanupStaleSpawning(): void {
    const now = Date.now();
    for (const [name, timestamp] of this.spawningAgents) {
      if (now - timestamp > SPAWNING_TIMEOUT_MS) {
        this.spawningAgents.delete(name);
        routerLog.debug(`Cleaned up stale spawning entry: ${name}`);
      }
    }
    this.cleanupStaleRecentUsers();
  }

  /**
   * Clean up recently-disconnected user entries older than RECENT_USER_TTL_MS.
   * Called from both cleanupStaleSpawning() and unregister() to prevent unbounded growth.
   */
  private cleanupStaleRecentUsers(): void {
    const now = Date.now();
    for (const [name, timestamp] of this.recentlyDisconnectedUsers) {
      if (now - timestamp > RECENT_USER_TTL_MS) {
        this.recentlyDisconnectedUsers.delete(name);
        routerLog.debug(`Cleaned up stale recently-disconnected user: ${name}`);
      }
    }
  }

  /**
   * Register a connection after successful handshake.
   */
  register(connection: RoutableConnection): void {
    this.connections.set(connection.id, connection);

    if (connection.agentName) {
      const isUser = connection.entityType === 'user';

      if (isUser) {
        // Users can have multiple connections (e.g., multiple browser tabs)
        // Track ALL connections per user so messages reach all tabs
        if (!this.users.has(connection.agentName)) {
          this.users.set(connection.agentName, new Set());
        }
        this.users.get(connection.agentName)!.add(connection);
        // Clear recently-disconnected tracking since user is back online
        this.recentlyDisconnectedUsers.delete(connection.agentName);
        routerLog.info(`User registered: ${connection.agentName} (${this.users.get(connection.agentName)!.size} connections)`);
      } else {
        // Handle existing agent connection with same name (disconnect old)
        const existing = this.agents.get(connection.agentName);
        if (existing && existing.id !== connection.id) {
          routerLog.warn('Duplicate agent connection detected, closing old connection', {
            agent: connection.agentName,
            oldConnectionId: existing.id,
            newConnectionId: connection.id,
          });
          // Send fatal error before closing to prevent reconnection loop
          const errorEnvelope: Envelope<ErrorPayload> = {
            v: PROTOCOL_VERSION,
            type: 'ERROR',
            id: generateId(),
            ts: Date.now(),
            payload: {
              code: 'DUPLICATE_CONNECTION',
              message: `Another agent with name "${connection.agentName}" connected. This connection will be closed.`,
              fatal: true,
            },
          };
          existing.send(errorEnvelope);
          existing.close();
          this.connections.delete(existing.id);
        }
        this.agents.set(connection.agentName, connection);
        // Clear spawning flag now that agent has completed registration
        this.clearSpawning(connection.agentName);
        this.registry?.registerOrUpdate({
          name: connection.agentName,
          cli: connection.cli,
          program: connection.program,
          model: connection.model,
          task: connection.task,
          workingDirectory: connection.workingDirectory,
        });
      }
    }
  }

  /**
   * Unregister a connection.
   */
  unregister(connection: RoutableConnection): void {
    this.connections.delete(connection.id);
    if (connection.agentName) {
      const isUser = connection.entityType === 'user';
      let wasCurrentConnection = false;

      if (isUser) {
        const userConnections = this.users.get(connection.agentName);
        if (userConnections) {
          userConnections.delete(connection);
          if (userConnections.size === 0) {
            this.users.delete(connection.agentName);
            wasCurrentConnection = true;
            // Track recently disconnected users so messages to them are persisted
            // (e.g., agent replies to __cli_sender__ show up in dashboard)
            this.recentlyDisconnectedUsers.set(connection.agentName, Date.now());
            routerLog.info(`User fully unregistered: ${connection.agentName} (all connections closed, tracked for ${RECENT_USER_TTL_MS / 1000}s)`);
            // Clean up stale entries on each disconnect so the map doesn't grow unbounded
            this.cleanupStaleRecentUsers();
          } else {
            routerLog.debug(`User connection closed: ${connection.agentName} (${userConnections.size} connections remaining)`);
          }
        }
      } else {
        const current = this.agents.get(connection.agentName);
        if (current?.id === connection.id) {
          this.agents.delete(connection.agentName);
          wasCurrentConnection = true;
        }
      }

      // Only clean up channel/subscription state if this was the current connection.
      // If a new connection replaced this one, we don't want to remove channel memberships
      // that the new connection should inherit.
      if (wasCurrentConnection) {
        // Remove from all subscriptions
        for (const subscribers of this.subscriptions.values()) {
          subscribers.delete(connection.agentName);
        }

        // Remove from all channels and notify remaining members
        this.removeFromAllChannels(connection.agentName);

        // Clean up shadow relationships
        this.unbindShadow(connection.agentName);

        // Clear processing state
        this.clearProcessing(connection.agentName);
      }
    }

    this.clearPendingForConnection(connection.id);
  }

  /**
   * Remove a member from all channels they're in.
   */
  private removeFromAllChannels(memberName: string): void {
    channelRemoveFromAll(this.getChannelContext(), memberName);
  }

  /**
   * Subscribe an agent to a topic.
   */
  subscribe(agentName: string, topic: string): void {
    let subscribers = this.subscriptions.get(topic);
    if (!subscribers) {
      subscribers = new Set();
      this.subscriptions.set(topic, subscribers);
    }
    subscribers.add(agentName);
  }

  /**
   * Unsubscribe an agent from a topic.
   */
  unsubscribe(agentName: string, topic: string): void {
    const subscribers = this.subscriptions.get(topic);
    if (subscribers) {
      subscribers.delete(agentName);
      if (subscribers.size === 0) {
        this.subscriptions.delete(topic);
      }
    }
  }

  /**
   * Bind a shadow agent to a primary agent.
   * The shadow will receive copies of messages to/from the primary.
   */
  bindShadow(
    shadowAgent: string,
    primaryAgent: string,
    options: {
      speakOn?: SpeakOnTrigger[];
      receiveIncoming?: boolean;
      receiveOutgoing?: boolean;
    } = {}
  ): void {
    // Clean up any existing shadow binding for this shadow
    this.unbindShadow(shadowAgent);

    const relationship: ShadowRelationship = {
      shadowAgent,
      primaryAgent,
      speakOn: options.speakOn ?? ['EXPLICIT_ASK'],
      receiveIncoming: options.receiveIncoming ?? true,
      receiveOutgoing: options.receiveOutgoing ?? true,
    };

    // Add to primary's shadow list
    let shadows = this.shadowsByPrimary.get(primaryAgent);
    if (!shadows) {
      shadows = [];
      this.shadowsByPrimary.set(primaryAgent, shadows);
    }
    shadows.push(relationship);

    // Set reverse lookup
    this.primaryByShadow.set(shadowAgent, primaryAgent);

    routerLog.info(`Shadow bound: ${shadowAgent} -> ${primaryAgent}`, { speakOn: relationship.speakOn });
  }

  /**
   * Unbind a shadow agent from its primary.
   */
  unbindShadow(shadowAgent: string): void {
    const primaryAgent = this.primaryByShadow.get(shadowAgent);
    if (!primaryAgent) return;

    // Remove from primary's shadow list
    const shadows = this.shadowsByPrimary.get(primaryAgent);
    if (shadows) {
      const updatedShadows = shadows.filter(s => s.shadowAgent !== shadowAgent);
      if (updatedShadows.length === 0) {
        this.shadowsByPrimary.delete(primaryAgent);
      } else {
        this.shadowsByPrimary.set(primaryAgent, updatedShadows);
      }
    }

    // Remove reverse lookup
    this.primaryByShadow.delete(shadowAgent);

    routerLog.info(`Shadow unbound: ${shadowAgent} from ${primaryAgent}`);
  }

  /**
   * Get all shadows for a primary agent.
   */
  getShadowsForPrimary(primaryAgent: string): ShadowRelationship[] {
    return this.shadowsByPrimary.get(primaryAgent) ?? [];
  }

  /**
   * Get the primary agent for a shadow, if any.
   */
  getPrimaryForShadow(shadowAgent: string): string | undefined {
    return this.primaryByShadow.get(shadowAgent);
  }

  /**
   * Emit a trigger event for an agent's shadows.
   * Shadows configured to speakOn this trigger will receive a notification.
   * @param primaryAgent The agent whose shadows should be notified
   * @param trigger The trigger event that occurred
   * @param context Optional context data about the trigger
   */
  emitShadowTrigger(
    primaryAgent: string,
    trigger: SpeakOnTrigger,
    context?: Record<string, unknown>
  ): void {
    const shadows = this.shadowsByPrimary.get(primaryAgent);
    if (!shadows || shadows.length === 0) return;

    for (const shadow of shadows) {
      // Check if this shadow is configured to speak on this trigger
      if (!shadow.speakOn.includes(trigger) && !shadow.speakOn.includes('ALL_MESSAGES')) {
        continue;
      }

      const target = this.agents.get(shadow.shadowAgent);
      if (!target) continue;

      // Create a trigger notification envelope
      const triggerEnvelope: SendEnvelope = {
        v: PROTOCOL_VERSION,
        type: 'SEND',
        id: generateId(),
        ts: Date.now(),
        from: primaryAgent,
        to: shadow.shadowAgent,
        payload: {
          kind: 'action',
          body: `SHADOW_TRIGGER:${trigger}`,
          data: {
            _shadowTrigger: trigger,
            _shadowOf: primaryAgent,
            _triggerContext: context,
          },
        },
      };

      const deliver = this.createDeliverEnvelope(
        primaryAgent,
        shadow.shadowAgent,
        triggerEnvelope,
        target
      );
      const sent = target.send(deliver);
      if (sent) {
        this.trackDelivery(target, deliver);
        routerLog.debug(`Shadow trigger ${trigger} sent to ${shadow.shadowAgent}`, { primary: primaryAgent });
        // Set processing state for triggered shadows - they're expected to respond
        this.setProcessing(shadow.shadowAgent, deliver.id);
      }
    }
  }

  /**
   * Check if a shadow should speak based on a specific trigger.
   */
  shouldShadowSpeak(shadowAgent: string, trigger: SpeakOnTrigger): boolean {
    const primaryAgent = this.primaryByShadow.get(shadowAgent);
    if (!primaryAgent) return true; // Not a shadow, can always speak

    const shadows = this.shadowsByPrimary.get(primaryAgent);
    if (!shadows) return true;

    const relationship = shadows.find(s => s.shadowAgent === shadowAgent);
    if (!relationship) return true;

    return relationship.speakOn.includes(trigger) || relationship.speakOn.includes('ALL_MESSAGES');
  }

  /**
   * Route a SEND message to its destination(s).
   */
  route(from: RoutableConnection, envelope: SendEnvelope): void {
    const senderName = envelope.from || from.agentName;
    if (!senderName) {
      routerLog.warn('Dropping message - sender has no name');
      return;
    }

    // Check rate limit
    if (!this.rateLimiter.tryAcquire(senderName)) {
      routerLog.warn(`Rate limited: ${senderName}`);
      return;
    }

    // Agent is responding - clear their processing state
    this.clearProcessing(senderName);

    this.registry?.recordSend(senderName);

    const to = envelope.to;
    const topic = envelope.topic;

    routerLog.debug(`Route ${senderName} -> ${to}`, { preview: typeof envelope.payload.body === 'string' ? envelope.payload.body.substring(0, 50) : JSON.stringify(envelope.payload.body)?.substring(0, 50) });

    if (to === '*') {
      // Broadcast to all (except sender)
      this.broadcast(senderName, envelope, topic);
    } else if (to === '@users') {
      // Broadcast to all human users only (not agents)
      this.broadcastToUsers(senderName, envelope);
    } else if (to) {
      // Direct message
      this.sendDirect(senderName, to, envelope);
    }

    // Route copies to shadows of the sender (outgoing messages)
    this.routeToShadows(senderName, envelope, 'outgoing');

    // Route copies to shadows of the recipient (incoming messages)
    if (to && to !== '*') {
      this.routeToShadows(to, envelope, 'incoming', senderName);
    }
  }

  /**
   * Route a copy of a message to shadows of an agent.
   * @param primaryAgent The primary agent whose shadows should receive the message
   * @param envelope The original message envelope
   * @param direction Whether this is an 'incoming' or 'outgoing' message for the primary
   * @param actualFrom Override the 'from' field (for incoming messages, use original sender)
   */
  private routeToShadows(
    primaryAgent: string,
    envelope: SendEnvelope,
    direction: 'incoming' | 'outgoing',
    actualFrom?: string
  ): void {
    const shadows = this.shadowsByPrimary.get(primaryAgent);
    if (!shadows || shadows.length === 0) return;

    for (const shadow of shadows) {
      // Check if shadow wants this direction
      if (direction === 'incoming' && shadow.receiveIncoming === false) continue;
      if (direction === 'outgoing' && shadow.receiveOutgoing === false) continue;

      // Don't send to self
      if (shadow.shadowAgent === (actualFrom ?? primaryAgent)) continue;

      const target = this.agents.get(shadow.shadowAgent);
      if (!target) continue;

      // Create a shadow copy envelope with metadata indicating it's a shadow copy
      const shadowEnvelope: SendEnvelope = {
        ...envelope,
        payload: {
          ...envelope.payload,
          data: {
            ...envelope.payload.data,
            _shadowCopy: true,
            _shadowOf: primaryAgent,
            _shadowDirection: direction,
          },
        },
      };

      const deliver = this.createDeliverEnvelope(
        actualFrom ?? primaryAgent,
        shadow.shadowAgent,
        shadowEnvelope,
        target
      );
      const sent = target.send(deliver);
      if (sent) {
        this.trackDelivery(target, deliver);
        routerLog.debug(`Shadow copy to ${shadow.shadowAgent}`, { direction, primary: primaryAgent });
        // Note: Don't set processing state for shadow copies - shadow stays passive
      }
    }
  }

  /**
   * Send a direct message to a specific agent.
   *
   * If the target agent is offline but known (has connected before),
   * the message is persisted for delivery when the agent reconnects.
   * This prevents silent message drops during brief disconnections or spawn timing issues.
   */
  private sendDirect(
    from: string,
    to: string,
    envelope: SendEnvelope
  ): boolean {
    // Check for agent first, then user connections
    const agentTarget = this.agents.get(to);
    const userConnections = this.users.get(to);
    const hasTarget = agentTarget || (userConnections && userConnections.size > 0);

    // If target not found locally, check for known agent or spawning agent
    if (!hasTarget) {
      // Check if this is a known agent (has connected before) - queue for later delivery
      // This prevents message drops during brief disconnections or spawn timing issues
      if (this.registry?.has(to)) {
        routerLog.info(`Target "${to}" offline but known, queueing message for delivery on reconnect`);
        this.persistMessageForOfflineAgent(from, to, envelope);
        return true; // Message accepted (queued), not dropped
      }

      // Check if target is a recently disconnected user (e.g., __cli_sender__)
      // Persist the message so it appears in dashboard history even though the user disconnected
      const recentUserTs = this.recentlyDisconnectedUsers.get(to);
      if (recentUserTs && Date.now() - recentUserTs < RECENT_USER_TTL_MS) {
        routerLog.info(`Target "${to}" is a recently disconnected user, persisting message for dashboard visibility`);
        this.persistMessageForOfflineAgent(from, to, envelope);
        return true; // Message accepted (persisted), not dropped
      }

      // Check if agent is currently spawning (pre-HELLO) - queue for delivery after registration
      // This handles the race condition between spawn completion and HELLO handshake
      const spawning = this.isSpawning(to);
      routerLog.debug(`Spawning check for "${to}": ${spawning}`, {
        spawningAgents: Array.from(this.spawningAgents.keys()),
        hasStorage: !!this.storage,
      });
      if (spawning) {
        routerLog.info(`Target "${to}" is spawning, queueing message for delivery after registration`);
        this.persistMessageForOfflineAgent(from, to, envelope);
        return true; // Message accepted (queued), not dropped
      }

      routerLog.warn(`Target "${to}" not found and unknown`, { availableAgents: Array.from(this.agents.keys()), spawningAgents: Array.from(this.spawningAgents.keys()) });
      return false;
    }

    // For user targets, send to ALL connections (multi-tab support)
    if (userConnections && userConnections.size > 0) {
      let anySent = false;
      for (const userConn of userConnections) {
        const deliver = this.createDeliverEnvelope(from, to, envelope, userConn);
        const sent = userConn.send(deliver);
        if (sent) anySent = true;
        routerLog.debug(`Delivered ${from} -> ${to} (user connection ${userConn.id})`, {
          success: sent,
          preview: typeof envelope.payload.body === 'string' ? envelope.payload.body.substring(0, 40) : JSON.stringify(envelope.payload.body)?.substring(0, 40),
        });
        // Persist only once (for the first connection)
        if (userConn === [...userConnections][0]) {
          this.persistDeliverEnvelope(deliver);
        }
        if (sent) {
          this.trackDelivery(userConn, deliver);
        }
      }
      if (anySent) {
        this.registry?.recordReceive(to);
      }
      return anySent;
    }

    // For agent targets, send to single connection
    const target = agentTarget!;
    const deliver = this.createDeliverEnvelope(from, to, envelope, target);
    const sent = target.send(deliver);
    routerLog.debug(`Delivered ${from} -> ${to}`, { success: sent, preview: typeof envelope.payload.body === 'string' ? envelope.payload.body.substring(0, 40) : JSON.stringify(envelope.payload.body)?.substring(0, 40) });
    this.persistDeliverEnvelope(deliver);
    if (sent) {
      this.trackDelivery(target, deliver);
      this.registry?.recordReceive(to);
      this.setProcessing(to, deliver.id);
    }
    return sent;
  }

  /**
   * Broadcast to all agents (optionally filtered by topic subscription).
   */
  private broadcast(
    from: string,
    envelope: SendEnvelope,
    topic?: string
  ): void {
    // Build recipients list from both agents and users
    const recipients = topic
      ? this.subscriptions.get(topic) ?? new Set()
      : new Set([...this.agents.keys(), ...this.users.keys()]);

    for (const recipientName of recipients) {
      if (recipientName === from) continue; // Don't send to self

      // Check agents first
      const agentTarget = this.agents.get(recipientName);
      if (agentTarget) {
        const deliver = this.createDeliverEnvelope(from, recipientName, envelope, agentTarget);
        const sent = agentTarget.send(deliver);
        this.persistDeliverEnvelope(deliver, true); // Mark as broadcast
        if (sent) {
          this.trackDelivery(agentTarget, deliver);
          this.registry?.recordReceive(recipientName);
          this.setProcessing(recipientName, deliver.id);
        }
        continue;
      }

      // Check user connections (send to all connections for multi-tab)
      const userConnections = this.users.get(recipientName);
      if (userConnections && userConnections.size > 0) {
        let persisted = false;
        for (const userConn of userConnections) {
          const deliver = this.createDeliverEnvelope(from, recipientName, envelope, userConn);
          const sent = userConn.send(deliver);
          if (!persisted) {
            this.persistDeliverEnvelope(deliver, true); // Mark as broadcast, persist once
            persisted = true;
          }
          if (sent) {
            this.trackDelivery(userConn, deliver);
            this.registry?.recordReceive(recipientName);
          }
        }
      }
    }
  }

  /**
   * Broadcast a message to all human users (not agents).
   * Used for system notifications that only humans should see.
   */
  private broadcastToUsers(
    from: string,
    envelope: SendEnvelope
  ): void {
    for (const [userName, userConnections] of this.users) {
      if (userName === from) continue; // Don't send to self
      if (userConnections.size === 0) continue;

      let persisted = false;
      for (const userConn of userConnections) {
        const deliver = this.createDeliverEnvelope(from, userName, envelope, userConn);
        const sent = userConn.send(deliver);
        if (!persisted) {
          this.persistDeliverEnvelope(deliver, true); // Mark as broadcast, persist once
          persisted = true;
        }
        if (sent) {
          this.trackDelivery(userConn, deliver);
          this.registry?.recordReceive(userName);
          routerLog.debug(`Broadcast to user ${userName} (connection ${userConn.id})`);
        }
      }
    }
  }

  /**
   * Create a DELIVER envelope from a SEND.
   */
  private createDeliverEnvelope(
    from: string,
    to: string,
    original: SendEnvelope,
    target: RoutableConnection
  ): DeliverEnvelope {
    // Preserve the original 'to' field for broadcasts so agents know to reply to '*'
    const originalTo = original.to;

    return {
      v: PROTOCOL_VERSION,
      type: 'DELIVER',
      id: generateId(),
      ts: Date.now(),
      from,
      to,
      topic: original.topic,
      payload: original.payload,
      payload_meta: original.payload_meta,
      delivery: {
        seq: target.getNextSeq(original.topic ?? 'default', from),
        session_id: target.sessionId,
        originalTo: originalTo !== to ? originalTo : undefined, // Only include if different
      },
    };
  }

  /**
   * Persist a delivered message if storage is configured.
   */
  private persistDeliverEnvelope(envelope: DeliverEnvelope, isBroadcast: boolean = false): void {
    if (!this.storage) return;

    this.storage.saveMessage({
      id: envelope.id,
      ts: envelope.ts,
      from: envelope.from ?? 'unknown',
      to: envelope.to ?? 'unknown',
      topic: envelope.topic,
      kind: envelope.payload.kind,
      body: envelope.payload.body,
      data: envelope.payload.data,
      payloadMeta: envelope.payload_meta,
      thread: envelope.payload.thread,
      deliverySeq: envelope.delivery.seq,
      deliverySessionId: envelope.delivery.session_id,
      sessionId: envelope.delivery.session_id,
      status: 'unread',
      is_urgent: false,
      is_broadcast: isBroadcast || envelope.to === '*',
    }).catch((err) => {
      routerLog.error('Failed to persist message', { error: String(err) });
    });
  }

  /**
   * Persist a message for an offline agent.
   * Called when a message is sent to a known agent that is not currently connected.
   * The message is marked with _offlineQueued and will be delivered when the agent reconnects.
   */
  private persistMessageForOfflineAgent(from: string, to: string, envelope: SendEnvelope): void {
    if (!this.storage) {
      routerLog.warn('Cannot queue offline message: no storage configured');
      return;
    }

    routerLog.info(`Persisting offline message for "${to}"`, {
      from,
      messageId: envelope.id,
      bodyPreview: typeof envelope.payload.body === 'string' ? envelope.payload.body.substring(0, 50) : JSON.stringify(envelope.payload.body)?.substring(0, 50),
    });

    this.storage.saveMessage({
      id: envelope.id || generateId(),
      ts: Date.now(),
      from,
      to,
      topic: envelope.topic,
      kind: envelope.payload.kind,
      body: envelope.payload.body,
      data: {
        ...envelope.payload.data,
        _offlineQueued: true,  // Mark as queued for offline delivery
        _queuedAt: Date.now(),
      },
      payloadMeta: envelope.payload_meta,
      thread: envelope.payload.thread,
      status: 'unread',  // Unread = pending delivery
      is_urgent: false,
      is_broadcast: false,
    }).catch((err) => {
      routerLog.error('Failed to persist offline message', { error: String(err), to });
    });
  }

  /**
   * Deliver pending messages to an agent that just connected.
   * Queries for unread messages addressed to this agent that were queued while offline.
   * This handles messages that were sent while the agent was offline.
   */
  async deliverPendingMessages(connection: RoutableConnection): Promise<void> {
    const agentName = connection.agentName;
    if (!agentName) return;
    if (!this.storage?.getMessages) return;

    try {
      // Query for unread messages addressed to this agent
      const pendingMessages = await this.storage.getMessages({
        to: agentName,
        unreadOnly: true,
        order: 'asc',  // Deliver oldest first
      });

      // Filter to only include offline-queued messages (not already-delivered unacked messages)
      const offlineMessages = pendingMessages.filter(
        msg => msg.data?._offlineQueued === true
      ).sort((a, b) => a.ts - b.ts);

      if (offlineMessages.length === 0) return;

      routerLog.info(`Delivering ${offlineMessages.length} pending messages to ${agentName}`);

      for (const msg of offlineMessages) {
        // Create deliver envelope
        const deliverEnvelope: DeliverEnvelope = {
          v: PROTOCOL_VERSION,
          type: 'DELIVER',
          id: generateId(),
          ts: Date.now(),
          from: msg.from,
          to: agentName,
          topic: msg.topic,
          payload: {
            body: msg.body,
            kind: msg.kind,
            data: msg.data,
            thread: msg.thread,
          },
          payload_meta: msg.payloadMeta,
          delivery: {
            seq: connection.getNextSeq(msg.topic ?? 'default', msg.from),
            session_id: connection.sessionId,
          },
        };

        const sent = connection.send(deliverEnvelope);
        if (sent) {
          this.trackDelivery(connection, deliverEnvelope);
          this.registry?.recordReceive(agentName);
          this.setProcessing(agentName, deliverEnvelope.id);

          // Mark original message as delivered (update status)
          if (this.storage.updateMessageStatus) {
            await this.storage.updateMessageStatus(msg.id, 'read');
          }

          routerLog.info(`Delivered pending message to ${agentName}`, {
            from: msg.from,
            preview: msg.body.substring(0, 40),
          });
        } else {
          routerLog.warn(`Failed to deliver pending message to ${agentName}`);
        }
      }
    } catch (err) {
      routerLog.error('Failed to deliver pending messages', { error: String(err), agentName });
    }
  }

  /**
   * Get list of connected agent names.
   */
  getAgents(): string[] {
    return Array.from(this.agents.keys());
  }

  /**
   * Get connection by agent name.
   */
  getConnection(agentName: string): RoutableConnection | undefined {
    return this.agents.get(agentName);
  }

  /**
   * Force remove an agent from the router (used when process dies without clean disconnect).
   * This cleans up the agent's connection and subscriptions without needing the connection object.
   */
  forceRemoveAgent(agentName: string): boolean {
    const connection = this.agents.get(agentName);
    if (!connection) {
      routerLog.debug(`forceRemoveAgent: agent ${agentName} not found in router`);
      return false;
    }

    routerLog.info(`Force removing stale agent: ${agentName}`);

    // Remove from agents map
    this.agents.delete(agentName);

    // Remove from all channel subscriptions
    for (const [channel, subscribers] of this.subscriptions) {
      if (subscribers.delete(agentName)) {
        routerLog.debug(`Removed ${agentName} from channel ${channel}`);
      }
    }

    // Remove from connections map
    this.connections.delete(connection.id);

    // Clear any pending deliveries
    this.deliveryTracker.clearPendingForConnection(connection.id);

    // Clean up channel memberships (same as unregister)
    this.removeFromAllChannels(agentName);

    // Clean up shadow relationships
    this.unbindShadow(agentName);

    // Clear processing state
    this.clearProcessing(agentName);

    return true;
  }

  /**
   * Get number of active connections.
   */
  get connectionCount(): number {
    return this.connections.size;
  }

  get pendingDeliveryCount(): number {
    return this.deliveryTracker.pendingCount;
  }

  /**
   * Get rate limiter statistics.
   */
  getRateLimiterStats(): { agentCount: number; config: RateLimitConfig } {
    return this.rateLimiter.getStats();
  }

  /**
   * Reset rate limit for a specific agent (admin operation).
   */
  resetRateLimit(agentName: string): void {
    this.rateLimiter.reset(agentName);
  }

  /**
   * Get list of agents currently processing (thinking).
   * Returns an object with agent names as keys and processing info as values.
   */
  getProcessingAgents(): Record<string, { startedAt: number; messageId: string }> {
    const result: Record<string, { startedAt: number; messageId: string }> = {};
    for (const [name, state] of this.processingAgents.entries()) {
      result[name] = { startedAt: state.startedAt, messageId: state.messageId };
    }
    return result;
  }

  /**
   * Check if a specific agent is processing.
   */
  isAgentProcessing(agentName: string): boolean {
    return this.processingAgents.has(agentName);
  }

  /**
   * Mark an agent as processing (called when they receive a message).
   */
  private setProcessing(agentName: string, messageId: string): void {
    // Clear any existing processing state
    this.clearProcessing(agentName);

    const timer = setTimeout(() => {
      this.clearProcessing(agentName);
      routerLog.warn(`Processing timeout for ${agentName}`);
    }, PROCESSING_TIMEOUT_MS);

    this.processingAgents.set(agentName, {
      startedAt: Date.now(),
      messageId,
      timer,
    });
    routerLog.debug(`${agentName} started processing`, { messageId });
    this.onProcessingStateChange?.();
  }

  /**
   * Clear processing state for an agent (called when they send a message).
   */
  private clearProcessing(agentName: string): void {
    const state = this.processingAgents.get(agentName);
    if (state) {
      if (state.timer) {
        clearTimeout(state.timer);
      }
      this.processingAgents.delete(agentName);
      routerLog.debug(`${agentName} finished processing`);
      this.onProcessingStateChange?.();
    }
  }

  /**
   * Handle ACK for previously delivered messages.
   */
  handleAck(connection: RoutableConnection, envelope: Envelope<AckPayload>): void {
    const ackId = envelope.payload.ack_id;
    this.deliveryTracker.handleAck(connection.id, ackId);
  }

  /**
   * Clear pending deliveries for a connection (e.g., on disconnect).
   */
  clearPendingForConnection(connectionId: string): void {
    this.deliveryTracker.clearPendingForConnection(connectionId);
  }

  /**
   * Track a delivery and schedule retries until ACKed or TTL/attempts exhausted.
   */
  private trackDelivery(target: RoutableConnection, deliver: DeliverEnvelope): void {
    this.deliveryTracker.track(target, deliver);
  }

  /**
   * Broadcast a system message to all connected agents.
   * Used for system notifications like agent death announcements.
   */
  broadcastSystemMessage(message: string, data?: Record<string, unknown>): void {
    const envelope: SendEnvelope = {
      v: PROTOCOL_VERSION,
      type: 'SEND',
      id: generateId(),
      ts: Date.now(),
      from: '_system',
      to: '*',
      payload: {
        kind: 'message',
        body: message,
        data: {
          ...data,
          _isSystemMessage: true,
        },
      },
    };

    // Broadcast to all agents
    for (const [agentName, connection] of this.agents.entries()) {
      const deliver = this.createDeliverEnvelope('_system', agentName, envelope, connection);
      const sent = connection.send(deliver);
      if (sent) {
        routerLog.debug(`System broadcast sent to ${agentName}`);
      }
    }
  }

  /**
   * Replay any pending (unacked) messages for a resumed session.
   */
  async replayPending(connection: RoutableConnection): Promise<void> {
    if (!this.storage?.getPendingMessagesForSession || !connection.agentName) {
      return;
    }

    const pending = await this.storage.getPendingMessagesForSession(connection.agentName, connection.sessionId);
    if (!pending.length) return;

    routerLog.info(`Replaying ${pending.length} messages to ${connection.agentName}`);

    for (const msg of pending) {
      const deliver: DeliverEnvelope = {
        v: PROTOCOL_VERSION,
        type: 'DELIVER',
        id: msg.id,
        ts: msg.ts,
        from: msg.from,
        to: msg.to,
        topic: msg.topic,
        payload: {
          kind: msg.kind,
          body: msg.body,
          data: msg.data,
          thread: msg.thread,
        },
        payload_meta: msg.payloadMeta,
        delivery: {
          seq: msg.deliverySeq ?? connection.getNextSeq(msg.topic ?? 'default', msg.from),
          session_id: msg.deliverySessionId ?? connection.sessionId,
        },
      };

      const sent = connection.send(deliver);
      if (sent) {
        this.trackDelivery(connection, deliver);
      }
    }
  }

  // ==================== Channel Methods ====================

  /**
   * Handle a CHANNEL_JOIN message.
   * Adds the member to the channel and notifies existing members.
   * If payload.member is set, adds that member (admin mode).
   * Otherwise, adds the connection's agent name.
   */
  handleChannelJoin(
    connection: RoutableConnection,
    envelope: Envelope<ChannelJoinPayload>
  ): void {
    channelHandleJoin(this.getChannelContext(), connection, envelope);
  }

  /**
   * Handle a CHANNEL_LEAVE message.
   * Removes the member from the channel and notifies remaining members.
   * If payload.member is provided, removes that member instead (admin mode).
   */
  handleChannelLeave(
    connection: RoutableConnection,
    envelope: Envelope<ChannelLeavePayload>
  ): void {
    channelHandleLeave(this.getChannelContext(), connection, envelope);
  }

  /**
   * Route a channel message to all members except the sender.
   */
  routeChannelMessage(
    connection: RoutableConnection,
    envelope: Envelope<ChannelMessagePayload>
  ): void {
    channelRouteMessage(this.getChannelContext(), connection, envelope);
  }

  // persistChannelMessage and persistChannelMembership are now in router-channels.ts

  /**
   * Get all members of a channel.
   */
  getChannelMembers(channel: string): string[] {
    const members = this.channels.get(channel);
    return members ? Array.from(members) : [];
  }

  /**
   * Get all channels.
   */
  getChannels(): string[] {
    return Array.from(this.channels.keys());
  }

  /**
   * Get all channels a member is in.
   */
  getChannelsForMember(memberName: string): string[] {
    const channels = this.memberChannels.get(memberName);
    return channels ? Array.from(channels) : [];
  }

  /**
   * Check if a name belongs to a user (not an agent).
   */
  isUser(name: string): boolean {
    return this.users.has(name);
  }

  /**
   * Check if a name belongs to an agent (not a user).
   */
  isAgent(name: string): boolean {
    return this.agents.has(name);
  }

  /**
   * Get list of connected user names (human users only).
   */
  getUsers(): string[] {
    return Array.from(this.users.keys());
  }

  /**
   * Get a connection by name (checks both agents and users).
   * Uses case-insensitive lookup to handle mismatched casing.
   * For users with multiple connections, returns the first connection.
   */
  private getConnectionByName(name: string): RoutableConnection | undefined {
    // Try exact match for agent first
    const agentExact = this.agents.get(name);
    if (agentExact) return agentExact;

    // Try exact match for user (get first connection from set)
    const userConnections = this.users.get(name);
    if (userConnections && userConnections.size > 0) {
      return [...userConnections][0];
    }

    // Fall back to case-insensitive search
    const lowerName = name.toLowerCase();
    for (const [key, conn] of this.agents) {
      if (key.toLowerCase() === lowerName) return conn;
    }
    for (const [key, conns] of this.users) {
      if (key.toLowerCase() === lowerName && conns.size > 0) {
        return [...conns][0];
      }
    }
    return undefined;
  }

  /**
   * Auto-join a member to a channel without notifications.
   * Used for default channel membership (e.g., #general).
   * @param memberName - The agent or user name to add
   * @param channel - The channel to join (e.g., '#general')
   */
  autoJoinChannel(memberName: string, channel: string, options?: { persist?: boolean }): void {
    channelAutoJoin(this.getChannelContext(), memberName, channel, options);
  }

  handleMembershipUpdate(update: { channel: string; member: string; action: 'join' | 'leave' | 'invite' }) {
    channelHandleMembershipUpdate(this.getChannelContext(), update);
  }

  /**
   * Auto-rejoin an agent to their persisted channels on reconnect.
   * This handles daemon restarts where in-memory channel state is lost.
   * Queries both cloud DB (if available) and SQLite storage for memberships.
   * Uses silent/admin mode to avoid spamming join notifications.
   */
  async autoRejoinChannelsForAgent(agentName: string): Promise<void> {
    return channelAutoRejoin(this.getChannelContext(), agentName);
  }
}
