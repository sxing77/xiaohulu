import { useState } from 'react';
import { Clock, Loader2, Play, Plus, Trash2 } from 'lucide-react';
import { api, extractStructuredData, tauriInvoke, type LiveCardPayload, type ScheduleItem } from '../../lib/api';

export interface SettingsCronTabProps {
  schedules: ScheduleItem[];
  onSchedulesChange: (items: ScheduleItem[]) => void;
  onDataChanged: () => void | Promise<void>;
}

export function SettingsCronTab({
  schedules,
  onSchedulesChange,
  onDataChanged,
}: SettingsCronTabProps) {
  const [newSchName, setNewSchName] = useState('');
  const [newSchCron, setNewSchCron] = useState('每天 08:30');
  const [newSchPrompt, setNewSchPrompt] = useState('');
  const [saving, setSaving] = useState(false);
  const [runningSchId, setRunningSchId] = useState<string | null>(null);
  const [cronMsg, setCronMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const flashCron = (ok: boolean, text: string, ms = 3500) => {
    setCronMsg({ ok, text });
    window.setTimeout(() => setCronMsg((c) => (c?.text === text ? null : c)), ms);
  };

  const addSchedule = async () => {
    if (!newSchName.trim() || !newSchPrompt.trim() || saving) return;
    setSaving(true);
    try {
      const next: ScheduleItem[] = [
        ...schedules,
        {
          id: `sch_${Date.now()}`,
          name: newSchName.trim(),
          cron: newSchCron.trim() || '每天 08:30',
          prompt: newSchPrompt.trim(),
          enabled: true,
        },
      ];
      const res = await api.saveSchedules(next);
      onSchedulesChange(res.items ?? next);
      setNewSchName('');
      setNewSchPrompt('');
      await onDataChanged();
      flashCron(true, '已添加定时任务');
    } catch (err) {
      flashCron(false, `添加失败：${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const toggleSchedule = async (id: string) => {
    const prev = schedules;
    const next = schedules.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s));
    onSchedulesChange(next);
    try {
      const res = await api.saveSchedules(next);
      onSchedulesChange(res.items ?? next);
      await onDataChanged();
    } catch (err) {
      onSchedulesChange(prev);
      flashCron(false, `更新失败：${(err as Error).message}`);
    }
  };

  const deleteSchedule = async (id: string) => {
    const prev = schedules;
    const next = schedules.filter((s) => s.id !== id);
    onSchedulesChange(next);
    try {
      const res = await api.saveSchedules(next);
      onSchedulesChange(res.items ?? next);
      await onDataChanged();
      flashCron(true, '已删除定时任务');
    } catch (err) {
      onSchedulesChange(prev);
      flashCron(false, `删除失败：${(err as Error).message}`);
    }
  };

  const testRunSchedule = async (item: ScheduleItem) => {
    setRunningSchId(item.id);
    setCronMsg(null);
    try {
      const response = await api.ask(item.prompt);
      const ext = extractStructuredData(response.result.data);
      const payload: LiveCardPayload = {
        id: `card_${Date.now()}`,
        question: `[定时任务] ${item.name}`,
        answer: response.result.answer ?? '',
        streaming: false,
        structuredData: ext.data,
        reportPath: ext.reportPath,
        route: response.route ?? 'kernel',
        confidence: response.result.confidence ?? 0.9,
        elapsedMs: response.result.elapsedMs,
        evidence: response.result.evidence ?? [],
        createdAt: Date.now(),
      };
      const invoked = await tauriInvoke('show_live_card', { payload });
      if (invoked === null) {
        const snippet = (response.result.answer || '').replace(/\s+/g, ' ').slice(0, 72);
        flashCron(
          true,
          `试跑完成（桌面壳下将弹出 60 秒活卡片）：${snippet}${snippet.length >= 72 ? '…' : ''}`,
          5000,
        );
      } else {
        flashCron(true, `已触发「${item.name}」并弹出桌面活卡片`);
      }
    } catch (err) {
      flashCron(false, `试跑失败：${(err as Error).message}`, 4000);
    } finally {
      setRunningSchId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="pb-3 border-b border-[#e2e5ec]">
        <div className="text-[13px] font-semibold text-[#161922]">定时任务与主动提醒</div>
        <p className="text-[11.5px] text-[#545b6b] mt-0.5">
          到点自动调用大脑与 <span className="font-mono text-[#161922]">dsh-search</span>，结果以 60 秒活卡片吐到桌面（可随时点击「试跑吐活卡」）
        </p>
      </div>

      {cronMsg && (
        <div
          className={`px-3 py-2 rounded-[8px] border text-[12px] font-medium ${
            cronMsg.ok
              ? 'bg-[#1f7a53]/10 border-[#1f7a53]/25 text-[#1f7a53]'
              : 'bg-[#b4690e]/10 border-[#b4690e]/25 text-[#b4690e]'
          }`}
        >
          {cronMsg.text}
        </div>
      )}

      {/* Add Schedule Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void addSchedule();
        }}
        className="rounded-[10px] border border-[#e2e5ec] bg-[#f7f8fa] p-3.5 space-y-2.5 text-[12px]"
      >
        <div className="font-semibold text-[#161922]">新建定时任务</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <input
            type="text"
            value={newSchName}
            onChange={(e) => setNewSchName(e.target.value)}
            placeholder="任务名（如：午间财经速览）"
            className="rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
          />
          <input
            type="text"
            value={newSchCron}
            onChange={(e) => setNewSchCron(e.target.value)}
            placeholder="时间规则（如：每天 12:30）"
            className="rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 font-mono text-[11.5px] text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
          />
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={newSchPrompt}
            onChange={(e) => setNewSchPrompt(e.target.value)}
            placeholder="到点要让小葫芦做什么？（如：查今天黄金走势和科技要闻）"
            className="flex-1 min-w-0 rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
          />
          <button
            type="submit"
            disabled={saving || !newSchName.trim() || !newSchPrompt.trim()}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-[7px] bg-[#181c26] hover:bg-[#252b38] text-white text-[12px] font-semibold transition-colors cursor-pointer shrink-0 disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            <span>添加定时任务</span>
          </button>
        </div>
      </form>

      {/* Schedule List */}
      {schedules.length === 0 ? (
        <div className="rounded-[10px] border border-dashed border-[#cfd4df] bg-[#f7f8fa] p-6 text-center space-y-1.5">
          <Clock className="w-5 h-5 text-[#838b9c] mx-auto" />
          <div className="text-[13px] font-medium text-[#161922]">暂无定时任务</div>
          <p className="text-[11.5px] text-[#545b6b]">可在上方表单添加每日晨报或行情巡检任务。</p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {schedules.map((s) => (
            <div
              key={s.id}
              className="rounded-[10px] border border-[#e2e5ec] bg-white p-3.5 flex items-center justify-between gap-3 flex-wrap"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[13px] font-semibold text-[#161922]">{s.name}</span>
                  <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#f7f8fa] border border-[#e2e5ec] text-[#545b6b] font-mono">
                    {s.cron}
                  </span>
                </div>
                <div className="text-[12px] text-[#545b6b] truncate" title={s.prompt}>
                  {s.prompt}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                <button
                  type="button"
                  disabled={runningSchId === s.id}
                  onClick={() => void testRunSchedule(s)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[7px] bg-[#d95d39]/10 hover:bg-[#d95d39]/15 border border-[#d95d39]/25 text-[#b84523] text-[11.5px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                >
                  {runningSchId === s.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  <span>试跑吐活卡</span>
                </button>

                <button
                  type="button"
                  onClick={() => void toggleSchedule(s.id)}
                  className={`px-2.5 py-1.5 rounded-[7px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                    s.enabled
                      ? 'bg-[#1f7a53]/10 text-[#1f7a53] border border-[#1f7a53]/25'
                      : 'bg-[#f7f8fa] text-[#545b6b] border border-[#e2e5ec] hover:bg-[#eff1f5]'
                  }`}
                >
                  {s.enabled ? '已启用' : '已暂停'}
                </button>

                <button
                  type="button"
                  onClick={() => void deleteSchedule(s.id)}
                  className="p-1.5 rounded-[7px] hover:bg-[#d95d39]/10 text-[#838b9c] hover:text-[#b84523] transition-colors cursor-pointer"
                  title="删除定时任务"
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
