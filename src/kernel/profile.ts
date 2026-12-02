/**
 * Master Persona & Evolving Cartoon Avatar Engine (`~/.xiaohulu/profile.json`).
 *
 * Powers Xiaohulu's continuous "know-me-better" evolution loop:
 * - Aggregates LBM memories, sticky notes, saved WeChat articles, and MemoryStore entries.
 * - Distills structured user traits, interest weights, and unlocks composable cartoon avatar gear
 *   (hats, glasses, tops, bottoms, wristbands/accessories, desktop pets, auras).
 * - Injects a concise, owner-controllable persona brief into Agent's system prompt.
 * - Respects owner-locked traits so AI updates enrich without ever overwriting explicit preferences.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { LLMClient } from './llm.js';

export type GearSlot = 'aura' | 'hat' | 'glasses' | 'top' | 'bottom' | 'accessory' | 'pet';

export interface GearCatalogItem {
  slot: GearSlot;
  id: string;
  label: string;
  vibe: string;
}

export const AVATAR_CATALOG: GearCatalogItem[] = [
  // Auras
  { slot: 'aura', id: 'warm-sand', label: '暖砂晨光', vibe: '极简温润的桌面默认光环' },
  { slot: 'aura', id: 'golden-sunrise', label: '鎏金日出', vibe: '关注黄金与宏观趋势的决策气场' },
  { slot: 'aura', id: 'cyber-indigo', label: '星夜极客', vibe: '深度折腾 AI 与工具链的灵感场' },
  { slot: 'aura', id: 'jade-mist', label: '青岚禅意', vibe: '条理清晰、井然有序的专注心流' },

  // Hats
  { slot: 'hat', id: 'none', label: '清爽短发', vibe: '自然利落，轻装上阵' },
  { slot: 'hat', id: 'beanie', label: '探索者毛线帽', vibe: '对新事物保持好奇的日常探索' },
  { slot: 'hat', id: 'cap', label: '极客鸭舌帽', vibe: '追求极速与轻量效率的实干派' },
  { slot: 'hat', id: 'beret', label: '美学贝雷帽', vibe: '讲究视觉美感与所见即所得' },
  { slot: 'hat', id: 'headphones', label: '沉浸降噪耳机', vibe: '屏蔽噪音、专注深度思考' },
  { slot: 'hat', id: 'crown', label: '黄金洞察小冠', vibe: '敏锐盯盘与关键节点决策' },

  // Glasses
  { slot: 'glasses', id: 'none', label: '无镜片', vibe: '原生态清爽视野' },
  { slot: 'glasses', id: 'round-tech', label: '圆框极客镜', vibe: '理性剖析与结构化拆解' },
  { slot: 'glasses', id: 'sleek-shades', label: '酷感墨镜', vibe: '果断干脆、不废话的审美态度' },
  { slot: 'glasses', id: 'monocle', label: '数据洞察镜', vibe: '追根溯源、看重真实证据' },

  // Tops
  { slot: 'top', id: 'tee', label: '极简纯白T', vibe: '干净纯粹、零多余装饰' },
  { slot: 'top', id: 'hoodie', label: '暖陶连帽卫衣', vibe: '亲切松弛又充满创造力' },
  { slot: 'top', id: 'jacket', label: '机能冲锋衣', vibe: '多工具协同的全能行动力' },
  { slot: 'top', id: 'blazer', label: '质感休闲西装', vibe: '高效办公与结构化治理' },

  // Bottoms
  { slot: 'bottom', id: 'jeans', label: '经典牛仔裤', vibe: '百搭耐看的生活常态' },
  { slot: 'bottom', id: 'cargo', label: '多袋工装裤', vibe: '随手收纳灵感、文件与工具' },
  { slot: 'bottom', id: 'slacks', label: '利落垂感西裤', vibe: '清晰克制的职场节奏' },
  { slot: 'bottom', id: 'joggers', label: '松弛居家裤', vibe: '自在惬意的生活陪伴' },

  // Accessories (hand / wrist / charm)
  { slot: 'accessory', id: 'none', label: '空手轻装', vibe: '随时准备出发' },
  { slot: 'accessory', id: 'smartband', label: '智能手环', vibe: '规律节律与定时习惯养成' },
  { slot: 'accessory', id: 'gold-watch', label: '行情金表', vibe: '关心金价脉搏与关键时间窗' },
  { slot: 'accessory', id: 'coffee-cup', label: '手捧冰拿铁', vibe: '深度阅读与高频提问的提神搭档' },
  { slot: 'accessory', id: 'gourd-charm', label: '琉璃葫芦挂坠', vibe: '小葫芦深度共创专属信物' },
  { slot: 'accessory', id: 'tablet', label: '设计预览画板', vibe: '坚持效果图先行、视觉控必备' },

  // Desktop Pets
  { slot: 'pet', id: 'none', label: '暂无跟班', vibe: '等待继续互动解锁' },
  { slot: 'pet', id: 'gourd-spirit', label: '漂浮小葫芦精灵', vibe: '打通 LBM 外挂记忆后苏醒的记忆守护灵' },
  { slot: 'pet', id: 'cat', label: '桌面橘猫', vibe: '治愈陪伴日常琐事与慢阅读' },
  { slot: 'pet', id: 'bot', label: '巡航小助手', vibe: '定时自动值守、替你搜集情报' },
];

export interface ProfileTrait {
  id: string;
  text: string;
  category: 'style' | 'habit' | 'goal' | 'avoid';
  locked?: boolean;
  addedAt: string;
}

export interface InterestItem {
  topic: string;
  weight: number;
}

export interface UnlockedGear {
  slot: GearSlot;
  id: string;
  reason: string;
  unlockedAt: string;
}

export interface ProfileHistoryEntry {
  version: number;
  at: string;
  trigger: 'init' | 'manual' | 'auto-18:00';
  summary: string;
  newlyUnlocked: string[];
}

export type AvatarStyle = 'avataaars' | 'pixel-art' | 'notionists' | 'adventurer';

export interface AvatarConfig {
  style?: AvatarStyle;
  seed?: string;
  aura: string;
  hat: string;
  glasses: string;
  top: string;
  bottom: string;
  accessory: string;
  pet: string;
  mood: 'happy' | 'focused' | 'curious' | 'chill';
}

export interface MasterProfile {
  version: number;
  level: number;
  stageLabel: string;
  nickname: string;
  title: string;
  summary: string;
  traits: ProfileTrait[];
  interests: InterestItem[];
  avatar: AvatarConfig;
  unlockedGear: UnlockedGear[];
  history: ProfileHistoryEntry[];
  autoUpdateEnabled: boolean;
  autoUpdateHour: number;
  lastAutoUpdateDate?: string;
  updatedAt: string;
}

function computeLevel(unlockedCount: number, version: number): { level: number; stageLabel: string } {
  const score = unlockedCount + Math.min(10, version);
  if (score >= 16) return { level: 5, stageLabel: '灵魂镜像' };
  if (score >= 12) return { level: 4, stageLabel: '默契知己' };
  if (score >= 8) return { level: 3, stageLabel: '贴心搭档' };
  if (score >= 5) return { level: 2, stageLabel: '日渐熟络' };
  return { level: 1, stageLabel: '初遇萌芽' };
}

function nowIso(): string {
  return new Date().toISOString();
}

function createStarterProfile(): MasterProfile {
  const ts = nowIso();
  return {
    version: 1,
    level: 1,
    stageLabel: '初遇萌芽',
    nickname: '主人',
    title: '正在相识中的新搭档',
    summary: '刚刚与小葫芦建立连接。随着你的日常提问、便签记录、公众号阅读与目录整理，每天 18:00 会自动为你丰富画像并解锁专属形象装扮。',
    traits: [
      {
        id: 'tr_seed_1',
        text: '回答偏好结论先行、高扫读性排版，避免大段文字墙',
        category: 'style',
        locked: false,
        addedAt: ts,
      },
    ],
    interests: [
      { topic: '效率与个人工具', weight: 65 },
      { topic: '日常资讯与生活决策', weight: 55 },
    ],
    avatar: {
      style: 'avataaars',
      seed: 'xiaohulu-master',
      aura: 'warm-sand',
      hat: 'none',
      glasses: 'none',
      top: 'tee',
      bottom: 'jeans',
      accessory: 'gourd-charm',
      pet: 'none',
      mood: 'happy',
    },
    unlockedGear: [
      { slot: 'aura', id: 'warm-sand', reason: '初次相遇默认光环', unlockedAt: ts },
      { slot: 'hat', id: 'none', reason: '初始清爽造型', unlockedAt: ts },
      { slot: 'glasses', id: 'none', reason: '初始默认', unlockedAt: ts },
      { slot: 'top', id: 'tee', reason: '极简百搭入门白T', unlockedAt: ts },
      { slot: 'bottom', id: 'jeans', reason: '经典百搭牛仔裤', unlockedAt: ts },
      { slot: 'accessory', id: 'gourd-charm', reason: '绑定小葫芦专属琉璃挂坠', unlockedAt: ts },
      { slot: 'pet', id: 'none', reason: '继续互动即可召唤小跟班', unlockedAt: ts },
    ],
    history: [
      {
        version: 1,
        at: ts,
        trigger: 'init',
        summary: '初始化数字分身，等待首轮真实对话与 LBM 记忆提炼',
        newlyUnlocked: ['琉璃葫芦挂坠'],
      },
    ],
    autoUpdateEnabled: true,
    autoUpdateHour: 18,
    updatedAt: ts,
  };
}

function findCatalogLabel(slot: GearSlot, id: string): string {
  return AVATAR_CATALOG.find((g) => g.slot === slot && g.id === id)?.label ?? id;
}

function validGearId(slot: GearSlot, id: unknown, fallback: string): string {
  if (typeof id !== 'string') return fallback;
  return AVATAR_CATALOG.some((g) => g.slot === slot && g.id === id) ? id : fallback;
}

export interface EvolveInput {
  llm: LLMClient | null;
  trigger: 'init' | 'manual' | 'auto-18:00';
  memoryLines: string[];
  noteSnippets: string[];
  wechatTitles: string[];
  lbmSummary: string;
  lbmSnippets: string[];
  skillPrompt?: string;
}

export class ProfileStore {
  private readonly file: string;
  private profile: MasterProfile = createStarterProfile();

  constructor(homeDir: string) {
    this.file = path.join(homeDir, 'profile.json');
  }

  async load(): Promise<MasterProfile> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<MasterProfile>;
      if (parsed && typeof parsed === 'object' && parsed.avatar) {
        const starter = createStarterProfile();
        this.profile = {
          ...starter,
          ...parsed,
          avatar: { ...starter.avatar, ...parsed.avatar },
          traits: Array.isArray(parsed.traits) ? parsed.traits : starter.traits,
          interests: Array.isArray(parsed.interests) ? parsed.interests : starter.interests,
          unlockedGear: Array.isArray(parsed.unlockedGear) ? parsed.unlockedGear : starter.unlockedGear,
          history: Array.isArray(parsed.history) ? parsed.history : starter.history,
        };
        const lvl = computeLevel(this.profile.unlockedGear.length, this.profile.version);
        this.profile.level = lvl.level;
        this.profile.stageLabel = lvl.stageLabel;
        return this.profile;
      }
    } catch {
      /* seed on first launch */
    }
    this.profile = createStarterProfile();
    await this.save();
    return this.profile;
  }

  async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(this.profile, null, 2), 'utf8');
  }

  get(): MasterProfile {
    return this.profile;
  }

  /** Compact persona snippet injected into Agent's system prompt so every reply feels personalized. */
  buildPromptSnippet(): string {
    const p = this.profile;
    if (!p) return '';
    const lines: string[] = [];
    lines.push(`- 画像定位（Lv.${p.level} ${p.stageLabel}）：${p.title}`);
    if (p.summary) lines.push(`- 概述：${p.summary}`);
    if (p.interests.length > 0) {
      lines.push(
        `- 重点关注：${p.interests
          .slice(0, 4)
          .map((i) => `${i.topic}(${i.weight}%)`)
          .join('、')}`,
      );
    }
    const lockedOrTop = [...p.traits]
      .sort((a, b) => Number(!!b.locked) - Number(!!a.locked))
      .slice(0, 5);
    if (lockedOrTop.length > 0) {
      lines.push('- 主人偏好与习惯：');
      for (const t of lockedOrTop) {
        lines.push(`  · ${t.locked ? '[已锁定] ' : ''}${t.text}`);
      }
    }
    return lines.join('\n');
  }

  /** Direct user edit: equip gear, edit title/summary/traits, toggle auto-update. */
  async patch(update: {
    nickname?: string;
    title?: string;
    summary?: string;
    traits?: ProfileTrait[];
    interests?: InterestItem[];
    avatar?: Partial<AvatarConfig>;
    autoUpdateEnabled?: boolean;
    autoUpdateHour?: number;
  }): Promise<MasterProfile> {
    const p = this.profile;
    if (typeof update.nickname === 'string') p.nickname = update.nickname.trim() || p.nickname;
    if (typeof update.title === 'string') p.title = update.title.trim() || p.title;
    if (typeof update.summary === 'string') p.summary = update.summary.trim();
    if (Array.isArray(update.traits)) p.traits = update.traits;
    if (Array.isArray(update.interests)) p.interests = update.interests;
    if (typeof update.autoUpdateEnabled === 'boolean') p.autoUpdateEnabled = update.autoUpdateEnabled;
    if (typeof update.autoUpdateHour === 'number' && update.autoUpdateHour >= 0 && update.autoUpdateHour <= 23) {
      p.autoUpdateHour = Math.floor(update.autoUpdateHour);
    }
    if (update.avatar) {
      const slots: GearSlot[] = ['aura', 'hat', 'glasses', 'top', 'bottom', 'accessory', 'pet'];
      for (const s of slots) {
        if (update.avatar[s] !== undefined) {
          p.avatar[s] = validGearId(s, update.avatar[s], p.avatar[s]);
        }
      }
      if (update.avatar.mood && ['happy', 'focused', 'curious', 'chill'].includes(update.avatar.mood)) {
        p.avatar.mood = update.avatar.mood;
      }
      if (
        update.avatar.style &&
        ['avataaars', 'pixel-art', 'notionists', 'adventurer'].includes(update.avatar.style)
      ) {
        p.avatar.style = update.avatar.style;
      }
      if (typeof update.avatar.seed === 'string' && update.avatar.seed.trim()) {
        p.avatar.seed = update.avatar.seed.trim().slice(0, 48);
      }
    }
    p.updatedAt = nowIso();
    await this.save();
    return p;
  }

  /**
   * Run an AI persona evolution pass (triggered manually or automatically at 18:00 daily).
   * Synthesizes real LBM/notes/WeChat/memory evidence, preserves locked traits, and unlocks new avatar gear!
   */
  async evolve(input: EvolveInput): Promise<{ profile: MasterProfile; newlyUnlocked: string[]; note: string }> {
    const cur = this.profile;
    const ts = nowIso();
    const todayStr = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD in local timezone

    if (!input.llm) {
      return { profile: cur, newlyUnlocked: [], note: '尚未配置 AI 模型，暂无法自动提炼画像' };
    }

    const unlockedSet = new Set(cur.unlockedGear.map((g) => `${g.slot}:${g.id}`));
    const lockedCatalog = AVATAR_CATALOG.filter((g) => !unlockedSet.has(`${g.slot}:${g.id}`));

    const evidenceSections: string[] = [];
    if (input.lbmSummary) evidenceSections.push(`【LBM 记忆总览】\n${input.lbmSummary}`);
    if (input.lbmSnippets.length) {
      evidenceSections.push(`【LBM 历史对话与记忆摘录】\n${input.lbmSnippets.slice(0, 24).join('\n')}`);
    }
    if (input.memoryLines.length) {
      evidenceSections.push(`【内核四轨记忆】\n${input.memoryLines.slice(0, 16).join('\n')}`);
    }
    if (input.noteSnippets.length) {
      evidenceSections.push(`【主人桌面便签】\n${input.noteSnippets.slice(0, 10).join('\n')}`);
    }
    if (input.wechatTitles.length) {
      evidenceSections.push(`【近期阅读的微信公众号】\n${input.wechatTitles.slice(0, 12).join('\n')}`);
    }

    const lockedTraits = cur.traits.filter((t) => t.locked);

    const systemMsg = `你是小葫芦的「主人画像与数字分身成长引擎」。
${input.skillPrompt ? `\n参考技能规范：\n${input.skillPrompt}\n` : ''}
任务：根据主人的真实互动证据，增量提炼并丰富主人的结构化画像，同时为他的卡通数字分身解锁 1~3 件贴合其性格/兴趣的新装扮（衣服、裤子、帽子、眼镜、手环配饰、桌面小跟班或光环）！

严格输出纯 JSON（不要 markdown 代码块、不要多余解释），字段结构：
{
  "title": "10~18字凝练称谓（如：极简美学派 AI 探索者）",
  "summary": "2~3句温暖真诚的画像综述，基于真实证据不瞎编",
  "mood": "happy | focused | curious | chill",
  "interests": [
    { "topic": "领域名", "weight": 85 }
  ],
  "traits": [
    { "text": "具体习惯/偏好/目标/禁忌（一句话）", "category": "style | habit | goal | avoid" }
  ],
  "unlocks": [
    { "slot": "hat | glasses | top | bottom | accessory | pet | aura", "id": "必须严格选自下方未解锁清单", "reason": "结合主人真实行为的一句好玩解锁理由（20字内）" }
  ],
  "changeNote": "本次画像新增或丰富了哪两点（一句话）"
}

可选的【尚未解锁装扮清单】（每次最多挑 2~3 件最贴合当前证据的解锁，没证据别硬凑）：
${lockedCatalog.map((g) => `- ${g.slot}:${g.id}（${g.label}：${g.vibe}）`).join('\n') || '（全部装扮均已解锁！）'}`;

    const userMsg = `当前已有画像（v${cur.version}）：
标题：${cur.title}
综述：${cur.summary}
已锁定核心特征（必须原样保留，不可删改）：
${lockedTraits.map((t) => `- [${t.category}] ${t.text}`).join('\n') || '（暂无）'}

最新互动与记忆证据：
${evidenceSections.join('\n\n') || '（暂无新增数据，请温和微调）'}`;

    const res = await input.llm.chat(
      [
        { role: 'system', content: systemMsg },
        { role: 'user', content: userMsg },
      ],
      { temperature: 0.45, maxTokens: 1200 },
    );

    const rawText = res.content.trim();
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('模型未返回有效画像 JSON');
    }
    const parsed = JSON.parse(jsonMatch[0]) as {
      title?: string;
      summary?: string;
      mood?: AvatarConfig['mood'];
      interests?: Array<{ topic?: string; weight?: number }>;
      traits?: Array<{ text?: string; category?: ProfileTrait['category'] }>;
      unlocks?: Array<{ slot?: GearSlot; id?: string; reason?: string }>;
      changeNote?: string;
    };

    const nextTraits: ProfileTrait[] = [...lockedTraits];
    const seenTraitText = new Set(nextTraits.map((t) => t.text.toLowerCase()));
    for (const t of parsed.traits ?? []) {
      const txt = (t.text ?? '').trim();
      if (!txt || seenTraitText.has(txt.toLowerCase())) continue;
      seenTraitText.add(txt.toLowerCase());
      nextTraits.push({
        id: `tr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        text: txt,
        category: ['style', 'habit', 'goal', 'avoid'].includes(String(t.category))
          ? (t.category as ProfileTrait['category'])
          : 'habit',
        locked: false,
        addedAt: ts,
      });
    }

    const nextInterests: InterestItem[] = (parsed.interests ?? [])
      .filter((i) => i.topic && String(i.topic).trim())
      .slice(0, 6)
      .map((i) => ({
        topic: String(i.topic).trim().slice(0, 18),
        weight: Math.max(15, Math.min(100, Math.round(Number(i.weight) || 60))),
      }));

    const newlyUnlockedLabels: string[] = [];
    const nextUnlocked = [...cur.unlockedGear];
    const nextAvatar: AvatarConfig = { ...cur.avatar };

    for (const u of (parsed.unlocks ?? []).slice(0, 3)) {
      if (!u.slot || !u.id) continue;
      const valid = AVATAR_CATALOG.find((g) => g.slot === u.slot && g.id === u.id);
      if (!valid) continue;
      const key = `${valid.slot}:${valid.id}`;
      if (!unlockedSet.has(key)) {
        unlockedSet.add(key);
        nextUnlocked.push({
          slot: valid.slot,
          id: valid.id,
          reason: (u.reason || valid.vibe).trim().slice(0, 60),
          unlockedAt: ts,
        });
        newlyUnlockedLabels.push(findCatalogLabel(valid.slot, valid.id));
      }
      // Auto-equip the newly unlocked item so the owner sees their avatar visibly grow!
      nextAvatar[valid.slot] = valid.id;
    }

    if (parsed.mood && ['happy', 'focused', 'curious', 'chill'].includes(parsed.mood)) {
      nextAvatar.mood = parsed.mood;
    }

    const nextVersion = cur.version + 1;
    const lvl = computeLevel(nextUnlocked.length, nextVersion);
    const changeNote = (parsed.changeNote || '结合近期记忆完成了画像增量更新').trim();

    this.profile = {
      ...cur,
      version: nextVersion,
      level: lvl.level,
      stageLabel: lvl.stageLabel,
      title: parsed.title?.trim() || cur.title,
      summary: parsed.summary?.trim() || cur.summary,
      traits: nextTraits.slice(0, 12),
      interests: nextInterests.length > 0 ? nextInterests : cur.interests,
      avatar: nextAvatar,
      unlockedGear: nextUnlocked,
      history: [
        {
          version: nextVersion,
          at: ts,
          trigger: input.trigger,
          summary: changeNote,
          newlyUnlocked: newlyUnlockedLabels,
        },
        ...cur.history,
      ].slice(0, 20),
      lastAutoUpdateDate: input.trigger === 'auto-18:00' ? todayStr : cur.lastAutoUpdateDate,
      updatedAt: ts,
    };

    await this.save();
    return {
      profile: this.profile,
      newlyUnlocked: newlyUnlockedLabels,
      note: changeNote,
    };
  }
}
