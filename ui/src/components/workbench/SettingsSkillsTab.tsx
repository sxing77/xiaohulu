import { useState } from 'react';
import {
  ArrowLeft,
  Check,
  FolderOpen,
  Loader2,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api, type SkillItem } from '../../lib/api';

export interface SettingsSkillsTabProps {
  skills: SkillItem[];
  skillsDir: string;
  onSkillsChange: (skills: SkillItem[]) => void;
  onDataChanged: () => void | Promise<void>;
}

interface SkillDraft {
  id?: string;
  name: string;
  description: string;
  triggersText: string;
  enabled: boolean;
  body: string;
}

const DEFAULT_SKILL_BODY =
  '当用户提到相关问题时：\n1. 先调用必要工具查实时数据。\n2. 用清晰的要点或对比表格输出结论。';

export function SettingsSkillsTab({
  skills,
  skillsDir,
  onSkillsChange,
  onDataChanged,
}: SettingsSkillsTabProps) {
  const [editingSkill, setEditingSkill] = useState<SkillDraft | null>(null);
  const [savingSkill, setSavingSkill] = useState(false);
  const [skillMsg, setSkillMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const flashSkill = (ok: boolean, text: string) => {
    setSkillMsg({ ok, text });
    window.setTimeout(() => setSkillMsg((c) => (c?.text === text ? null : c)), 3000);
  };

  const openNewSkillSubpage = () => {
    setSkillMsg(null);
    setEditingSkill({
      name: '',
      description: '',
      triggersText: '',
      enabled: true,
      body: DEFAULT_SKILL_BODY,
    });
  };

  const openEditSkillSubpage = (sk: SkillItem) => {
    setSkillMsg(null);
    setEditingSkill({
      id: sk.id,
      name: sk.name,
      description: sk.description,
      triggersText: sk.triggers.join(', '),
      enabled: sk.enabled,
      body: sk.body,
    });
  };

  const toggleSkillEnabled = async (sk: SkillItem) => {
    try {
      const res = await api.saveSkill({
        id: sk.id,
        name: sk.name,
        description: sk.description,
        triggers: sk.triggers,
        enabled: !sk.enabled,
        body: sk.body,
      });
      onSkillsChange(res.skills);
      await onDataChanged();
      flashSkill(true, `已${!sk.enabled ? '启用' : '暂停'}技能「${sk.name}」`);
    } catch (err) {
      flashSkill(false, `操作失败：${(err as Error).message}`);
    }
  };

  const saveSkillDraft = async () => {
    if (!editingSkill || !editingSkill.name.trim()) return;
    setSavingSkill(true);
    setSkillMsg(null);
    try {
      const triggers = editingSkill.triggersText
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.saveSkill({
        id: editingSkill.id,
        name: editingSkill.name.trim(),
        description: editingSkill.description.trim(),
        triggers,
        enabled: editingSkill.enabled,
        body: editingSkill.body.trim(),
      });
      onSkillsChange(res.skills);
      setEditingSkill(null);
      await onDataChanged();
      flashSkill(true, `已保存技能「${res.skill.name}」并立即生效`);
    } catch (err) {
      flashSkill(false, `保存失败：${(err as Error).message}`);
    } finally {
      setSavingSkill(false);
    }
  };

  const deleteSkillItem = async (sk: SkillItem) => {
    try {
      const res = await api.deleteSkill(sk.id);
      onSkillsChange(res.skills);
      if (editingSkill?.id === sk.id) setEditingSkill(null);
      await onDataChanged();
      flashSkill(true, `已删除技能「${sk.name}」`);
    } catch (err) {
      flashSkill(false, `删除失败：${(err as Error).message}`);
    }
  };

  // ── Subpage Editor View ───────────────────────────────────────────────────
  if (editingSkill) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2.5 pb-3 border-b border-[#e2e5ec] flex-wrap">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setEditingSkill(null)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[7px] border border-[#e2e5ec] hover:border-[#cfd4df] bg-white hover:bg-[#eff1f5] text-[12px] font-medium text-[#161922] transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>返回列表</span>
            </button>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[#161922] truncate">
                {editingSkill.id ? `编辑生活技能：${editingSkill.name}` : '新建生活技能（自动生成 SKILL.md）'}
              </div>
              <div className="text-[11px] text-[#545b6b]">
                命中触发词时自动注入对应执行步骤与输出规范
              </div>
            </div>
          </div>

          <label className="inline-flex items-center gap-2 px-2.5 py-1 rounded-[7px] border border-[#e2e5ec] bg-[#f7f8fa] text-[12px] font-medium text-[#161922] cursor-pointer select-none shrink-0">
            <input
              type="checkbox"
              checked={editingSkill.enabled}
              onChange={(e) =>
                setEditingSkill((prev) => (prev ? { ...prev, enabled: e.target.checked } : prev))
              }
              className="w-3.5 h-3.5 accent-[#d95d39] rounded cursor-pointer"
            />
            <span>{editingSkill.enabled ? '保存后立即启用' : '保存为暂停状态'}</span>
          </label>
        </div>

        {skillMsg && (
          <div
            className={`px-3 py-2 rounded-[8px] border text-[12px] font-medium ${
              skillMsg.ok
                ? 'bg-[#1f7a53]/10 border-[#1f7a53]/25 text-[#1f7a53]'
                : 'bg-[#b4690e]/10 border-[#b4690e]/25 text-[#b4690e]'
            }`}
          >
            {skillMsg.text}
          </div>
        )}

        <div className="rounded-[10px] border border-[#e2e5ec] bg-[#f7f8fa] p-4 space-y-3.5 text-[12px]">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="min-w-0">
              <label className="text-[11px] font-medium text-[#545b6b] block mb-1">
                技能名称 <span className="text-[#d95d39]">*</span>
              </label>
              <input
                type="text"
                value={editingSkill.name}
                onChange={(e) =>
                  setEditingSkill((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                }
                placeholder="例如：租房避坑清单 / 旅行行程规划"
                className="w-full rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
              />
            </div>

            <div className="min-w-0">
              <label className="text-[11px] font-medium text-[#545b6b] block mb-1">
                触发关键词（逗号或空格分隔）
              </label>
              <input
                type="text"
                value={editingSkill.triggersText}
                onChange={(e) =>
                  setEditingSkill((prev) =>
                    prev ? { ...prev, triggersText: e.target.value } : prev,
                  )
                }
                placeholder="例如：租房, 看房, 搬家, 押金"
                className="w-full rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
              />
            </div>
          </div>

          <div>
            <label className="text-[11px] font-medium text-[#545b6b] block mb-1">一句话简介</label>
            <input
              type="text"
              value={editingSkill.description}
              onChange={(e) =>
                setEditingSkill((prev) => (prev ? { ...prev, description: e.target.value } : prev))
              }
              placeholder="这个技能在什么时候派上用场、会输出什么结构？"
              className="w-full rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
            />
          </div>

          <div>
            <label className="text-[11px] font-medium text-[#545b6b] block mb-1">
              执行步骤与输出规范（Markdown）
            </label>
            <textarea
              rows={9}
              value={editingSkill.body}
              onChange={(e) =>
                setEditingSkill((prev) => (prev ? { ...prev, body: e.target.value } : prev))
              }
              placeholder="输入具体的执行步骤、工具调用要求与输出模板…"
              className="w-full rounded-[8px] border border-[#e2e5ec] bg-white px-3 py-2 font-mono text-[11.5px] leading-relaxed text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39] resize-y"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setEditingSkill(null)}
              className="px-3 py-1.5 rounded-[7px] border border-[#e2e5ec] bg-white hover:bg-[#eff1f5] text-[12px] font-medium text-[#545b6b] hover:text-[#161922] cursor-pointer"
            >
              取消并返回
            </button>
            <button
              type="button"
              disabled={savingSkill || !editingSkill.name.trim()}
              onClick={() => void saveSkillDraft()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[7px] bg-[#d95d39] hover:bg-[#c54f2d] text-white text-[12px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              {savingSkill ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              <span>保存 SKILL.md</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Skills List View ──────────────────────────────────────────────────────
  const enabledCount = skills.filter((s) => s.enabled).length;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap pb-3 border-b border-[#e2e5ec]">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[13px] font-semibold text-[#161922]">生活技能包（SKILL.md）</span>
            <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#f7f8fa] border border-[#e2e5ec] text-[#545b6b] font-medium tnum">
              已启用 {enabledCount} / {skills.length}
            </span>
          </div>
          <p className="text-[11.5px] text-[#545b6b] mt-0.5 truncate" title={skillsDir || '~/.xiaohulu/skills'}>
            命中关键词自动注入工作流规范 · 目录：{' '}
            <span className="font-mono text-[#161922]">{skillsDir || '~/.xiaohulu/skills'}</span>
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {skillsDir && (
            <button
              type="button"
              onClick={() => void api.openExternal(skillsDir)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[7px] border border-[#e2e5ec] hover:border-[#cfd4df] bg-white hover:bg-[#eff1f5] text-[12px] font-medium text-[#161922] transition-colors cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5 text-[#545b6b]" />
              <span>打开技能目录</span>
            </button>
          )}

          <button
            type="button"
            onClick={openNewSkillSubpage}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[7px] bg-[#d95d39] hover:bg-[#c54f2d] text-white text-[12px] font-semibold transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建生活技能</span>
          </button>
        </div>
      </div>

      {skillMsg && (
        <div
          className={`px-3 py-2 rounded-[8px] border text-[12px] font-medium ${
            skillMsg.ok
              ? 'bg-[#1f7a53]/10 border-[#1f7a53]/25 text-[#1f7a53]'
              : 'bg-[#b4690e]/10 border-[#b4690e]/25 text-[#b4690e]'
          }`}
        >
          {skillMsg.text}
        </div>
      )}

      {skills.length === 0 ? (
        <div className="rounded-[10px] border border-dashed border-[#cfd4df] bg-[#f7f8fa] p-6 text-center space-y-2">
          <Sparkles className="w-5 h-5 text-[#d95d39] mx-auto" />
          <div className="text-[13px] font-medium text-[#161922]">暂无生活技能包</div>
          <p className="text-[11.5px] text-[#545b6b]">
            点击「新建生活技能」即可用自然语言编写专属工作流规范。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {skills.map((sk) => (
            <div
              key={sk.id}
              className={`rounded-[10px] border p-3.5 flex flex-col justify-between gap-3 transition-colors ${
                sk.enabled
                  ? 'border-[#e2e5ec] bg-white'
                  : 'border-[#e2e5ec] bg-[#f7f8fa] opacity-80'
              }`}
            >
              <div className="space-y-2 min-w-0">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[13px] font-semibold text-[#161922] truncate">
                        {sk.name}
                      </span>
                      {sk.builtIn && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-[5px] bg-[#d95d39]/10 text-[#b84523] font-medium shrink-0">
                          预装
                        </span>
                      )}
                    </div>
                    <div className="text-[10.5px] font-mono text-[#838b9c] truncate">
                      {sk.id}/SKILL.md
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void toggleSkillEnabled(sk)}
                    className={`px-2 py-0.5 rounded-[6px] text-[11px] font-medium shrink-0 cursor-pointer transition-colors ${
                      sk.enabled
                        ? 'bg-[#1f7a53]/10 text-[#1f7a53] border border-[#1f7a53]/25'
                        : 'bg-[#f7f8fa] text-[#545b6b] border border-[#e2e5ec] hover:bg-[#eff1f5]'
                    }`}
                  >
                    {sk.enabled ? '已启用' : '已暂停'}
                  </button>
                </div>

                {sk.description && (
                  <p className="text-[12px] text-[#545b6b] leading-relaxed line-clamp-2">
                    {sk.description}
                  </p>
                )}

                {sk.triggers.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {sk.triggers.slice(0, 7).map((tr) => (
                      <span
                        key={tr}
                        className="text-[10px] px-1.5 py-0.5 rounded-[5px] bg-[#f7f8fa] border border-[#e2e5ec] text-[#545b6b]"
                      >
                        #{tr}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-[#e2e5ec]">
                <button
                  type="button"
                  onClick={() => openEditSkillSubpage(sk)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] bg-[#f7f8fa] hover:bg-[#eff1f5] border border-[#e2e5ec] text-[#161922] text-[11px] font-medium transition-colors cursor-pointer"
                >
                  <Pencil className="w-3 h-3 text-[#545b6b]" />
                  <span>查看 / 编辑</span>
                </button>
                <button
                  type="button"
                  onClick={() => void deleteSkillItem(sk)}
                  className="p-1.5 rounded-[6px] hover:bg-[#d95d39]/10 text-[#838b9c] hover:text-[#b84523] transition-colors cursor-pointer"
                  title="删除技能"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
