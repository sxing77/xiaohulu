/**
 * 能力注册表 —— 「万物皆插件」的落地点。
 *
 * 规则很简单：实现 Capability 接口 + register() = 成为小葫芦的一部分。
 * 不需要改内核、不需要改界面、不需要动别人的能力。
 */

import type { Capability } from './contract.js';

export class CapabilityRegistry {
  private caps = new Map<string, Capability<any, any>>();

  /** 注册一个能力。id 冲突时报错而不是静默覆盖 —— 静默覆盖会让能力互相打架。 */
  register(cap: Capability<any, any>): void {
    if (this.caps.has(cap.id)) {
      throw new Error(`能力 id 重复: ${cap.id}（已被 ${this.caps.get(cap.id)!.name} 占用）`);
    }
    this.caps.set(cap.id, cap);
  }

  /** 批量注册，便于插件一次性挂载自己的全部能力。 */
  registerAll(caps: Capability<any, any>[]): void {
    for (const c of caps) this.register(c);
  }

  unregister(id: string): boolean {
    return this.caps.delete(id);
  }

  get(id: string): Capability<any, any> | undefined {
    return this.caps.get(id);
  }

  list(): Capability<any, any>[] {
    return [...this.caps.values()].sort(
      (a, b) => (b.routing.priority ?? 0) - (a.routing.priority ?? 0),
    );
  }

  /** 供 UI 展示「我现在会做什么」—— 入口不需要硬编码能力清单。 */
  describeAll(): Array<{ id: string; name: string; description: string; examples: string[] }> {
    return this.list().map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      examples: c.routing.examples,
    }));
  }
}
