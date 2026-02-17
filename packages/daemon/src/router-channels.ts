/**
 * Channel management for the router.
 * Handles channel join/leave, channel message routing, membership tracking,
 * and persistence of channel state.
 */

import * as crypto from 'node:crypto';
import { generateId } from '@agent-relay/wrapper';
import {
  PROTOCOL_VERSION,
  type Envelope,
} from '@agent-relay/protocol/types';
import type {
  ChannelJoinPayload,
  ChannelLeavePayload,
  ChannelMessagePayload,
} from '@agent-relay/protocol/channels';
import type { StorageAdapter } from '@agent-relay/storage/adapter';
import type { ChannelMembershipStore } from './channel-membership-store.js';
import { routerLog } from '@agent-relay/utils/logger';
import type { RoutableConnection } from './router.js';

/**
 * Context needed by channel operations.
 * Provided by the Router to decouple channel logic from the Router class.
 */
export interface ChannelContext {
  storage?: StorageAdapter;
  channelMembershipStore?: ChannelMembershipStore;
  /** Channel membership: channel -> Set of member names */
  channels: Map<string, Set<string>>;
  /** Reverse lookup: member name -> Set of channels they're in */
  memberChannels: Map<string, Set<string>>;
  /** Agent connections map */
  agents: Map<string, RoutableConnection>;
  /** User connections map (multi-tab support) */
  users: Map<string, Set<RoutableConnection>>;
  /** Get a connection by name (case-insensitive, checks agents + users) */
  getConnectionByName: (name: string) => RoutableConnection | undefined;
}

// ===== Utility functions =====

/**
 * Check if a member is in a Set (case-insensitive).
 * Returns the actual stored name if found, undefined otherwise.
 */
export function findMemberInSet(members: Set<string>, name: string): string | undefined {
  // Try exact match first
  if (members.has(name)) return name;

  // Fall back to case-insensitive search
  const lowerName = name.toLowerCase();
  for (const member of members) {
    if (member.toLowerCase() === lowerName) return member;
  }
  return undefined;
}

/**
 * Check if two names match (case-insensitive).
 */
export function namesMatch(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

// ===== Channel membership operations =====

/**
 * Add a member to a channel.
 * Returns true if the member was added, false if already present.
 */
export function addChannelMember(
  ctx: ChannelContext,
  channel: string,
  memberName: string,
  options?: { persist?: boolean }
): boolean {
  let members = ctx.channels.get(channel);
  if (!members) {
    members = new Set();
    ctx.channels.set(channel, members);
  }
  // Case-insensitive check for existing membership
  const existingMember = findMemberInSet(members, memberName);
  if (existingMember) {
    return false;
  }
  members.add(memberName);

  const memberChannelSet = ctx.memberChannels.get(memberName) ?? new Set();
  memberChannelSet.add(channel);
  ctx.memberChannels.set(memberName, memberChannelSet);

  if (options?.persist ?? true) {
    persistChannelMembership(ctx, channel, memberName, 'join');
  }

  return true;
}

/**
 * Remove a member from a channel.
 * Returns true if the member was removed, false if not found.
 */
export function removeChannelMember(
  ctx: ChannelContext,
  channel: string,
  memberName: string,
  options?: { persist?: boolean }
): boolean {
  const members = ctx.channels.get(channel);
  if (!members) {
    return false;
  }

  // Case-insensitive lookup to find actual stored name
  const actualMemberName = findMemberInSet(members, memberName);
  if (!actualMemberName) {
    return false;
  }

  members.delete(actualMemberName);
  if (members.size === 0) {
    ctx.channels.delete(channel);
  }

  // Also try case-insensitive for memberChannels cleanup
  const memberChannelSet = ctx.memberChannels.get(actualMemberName) ?? ctx.memberChannels.get(memberName);
  if (memberChannelSet) {
    memberChannelSet.delete(channel);
    if (memberChannelSet.size === 0) {
      ctx.memberChannels.delete(actualMemberName);
      ctx.memberChannels.delete(memberName); // Clean up both potential keys
    }
  }

  if (options?.persist ?? true) {
    persistChannelMembership(ctx, channel, actualMemberName, 'leave');
  }

  return true;
}

/**
 * Remove a member from all channels they're in.
 */
export function removeFromAllChannels(ctx: ChannelContext, memberName: string): void {
  const memberChannelSet = ctx.memberChannels.get(memberName);
  if (!memberChannelSet) return;

  for (const channelName of memberChannelSet) {
    const members = ctx.channels.get(channelName);
    if (members) {
      members.delete(memberName);
      // Clean up empty channels
      if (members.size === 0) {
        ctx.channels.delete(channelName);
      }
    }
  }
  ctx.memberChannels.delete(memberName);
}

// ===== Channel message handlers =====

/**
 * Handle a CHANNEL_JOIN message.
 * Adds the member to the channel and notifies existing members.
 */
export function handleChannelJoin(
  ctx: ChannelContext,
  connection: RoutableConnection,
  envelope: Envelope<ChannelJoinPayload>
): void {
  // Use payload.member if provided (admin mode), otherwise use connection's name
  const memberName = envelope.payload.member ?? connection.agentName;
  if (!memberName) {
    routerLog.warn('CHANNEL_JOIN from connection without name and no member specified');
    return;
  }

  const channel = envelope.payload.channel;
  const isAdminJoin = Boolean(envelope.payload.member);

  // Get or create channel
  let members = ctx.channels.get(channel);
  if (!members) {
    members = new Set();
    ctx.channels.set(channel, members);
  }

  // Check if already a member
  if (members.has(memberName)) {
    routerLog.debug(`${memberName} already in ${channel}`);
    return;
  }

  // Only notify existing members for non-admin joins (agents joining themselves)
  // Admin joins are silent to avoid spamming notifications when syncing
  if (!isAdminJoin) {
    const existingMembers = members ? Array.from(members) : [];
    for (const existingMember of existingMembers) {
      const memberConn = ctx.getConnectionByName(existingMember);
      if (memberConn) {
        const joinNotification: Envelope<ChannelJoinPayload> = {
          v: PROTOCOL_VERSION,
          type: 'CHANNEL_JOIN',
          id: generateId(),
          ts: Date.now(),
          from: memberName,
          payload: envelope.payload,
        };
        memberConn.send(joinNotification);
      }
    }
  }

  const added = addChannelMember(ctx, channel, memberName, { persist: true });
  if (!added) {
    routerLog.debug(`${memberName} already in ${channel}`);
    return;
  }

  routerLog.info(`${memberName} joined ${channel} (${ctx.channels.get(channel)?.size ?? 0} members)${isAdminJoin ? ' [admin]' : ''}`);
}

/**
 * Handle a CHANNEL_LEAVE message.
 * Removes the member from the channel and notifies remaining members.
 */
export function handleChannelLeave(
  ctx: ChannelContext,
  connection: RoutableConnection,
  envelope: Envelope<ChannelLeavePayload>
): void {
  // Use payload.member if provided (admin mode), otherwise use connection's name
  const memberName = envelope.payload.member ?? connection.agentName;
  if (!memberName) {
    routerLog.warn('CHANNEL_LEAVE from connection without name and no member specified');
    return;
  }

  const channel = envelope.payload.channel;
  const isAdminRemove = Boolean(envelope.payload.member);
  const members = ctx.channels.get(channel);

  if (!members || !members.has(memberName)) {
    routerLog.debug(`${memberName} not in ${channel}, ignoring leave`);
    return;
  }

  const removed = removeChannelMember(ctx, channel, memberName, { persist: true });
  if (!removed) {
    routerLog.debug(`${memberName} not in ${channel}, ignoring leave`);
    return;
  }

  // Only notify remaining members for non-admin removes
  // Admin removes are silent to avoid spamming notifications
  if (!isAdminRemove) {
    const remainingMembers = ctx.channels.get(channel);
    if (remainingMembers) {
      for (const remainingMember of remainingMembers) {
        const memberConn = ctx.getConnectionByName(remainingMember);
        if (memberConn) {
          const leaveNotification: Envelope<ChannelLeavePayload> = {
            v: PROTOCOL_VERSION,
            type: 'CHANNEL_LEAVE',
            id: generateId(),
            ts: Date.now(),
            from: memberName,
            payload: envelope.payload,
          };
          memberConn.send(leaveNotification);
        }
      }
    }
  }

  routerLog.info(`${memberName} left ${channel}${isAdminRemove ? ' [admin]' : ''}`);
}

/**
 * Route a channel message to all members except the sender.
 */
export function routeChannelMessage(
  ctx: ChannelContext,
  connection: RoutableConnection,
  envelope: Envelope<ChannelMessagePayload>
): void {
  const senderName = connection.agentName;
  if (!senderName) {
    routerLog.warn('CHANNEL_MESSAGE from connection without name');
    return;
  }

  const channel = envelope.payload.channel;
  const members = ctx.channels.get(channel);

  routerLog.info(`routeChannelMessage: channel=${channel} sender=${senderName} members=${members ? Array.from(members).join(',') : 'NONE'}`);

  if (!members) {
    routerLog.warn(`Message to non-existent channel ${channel} (available channels: ${Array.from(ctx.channels.keys()).join(', ')})`);
    return;
  }

  // Case-insensitive membership check
  const senderMemberName = findMemberInSet(members, senderName);
  if (!senderMemberName) {
    routerLog.warn(`${senderName} not a member of ${channel} (members: ${Array.from(members).join(', ')})`);
    return;
  }

  // Route to all members except the sender (no echo)
  const allMembers = Array.from(members);
  routerLog.info(`Routing channel message from ${senderName} to ${channel}`, {
    totalMembers: allMembers.length,
    members: allMembers,
  });

  let deliveredCount = 0;
  const undeliveredMembers: string[] = [];
  const connectedAgents = Array.from(ctx.agents.keys());
  const connectedUsers = Array.from(ctx.users.keys());
  routerLog.info(`Connected entities: agents=[${connectedAgents.join(',')}] users=[${connectedUsers.join(',')}]`);

  for (const memberName of members) {
    // Case-insensitive comparison to skip sender
    if (namesMatch(memberName, senderName)) {
      continue;
    }

    // Check for agent connection first
    const agentConn = ctx.agents.get(memberName);
    if (agentConn) {
      const deliverEnvelope: Envelope<ChannelMessagePayload> = {
        v: PROTOCOL_VERSION,
        type: 'CHANNEL_MESSAGE',
        id: generateId(),
        ts: Date.now(),
        from: senderName,
        payload: envelope.payload,
      };
      const sent = agentConn.send(deliverEnvelope);
      if (sent) {
        deliveredCount++;
        routerLog.info(`Delivered to ${memberName} (agent)`);
      } else {
        routerLog.warn(`Failed to send to ${memberName}`);
        undeliveredMembers.push(memberName);
      }
      continue;
    }

    // Check for user connections (send to ALL for multi-tab support)
    const userConnections = ctx.users.get(memberName);
    if (userConnections && userConnections.size > 0) {
      let anyDelivered = false;
      for (const userConn of userConnections) {
        const deliverEnvelope: Envelope<ChannelMessagePayload> = {
          v: PROTOCOL_VERSION,
          type: 'CHANNEL_MESSAGE',
          id: generateId(),
          ts: Date.now(),
          from: senderName,
          payload: envelope.payload,
        };
        const sent = userConn.send(deliverEnvelope);
        if (sent) {
          anyDelivered = true;
          routerLog.info(`Delivered to ${memberName} (user connection ${userConn.id})`);
        }
      }
      if (anyDelivered) {
        deliveredCount++;
      } else {
        routerLog.warn(`Failed to send to any connection for user ${memberName}`);
        undeliveredMembers.push(memberName);
      }
      continue;
    }

    // Member not connected
    routerLog.warn(`Member ${memberName} is registered in channel but NOT connected to daemon - message not delivered`);
    undeliveredMembers.push(memberName);
  }

  // Persist channel message
  persistChannelMessage(ctx, envelope, senderName);

  const recipientCount = allMembers.length - 1; // Exclude sender
  routerLog.info(`${senderName} -> ${channel}: delivered to ${deliveredCount}/${recipientCount} members`);

  // Log warning if some members didn't receive the message
  if (undeliveredMembers.length > 0) {
    routerLog.warn(`Channel message undelivered to: [${undeliveredMembers.join(', ')}] - these agents may need to reconnect to the relay daemon`);
  }
}

// ===== Persistence helpers =====

/**
 * Persist a channel message to storage.
 */
function persistChannelMessage(
  ctx: ChannelContext,
  envelope: Envelope<ChannelMessagePayload>,
  from: string
): void {
  if (!ctx.storage) return;

  const payloadData = {
    ...envelope.payload.data,
    _isChannelMessage: true,
    _channel: envelope.payload.channel,
    _mentions: envelope.payload.mentions,
  };

  ctx.storage.saveMessage({
    id: envelope.id,
    ts: envelope.ts,
    from,
    to: envelope.payload.channel, // Channel name as "to"
    topic: undefined,
    kind: 'message',
    body: envelope.payload.body,
    data: payloadData,
    thread: envelope.payload.thread,
    status: 'unread',
    is_urgent: false,
    is_broadcast: true, // Channel messages are effectively broadcasts
  }).catch((err) => {
    routerLog.error('Failed to persist channel message', { error: String(err) });
  });
}

/**
 * Persist a channel membership change to storage.
 */
function persistChannelMembership(
  ctx: ChannelContext,
  channel: string,
  member: string,
  action: 'join' | 'leave',
  opts?: { invitedBy?: string }
): void {
  if (ctx.storage) {
    ctx.storage.saveMessage({
      id: crypto.randomUUID(),
      ts: Date.now(),
      from: '__system__',
      to: channel,
      topic: undefined,
      kind: 'state', // membership events stored as state
      body: `${action}:${member}`,
      data: {
        _channelMembership: {
          member,
          action,
          invitedBy: opts?.invitedBy,
        },
      },
      status: 'read',
      is_urgent: false,
      is_broadcast: true,
    }).catch((err) => {
      routerLog.error('Failed to persist channel membership', { error: String(err) });
    });
  }

  if (ctx.channelMembershipStore) {
    const persistPromise = action === 'leave'
      ? ctx.channelMembershipStore.removeMember(channel, member)
      : ctx.channelMembershipStore.addMember(channel, member);

    persistPromise.catch((err) => {
      routerLog.error('Failed to sync channel membership to cloud store', {
        channel,
        member,
        action,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }
}

/**
 * Handle a membership update (from internal state sync).
 */
export function handleMembershipUpdate(
  ctx: ChannelContext,
  update: { channel: string; member: string; action: 'join' | 'leave' | 'invite' }
): void {
  if (!update.channel || !update.member) {
    return;
  }

  if (update.action === 'leave') {
    removeChannelMember(ctx, update.channel, update.member, { persist: false });
  } else {
    addChannelMember(ctx, update.channel, update.member, { persist: false });
  }
}

/**
 * Auto-join a member to a channel without notifications.
 * Used for default channel membership (e.g., #general).
 */
export function autoJoinChannel(
  ctx: ChannelContext,
  memberName: string,
  channel: string,
  options?: { persist?: boolean }
): void {
  const added = addChannelMember(ctx, channel, memberName, { persist: options?.persist });
  if (added) {
    routerLog.debug(`Auto-joined ${memberName} to ${channel}`);
  }
}

/**
 * Auto-rejoin an agent to their persisted channels on reconnect.
 */
export async function autoRejoinChannelsForAgent(
  ctx: ChannelContext,
  agentName: string
): Promise<void> {
  const channelsToJoin = new Set<string>();

  // Query cloud DB if available
  if (ctx.channelMembershipStore?.loadMembershipsForAgent) {
    try {
      const cloudMemberships = await ctx.channelMembershipStore.loadMembershipsForAgent(agentName);
      for (const membership of cloudMemberships) {
        channelsToJoin.add(membership.channel);
      }
      if (cloudMemberships.length > 0) {
        routerLog.debug(`Found ${cloudMemberships.length} channel memberships for ${agentName} in cloud DB`);
      }
    } catch (err) {
      routerLog.error('Failed to query cloud DB for channel memberships', {
        agentName,
        error: String(err),
      });
    }
  }

  // Query SQLite storage if available
  if (ctx.storage?.getChannelMembershipsForAgent) {
    try {
      const sqliteMemberships = await ctx.storage.getChannelMembershipsForAgent(agentName);
      for (const channel of sqliteMemberships) {
        channelsToJoin.add(channel);
      }
      if (sqliteMemberships.length > 0) {
        routerLog.debug(`Found ${sqliteMemberships.length} channel memberships for ${agentName} in SQLite`);
      }
    } catch (err) {
      routerLog.error('Failed to query SQLite for channel memberships', {
        agentName,
        error: String(err),
      });
    }
  }

  if (channelsToJoin.size === 0) {
    routerLog.debug(`No persisted channel memberships found for ${agentName}`);
    return;
  }

  // Rejoin channels silently (don't notify other members)
  let rejoinedCount = 0;
  for (const channel of channelsToJoin) {
    // Skip if already in channel (handles deduplication)
    const members = ctx.channels.get(channel);
    if (members && findMemberInSet(members, agentName)) {
      routerLog.debug(`${agentName} already in ${channel}, skipping auto-rejoin`);
      continue;
    }

    // Add to channel without persisting (already persisted) or notifying
    const added = addChannelMember(ctx, channel, agentName, { persist: false });
    if (added) {
      rejoinedCount++;
    }
  }

  if (rejoinedCount > 0) {
    routerLog.info(`Auto-rejoined ${agentName} to ${rejoinedCount} channels`, {
      channels: Array.from(channelsToJoin),
    });
  }
}

/**
 * Restore channel memberships from persisted storage.
 */
export async function restoreChannelMemberships(ctx: ChannelContext): Promise<void> {
  if (!ctx.storage && !ctx.channelMembershipStore) return;

  try {
    if (ctx.channelMembershipStore) {
      const memberships = await ctx.channelMembershipStore.loadMemberships();
      for (const membership of memberships) {
        handleMembershipUpdate(ctx, {
          channel: membership.channel,
          member: membership.member,
          action: 'join',
        });
      }
    }

    if (ctx.storage) {
      const messages = await ctx.storage.getMessages({ order: 'asc' });
      for (const msg of messages) {
        const channel = msg.to;
        const data = msg.data as Record<string, unknown> | undefined;
        const membership = data?._channelMembership as { member?: string; action?: 'join' | 'leave' | 'invite' } | undefined;
        if (!channel || !membership?.member) {
          continue;
        }
        const action = membership.action ?? 'join';
        handleMembershipUpdate(ctx, {
          channel,
          member: membership.member,
          action,
        });
      }
    }
  } catch (err) {
    routerLog.error('Failed to restore channel memberships', { error: String(err) });
  }
}
