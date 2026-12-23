/**
 * LBM-Native In-Process Harness — Types & Defaults.
 *
 * Design principles:
 * 1. ZERO external hook injection / plugin loaders / shell wrappers (100% corporate EDR safe).
 * 2. ZERO lossy LLM compaction or growing 50-turn history walls.
 * 3. LBM is the single lossless external memory bus (matching Antigravity / Codex LBM flow):
 *    - PreInvoke: local `lbm search` (~40ms, 0 LLM tokens) injects compact ref_id pointers.
 *    - On-demand Recall: model calls `lbm_search(refId)` for 100% lossless verbatim blocks.
 *    - PostTool: oversized tool outputs (>3KB) auto-stash via `lbm stash` (stdin pipe, redacted).
 *    - PostTurn: every Q&A turn archives verbatim into LBM `chat` drawer asynchronously.
 *    - Hot Pin Window: optional 0 or 2 verbatim recent turns solely for pronoun follow-ups.
 */

import type { LbmSearchHit } from '../lbm.js';

export interface HarnessConfig {
  /** Verbatim hot-window turns kept in RAM for immediate pronoun follow-ups ("刚才那个"). 0 = pure stateless LBM, 2 = default lightweight. */
  hotWindowTurns: 0 | 2;
  /** PreInvocation automatic local `lbm search` pointer injection (0 LLM tokens). */
  autoRecall: boolean;
  /** Maximum pointer hits injected per turn. */
  autoRecallLimit: number;
  /** PostTool automatic offloading of oversized (>threshold) tool outputs into `lbm stash`. */
  autoStash: boolean;
  /** Threshold in characters above which tool outputs are offloaded to LBM stash. */
  stashThresholdChars: number;
  /** PostTurn asynchronous verbatim archiving of Q&A turns into LBM `chat` drawer. */
  autoArchive: boolean;
}

export const DEFAULT_HARNESS_CONFIG: HarnessConfig = {
  hotWindowTurns: 2,
  autoRecall: true,
  autoRecallLimit: 5,
  autoStash: true,
  stashThresholdChars: 3072,
  autoArchive: true,
};

export function normalizeHarnessConfig(raw?: Partial<HarnessConfig> | null): HarnessConfig {
  const hot = raw?.hotWindowTurns === 0 ? 0 : 2;
  const limit = typeof raw?.autoRecallLimit === 'number' && Number.isFinite(raw.autoRecallLimit)
    ? Math.max(1, Math.min(8, Math.round(raw.autoRecallLimit)))
    : DEFAULT_HARNESS_CONFIG.autoRecallLimit;
  const threshold = typeof raw?.stashThresholdChars === 'number' && Number.isFinite(raw.stashThresholdChars)
    ? Math.max(1536, Math.min(16384, Math.round(raw.stashThresholdChars)))
    : DEFAULT_HARNESS_CONFIG.stashThresholdChars;

  return {
    hotWindowTurns: hot,
    autoRecall: raw?.autoRecall !== false,
    autoRecallLimit: limit,
    autoStash: raw?.autoStash !== false,
    stashThresholdChars: threshold,
    autoArchive: raw?.autoArchive !== false,
  };
}

export interface ActiveNoteBrief {
  title: string;
  content: string;
}

export interface HarnessRuntimeProviders {
  /** Optional provider returning currently pinned desktop sticky notes / todos. */
  isRecallHidden?: (id: string) => boolean;
  getActiveNotes?: () => ActiveNoteBrief[];
}

export interface PreInvokeResult {
  promptBlock: string;
  recallHits: LbmSearchHit[];
  pinnedNotesCount: number;
  elapsedMs: number;
}

export interface PostToolResult {
  content: string;
  stashed: boolean;
  refId: string | null;
  originalChars: number;
  savedChars: number;
}
