/**
 * @deprecated The memory package has been removed.
 * Import estimateTokens and context compaction from '@agent-relay/utils'.
 */
export {
  estimateTokens,
  estimateContextTokens,
  estimateMessageTokens,
  formatTokenCount,
  ContextCompactor,
  createContextCompactor,
  createSummary,
  calculateImportance,
  calculateSimilarity,
  findDuplicates,
  benchmarkTokenEstimation,
  type Message,
  type ContextWindow,
  type CompactionResult,
  type CompactionStrategy,
  type CompactionConfig,
} from '@agent-relay/utils';
