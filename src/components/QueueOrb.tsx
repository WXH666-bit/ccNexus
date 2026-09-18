import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronUp, ListOrdered, Pencil, X } from 'lucide-react';
import type { QueuedChatMessage } from '../utils/abortWindowState.js';

interface QueueOrbProps {
  queue: QueuedChatMessage[];
  onRemove: (id: string) => void;
  onUpdate: (id: string, text: string) => void;
  onClear: () => void;
}

export default function QueueOrb({ queue, onRemove, onUpdate, onClear }: QueueOrbProps) {
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const expanded = open && queue.length > 0;
  const [position, setPosition] = useState({ left: 0, bottom: 0, width: 380, maxHeight: 360 });

  useEffect(() => {
    if (!queue.length) setOpen(false);
    if (editingId && !queue.some(message => message.id === editingId)) setEditingId(null);
  }, [queue, editingId]);

  useLayoutEffect(() => {
    if (!expanded) return;
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(380, window.innerWidth - 24);
      setPosition({ left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
        bottom: window.innerHeight - rect.top + 10, width, maxHeight: Math.max(100, Math.min(400, rect.top - 64)) });
    };
    place();
    window.addEventListener('resize', place);
    const observer = new ResizeObserver(place);
    const composer = trigger.current?.closest('.chat-input-box');
    if (composer) observer.observe(composer);
    return () => { window.removeEventListener('resize', place); observer.disconnect(); };
  }, [expanded]);

  useEffect(() => {
    if (!expanded) return;
    const dismiss = (event: Event) => {
      const target = event.target as Node;
      if (trigger.current?.contains(target) || panel.current?.contains(target)) return;
      setOpen(false); setEditingId(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (editingId) setEditingId(null);
      else { setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [expanded, editingId]);

  const commitEdit = () => {
    const trimmed = draft.trim();
    if (editingId && trimmed) onUpdate(editingId, trimmed);
    setEditingId(null); setDraft('');
  };

  return <div className="queue-control" onClick={event => event.stopPropagation()}>
    <button ref={trigger} type="button" className={`queue-trigger ${queue.length ? 'has-items' : ''}`}
      onClick={() => { if (queue.length) { setOpen(!open); setEditingId(null); } }}
      onKeyDown={event => {
        if (queue.length && event.key === 'ArrowDown') {
          event.preventDefault(); setOpen(true);
          window.requestAnimationFrame(() => panel.current?.querySelector<HTMLButtonElement>('button')?.focus());
        }
      }}
      title={queue.length ? '查看待发送消息' : '暂无待发送消息'}
      aria-label={queue.length ? `待发送 ${queue.length} 条消息` : '队列，暂无待发送消息'}
      aria-expanded={expanded} aria-controls={expanded ? panelId : undefined} aria-haspopup={queue.length ? 'dialog' : undefined}>
      <ListOrdered size={14} aria-hidden="true" /><span>{queue.length ? '待发送' : '队列'}</span>
      {queue.length > 0 && <><span key={queue.length} className="queue-count">{queue.length}</span><ChevronUp size={12} className={expanded ? 'queue-chevron is-open' : 'queue-chevron'} aria-hidden="true" /></>}
    </button>
    {expanded && createPortal(
      <div ref={panel} id={panelId} className="queue-panel" role="dialog" aria-label="待发送队列" style={position} onClick={event => event.stopPropagation()}>
        <div className="queue-panel-header"><strong>待发送队列</strong><span className="queue-count">{queue.length}</span>
          <button type="button" className="queue-clear" onClick={onClear} aria-label="清空待发送队列">清空</button>
        </div>
        <ol className="queue-list">
          {queue.map((message, index) => <li key={message.id} className={`queue-row ${editingId === message.id ? 'is-editing' : ''}`}>
            <span className="queue-index" aria-hidden="true">{index + 1}</span>
            <div className="queue-message">
              {editingId === message.id ? <textarea className="queue-edit" value={draft} autoFocus rows={3} aria-label="编辑待发送消息"
                onChange={event => setDraft(event.target.value)} onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); commitEdit(); }
                }} /> : <span className="queue-text" title={message.text}>{message.text || '附件消息'}</span>}
              <small>{index === 0 ? '当前回复结束后发送' : '随后发送'}{message.attachments.length > 0 ? ` · ${message.attachments.length} 个附件` : ''}</small>
            </div>
            <div className="queue-actions">
              {editingId === message.id ? <>
                <button type="button" onClick={commitEdit} disabled={!draft.trim()} aria-label="保存消息" title="保存"><Check size={14} /></button>
                <button type="button" onClick={() => setEditingId(null)} aria-label="取消编辑" title="取消编辑"><X size={14} /></button>
              </> : <>
                <button type="button" onClick={() => { setEditingId(message.id); setDraft(message.text); }} aria-label={`编辑第 ${index + 1} 条消息`} title="编辑"><Pencil size={14} /></button>
                <button type="button" onClick={() => onRemove(message.id)} aria-label={`取消第 ${index + 1} 条消息排队`} title="取消排队"><X size={14} /></button>
              </>}
            </div>
          </li>)}
        </ol>
        <div className="queue-panel-footer">按顺序自动发送</div>
      </div>, document.body)}
  </div>;
}
