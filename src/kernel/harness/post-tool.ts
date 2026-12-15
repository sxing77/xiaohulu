/**
 * Stage 2: In-Process PostTool LBM Auto-Stash Hook (mirrors `[LBM AUTO-STASHED]` + `dsh` spill).
 *
 * When a tool returns an oversized payload (> stashThresholdChars), we NEVER dump 15 KB of raw
 * noise into the LLM prompt (which burns tokens and slows down inference). Instead:
 * 1. Pipe the full payload losslessly via `lbm stash` (stdin, auto-redacted, shell: false).
 * 2. Hand the LLM a compact summary + head preview + exact `refId`.
 * 3. If the LLM needs specific numbers/paragraphs from the raw output, it calls `lbm_search({ refId })`.
 */

import type { CapabilityResult } from '../contract.js';
import { lbmStashPayload } from '../lbm.js';
import { isWechatOaPayload } from './oa-guard.js';
import type { HarnessConfig, PostToolResult } from './types.js';

/** Never re-stash the recall tool itself (that would create a pointless loop). */
const SKIP_STASH_TOOLS = new Set(['lbm-search', 'lbm_search', 'memory', 'time']);

export async function runPostToolSpill(
  capId: string,
  capName: string,
  result: CapabilityResult,
  config: HarnessConfig,
): Promise<PostToolResult> {
  const fullPayload = JSON.stringify({
    summary: result.answer,
    confidence: result.confidence,
    data: result.data ?? null,
    gaps: result.limits?.gaps ?? [],
  });

  const originalChars = fullPayload.length;
  if (!config.autoStash || SKIP_STASH_TOOLS.has(capId) || originalChars <= config.stashThresholdChars) {
    return {
      content: fullPayload,
      stashed: false,
      refId: null,
      originalChars,
      savedChars: 0,
    };
  }

  const rawDataPreview =
    result.data !== undefined && result.data !== null
      ? JSON.stringify(result.data).slice(0, 2400)
      : '';

  const buildCompactFallback = (): string =>
    JSON.stringify({
      summary: (result.answer || '').slice(0, 1400),
      confidence: result.confidence,
      dataPreview: rawDataPreview.slice(0, 1200),
      truncatedChars: Math.max(0, originalChars - 2600),
      gaps: result.limits?.gaps ?? [],
    });

  if (isWechatOaPayload(result)) {
    const compact = buildCompactFallback();
    return {
      content: compact,
      stashed: false,
      refId: null,
      originalChars,
      savedChars: Math.max(0, originalChars - compact.length),
    };
  }

  // Offload full verbatim output into LBM `stash` drawer (auto-redacted, stdin-piped, zero shell)
  const stashRes = await lbmStashPayload(fullPayload, {
    tag: capId.replace(/[^a-zA-Z0-9_-]/g, '_'),
    summary: `${capName} 原始工具输出（${originalChars} 字符）`,
    session: 'xiaohulu-tool',
  });

  // 预览要足够长，否则模型只能看到网页开头（比如"刚讲完测试设置"就断了），
  // 容易误判内容已经拿到、或者对正文后半段瞎猜。
  const PREVIEW_CAP = 2400;
  const previewSummary = (result.answer || '').slice(0, PREVIEW_CAP);

  if (stashRes.ok && stashRes.refId) {
    const compact = JSON.stringify({
      lbmAutoStashed: true,
      refId: stashRes.refId,
      originalChars,
      summary: previewSummary,
      previewTruncated: (result.answer || '').length > PREVIEW_CAP,
      confidence: result.confidence,
      preview: rawDataPreview,
      gaps: result.limits?.gaps ?? [],
      recallHint:
        `完整无损输出（${originalChars} 字符）已存入 LBM (refId=${stashRes.refId})。` +
        `上面 summary 只是前 ${PREVIEW_CAP} 字符的预览；` +
        `**如果问题涉及正文中段或后半部分的内容，必须先调用 lbm_search({ refId: "${stashRes.refId}" }) 展开原文，不要凭预览下结论**。` +
        `注意：展开时只会返回这一条记录本身，不需要也不要传入其他 refId。`,
    });
    return {
      content: compact,
      stashed: true,
      refId: stashRes.refId,
      originalChars,
      savedChars: Math.max(0, originalChars - compact.length),
    };
  }

  // Graceful degradation if `lbm.exe` is unavailable on a clean machine: still protect token budget cleanly
  const safeCap = buildCompactFallback();
  return {
    content: safeCap,
    stashed: false,
    refId: null,
    originalChars,
    savedChars: Math.max(0, originalChars - safeCap.length),
  };
}
