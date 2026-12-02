/**
 * 记忆能力 —— 让「同一句话不用教第二遍」成为可能。
 *
 * 两条路径：
 *   - 写入：「记住：我住在杭州」→ 分轨落库
 *   - 读取：「我之前说过什么」→ 带回溯地召回
 *
 * 纪律：只记值得复用的结论，不记流水账。
 */

import type { Capability, CapabilityInvocation, CapabilityResult } from '../kernel/contract.js';
import { CapabilityPermission } from '../kernel/contract.js';
import type { MemoryStore, MemoryTrack } from '../kernel/memory.js';
import { TRACK_LABEL } from '../kernel/memory.js';

/** 从话里判断该进哪条轨。 */
function classify(text: string): MemoryTrack {
  if (/不要|别|讨厌|喜欢|偏好|习惯|以后都|下次|总是|统一用/.test(text)) return 'preference';
  if (/决定|选择|定为|采用|确定用|方案|所以用/.test(text)) return 'decision';
  if (/坑|踩过|错了|注意|小心|别再|失败过|bug|报错/.test(text)) return 'pitfall';
  return 'fact';
}

/** 剥掉「记住」这类指令前缀，只留要记的内容。 */
function extractContent(utterance: string): string {
  return utterance
    .replace(/^(请|帮我|麻烦)?\s*(记住|记一下|记录一下|记下|保存一下|存一下)\s*[:：,，]?\s*/g, '')
    .replace(/^(请|帮我|麻烦)?\s*(忘掉|忘记|删掉|删除)\s*[:：,，]?\s*/g, '')
    .trim();
}

const isWrite = (s: string) => /(记住|记一下|记录一下|记下|保存一下|存一下)/.test(s);
const isRead = (s: string) => /(你记得|记住了什么|我之前说过|我说过什么|我的偏好|记忆里|你记着)/.test(s);

export function createMemoryCapability(memory: MemoryStore): Capability {
  return {
    id: 'memory',
    name: '记忆',
    description: '记住你说过的事实、偏好、决定与踩过的坑，并在以后自动用上',
    /**
     * 记忆是**唯一会把用户的话长期落盘**的能力 —— 它写 ~/.xiaohulu/memory.json，
     * 而且写进去的东西以后每一轮对话都会被召回注入系统提示。
     * 「记住这个」是一句很轻的话，但它产生的是一份持久的个人档案，
     * 所以它必须落在免确认线之上。
     */
    permissions: CapabilityPermission.FileAccess,
    routing: {
      examples: ['记住', '记一下', '你记得什么', '我之前说过什么', '忘掉', '我的偏好'],
      fastPath: true,
      priority: 8,
    },

    async run(inv: CapabilityInvocation): Promise<CapabilityResult> {
      const u = inv.utterance;

      // ── 写入 ──
      if (isWrite(u)) {
        const content = extractContent(u);
        if (!content) {
          return {
            answer: '要记住什么？说「记住：内容」就行。',
            evidence: [{ grade: 'none', label: '未提取到要记录的内容' }],
            confidence: 0.3,
            limits: { gaps: ['内容为空'] },
          };
        }
        const track = classify(content);
        const entry = memory.add(track, content, '对话');
        await memory.save();

        return {
          answer: `记下了（${TRACK_LABEL[track]}）：${entry.text}`,
          data: { entry },
          evidence: [
            {
              grade: 'direct',
              label: '用户本次原话',
              ref: `memory:${entry.id}`,
              quote: u.trim(),
            },
          ],
          confidence: 0.95,
          limits: { caveats: ['记忆存在本机，不会上传'] },
        };
      }

      // ── 读取 ──
      if (isRead(u)) {
        const all = memory.all();
        if (all.length === 0) {
          return {
            answer: '我这儿还没有任何记忆。你可以说「记住：我住在杭州」来开始。',
            evidence: [{ grade: 'aggregate', label: '本机记忆库', count: 0 }],
            confidence: 0.9,
            limits: { freshness: '记忆库当前为空' },
          };
        }
        const stats = memory.stats();
        const recent = all.slice(0, 8);
        const lines = recent.map(
          (e) => `· [${TRACK_LABEL[e.track]}] ${e.text}`,
        );
        const statLine = (Object.keys(stats) as MemoryTrack[])
          .filter((k) => stats[k] > 0)
          .map((k) => `${TRACK_LABEL[k]} ${stats[k]}`)
          .join(' / ');

        return {
          answer:
            `我记着 ${all.length} 条（${statLine}）。最近这些：\n\n` +
            lines.join('\n') +
            (all.length > 8 ? `\n\n…还有 ${all.length - 8} 条` : ''),
          data: { total: all.length, stats, entries: recent },
          evidence: [
            { grade: 'aggregate', label: '本机记忆库', count: all.length },
            ...recent.slice(0, 3).map((e) => ({
              grade: 'direct' as const,
              label: `${TRACK_LABEL[e.track]} · ${new Date(e.createdAt).toLocaleDateString('zh-CN')}`,
              ref: `memory:${e.id}`,
              quote: e.text,
            })),
          ],
          confidence: 0.95,
          limits: { freshness: '读取的是本机持久化记忆' },
        };
      }

      // ── 遗忘 ──
      if (/(忘掉|忘记|删掉|删除)/.test(u)) {
        const content = extractContent(u);
        const target = memory
          .all()
          .find((e) => content && e.text.includes(content));
        if (target) {
          memory.remove(target.id);
          await memory.save();
          return {
            answer: `忘掉了：${target.text}`,
            evidence: [
              { grade: 'direct', label: '被删除的记忆', ref: `memory:${target.id}`, quote: target.text },
            ],
            confidence: 0.95,
          };
        }
        return {
          answer: content
            ? `记忆里没找到包含「${content}」的条目，没删任何东西。`
            : '要忘掉什么？说「忘掉：内容」。',
          evidence: [{ grade: 'none', label: '未匹配到可删除的记忆' }],
          confidence: 0.4,
        };
      }

      // ── 命中但语义不明 ──
      const recalled = memory.recall(u, 5);
      if (recalled.length > 0) {
        return {
          answer:
            `和这条相关，我记着：\n\n` +
            recalled.map((e) => `· [${TRACK_LABEL[e.track]}] ${e.text}`).join('\n'),
          data: { recalled },
          evidence: recalled.map((e) => ({
            grade: 'direct' as const,
            label: `${TRACK_LABEL[e.track]}`,
            ref: `memory:${e.id}`,
            quote: e.text,
          })),
          confidence: 0.7,
          limits: { caveats: ['按关键词匹配召回，可能不完整'] },
        };
      }

      return {
        answer: '没找到相关记忆。',
        evidence: [{ grade: 'aggregate', label: '本机记忆库', count: memory.all().length }],
        confidence: 0.5,
        limits: { gaps: ['关键词未命中任何条目'] },
      };
    },
  };
}
