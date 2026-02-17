/**
 * Low-level tmux pane interaction utilities.
 * These functions handle sending keys, capturing pane content,
 * cursor detection, and pane stability checks.
 *
 * Extracted from TmuxWrapper to reduce file size while keeping
 * closely-related tmux primitives together.
 */

import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { stripAnsi, sleep, CLI_QUIRKS } from './shared.js';
import type { CliType } from './shared.js';

const execAsync = promisify(exec);

// Constants for cursor stability detection in waitForClearInput
/** Number of consecutive polls with stable cursor before assuming input is clear */
export const STABLE_CURSOR_THRESHOLD = 3;
/** Maximum cursor X position that indicates a prompt (typical prompts are 1-4 chars) */
export const MAX_PROMPT_CURSOR_POSITION = 4;

/**
 * Context for tmux pane operations.
 * All pane utility functions operate on this context instead of `this`.
 */
export interface TmuxPaneContext {
  tmuxPath: string;
  sessionName: string;
  cliType: CliType;
  debug?: boolean;
  log: (msg: string) => void;
}

/**
 * Send raw keys to a tmux session.
 */
export async function sendKeys(ctx: TmuxPaneContext, keys: string): Promise<void> {
  const cmd = `"${ctx.tmuxPath}" send-keys -t ${ctx.sessionName} ${keys}`;
  try {
    await execAsync(cmd);
    ctx.log(`[sendKeys] Sent: ${keys}`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.log(`[sendKeys] Failed to send ${keys}: ${msg}`);
    throw err;
  }
}

/**
 * Send literal text to a tmux session using send-keys -l.
 */
export async function sendKeysLiteral(ctx: TmuxPaneContext, text: string): Promise<void> {
  const escaped = text
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\$/g, '\\$')
    .replace(/`/g, '\\`')
    .replace(/!/g, '\\!');
  try {
    await execAsync(`"${ctx.tmuxPath}" send-keys -t ${ctx.sessionName} -l "${escaped}"`);
    ctx.log(`[sendKeysLiteral] Sent ${text.length} chars`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.log(`[sendKeysLiteral] Failed: ${msg}`);
    throw err;
  }
}

/**
 * Paste text using tmux buffer. Sanitizes newlines and escapes special characters.
 */
export async function pasteLiteral(ctx: TmuxPaneContext, text: string): Promise<void> {
  const sanitized = text.replace(/[\r\n]+/g, ' ');
  const escaped = sanitized
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\$/g, '\\$')
    .replace(/`/g, '\\`')
    .replace(/!/g, '\\!');

  const setBufferCmd = `"${ctx.tmuxPath}" set-buffer -- "${escaped}"`;
  await execAsync(setBufferCmd);
  await execAsync(`"${ctx.tmuxPath}" paste-buffer -t ${ctx.sessionName}`);
}

/**
 * Get the prompt pattern for the current CLI type.
 */
export function getPromptPattern(ctx: TmuxPaneContext): RegExp {
  return CLI_QUIRKS.getPromptPattern(ctx.cliType);
}

/**
 * Capture the last non-empty line from the tmux pane.
 */
export async function getLastLine(ctx: TmuxPaneContext): Promise<string> {
  try {
    const { stdout } = await execAsync(
      `"${ctx.tmuxPath}" capture-pane -t ${ctx.sessionName} -p -J 2>/dev/null`
    );
    const lines = stdout.split('\n').filter(l => l.length > 0);
    return lines[lines.length - 1] || '';
  } catch {
    return '';
  }
}

/**
 * Detect if the provided line contains visible user input (beyond the prompt).
 */
export function hasVisibleInput(ctx: TmuxPaneContext, line: string): boolean {
  const cleanLine = stripAnsi(line).trimEnd();
  if (cleanLine === '') return false;
  return !getPromptPattern(ctx).test(cleanLine);
}

/**
 * Check if the input line is clear (no user-typed text after the prompt).
 * Returns true if the last visible line appears to be just a prompt.
 */
export async function isInputClear(
  ctx: TmuxPaneContext,
  lastLine?: string,
  debugLogTruncateLength = 40
): Promise<boolean> {
  try {
    const lineToCheck = lastLine ?? await getLastLine(ctx);
    const cleanLine = stripAnsi(lineToCheck).trimEnd();
    const isClear = getPromptPattern(ctx).test(cleanLine);

    if (ctx.debug) {
      const truncatedLine = cleanLine.substring(0, Math.min(debugLogTruncateLength, cleanLine.length));
      ctx.log(`isInputClear: lastLine="${truncatedLine}", clear=${isClear}`);
    }

    return isClear;
  } catch {
    return false;
  }
}

/**
 * Get cursor X position to detect input length.
 * Returns the cursor column (0-indexed).
 */
export async function getCursorX(ctx: TmuxPaneContext): Promise<number> {
  try {
    const { stdout } = await execAsync(
      `"${ctx.tmuxPath}" display-message -t ${ctx.sessionName} -p "#{cursor_x}" 2>/dev/null`
    );
    return parseInt(stdout.trim(), 10) || 0;
  } catch {
    return 0;
  }
}

/**
 * Wait for the input line to be clear before injecting.
 * Polls until the input appears empty or timeout is reached.
 *
 * @param maxWaitMs Maximum time to wait (default 5000ms)
 * @param pollIntervalMs How often to check (default 200ms)
 * @returns true if input became clear, false if timed out
 */
export async function waitForClearInput(
  ctx: TmuxPaneContext,
  maxWaitMs = 5000,
  pollIntervalMs = 200
): Promise<boolean> {
  const startTime = Date.now();
  let lastCursorX = -1;
  let stableCursorCount = 0;

  while (Date.now() - startTime < maxWaitMs) {
    const line = await getLastLine(ctx);

    if (await isInputClear(ctx, line)) {
      return true;
    }

    const hasInput = hasVisibleInput(ctx, line);

    const cursorX = await getCursorX(ctx);
    if (!hasInput && cursorX === lastCursorX) {
      stableCursorCount++;
      if (stableCursorCount >= STABLE_CURSOR_THRESHOLD && cursorX <= MAX_PROMPT_CURSOR_POSITION) {
        ctx.log(`waitForClearInput: cursor stable at x=${cursorX}, assuming clear`);
        return true;
      }
    } else {
      stableCursorCount = 0;
      lastCursorX = cursorX;
    }

    await sleep(pollIntervalMs);
  }

  ctx.log(`waitForClearInput: timed out after ${maxWaitMs}ms`);
  return false;
}

/**
 * Capture a signature of the current pane content for stability checks.
 * Uses hash+length to cheaply detect changes without storing full content.
 */
export async function capturePaneSignature(ctx: TmuxPaneContext): Promise<string | null> {
  try {
    const { stdout } = await execAsync(
      `"${ctx.tmuxPath}" capture-pane -t ${ctx.sessionName} -p -J -S - 2>/dev/null`
    );
    const hash = crypto.createHash('sha1').update(stdout).digest('hex');
    return `${stdout.length}:${hash}`;
  } catch {
    return null;
  }
}

/**
 * Wait for pane output to stabilize before injecting to avoid interleaving with ongoing output.
 * Uses adaptive timeout based on idle confidence for faster injection when safe.
 *
 * @param idleConfidence - Idle detector confidence (0-1)
 * @param maxWaitMs - Maximum time to wait (default 800ms)
 * @param pollIntervalMs - Polling interval (default 150ms)
 * @param requiredStablePolls - Consecutive stable polls needed (default 2)
 * @param priority - Message priority (lower = more urgent, can use shorter timeout)
 */
export async function waitForStablePane(
  ctx: TmuxPaneContext,
  idleConfidence: number,
  maxWaitMs = 800,
  pollIntervalMs = 150,
  requiredStablePolls = 2,
  priority?: number
): Promise<boolean> {
  const start = Date.now();

  const highConfidence = idleConfidence >= 0.9;

  let effectiveMaxWait = maxWaitMs;
  if (priority !== undefined && priority <= 1) {
    effectiveMaxWait = Math.min(maxWaitMs, highConfidence ? 200 : 400);
  } else if (highConfidence) {
    effectiveMaxWait = Math.floor(maxWaitMs * 0.4);
  }

  let lastSig = await capturePaneSignature(ctx);
  if (!lastSig) return false;

  let stableCount = 0;

  await sleep(Math.min(pollIntervalMs, 50));
  const initialSig = await capturePaneSignature(ctx);
  if (initialSig && initialSig === lastSig) {
    stableCount = 1;
    if (highConfidence && stableCount >= 1) {
      ctx.log(`waitForStablePane: fast exit (high confidence, ${Date.now() - start}ms)`);
      return true;
    }
  } else if (initialSig) {
    lastSig = initialSig;
  }

  while (Date.now() - start < effectiveMaxWait) {
    await sleep(pollIntervalMs);
    const sig = await capturePaneSignature(ctx);
    if (!sig) continue;

    if (sig === lastSig) {
      stableCount++;
      if (stableCount >= requiredStablePolls) {
        ctx.log(`waitForStablePane: stable after ${Date.now() - start}ms`);
        return true;
      }
    } else {
      stableCount = 0;
      lastSig = sig;
    }
  }

  if (stableCount >= 1 && highConfidence) {
    ctx.log(`waitForStablePane: proceeding with partial stability (high confidence)`);
    return true;
  }

  ctx.log(`waitForStablePane: timed out after ${Date.now() - start}ms`);
  return false;
}
