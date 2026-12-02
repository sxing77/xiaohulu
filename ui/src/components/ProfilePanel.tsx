import { useEffect, useState } from 'react';
import {
  Check,
  Clock,
  Dices,
  Loader2,
  Lock,
  LockOpen,
  Plus,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import { PersonaAvatar } from './PersonaAvatar';
import {
  api,
  type AvatarConfig,
  type AvatarStyle,
  type GearCatalogItem,
  type GearSlot,
  type MasterProfile,
  type ProfileTrait,
} from '../lib/api';

const AVATAR_STYLES: Array<{ id: AvatarStyle; label: string }> = [
  { id: 'avataaars', label: '潮玩卡通' },
  { id: 'pixel-art', label: '像素勇者' },
  { id: 'notionists', label: 'Notion 手绘' },
  { id: 'adventurer', label: '冒险家' },
];

const SLOT_LABELS: Array<{ slot: GearSlot; label: string }> = [
  { slot: 'hat', label: '帽子' },
  { slot: 'glasses', label: '眼镜' },
  { slot: 'top', label: '上衣' },
  { slot: 'bottom', label: '裤子' },
  { slot: 'accessory', label: '手环与配饰' },
  { slot: 'pet', label: '桌面小跟班' },
  { slot: 'aura', label: '专属光环' },
];

const MOODS: Array<{ id: AvatarConfig['mood']; label: string }> = [
  { id: 'happy', label: '开心' },
  { id: 'focused', label: '专注' },
  { id: 'curious', label: '好奇' },
  { id: 'chill', label: '松弛' },
];

const CAT_BADGE: Record<ProfileTrait['category'], { label: string; cls: string }> = {
  style: { label: '审美/排版', cls: 'bg-[#fff5eb] text-[#c2410c]' },
  habit: { label: '日常习惯', cls: 'bg-[#eff6ff] text-[#1d4ed8]' },
  goal: { label: '近期目标', cls: 'bg-emerald-50 text-emerald-700' },
  avoid: { label: '避坑禁忌', cls: 'bg-rose-50 text-rose-700' },
};

export function ProfilePanel({ onProfileUpdated }: { onProfileUpdated?: () => void }) {
  const [profile, setProfile] = useState<MasterProfile | null>(null);
  const [catalog, setCatalog] = useState<GearCatalogItem[]>([]);
  const [activeSlot, setActiveSlot] = useState<GearSlot>('hat');
  const [evolving, setEvolving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [banner, setBanner] = useState('');
  const [newTrait, setNewTrait] = useState('');
  const [newCat, setNewCat] = useState<ProfileTrait['category']>('style');

  const load = async () => {
    setLoadError('');
    try {
      const res = await api.getProfile();
      setProfile(res.profile);
      setCatalog(res.catalog);
    } catch (err) {
      setLoadError(`加载主人画像失败：${(err as Error).message}`);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleEvolve = async (trigger: 'init' | 'manual' = 'manual') => {
    setEvolving(true);
    setBanner('');
    try {
      const res = await api.evolveProfile(trigger);
      setProfile(res.profile);
      const unlockedMsg =
        res.newlyUnlocked.length > 0 ? ` 🎉 新解锁装扮：${res.newlyUnlocked.join('、')}` : '';
      setBanner(`画像已进化至 v${res.profile.version}（Lv.${res.profile.level} ${res.profile.stageLabel}）· ${res.note}${unlockedMsg}`);
      onProfileUpdated?.();
    } catch (err) {
      setBanner(`进化失败：${(err as Error).message}`);
    } finally {
      setEvolving(false);
    }
  };

  const equipGear = async (slot: GearSlot, id: string) => {
    if (!profile) return;
    const res = await api.patchProfile({ avatar: { [slot]: id } });
    setProfile(res.profile);
  };

  const setMood = async (mood: AvatarConfig['mood']) => {
    if (!profile) return;
    const res = await api.patchProfile({ avatar: { mood } });
    setProfile(res.profile);
  };

  const setStyle = async (style: AvatarStyle) => {
    if (!profile) return;
    const res = await api.patchProfile({ avatar: { style } });
    setProfile(res.profile);
  };

  const randomizeFace = async () => {
    if (!profile) return;
    const seed = `xh-${Math.random().toString(36).slice(2, 8)}`;
    const res = await api.patchProfile({ avatar: { seed } });
    setProfile(res.profile);
  };

  const toggleAutoUpdate = async () => {
    if (!profile) return;
    const res = await api.patchProfile({ autoUpdateEnabled: !profile.autoUpdateEnabled });
    setProfile(res.profile);
  };

  const toggleLockTrait = async (id: string) => {
    if (!profile) return;
    const next = profile.traits.map((t) => (t.id === id ? { ...t, locked: !t.locked } : t));
    const res = await api.patchProfile({ traits: next });
    setProfile(res.profile);
  };

  const removeTrait = async (id: string) => {
    if (!profile) return;
    const next = profile.traits.filter((t) => t.id !== id);
    const res = await api.patchProfile({ traits: next });
    setProfile(res.profile);
  };

  const addManualTrait = async () => {
    if (!profile || !newTrait.trim()) return;
    const next: ProfileTrait[] = [
      {
        id: `tr_${Date.now().toString(36)}`,
        text: newTrait.trim(),
        category: newCat,
        locked: true,
        addedAt: new Date().toISOString(),
      },
      ...profile.traits,
    ];
    setNewTrait('');
    const res = await api.patchProfile({ traits: next });
    setProfile(res.profile);
  };

  if (!profile) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-xs text-[#6b7280] gap-3 p-6">
        {loadError ? (
          <>
            <div className="text-red-600 font-medium">{loadError}</div>
            <button
              type="button"
              onClick={() => void load()}
              className="px-3.5 py-1.5 rounded-xl bg-[#1f1b18] text-white text-xs font-semibold cursor-pointer"
            >
              重新加载
            </button>
          </>
        ) : (
          <div className="flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            加载主人画像…
          </div>
        )}
      </div>
    );
  }

  const unlockedMap = new Map(profile.unlockedGear.map((g) => [`${g.slot}:${g.id}`, g]));
  const slotItems = catalog.filter((g) => g.slot === activeSlot);

  return (
    <div className="flex-1 flex flex-col min-h-0 p-6 gap-4 overflow-y-auto">
      <header className="flex items-center justify-between pb-3 border-b border-[#eceef2] gap-3">
        <div>
          <h1 className="text-[17px] font-bold text-[#141416]">主人画像 &amp; 成长数字分身</h1>
          <p className="text-[12px] text-[#6b7280] mt-0.5">
            每晚 {profile.autoUpdateHour}:00 自动汇总 LBM 记忆、便签与阅读记录增量进化，持续解锁新衣帽配饰并反哺提问体验
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void toggleAutoUpdate()}
            className={`px-3 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 cursor-pointer ${
              profile.autoUpdateEnabled
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-[#f3f4f6] text-[#6b7280] border-[#e5e7eb]'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            每天 {profile.autoUpdateHour}:00 {profile.autoUpdateEnabled ? '自动进化中' : '已暂停'}
          </button>
          <button
            type="button"
            disabled={evolving}
            onClick={() => void handleEvolve('manual')}
            className="px-3.5 py-1.5 rounded-xl bg-[#d95d39] hover:bg-[#e56a46] disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            {evolving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
            {evolving ? '正在提炼画像…' : '立即进化画像'}
          </button>
        </div>
      </header>

      {banner && (
        <div className="px-3.5 py-2.5 rounded-xl bg-[#fff5eb] border border-[#fed7aa] text-xs text-[#9a3412] font-medium">
          {banner}
        </div>
      )}

      {/* Top Stage: Cartoon Avatar Studio + Persona Identity */}
      <div className="grid grid-cols-12 gap-4">
        {/* Left: Avatar Stage + Mood */}
        <div className="col-span-5 rounded-2xl border border-[#fed7aa] bg-gradient-to-b from-[#fffaf5] to-white p-4 flex flex-col items-center justify-between gap-3">
          <div className="w-full flex items-center justify-between text-[11px]">
            <span className="px-2.5 py-0.5 rounded-full bg-[#1f1b18] text-white font-semibold">
              Lv.{profile.level} · {profile.stageLabel}
            </span>
            <span className="text-[#6b7280] font-mono">
              已解锁 {profile.unlockedGear.length}/{catalog.length} 件
            </span>
          </div>

          {/* 4-Style DiceBear Switcher */}
          <div className="w-full flex items-center justify-center gap-1 flex-wrap">
            {AVATAR_STYLES.map((st) => {
              const active = (profile.avatar.style ?? 'avataaars') === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => void setStyle(st.id)}
                  className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#d95d39] text-white'
                      : 'bg-white border border-[#e5e7eb] text-[#525866] hover:border-[#fed7aa]'
                  }`}
                >
                  {st.label}
                </button>
              );
            })}
          </div>

          <PersonaAvatar avatar={profile.avatar} size={186} />

          <div className="w-full flex items-center justify-center gap-1.5 flex-wrap">
            {MOODS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => void setMood(m.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                  profile.avatar.mood === m.id
                    ? 'bg-[#1f1b18] text-white'
                    : 'bg-[#f3f4f6] text-[#525866] hover:bg-[#e5e7eb]'
                }`}
              >
                {m.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void randomizeFace()}
              className="px-2 py-1 rounded-lg bg-[#fff5eb] hover:bg-[#ffead6] text-[#c2410c] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
              title="随机换一个基础脸型/发型基底"
            >
              <Dices className="w-3 h-3" />
              换脸型
            </button>
          </div>
        </div>

        {/* Right: Persona Summary + Wardrobe Switcher */}
        <div className="col-span-7 flex flex-col gap-3">
          <div className="rounded-2xl border border-[#e6e8ed] bg-white p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[15px] font-bold text-[#141416]">{profile.title}</div>
              <span className="text-[10.5px] font-mono text-[#6b7280]">
                v{profile.version} · {new Date(profile.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
            <p className="text-[12.5px] text-[#4b5563] leading-relaxed">{profile.summary}</p>
          </div>

          {/* Interactive Wardrobe */}
          <div className="rounded-2xl border border-[#e6e8ed] bg-[#fcfcfd] p-3.5 space-y-2.5 flex-1">
            <div className="flex items-center justify-between">
              <div className="text-xs font-bold text-[#141416] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[#d95d39]" />
                数字分身衣橱（进化自动解锁 · 点击自由换装）
              </div>
            </div>

            <div className="flex flex-wrap gap-1">
              {SLOT_LABELS.map((s) => (
                <button
                  key={s.slot}
                  type="button"
                  onClick={() => setActiveSlot(s.slot)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer ${
                    activeSlot === s.slot
                      ? 'bg-[#d95d39] text-white'
                      : 'bg-white border border-[#e5e7eb] text-[#525866] hover:bg-[#f3f4f6]'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2">
              {slotItems.map((item) => {
                const unlock = unlockedMap.get(`${item.slot}:${item.id}`);
                const equipped = profile.avatar[item.slot] === item.id;
                const unlocked = Boolean(unlock);
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={!unlocked}
                    onClick={() => void equipGear(item.slot, item.id)}
                    className={`text-left rounded-xl border p-2.5 transition-all ${
                      equipped
                        ? 'border-[#d95d39] bg-[#fff5eb] cursor-pointer'
                        : unlocked
                          ? 'border-[#e5e7eb] bg-white hover:border-[#fed7aa] cursor-pointer'
                          : 'border-dashed border-[#e5e7eb] bg-[#f7f8fa] opacity-60 cursor-not-allowed'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 text-[11.5px] font-semibold">
                      <span className={equipped ? 'text-[#c2410c]' : 'text-[#141416]'}>{item.label}</span>
                      {equipped ? (
                        <Check className="w-3.5 h-3.5 text-[#d95d39]" />
                      ) : !unlocked ? (
                        <Lock className="w-3 h-3 text-[#9ca3af]" />
                      ) : null}
                    </div>
                    <div className="text-[10.5px] text-[#6b7280] mt-0.5 line-clamp-1">
                      {unlocked ? unlock!.reason : `未解锁 · ${item.vibe}`}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Grid: Interest Bars + Owner-Controlled Traits */}
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-5 rounded-2xl border border-[#e6e8ed] bg-white p-4 space-y-3">
          <div className="text-xs font-bold text-[#141416]">关注领域权重</div>
          <div className="space-y-2.5">
            {profile.interests.map((it) => (
              <div key={it.topic} className="space-y-1">
                <div className="flex justify-between text-[11.5px]">
                  <span className="font-medium text-[#374151]">{it.topic}</span>
                  <span className="font-mono text-[#6b7280] tnum">{it.weight}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-[#eef0f4] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#fbbf24] to-[#d95d39]"
                    style={{ width: `${Math.min(100, it.weight)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          {profile.history.length > 0 && (
            <div className="pt-2.5 border-t border-[#f1f3f5] space-y-1.5">
              <div className="text-[11px] font-bold text-[#525866]">成长演进记录</div>
              {profile.history.slice(0, 4).map((h) => (
                <div key={`${h.version}-${h.at}`} className="text-[11px] text-[#6b7280] leading-snug">
                  <span className="font-mono font-semibold text-[#141416]">v{h.version}</span> · {h.summary}
                  {h.newlyUnlocked.length > 0 && (
                    <span className="text-[#c2410c] font-medium">（+{h.newlyUnlocked.join('、')}）</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="col-span-7 rounded-2xl border border-[#e6e8ed] bg-white p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold text-[#141416]">
              偏好与认知标签（点 🔒 锁定后，AI 定时更新不会覆盖）
            </div>
            <span className="text-[10.5px] text-[#6b7280]">{profile.traits.length} 条</span>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void addManualTrait();
            }}
            className="flex gap-1.5"
          >
            <select
              value={newCat}
              onChange={(e) => setNewCat(e.target.value as ProfileTrait['category'])}
              className="rounded-lg border border-[#d6dae1] bg-[#fafbfc] px-2 py-1.5 text-[11px] outline-none"
            >
              <option value="style">审美/排版</option>
              <option value="habit">日常习惯</option>
              <option value="goal">近期目标</option>
              <option value="avoid">避坑禁忌</option>
            </select>
            <input
              type="text"
              value={newTrait}
              onChange={(e) => setNewTrait(e.target.value)}
              placeholder="手动补充一条关于我的偏好（自动锁定）…"
              className="flex-1 rounded-lg border border-[#d6dae1] px-2.5 py-1.5 text-xs outline-none focus:border-[#d95d39]"
            />
            <button
              type="submit"
              className="px-3 py-1.5 rounded-lg bg-[#1f1b18] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              添加
            </button>
          </form>

          <div className="space-y-1.5 max-h-[220px] overflow-y-auto pr-1">
            {profile.traits.map((t) => {
              const badge = CAT_BADGE[t.category] ?? CAT_BADGE.habit;
              return (
                <div
                  key={t.id}
                  className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 text-xs ${
                    t.locked ? 'border-[#fed7aa] bg-[#fffaf5]' : 'border-[#eceef2] bg-[#fafbfc]'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium shrink-0 ${badge.cls}`}>
                      {badge.label}
                    </span>
                    <span className="text-[#27272a] leading-snug">{t.text}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => void toggleLockTrait(t.id)}
                      className={`p-1 rounded hover:bg-black/5 cursor-pointer ${
                        t.locked ? 'text-[#d95d39]' : 'text-[#9ca3af]'
                      }`}
                      title={t.locked ? '已锁定（点击解锁）' : '点击锁定此条目'}
                    >
                      {t.locked ? <Lock className="w-3.5 h-3.5" /> : <LockOpen className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeTrait(t.id)}
                      className="p-1 rounded hover:bg-red-50 text-[#9ca3af] hover:text-red-600 cursor-pointer"
                      title="删除"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
