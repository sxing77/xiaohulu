/**
 * 确认闸口 —— 管「用户答应过什么」。
 *
 * 为什么需要单独一个模块，而不是在 main.ts 里存个变量：
 *
 *   1. 「以后都允许」必须是**永久的**。存内存里的话，重启小葫芦就白问了 ——
 *      用户点过三次「以后都允许」，第四次还得点，那这个按钮就是骗人的。
 *   2. 「这次运行期间有效」必须是**进程级的**，且不能顺手写盘 ——
 *      用户点「本次允许」的意思是「别问了」，不是「永久授权」。
 *   3. 拒绝**绝不落盘**。拒绝是这一次的判断，不是一条永久禁令；
 *      把它存下来会让用户莫名其妙地再也用不了某个功能，还找不到在哪改回来。
 *
 * 落盘位置：~/.xiaohulu/consent.json。和 config.json 平级，
 * 用户想反悔可以直接删文件 —— 不需要一个专门的「撤销」界面才敢用。
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  CapabilityPermission,
  ConsentScope,
  describePermissions,
  type ConsentDecision,
  type ConsentRequest,
} from './contract.js';

/** 落盘的形状 —— 只记「永久允许」，且按能力 + 权限快照。 */
interface ConsentFile {
  /** 能力 id → 授予时的权限位标志 */
  grants: Record<string, number>;
  version: number;
}

const FILE_VERSION = 1;

/**
 * 一次确认的内存快照 —— 用于「本次运行期间有效」。
 *
 * 单独一个 Map 而不是和 grants 混在一起：Scope.Session 的决定
 * 生命周期只到进程退出，把它写进同一个结构里，迟早会有人顺手 save()。
 */
export class ConsentStore {
  /** 永久允许：能力 id → 权限位标志 */
  private grants = new Map<string, CapabilityPermission>();
  /** 本次运行允许 */
  private session = new Map<string, CapabilityPermission>();
  private loaded = false;
  private readonly file: string;

  constructor(private homeDir: string) {
    this.file = path.join(homeDir, 'consent.json');
  }

  /** 读盘。文件不存在是正常状态（一次都没点过「以后都允许」）。 */
  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ConsentFile>;
      for (const [id, bits] of Object.entries(parsed.grants ?? {})) {
        if (typeof bits === 'number') this.grants.set(id, bits);
      }
    } catch (err) {
      // 损坏的授权文件按「没有授权」处理 —— 绝不能因为读不出来就放行
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.grants.clear();
      }
    }
  }

  private async save(): Promise<void> {
    const grants: Record<string, number> = {};
    for (const [id, bits] of this.grants) grants[id] = bits;
    const payload: ConsentFile = { version: FILE_VERSION, grants };
    await fs.mkdir(this.homeDir, { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(payload, null, 2), 'utf8');
  }

  /**
   * 这个能力现在能直接放行吗？
   *
   * 判据是**权限子集**，不是「有没有点过允许」：
   * 用户当初允许的是「读文件」（FileRead），今天这个能力改版后要写文件
   * （FileAccess）—— 位标志比原来大，就不能复用那次授权。
   * 只按能力 id 记住「点过允许」，等于把一次窄授权悄悄升级成宽授权。
   */
  allows(capId: string, need: CapabilityPermission): boolean {
    const g = this.grants.get(capId);
    if (g !== undefined && need <= g) return true;
    const s = this.session.get(capId);
    if (s !== undefined && need <= s) return true;
    return false;
  }

  /** 记下一次决定。拒绝不落盘。 */
  async remember(capId: string, need: CapabilityPermission, decision: ConsentDecision): Promise<void> {
    if (!decision.granted) return;

    if (decision.scope === ConsentScope.Always) {
      this.grants.set(capId, need);
      await this.save();
      return;
    }
    if (decision.scope === ConsentScope.Session) {
      this.session.set(capId, need);
      return;
    }
    // Scope.Once：什么都不记。下一次要再问 —— 这正是用户选「只这一次」的意思
  }

  /** 撤销某个能力的全部授权（供界面上的「忘掉授权」用）。 */
  async revoke(capId: string): Promise<boolean> {
    this.session.delete(capId);
    const had = this.grants.delete(capId);
    if (had) await this.save();
    return had;
  }

  /** 当前永久授权清单（供状态面板展示）。 */
  list(): Array<{ capabilityId: string; permissions: number; labels: string[] }> {
    return [...this.grants.entries()].map(([capabilityId, permissions]) => ({
      capabilityId,
      permissions,
      labels: describePermissions(permissions),
    }));
  }

  /** 内存态统计，供内核 status() 用。 */
  stats(): { permanent: number; session: number } {
    return { permanent: this.grants.size, session: this.session.size };
  }
}

/** 把一次确认请求整理成给人看的文案（确认卡片与日志共用）。 */
export function formatConsent(req: ConsentRequest): string {
  const what = describePermissions(req.permissions).join('、');
  return `${req.capabilityName} 想${what}：${req.action}`;
}
