/**
 * Stage 1: In-Process PreInvocation Hook (mirrors Antigravity / Codex `[LBM Auto-Recall]`).
 *
 * Runs local `lbm search` (~40ms, 0 LLM tokens, shell: false) before calling the LLM and
 * injects ONLY compact ref_id pointers (~250-350 tokens) plus active pinned desktop todos.
 * The model pulls full verbatim context via `lbm_search(refId)` ONLY when truly needed.
 */

import type { LbmSearchHit } from '../lbm.js';
import { planRecall, recallForQuestion, sourceLabel } from './recall-policy.js';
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

export async function runPreInvoke(
  utterance: string,
  config: HarnessConfig,
  providers?: HarnessRuntimeProviders,
): Promise<PreInvokeResult> {
  const t0 = Date.now();
  const sections: string[] = [];

  // 1) Compact active desktop todos / pinned notes (always tiny, zero network)
  const plan = planRecall(utterance);
  const activeNotes = plan.mode !== 'live' && providers?.getActiveNotes ? providers.getActiveNotes().slice(0, 5) : [];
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
  if (plan.mode === 'live') {
    sections.push('本轮需要实时资料。必须查当前来源，旧对话、便签和历史天气不能作为当前依据。缺少实时结果请明确说明。');
  } else if (config.autoRecall && !isTrivialUtterance(utterance)) {
    try {
      recallHits = await recallForQuestion(utterance, config.autoRecallLimit, providers?.isRecallHidden);
    } catch { /* memory is optional */ }
    if (plan.mode === 'assignment' || plan.mode === 'preference') {
      sections.push('分工和偏好仅依据匹配项目的有效决策或用户表达，助手建议不属于已确认事项。标有待核实的旧版决策只能作为历史线索。证据不足时明确说明未找到已确认记录。');
    }
  }

  if (recallHits.length > 0) {
    const pointerLines = recallHits
      .map((h) => {
        const src = ` | ${sourceLabel(h)} ${h.date ?? ''}${h.historic ? ' · 仅供历史追溯' : ''}`;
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
