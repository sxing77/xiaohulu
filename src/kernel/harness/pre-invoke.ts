/**
 * Stage 1: In-Process PreInvocation Hook (mirrors Antigravity / Codex `[LBM Auto-Recall]`).
 *
 * Runs local `lbm search` (~40ms, 0 LLM tokens, shell: false) before calling the LLM and
 * injects ONLY compact ref_id pointers (~250-350 tokens) plus active pinned desktop todos.
 * The model pulls full verbatim context via `lbm_search(refId)` ONLY when truly needed.
 */

import { lbmSearch, type LbmSearchHit } from '../lbm.js';
import type { HarnessConfig, HarnessRuntimeProviders, PreInvokeResult } from './types.js';

/** Skip LBM search for trivial greetings or 1-2 char acknowledgements. */
function isTrivialUtterance(text: string): boolean {
  const clean = text
    .replace(/^\[用户显式意图:[^\]]+\]\s*/g, '')
    .replace(/\[附带剪贴板上下文\][\s\S]*$/g, '')
    .trim();
  if (clean.length < 3) return true;
  return /^(你好|您好|hi|hello|hey|谢谢|好的|ok|okay|收到|明白|嗯|哦|哈哈|早上好|晚安)[!！。.~～?？]*$/i.test(clean);
}

/** Extract clean searchable text without internal intent prefix boilerplate. */
function extractQueryText(utterance: string): string {
  return utterance
    .replace(/^\[用户显式意图:[^\]]+\]\s*/g, '')
    .replace(/\[附带剪贴板上下文\][\s\S]*$/g, '')
    .trim()
    .slice(0, 140);
}

export async function runPreInvoke(
  utterance: string,
  config: HarnessConfig,
  providers?: HarnessRuntimeProviders,
): Promise<PreInvokeResult> {
  const t0 = Date.now();
  const sections: string[] = [];

  // 1) Compact active desktop todos / pinned notes (always tiny, zero network)
  const activeNotes = providers?.getActiveNotes ? providers.getActiveNotes().slice(0, 5) : [];
  if (activeNotes.length > 0) {
    const noteLines = activeNotes
      .map((n) => {
        const title = (n.title || '便签').trim().slice(0, 28);
        const body = (n.content || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        return `- ${title}${body ? `：${body}` : ''}`;
      })
      .join('\n');
    sections.push(`### 当前桌面待办便签（实时）\n${noteLines}`);
  }

  // 2) PreInvocation LBM Auto-Recall pointers (0 LLM tokens, lossless ref_id pointers)
  let recallHits: LbmSearchHit[] = [];
  if (config.autoRecall && !isTrivialUtterance(utterance)) {
    const query = extractQueryText(utterance);
    if (query) {
      try {
        recallHits = await lbmSearch(query, config.autoRecallLimit);
      } catch {
        recallHits = [];
      }
    }
  }

  if (recallHits.length > 0) {
    const pointerLines = recallHits
      .map((h) => {
        const src = h.source ? ` | ${h.source.slice(0, 48)}` : '';
        const snip = h.snippet.replace(/\s+/g, ' ').slice(0, 110);
        return `- [${h.refId} | ${h.drawer}${src}] ${snip}`;
      })
      .join('\n');

    sections.push(
      `### [LBM Auto-Recall] 自动召回的无损记忆指针（省 Token 模式）\n` +
        `${pointerLines}\n` +
        `> 使用规则：以上仅是轻量目录指针，**绝不要靠截断预览脑补细节**。如问题涉及这些过往记录（或之前聊过/微信沉淀/Antigravity/Codex 里的方案），请调用 \`lbm_search\` 工具传入 \`refId\` 参数无损展开完整原文后再作答。`,
    );
  }

  return {
    promptBlock: sections.join('\n\n'),
    recallHits,
    pinnedNotesCount: activeNotes.length,
    elapsedMs: Date.now() - t0,
  };
}
