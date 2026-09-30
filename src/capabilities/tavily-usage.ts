/**
 * Tavily 额度查询 —— 让「还剩多少次」随时可查。
 *
 * 免费/开发者 key 有月度上限，用着用着撞 429 是最烦的失败模式。
 * 与其等它失败，不如随时能看到余量。
 */

import type { Capability, CapabilityInvocation, CapabilityResult } from '../kernel/contract.js';
import { getSecret } from '../kernel/secrets.js';

interface TavilyUsage {
  key: { usage: number; limit: number | null; search_usage: number };
  account: {
    current_plan: string;
    plan_usage: number;
    plan_limit: number | null;
    search_usage: number;
    crawl_usage: number;
    extract_usage: number;
  };
}

export const tavilyUsageCapability: Capability = {
  id: 'search-usage',
  name: '搜索额度',
  description: '查询 Tavily 搜索 API 的剩余额度与本月用量',
  routing: {
    examples: ['搜索额度', '还剩多少次搜索', 'tavily 用量', '搜索配额'],
    fastPath: true,
    priority: 4,
  },

  async run(_inv: CapabilityInvocation): Promise<CapabilityResult> {
    const key = await getSecret('TAVILY_API_KEY');
    if (!key) {
      return {
        answer:
          '还没配置 Tavily 的 key，所以搜索走的是免密钥源（Bing 等）。\n\n' +
          '想接上的话，把 key 写进 ~/.xiaohulu/.env：\nTAVILY_API_KEY=你的key',
        evidence: [{ grade: 'none', label: '未配置 TAVILY_API_KEY' }],
        confidence: 0.5,
        limits: { gaps: ['无 key，无法查询额度'] },
      };
    }

    const res = await fetch('https://api.tavily.com/usage', {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        answer: `查询额度失败：HTTP ${res.status} ${text.slice(0, 120)}`,
        evidence: [{ grade: 'none', label: 'usage 接口调用失败' }],
        confidence: 0.2,
      };
    }

    const json = (await res.json()) as TavilyUsage;
    const acc = json.account;
    const limit = acc?.plan_limit;
    const used = acc?.plan_usage ?? 0;
    const remain = typeof limit === 'number' ? Math.max(0, limit - used) : null;

    const pct = typeof limit === 'number' && limit > 0 ? Math.round((used / limit) * 100) : null;

    const lines: string[] = [];
    lines.push(`Tavily 计划：${acc?.current_plan ?? '未知'}`);
    if (remain !== null) {
      lines.push(`本月已用 ${used} / ${limit} 次（${pct}%），剩余 ${remain} 次`);
    } else {
      lines.push(`本月已用 ${used} 次（无上限）`);
    }
    lines.push(`其中搜索 ${acc?.search_usage ?? 0} 次、抓取 ${acc?.crawl_usage ?? 0} 次、提取 ${acc?.extract_usage ?? 0} 次`);

    if (remain !== null && remain < 50) {
      lines.push('');
      lines.push('余量不多了，注意省着用 —— 免密钥源（Bing 等）会自动接管。');
    }

    return {
      answer: lines.join('\n'),
      data: json,
      evidence: [
        {
          grade: 'direct',
          label: 'Tavily /usage 接口',
          ref: 'https://api.tavily.com/usage',
          quote: `plan=${acc?.current_plan}, plan_usage=${used}, plan_limit=${limit}, search_usage=${acc?.search_usage}`,
        },
      ],
      confidence: 0.98,
      limits: { freshness: `查询时刻 ${new Date().toLocaleString('zh-CN')}` },
    };
  },
};
