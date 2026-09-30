/**
 * 时间能力 —— 最简单的 fastPath 能力，也是验证路由正确性的基准。
 * 它证明了「快路径」确实能绕过 LLM 循环，毫秒级返回。
 */

import type { Capability, CapabilityInvocation, CapabilityResult } from '../kernel/contract.js';

const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export const timeCapability: Capability = {
  id: 'time',
  name: '时间日期',
  description: '查询当前时间、日期、星期',
  routing: {
    examples: ['几点', '现在时间', '今天几号', '星期几', '今天是几月几号', '现在什么时候'],
    fastPath: true,
    priority: 12,
  },

  async run(_inv: CapabilityInvocation): Promise<CapabilityResult> {
    const now = new Date();
    const y = now.getFullYear();
    const mo = now.getMonth() + 1;
    const d = now.getDate();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const wd = WEEKDAY[now.getDay()];

    return {
      answer: `现在是 ${y}年${mo}月${d}日 ${wd} ${hh}:${mm}。`,
      data: { iso: now.toISOString(), local: `${y}-${mo}-${d} ${hh}:${mm}`, weekday: wd },
      evidence: [
        {
          grade: 'direct',
          label: '本机系统时钟',
          ref: 'system-clock',
          quote: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}T${hh}:${mm} ${wd}`,
        },
      ],
      confidence: 1,
      limits: { caveats: ['读取的是本机时间，若系统时钟不准则结果不准'] },
    };
  },
};
