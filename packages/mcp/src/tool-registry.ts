import type { z } from 'zod';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { RelayClient } from './client-adapter.js';
import {
  relaySendTool,
  relaySendSchema,
  handleRelaySend,
  relayInboxTool,
  relayInboxSchema,
  handleRelayInbox,
  relayWhoTool,
  relayWhoSchema,
  handleRelayWho,
  relaySpawnTool,
  relaySpawnSchema,
  handleRelaySpawn,
  relayReleaseTool,
  relayReleaseSchema,
  handleRelayRelease,
  relaySetModelTool,
  relaySetModelSchema,
  handleRelaySetModel,
  relayStatusTool,
  relayStatusSchema,
  handleRelayStatus,
  relayLogsTool,
  relayLogsSchema,
  handleRelayLogs,
  relayMetricsTool,
  relayMetricsSchema,
  handleRelayMetrics,
  relayHealthTool,
  relayHealthSchema,
  handleRelayHealth,
  relayContinuityTool,
  relayContinuitySchema,
  handleRelayContinuity,
  relayConnectedTool,
  relayConnectedSchema,
  handleRelayConnected,
  relayRemoveAgentTool,
  relayRemoveAgentSchema,
  handleRelayRemoveAgent,
  relayBroadcastTool,
  relayBroadcastSchema,
  handleRelayBroadcast,
  relaySubscribeTool,
  relaySubscribeSchema,
  handleRelaySubscribe,
  relayUnsubscribeTool,
  relayUnsubscribeSchema,
  handleRelayUnsubscribe,
  relayChannelJoinTool,
  relayChannelJoinSchema,
  handleRelayChannelJoin,
  relayChannelLeaveTool,
  relayChannelLeaveSchema,
  handleRelayChannelLeave,
  relayChannelMessageTool,
  relayChannelMessageSchema,
  handleRelayChannelMessage,
  relayAdminChannelJoinTool,
  relayAdminChannelJoinSchema,
  handleRelayAdminChannelJoin,
  relayAdminRemoveMemberTool,
  relayAdminRemoveMemberSchema,
  handleRelayAdminRemoveMember,
  relayShadowBindTool,
  relayShadowBindSchema,
  handleRelayShadowBind,
  relayShadowUnbindTool,
  relayShadowUnbindSchema,
  handleRelayShadowUnbind,
  relayQueryMessagesTool,
  relayQueryMessagesSchema,
  handleRelayQueryMessages,
} from './tools/index.js';

/**
 * A registry entry binding a tool definition to its Zod schema and handler.
 */
export interface ToolRegistryEntry {
  /** The MCP tool definition (name, description, inputSchema) */
  tool: Tool;
  /** Zod schema for input validation */
  schema: z.ZodType;
  /** Async handler that processes validated input and returns a string result */
  handler: (client: RelayClient, input: unknown) => Promise<string>;
}

/**
 * Helper to create a type-safe registry entry.
 * Uses z.infer to derive the output type from the schema, ensuring the handler
 * receives the post-parse (with defaults applied) type rather than the raw input type.
 */
function entry<S extends z.ZodType>(
  tool: Tool,
  schema: S,
  handler: (client: RelayClient, input: z.infer<S>) => Promise<string>,
): ToolRegistryEntry {
  return { tool, schema, handler: handler as (client: RelayClient, input: unknown) => Promise<string> };
}

/**
 * Registry mapping tool names to their schema and handler.
 * Adding a new tool requires only adding an entry here and in the tool file.
 */
export const TOOL_REGISTRY = new Map<string, ToolRegistryEntry>([
  ['relay_send', entry(relaySendTool, relaySendSchema, handleRelaySend)],
  ['relay_inbox', entry(relayInboxTool, relayInboxSchema, handleRelayInbox)],
  ['relay_who', entry(relayWhoTool, relayWhoSchema, handleRelayWho)],
  ['relay_connected', entry(relayConnectedTool, relayConnectedSchema, handleRelayConnected)],
  ['relay_spawn', entry(relaySpawnTool, relaySpawnSchema, handleRelaySpawn)],
  ['relay_release', entry(relayReleaseTool, relayReleaseSchema, handleRelayRelease)],
  ['relay_set_model', entry(relaySetModelTool, relaySetModelSchema, handleRelaySetModel)],
  ['relay_remove_agent', entry(relayRemoveAgentTool, relayRemoveAgentSchema, handleRelayRemoveAgent)],
  ['relay_status', entry(relayStatusTool, relayStatusSchema, handleRelayStatus)],
  ['relay_logs', entry(relayLogsTool, relayLogsSchema, handleRelayLogs)],
  ['relay_metrics', entry(relayMetricsTool, relayMetricsSchema, handleRelayMetrics)],
  ['relay_health', entry(relayHealthTool, relayHealthSchema, handleRelayHealth)],
  ['relay_continuity', entry(relayContinuityTool, relayContinuitySchema, handleRelayContinuity)],
  ['relay_broadcast', entry(relayBroadcastTool, relayBroadcastSchema, handleRelayBroadcast)],
  ['relay_subscribe', entry(relaySubscribeTool, relaySubscribeSchema, handleRelaySubscribe)],
  ['relay_unsubscribe', entry(relayUnsubscribeTool, relayUnsubscribeSchema, handleRelayUnsubscribe)],
  ['relay_channel_join', entry(relayChannelJoinTool, relayChannelJoinSchema, handleRelayChannelJoin)],
  ['relay_channel_leave', entry(relayChannelLeaveTool, relayChannelLeaveSchema, handleRelayChannelLeave)],
  ['relay_channel_message', entry(relayChannelMessageTool, relayChannelMessageSchema, handleRelayChannelMessage)],
  ['relay_admin_channel_join', entry(relayAdminChannelJoinTool, relayAdminChannelJoinSchema, handleRelayAdminChannelJoin)],
  ['relay_admin_remove_member', entry(relayAdminRemoveMemberTool, relayAdminRemoveMemberSchema, handleRelayAdminRemoveMember)],
  ['relay_shadow_bind', entry(relayShadowBindTool, relayShadowBindSchema, handleRelayShadowBind)],
  ['relay_shadow_unbind', entry(relayShadowUnbindTool, relayShadowUnbindSchema, handleRelayShadowUnbind)],
  ['relay_query_messages', entry(relayQueryMessagesTool, relayQueryMessagesSchema, handleRelayQueryMessages)],
]);

/**
 * Get all registered tool definitions for the ListTools handler.
 */
export function getAllTools(): Tool[] {
  return Array.from(TOOL_REGISTRY.values()).map((e) => e.tool);
}

/**
 * Dispatch a tool call by name. Validates input with Zod, then calls the handler.
 *
 * @returns The handler result string, or null if the tool name is not registered.
 */
export async function dispatchToolCall(
  client: RelayClient,
  name: string,
  args: unknown,
): Promise<string | null> {
  const registryEntry = TOOL_REGISTRY.get(name);
  if (!registryEntry) {
    return null;
  }

  const input = registryEntry.schema.parse(args);
  return registryEntry.handler(client, input);
}
