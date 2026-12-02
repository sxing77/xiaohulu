/**
 * LBM 全局联邦记忆检索能力 —— 让小葫芦在任何日常提问中直接检索 D:\memory-brain 与所有挂载库
 * （含过往对话、桌面便签、公众号收藏、以及 wechat-lbm-bridge 同步进来的微信收藏/群聊/待回复记录）。
 */

import type { Capability, CapabilityInvocation, CapabilityResult, Evidence } from '../kernel/contract.js';
import { CapabilityPermission } from '../kernel/contract.js';
import { lbmSearch } from '../kernel/lbm.js';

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
  ],

  async run(inv: CapabilityInvocation): Promise<CapabilityResult> {
    const query = (typeof inv.params.query === 'string' && inv.params.query.trim())
      ? inv.params.query.trim()
      : inv.utterance.trim();
    const limit = Math.max(3, Math.min(20, Number(inv.params.limit) || 10));

    const hits = await lbmSearch(query, limit);
    if (hits.length === 0) {
      return {
        answer: `在 LBM 外挂记忆库里暂时没有找到与「${query}」匹配的记录。你可以换个更短的关键词，或确认对应的微信同步桥/便签已写入 LBM。`,
        evidence: [{ grade: 'none', label: `LBM 检索「${query}」无命中` }],
        confidence: 0.4,
      };
    }

    const lines = hits.map(
      (h, i) => `${i + 1}. [${h.refId}] (${h.drawer}${h.source ? ` · ${h.source}` : ''}) ${h.snippet}`,
    );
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
