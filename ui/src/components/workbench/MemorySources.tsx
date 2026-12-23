import { useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronDown, RotateCcw, X } from 'lucide-react';
import { api, type RecallFilter, type RecallItem } from '../../lib/api';

export function useMemoryFilters() {
  const [filters, setFilters] = useState<RecallFilter[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [undo, setUndo] = useState('');
  const revision = useRef(0);
  useEffect(() => {
    if (!message || message.includes('重试') || busy) return;
    const timer = window.setTimeout(() => {
      setMessage('');
      setUndo('');
    }, undo ? 10000 : 3500);
    return () => window.clearTimeout(timer);
  }, [message, undo, busy]);
  useEffect(() => {
    let active = true;
    const start = revision.current;
    void api.recallFilters().then(r => {
      if (active && revision.current === start) setFilters(r.items);
    }).catch(() => { if (active) setMessage('无法读取本地过滤记录，请重试'); });
    return () => { active = false; };
  }, []);
  const update = async (id: string, reason: RecallFilter['reason'] | null) => {
    if (busy) return;
    revision.current++;
    setBusy(true);
    try {
      const r = await api.filterRecall(id, reason);
      setFilters(r.items);
      setUndo(reason ? id : '');
      setMessage(reason ? '已从自动召回中隐藏，原文保留' : '已恢复自动召回');
    } catch { setUndo(''); setMessage('未能更新本地过滤，请重试'); }
    finally { setBusy(false); }
  };
  const reload = async () => {
    const start = ++revision.current;
    setUndo('');
    try {
      const r = await api.recallFilters();
      if (start === revision.current) { setFilters(r.items); setMessage(''); }
    } catch { if (start === revision.current) setMessage('无法读取本地过滤记录，请重试'); }
  };
  return {filters, busy, message, undo, update, reload, clear: () => { setMessage(''); setUndo(''); }};
}
type Memory = ReturnType<typeof useMemoryFilters>;

export function Original({ id }: { id: string }) {
  const [state, set] = useState<{text?:string; failed?:boolean}>({});
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    set({});
    void api.recallDetail(id).then(r => {
      if (active) set(r.ok && r.text ? {text:r.text.replace(/^=== Segment[^\n]*\n?/, '').replace(/^\[ref:[^\]]*\]\s*(?:<-- HIT)?\s*/, '')} : {failed:true});
    }).catch(() => { if (active) set({failed:true}); });
    return () => { active = false; };
  }, [id, retry]);
  return <div className="source-original" role="status">{state.failed
    ? <>未能读取原文　<button onClick={() => setRetry(n => n+1)}>重试</button></>
    : state.text || '正在读取原文…'}</div>;
}

export function MemorySources({items, memory}: {items:RecallItem[]; memory:Memory}) {
  const [open, setOpen] = useState('');
  const visible = items.filter(i => !memory.filters.some(f => f.refId === i.refId));
  if (!visible.length) return null;
  return <details className="memory-sources">
    <summary><BookOpen size={15}/>记忆来源 · {visible.length}<span>{visible[0].source}　{visible[0].date}</span>
      {visible.some(i => i.stale) && <small>注意时效</small>}<ChevronDown size={15}/></summary>
    {visible.map(i => <section key={i.refId}>
      <header>{i.source}　{i.date} {i.stale && ' · 仅供回顾'}</header>
      <p>{i.question}</p>
      <div className="source-actions">
        <button aria-expanded={open === i.refId} onClick={() => setOpen(open === i.refId ? '' : i.refId)}>{open === i.refId ? '收起原文' : '查看原文'}</button>
        <button disabled={memory.busy} onClick={() => void memory.update(i.refId,'stale')}>已过时</button>
        <button disabled={memory.busy} onClick={() => void memory.update(i.refId,'irrelevant')}>不相关</button>
      </div>
      {open === i.refId && <Original id={i.refId}/>}
    </section>)}
  </details>;
}

export function MemoryControl({memory, online}: {memory:Memory; online?:boolean}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [open,setOpen] = useState('');
  return <>
    <button className="memory-toggle" title="管理自动召回的过滤记录" onClick={() => {
      modal.current?.showModal(); void memory.reload();
    }}><i data-online={!!online}/>记忆{memory.filters.length ? ' · 已隐藏 ' + memory.filters.length : online ? '已连接' : '未连接'}</button>
    <dialog ref={modal} className="memory-dialog" onClose={() => setOpen('')}>
      <header><b>已隐藏的记忆</b><button aria-label="关闭" onClick={() => modal.current?.close()}><X size={18}/></button></header>
      <p>标记为过时或不相关的内容会从自动召回中隐藏。原文仍可在「便签与记忆」里搜索。</p>
      {memory.message && <p role="status">{memory.message}</p>}
      {!memory.filters.length && <p>还没有隐藏的记忆</p>}
      {memory.filters.map(f => <section key={f.refId}>
        <div className="source-actions"><button onClick={() => setOpen(open === f.refId ? '' : f.refId)}>
          {f.reason === 'stale' ? '已过时' : '不相关'}　{f.at ? new Date(f.at).toLocaleDateString() : '早期记录'} · {open === f.refId ? '收起' : '查看原文'}
        </button><button disabled={memory.busy} onClick={() => void memory.update(f.refId, null)}><RotateCcw size={14}/>恢复</button></div>
        {open === f.refId && <Original id={f.refId}/>}
      </section>)}
    </dialog>
  </>;
}

export function MemoryNotice({memory}: {memory: Memory}) {
  if (!memory.message) return null;
  return <div className="memory-notice" role="status">
    {memory.message}
    {memory.undo ? <button disabled={memory.busy} onClick={() => void memory.update(memory.undo,null)}>撤销</button>
      : memory.message.includes('读取') && <button onClick={() => void memory.reload()}>重试</button>}
    <button onClick={memory.clear} aria-label="关闭提示"><X size={14}/></button>
  </div>;
}
