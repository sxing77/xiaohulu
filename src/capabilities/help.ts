/**
 * 帮助能力 —— 「你现在会做什么」。
 *
 * 重要：它从注册表动态生成，不硬编码能力清单。
 * 这样新加能力时，帮助内容自动更新 —— 入口永远不用改。
 */

import type { Capability, CapabilityInvocation, CapabilityResult } from '../kernel/contract.js';
import type { CapabilityRegistry } from '../kernel/registry.js';

export function createHelpCapability(registry: CapabilityRegistry): Capability {
  return {
    id: 'help',
    name: '能力清单',
    description: '列出小葫芦当前会做的事',
    routing: {
      examples: ['你会什么', '能做什么', '帮我做什么', '有什么功能', '怎么用', '帮助', 'help'],
      fastPath: true,
      priority: 6,
    },

    async run(_inv: CapabilityInvocation): Promise<CapabilityResult> {
      const caps = registry.list().filter((c) => c.id !== 'help');
      if (caps.length === 0) {
        return {
          answer: '我还没加载任何能力。',
          evidence: [{ grade: 'none', label: '能力注册表为空' }],
          confidence: 0.3,
        };
      }

      const lines = caps.map((c) => {
        const ex = c.routing.examples.slice(0, 3).map((e) => `「${e}」`).join(' ');
        return `· ${c.name} — ${c.description}\n  ${ex}`;
      });

      return {
        answer:
          `我现在会做 ${caps.length} 件事：\n\n` +
          lines.join('\n') +
          `\n\n直接说就行，不用挑功能、不用选模式。`,
        data: { capabilities: registry.describeAll() },
        evidence: [
          {
            grade: 'aggregate',
            label: '本机能力注册表（动态生成）',
            count: caps.length,
          },
        ],
        confidence: 1,
      };
    },
  };
}
