/**
 * LBM 全局联邦记忆检索能力 —— 让小葫芦在任何日常提问中直接检索本地 LBM 全局库与所有挂载库
 * （含过往对话、桌面便签、公众号收藏、以及 wechat-lbm-bridge 同步进来的微信收藏/群聊/待回复记录）。
 */

import type { Capability, CapabilityInvocation, CapabilityResult, Evidence } from '../kernel/contract.js';
import { CapabilityPermission } from '../kernel/contract.js';
import { planRecall, recallForQuestion } from '../kernel/harness/recall-policy.js';
import { lbmRecall, lbmSearch } from '../kernel/lbm.js';

export const lbmSearchCapability: Capability = {
  id: 'lbm-search',
  name: 'LBM 外挂记忆检索',
  description:
    '跨所有 LBM 记忆库（全局脑、桌面便签、公众号存档、以及独立微信同步桥写入的「微信收藏」「微信聊天记录」「微信待回复与漏看检查」）执行全文检索。' +
    '当用户问「我之前记过什么」「查下微信收藏」「今天微信有没有漏看/待回复」「群里上次说的什么」「帮我复盘」时优先调用本工具。',
  permissions: CapabilityPermission.None,
  routing: {
    examples: [
      '查一下我 LBM 里之前记过的东西',
      '帮我查查微信收藏里存过什么',
      '今天微信有没有漏看或待回复的消息',
      '上次群里讨论的方案是什么',
      '复盘一下我最近记录的灵感',
    ],
    fastPath: false,
    priority: 4,
  },
  params: [
    {
      name: 'query',
      description: '检索关键词（简洁名词或用 OR 连接多个词，如 "微信收藏"、"微信待回复"、"黄金 OR 偏好"）',
      required: true,
    },
    {
      name: 'limit',
      description: '返回条数上限，默认 10',
      required: false,
      default: '10',
    },
    {
      name: 'refId',
      description: '可选：若已知具体 LBM ref_id（如 c_20261206_xxx），传入可直接原文展开该条完整记忆',
      required: false,
    },
    {
      name: 'offset',
      description:
        '可选：配合 refId 使用，从第几个字符开始取（默认 0）。如果上次展开提示还有后续内容，传上次的字符数即可继续往后读。',
      required: false,
      default: '0',
    },
  ],

  async run(inv: CapabilityInvocation): Promise<CapabilityResult> {
    const refId = typeof inv.params.refId === 'string' ? inv.params.refId.trim() : '';
    const plan = planRecall(inv.utterance);
    if (plan.mode === 'live' || (refId && inv.isRecallHidden?.(refId))) {
      return {answer:'没有可用于此问题的记忆。', confidence:0, evidence:[]};
    }
    if (refId) {
      // around=0：只展开这一条记录本身。
      // 传 1/2 会把同一 session（如 xiaohulu-tool）里的其他 stash 一并带出来，
      // 导致"展开 A 却看到 B 的内容"（实测：展开 juice-1 却返回一堆黄金行情）。
      const rec = await lbmRecall(refId, 0);
      if (!rec.ok || !rec.text) {
        return {
          answer: `未能在 LBM 中展开记忆块 ${refId}。`,
          evidence: [{ grade: 'none', label: `LBM recall ${refId} 未命中` }],
          confidence: 0.3,
        };
      }
      // 分页：长记录（抓取的网页常有 4 万字符）一次给 8000，超出部分给 offset 让模型继续读，
      // 而不是硬截断后让模型猜"后半段有什么"。
      const PAGE = 8000;
      const offset = Math.max(0, Number(inv.params.offset) || 0);
      const total = rec.text.length;
      const slice = rec.text.slice(offset, offset + PAGE);
      const hasMore = offset + PAGE < total;
      const pager = hasMore
        ? `\n\n---\n（本段 ${offset}~${offset + slice.length} 字符，全文共 ${total} 字符。` +
          `如需继续读后续，再调用 lbm_search({ refId: "${refId}", offset: ${offset + slice.length} })）`
        : `\n\n---\n（已读到全文末尾，共 ${total} 字符）`;
      return {
        answer: `已展开 LBM 记忆块 [${refId}] 原文：\n\n${slice}${pager}`,
        data: { kind: 'lbm-recall', refId, offset, total, hasMore },
        evidence: [{ grade: 'direct', label: `LBM 原文 · ${refId}` }],
        confidence: 0.95,
      };
    }

    const query = (typeof inv.params.query === 'string' && inv.params.query.trim())
      ? inv.params.query.trim()
      : inv.utterance.trim();
    const limit = Math.max(3, Math.min(20, Number(inv.params.limit) || 10));

    const hits = plan.mode === 'assignment' || plan.mode === 'preference'
      ? await recallForQuestion(inv.utterance, limit, inv.isRecallHidden)
      : (await lbmSearch(query, limit)).filter(hit => !inv.isRecallHidden?.(hit.refId));
    if (hits.length === 0) {
      return {
        answer: `在 LBM 外挂记忆库里暂时没有找到与「${query}」匹配的记录。你可以换个更短的关键词，或确认对应的微信同步桥/便签已写入 LBM。`,
        evidence: [{ grade: 'none', label: `LBM 检索「${query}」无命中` }],
        confidence: 0.4,
      };
    }

    // Auto-expand top 2 hits verbatim so follow-up questions get complete context instead of 180-char stubs
    // around=0：只取该条记录本身，避免把同 session 的其他无关记录一并带进来
    const expanded = await Promise.all(
      hits.slice(0, 2).map(async (h) => {
        const rec = await lbmRecall(h.refId, 0);
        return { refId: h.refId, text: rec.ok ? rec.text.slice(0, 900) : '' };
      }),
    );
    const expandedMap = new Map(expanded.filter((e) => e.text).map((e) => [e.refId, e.text]));

    const lines = hits.map((h, i) => {
      const head = `${i + 1}. [${h.refId}] (${h.drawer}${h.source ? ` · ${h.source}` : ''}) ${h.snippet}`;
      const full = expandedMap.get(h.refId);
      return full ? `${head}\n   【原文展开】${full.replace(/\r?\n/g, ' ')}` : head;
    });
    const evidence: Evidence[] = [
      {
        grade: 'aggregate',
        label: `LBM 外挂记忆 (${hits.length} 条命中)`,
        count: hits.length,
      },
      ...hits.slice(0, 4).map(
        (h): Evidence => ({
          grade: 'direct',
          label: `LBM · ${h.refId} (${h.drawer})`,
          quote: h.snippet.slice(0, 120),
        }),
      ),
    ];

    return {
      answer: `从 LBM 外挂记忆库检索到 ${hits.length} 条相关记录：\n\n${lines.join('\n')}`,
      data: { kind: 'lbm-search', query, hits },
      evidence,
      confidence: 0.9,
    };
  },
};
