/**
 * Zero-code SKILL.md Loader & Manager (`~/.xiaohulu/skills/<id>/SKILL.md`).
 *
 * Anyone can drop a folder with a `SKILL.md` file (or create one from the Workbench UI)
 * to teach Xiaohulu structured workflows without writing a single line of TypeScript.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface SkillDefinition {
  id: string;
  name: string;
  description: string;
  triggers: string[];
  enabled: boolean;
  body: string;
  builtIn?: boolean;
  filePath: string;
}

interface BuiltInSeed {
  id: string;
  name: string;
  description: string;
  triggers: string[];
  body: string;
}

const BUILTIN_SKILLS: BuiltInSeed[] = [
  {
    id: 'market-attribution',
    name: '行情与黄金归因',
    description: '查黄金、股市、汇率、加密资产涨跌时，强制按「一句话结论 + 核心催化 + 关键时间点 + 支撑/压力位」结构化输出。',
    triggers: ['黄金', '金价', '股市', '大盘', '纳指', '比特币', '汇率', '涨跌', '行情', '买还是卖'],
    body: `当用户询问黄金、股票、指数、汇率或大宗商品价格与涨跌原因时，按以下流程执行：
1. 先调用 \`dsh_search\` 检索**今天或最近 24 小时**的真实报价、日内高低点及市场归因；绝不凭旧记忆编价格。
2. 回答严格按以下清晰结构组织：
   - **先给结论**：第一行用粗体说清当前方向与关键价位（如现货价、日内涨跌幅）。
   - **涨跌归因**：用 2~3 条简短要点拆解核心驱动力（如美元/美债、央行购金、地缘避险、通胀数据）。
   - **盯盘时间点**：列出近期 2~3 个最关键的数据或事件节点（加粗日期/时间）。
   - **操作参考**：用 Markdown 引用块（\`>\`）给出一句务实的支撑位/压力位或节奏提醒，不喊单、不替用户拍板。`,
  },
  {
    id: 'shopping-compare',
    name: '消费决策与挑物横评',
    description: '挑选手机、耳机、家电、数码好物时，联网查最新机型与口碑，输出参数对比表与分人群选购建议。',
    triggers: ['挑', '推荐', '对比', '哪款好', '买哪个', '性价比', '手机', '耳机', '笔记本', '相机', '家电', '评测'],
    body: `当用户在挑选数码产品、家电或日常消费品时，按以下流程执行：
1. 先用 \`dsh_search\` 查当年最新在售机型、真实到手价与核心槽点（避开已停产老款）。
2. 回答必须易扫读：
   - 先用一句话点明最值得优先看的 2~3 个候选。
   - 用简洁的 **Markdown 表格** 横向对比关键维度（如：型号 / 参考价 / 核心优势 / 明显短板 / 适合人群）。
   - 最后给出「闭眼入结论」：按预算或偏好直接分场景推荐，不说车轱辘话。`,
  },
  {
    id: 'link-digest',
    name: '链接 30 秒速读',
    description: '输入里带 http(s) 网页链接时，优先调用 dsh_fetch 抓取全文，提炼一句话结论、3 条干货与行动点。',
    triggers: ['http://', 'https://', '速读', '总结这篇文章', '这篇文章讲了什么', '网页内容'],
    body: `当用户发来网页链接（URL）或要求总结某篇文章时：
1. 优先调用 \`dsh_fetch\` 抓取该链接的真实正文（若抓取失败再用 \`dsh_search\` 补全，绝不看标题瞎猜）。
2. 输出严格控制在 30 秒可读完：
   - **一句话核心**：这篇文章真正想说的重点是什么。
   - **3 条干货要点**：每条不超过两行，关键数据或名词加粗。
   - **值得留意的点 / 局限**：如有偏颇、广告或前提条件，用引用块点破。`,
  },
  {
    id: 'wechat-review',
    name: '微信资产与 LBM 记忆复盘',
    description: '查微信收藏、漏看待回复消息、白名单群聊精华、近期灵感或周报时，主动检索 LBM 外挂记忆，去重归类并提炼待跟进事项。',
    triggers: ['微信', '群聊', '漏看', '待回复', '收藏', '复盘', '总结本周', '最近记了什么', '灵感', '摘录', '回顾', '周报', '备忘'],
    body: `当用户查询微信收藏、群聊精华、漏看/待回复消息或复盘近期灵感与记录时：
1. **必须先调用 \`lbm_search\` 工具**检索 LBM 外挂记忆（支持关键词如 \`微信收藏\`、\`微信待回复\`、\`微信聊天记录\` 或用户提到的具体话题），不要凭空臆测。
2. 如查不到最新微信记录，诚实提醒用户可在工作台「微信中心 → 聊天沉淀与日报」点击「立即同步」将最新微信记录同步进 LBM。
3. 将查到的零散记录按「待回复/紧急跟进」「微信收藏与群聊干货」「近期想法与备忘」清晰分点归类，保留关键日期与来源。
4. 最后用引用块（\`>\`）列出 **最值得立刻处理的 1~3 件事**。`,
  },
  {
    id: 'persona-avatar',
    name: '主人画像与数字分身成长',
    description: '基于多轮对话、LBM 记忆、便签与阅读记录提炼主人画像，并为专属卡通数字分身逐步解锁衣服、裤子、帽子、眼镜、手环与桌面跟班。',
    triggers: ['画像', '形象', '数字人', '卡通形象', '懂我', '装扮', '解锁衣服', '升级形象'],
    body: `当用户要求生成/丰富个人画像或升级数字分身形象时：
1. **基于真实证据**：优先从 LBM 记忆、便签、过往对话习惯中提炼，绝不凭空编造职业或隐私。
2. **结构化维度**：提炼「性格定位 / 关注领域权重 / 沟通与审美偏好 / 工具习惯 / 忌讳点」，并尊重用户已锁定的条目。
3. **养成式形象解锁**：每次画像丰富时，根据新发现的特征为卡通分身匹配 1~3 件具体装扮并给出好玩的解锁理由：
   - 视觉/美学控 → 解锁「美学贝雷帽」「设计预览画板」
   - 关注黄金/财经 → 解锁「黄金洞察小冠」「行情金表」「鎏金日出光环」
   - 深度 AI / 效率玩家 → 解锁「极客鸭舌帽」「圆框极客镜」「暖陶连帽卫衣」「星夜极客光环」
   - 办公治理与条理派 → 解锁「质感休闲西装」「多袋工装裤」「青岚禅意光环」
   - LBM 长期记忆 / 定时自动化 → 解锁「漂浮小葫芦精灵」「巡航小助手」「智能手环」
4. **可迁移分享**：把这套方法保持通用，任何人拿去用都能从零长出独一无二的个人卡通分身。`,
  },
  {
    id: 'office-file-organizer',
    name: '办公文件整理与目录规划',
    description: '扫描指定办公或个人目录，给出结构化一级/二级文件夹命名规范、分类建议与安全移动方案（只挪动不删除，由主人确认后执行）。',
    triggers: ['整理文件', '整理目录', '文件夹', '目录结构', '文件分类', '重命名', '桌面太乱', '资料整理'],
    body: `当用户希望整理电脑目录、规划文件夹命名或分类办公资料时，严格遵循以下原则：
1. **先诊断、绝不盲删**：默认只提出**移动与重命名**建议，严禁提出直接删除用户文件的危险操作；拿不准的旧版或草稿统一归入 \`99_归档与草稿/\`。
2. **推荐编号化清晰层级**：
   - 优先使用两位数字前缀（如 \`01_立项与合同/\`、\`02_周报与纪要/\`、\`03_方案与交付/\`、\`04_参考资料/\`、\`99_归档与草稿/\`），保证按名称排序永远整齐。
   - 推荐统一文件命名规范：\`YYYYMMDD_主题关键词_版本.扩展名\`。
3. **输出结构化指导**：
   - 先给出一张「推荐目录树 + 每个文件夹放什么」的简明清单；
   - 再给出一张「原文件名 → 建议归入路径 → 理由」的 Markdown 表格，方便用户一键确认移动或自己手动照做。`,
  },
  {
    id: 'travel-planner',
    name: '顺路旅行规划与地图导览',
    description: '规划城市自由行、周末短途游、查景点美食或路线耗时时，联动高德地图、实时天气与攻略，输出不走回头路的每日行程与避坑清单。',
    triggers: ['旅行', '旅游', '攻略', '行程', '去哪玩', '几天游', '路线', '怎么去', '高德', '附近美食', '自驾'],
    body: `当用户询问旅行规划、城市游玩攻略、两点通勤耗时或附近美食景点时：
1. **多源实查**：优先调用 \`weather\` 查目的地近期天气、调用 \`amap_maps\` 查真实景点/美食坐标与通勤耗时、必要时用 \`dsh_search\` 补全最新预约/避坑信息。
2. **顺路排程原则**：同一天的景点必须集中在相邻片区，明确写出两站之间的步行/地铁/打车耗时，避免折返跑。
3. **高可读输出**：按 **Day 1 / Day 2 / Day 3** 分块或表格列出时间、地点（附高德链接）、人均预算与一句避坑提醒，结尾用引用块列出穿衣/预约/交通注意事项。`,
  },
];

function sanitizeId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || `skill-${Date.now()}`;
}

function serializeSkillMd(skill: Omit<SkillDefinition, 'id' | 'filePath' | 'builtIn'>): string {
  const triggersLine = skill.triggers
    .map((t) => t.trim())
    .filter(Boolean)
    .join(', ');
  return [
    '---',
    `name: ${skill.name.trim()}`,
    `description: ${skill.description.trim()}`,
    `triggers: ${triggersLine}`,
    `enabled: ${skill.enabled ? 'true' : 'false'}`,
    '---',
    '',
    skill.body.trim(),
    '',
  ].join('\n');
}

function parseSkillMd(
  id: string,
  raw: string,
  filePath: string,
  builtIn: boolean,
): SkillDefinition {
  const normalized = raw.replace(/\r\n/g, '\n');
  let name = id;
  let description = '';
  let triggers: string[] = [];
  let enabled = true;
  let body = normalized.trim();

  const fmMatch = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (fmMatch) {
    const fm = fmMatch[1] ?? '';
    body = (fmMatch[2] ?? '').trim();
    for (const line of fm.split('\n')) {
      const m = line.match(/^([a-zA-Z_]+)\s*:\s*(.*)$/);
      if (!m) continue;
      const key = m[1]!.toLowerCase();
      const val = m[2]!.trim().replace(/^["']|["']$/g, '');
      if (key === 'name' && val) name = val;
      else if (key === 'description') description = val;
      else if (key === 'enabled') enabled = val.toLowerCase() !== 'false';
      else if (key === 'triggers') {
        triggers = val
          .replace(/^\[|\]$/g, '')
          .split(/[,，、|]+/)
          .map((s) => s.trim().replace(/^["']|["']$/g, ''))
          .filter(Boolean);
      }
    }
  }

  return {
    id,
    name,
    description,
    triggers,
    enabled,
    body,
    builtIn,
    filePath,
  };
}

export class SkillStore {
  readonly skillsDir: string;
  private skills: SkillDefinition[] = [];
  private readonly builtInIds = new Set(BUILTIN_SKILLS.map((b) => b.id));

  constructor(homeDir: string) {
    this.skillsDir = path.join(homeDir, 'skills');
  }

  /** Seed built-in life skills once per skill ID (never overwrites user edits or resurrects explicitly deleted ones). */
  async load(): Promise<SkillDefinition[]> {
    await fs.mkdir(this.skillsDir, { recursive: true });

    const markerFile = path.join(this.skillsDir, '.seeded-ids.json');
    let seededIds = new Set<string>();
    try {
      const raw = await fs.readFile(markerFile, 'utf8');
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) seededIds = new Set(arr.map(String));
    } catch {
      /* first run or upgrading from .seeded-v1 */
    }

    let changed = false;
    for (const seed of BUILTIN_SKILLS) {
      if (seededIds.has(seed.id)) continue;
      const dir = path.join(this.skillsDir, seed.id);
      const file = path.join(dir, 'SKILL.md');
      try {
        await fs.access(file);
      } catch {
        await fs.mkdir(dir, { recursive: true });
        const md = serializeSkillMd({
          name: seed.name,
          description: seed.description,
          triggers: seed.triggers,
          enabled: true,
          body: seed.body,
        });
        await fs.writeFile(file, md, 'utf8');
      }
      seededIds.add(seed.id);
      changed = true;
    }

    if (changed) {
      await fs.writeFile(markerFile, JSON.stringify([...seededIds], null, 2), 'utf8');
    }

    return this.reload();
  }

  async reload(): Promise<SkillDefinition[]> {
    const out: SkillDefinition[] = [];
    try {
      const entries = await fs.readdir(this.skillsDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        const filePath = path.join(this.skillsDir, ent.name, 'SKILL.md');
        try {
          const raw = await fs.readFile(filePath, 'utf8');
          out.push(parseSkillMd(ent.name, raw, filePath, this.builtInIds.has(ent.name)));
        } catch {
          /* skip dirs without SKILL.md */
        }
      }
    } catch {
      /* ignore */
    }
    out.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    this.skills = out;
    return out;
  }

  list(): SkillDefinition[] {
    return this.skills;
  }

  async save(input: {
    id?: string;
    name: string;
    description: string;
    triggers: string[];
    enabled: boolean;
    body: string;
  }): Promise<SkillDefinition> {
    const id = sanitizeId(input.id || input.name);
    const dir = path.join(this.skillsDir, id);
    await fs.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, 'SKILL.md');
    const content = serializeSkillMd({
      name: input.name || id,
      description: input.description || '',
      triggers: input.triggers ?? [],
      enabled: input.enabled ?? true,
      body: input.body || '',
    });
    await fs.writeFile(filePath, content, 'utf8');
    await this.reload();
    return this.skills.find((s) => s.id === id) ?? parseSkillMd(id, content, filePath, this.builtInIds.has(id));
  }

  async remove(id: string): Promise<boolean> {
    const safe = sanitizeId(id);
    const dir = path.join(this.skillsDir, safe);
    try {
      await fs.rm(dir, { recursive: true, force: true });
      await this.reload();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Build the Skills section injected into Agent's system prompt:
   * - Compact catalog of all enabled skills
   * - Full workflow instructions of any skill whose triggers match the current utterance
   */
  buildPromptBlock(utterance: string): { block: string; matched: SkillDefinition[] } {
    const enabled = this.skills.filter((s) => s.enabled);
    if (enabled.length === 0) return { block: '', matched: [] };

    const lower = utterance.toLowerCase();
    const matched = enabled.filter((s) =>
      s.triggers.some((t) => t && lower.includes(t.toLowerCase())),
    );

    const lines: string[] = [];
    lines.push('## 已装配的生活技能包（SKILL.md）');
    for (const s of enabled) {
      lines.push(`- **${s.name}**（${s.id}）：${s.description}`);
    }

    if (matched.length > 0) {
      lines.push('\n### 当前问题已触发以下专项技能，请优先遵循其执行与排版规范：');
      for (const s of matched.slice(0, 2)) {
        lines.push(`\n#### 技能：${s.name}\n${s.body}`);
      }
    }

    return { block: lines.join('\n'), matched };
  }
}
