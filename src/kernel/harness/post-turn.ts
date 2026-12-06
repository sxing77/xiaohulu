/**
 * Stage 3: In-Process PostTurn Lossless LBM Archiver.
 *
 * Replaces traditional lossy LLM compaction completely: every meaningful turn is written
 * verbatim into LBM `chat` drawer asynchronously (0ms added to foreground latency, auto-redacted).
 */

import { lbmIngestNote } from '../lbm.js';
import type { HarnessConfig } from './types.js';

export function archiveTurnToLbmAsync(
  utterance: string,
  answer: string,
  opts: {
    hasImages?: boolean;
    route?: string;
    config: HarnessConfig;
  },
): void {
  if (!opts.config.autoArchive) return;
  if (!answer.trim() || opts.route === 'fallback') return;

  const cleanQuestion = utterance
    .replace(/^\[用户显式意图:[^\]]+\]\s*/g, '')
    .trim();
  if (!cleanQuestion) return;

  const archiveText = `[小葫芦问答]\n问：${opts.hasImages ? `[识图] ${cleanQuestion}` : cleanQuestion}\n答：${answer.trim()}`;
  const summary = `小葫芦问答：${cleanQuestion.slice(0, 80).replace(/\s+/g, ' ')}`;

  void lbmIngestNote(archiveText, 'chat', {
    session: 'xiaohulu',
    summary,
    tag: 'xiaohulu-qa',
  });
}
