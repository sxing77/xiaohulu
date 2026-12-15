/**
 * Stage 3: In-Process PostTurn Lossless LBM Archiver.
 *
 * Replaces traditional lossy LLM compaction completely: every meaningful turn is written
 * verbatim into LBM `chat` drawer asynchronously (0ms added to foreground latency, auto-redacted).
 */

import { lbmIngestNote } from '../lbm.js';
import {
  extractWechatOaUrls,
  isWechatOaTurn,
  stringifyUnknown,
} from './oa-guard.js';
import type { HarnessConfig } from './types.js';

const OA_ARCHIVE_CHAR_LIMIT = 240;

function clipForOaArchive(text: string, limit = OA_ARCHIVE_CHAR_LIMIT): { text: string; truncated: boolean } {
  const normalized = text.trim();
  if (normalized.length <= limit) return { text: normalized, truncated: false };
  return { text: `${normalized.slice(0, Math.max(0, limit - 1)).trimEnd()}…`, truncated: true };
}

export function archiveTurnToLbmAsync(
  utterance: string,
  answer: string,
  opts: {
    hasImages?: boolean;
    route?: string;
    config: HarnessConfig;
    usedWechatOa?: boolean;
    resultData?: unknown;
  },
): void {
  if (!opts.config.autoArchive) return;
  if (!answer.trim() || opts.route === 'fallback') return;

  const cleanQuestion = utterance
    .replace(/^\[用户显式意图:[^\]]+\]\s*/g, '')
    .trim();
  if (!cleanQuestion) return;

  const rawAnswer = answer.trim();
  const oaTurn =
    opts.usedWechatOa === true ||
    isWechatOaTurn(cleanQuestion, rawAnswer, opts.resultData);

  let archiveText: string;
  let summary: string;

  if (oaTurn) {
    const question = clipForOaArchive(cleanQuestion);
    const urls = extractWechatOaUrls(
      [cleanQuestion, rawAnswer, stringifyUnknown(opts.resultData)].join('\n'),
    );
    const lines = [
      '[小葫芦问答 · 公众号]',
      `问：${question.text}`,
      urls.length > 0 ? `原文：${urls.slice(0, 3).join(' ')}` : null,
      '[完整正文保存在本机，未写入 LBM]',
    ].filter((line): line is string => Boolean(line));
    archiveText = lines.join('\n');
    summary = `小葫芦问答（公众号）：${cleanQuestion.slice(0, 80).replace(/\s+/g, ' ')}`;
  } else {
    archiveText = `[小葫芦问答]\n问：${opts.hasImages ? `[识图] ${cleanQuestion}` : cleanQuestion}\n答：${rawAnswer}`;
    summary = `小葫芦问答：${cleanQuestion.slice(0, 80).replace(/\s+/g, ' ')}`;
  }

  void lbmIngestNote(archiveText, 'chat', {
    session: 'xiaohulu',
    summary,
    tag: 'xiaohulu-qa',
  });
}
