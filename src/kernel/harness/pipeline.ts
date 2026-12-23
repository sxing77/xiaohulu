/**
 * LBM-Native In-Process Harness Pipeline.
 *
 * Pure TypeScript, zero external hook injection, zero dynamic plugin loaders, zero lossy compaction.
 * Unifies:
 *  - PreInvocation LBM Auto-Recall (`pre-invoke.ts`)
 *  - Verbatim Micro Hot Window (`0` or `2` recent turns, NEVER summarized)
 *  - Safe Tool Argument Parsing + 1x Transient Error Guard
 *  - PostTool LBM Auto-Stash Spill (`post-tool.ts`)
 *  - PostTurn Lossless LBM Archiver (`post-turn.ts`)
 */

import type { Capability, CapabilityResult } from '../contract.js';
import type { ChatMessage } from '../llm.js';
import { runPreInvoke } from './pre-invoke.js';
import { runPostToolSpill } from './post-tool.js';
import { archiveTurnToLbmAsync } from './post-turn.js';
import {
  DEFAULT_HARNESS_CONFIG,
  normalizeHarnessConfig,
  type HarnessConfig,
  type HarnessRuntimeProviders,
  type PostToolResult,
  type PreInvokeResult,
} from './types.js';

export {
  DEFAULT_HARNESS_CONFIG,
  normalizeHarnessConfig,
  type HarnessConfig,
  type HarnessRuntimeProviders,
  type PostToolResult,
  type PreInvokeResult,
} from './types.js';

/** Transient error patterns safe to auto-retry once for read-only / network capabilities. */
const TRANSIENT_TOOL_ERR = /(timeout|timed out|ETIMEDOUT|ECONNRESET|EAI_AGAIN|429|502|503|504|network|fetch failed)/i;

export class LbmNativeHarness {
  private config: HarnessConfig;
  private providers: HarnessRuntimeProviders;

  constructor(config?: Partial<HarnessConfig> | null, providers: HarnessRuntimeProviders = {}) {
    this.config = normalizeHarnessConfig(config);
    this.providers = providers;
  }

  getConfig(): HarnessConfig {
    return { ...this.config };
  }

  updateConfig(patch: Partial<HarnessConfig>): HarnessConfig {
    this.config = normalizeHarnessConfig({ ...this.config, ...patch });
    return this.getConfig();
  }

  setProviders(providers: HarnessRuntimeProviders): void {
    this.providers = { ...this.providers, ...providers };
  }

  /**
   * Slice ONLY the configured verbatim hot window (0 or 2 recent turns = 0 or 4 messages).
   * Older turns are NEVER summarized/compacted — they live losslessly in LBM.
   */
  sliceHotWindow(history: Array<{ role: 'user' | 'assistant'; text: string }>): ChatMessage[] {
    if (this.config.hotWindowTurns <= 0 || history.length === 0) {
      return [];
    }
    const maxMessages = this.config.hotWindowTurns * 2;
    return history.slice(-maxMessages).map((h) => ({
      role: h.role,
      // Keep verbatim text; cap extreme single-turn blobs only if >2500 chars (full copy is already in LBM)
      content: h.text.length > 2500 ? `${h.text.slice(0, 2400)}\n…[完整原文已归档在 LBM]` : h.text,
    }));
  }

  isRecallHidden(refId: string) {
    return this.providers.isRecallHidden?.(refId) ?? false;
  }

  /** Stage 1: PreInvocation LBM Auto-Recall + active desktop todos. */
  async preInvoke(utterance: string): Promise<PreInvokeResult> {
    return runPreInvoke(utterance, this.config, this.providers);
  }

  /** Parse tool JSON arguments defensively (handles occasional malformed trailing commas/newlines). */
  parseToolArgs(rawArgs?: string): { params: Record<string, unknown>; parseError: boolean } {
    if (!rawArgs || !rawArgs.trim()) return { params: {}, parseError: false };
    try {
      const parsed = JSON.parse(rawArgs);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { params: parsed as Record<string, unknown>, parseError: false };
      }
      return { params: {}, parseError: true };
    } catch {
      try {
        const cleaned = rawArgs.replace(/,\s*([}\]])/g, '$1').trim();
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { params: parsed as Record<string, unknown>, parseError: false };
        }
      } catch {
        /* fall through */
      }
      return { params: {}, parseError: true };
    }
  }

  /** Execute a capability with a single safe automatic retry on transient network/timeout errors. */
  async executeToolSafely(
    cap: Capability<any, any>,
    ctx: Parameters<Capability<any, any>['run']>[0],
  ): Promise<{ result: CapabilityResult; retried: boolean }> {
    try {
      const res = await cap.run(ctx);
      return { result: res, retried: false };
    } catch (err) {
      const msg = (err as Error).message || '';
      if (TRANSIENT_TOOL_ERR.test(msg)) {
        await new Promise((r) => setTimeout(r, 350));
        const res = await cap.run(ctx);
        return { result: res, retried: true };
      }
      throw err;
    }
  }

  /** Stage 2: PostTool LBM Auto-Stash for oversized tool outputs. */
  async postToolSpill(capId: string, capName: string, result: CapabilityResult): Promise<PostToolResult> {
    return runPostToolSpill(capId, capName, result, this.config);
  }

  /** Stage 3: PostTurn asynchronous lossless archive into LBM `chat` drawer. */
  postTurnArchive(
    utterance: string,
    answer: string,
    opts: { hasImages?: boolean; route?: string; usedWechatOa?: boolean; resultData?: unknown },
  ): void {
    archiveTurnToLbmAsync(utterance, answer, {
      ...opts,
      config: this.config,
    });
  }
}
