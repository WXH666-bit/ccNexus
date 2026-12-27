import { useEffect, useRef, useState } from 'react';
import { BookOpen, CheckSquare2, History, Lightbulb, ListChecks, NotebookPen, Pin, Plus, Search, Trash2, Workflow, X } from 'lucide-react';
import './nexus.css';
import './nexus-memory.css';

interface Props {
  capture?: string;
  review?: boolean;
  onClose: () => void;
  onOpenFeatures: () => void;
  onResume?: (session: Pick<UnfinishedSession, 'id' | 'title' | 'updatedAt'>) => void;
  onInsert: (text: string) => void;
}

const kinds = { project: '项目知识', lesson: '经验', workflow: '流程', task: '任务' };
const icons = { project: BookOpen, lesson: Lightbulb, workflow: Workflow, task: CheckSquare2 };
const outcomes = { verified: '任务已完成', recovered: '修正后通过', blocked: '未解决' };
const scopes = { local: '仅本机', main: '主代理独用', team: '团队检索' };

function draft(text = '', kind: NexusMemoryCard['kind'] = 'lesson', title = ''): NexusMemoryCard {
  return { kind, title: title || text.split('\n')[0].replace(/^[#*> \-]+/, '').slice(0, 60),
    text: text.slice(0, 1200), done: false, scope: 'local' };
}

function errorText(error: unknown) {
  return String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method .*?Error: /, '');
}

export default function NexusMemoryDialog({ onClose, onOpenFeatures, capture, review, onResume, onInsert }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [memory, setMemory] = useState<NexusMemory>();
  const [text, setText] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [page, setPage] = useState(capture ? 'new' : review ? 'review' : 'note');
  const [card, setCard] = useState(() => draft(capture));
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState('');
  const [clipped, setClipped] = useState((capture?.length || 0) > 1200);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let disposed = false;
    window.ccNexusDesktop!.getNexusMemory().then(value => {
      if (disposed) return;
      setMemory(value);
      setText(value.text);
      setEnabled(value.enabled);
    }).catch(err => {
      if (!disposed) setError(errorText(err));
    });
    return () => { disposed = true; element.close(); };
  }, []);

  const note = page === 'note';
  const current = memory?.cards.find(item => item.id === page);
  const usage = current && memory?.evolution.usage[current.id];
  const proposal = memory?.evolution.pending.find(item => page === 'review-' + item.id);
  const clearing = memory?.text && !text.trim();
  const dirty = note ? memory && (text.trim() !== memory.text || (!!text.trim() && enabled !== memory.enabled))
    : current ? (Object.keys(draft()) as (keyof NexusMemoryCard)[]).some(k => current[k] !== card[k])
      : proposal ? proposal.title !== card.title || proposal.text !== card.text || proposal.kind !== card.kind || card.scope !== 'local'
        : page === 'new' && Boolean(card.text || card.title);
  const needle = search.trim().toLowerCase();
  const filtered = memory?.cards.filter(item => (!filter || filter === item.kind)
    && (item.title + '\n' + item.text).toLowerCase().includes(needle)) || [];

  function select(next: string, item?: NexusMemoryCard) {
    setError('');
    setNotice('');
    setRemove(false);
    setSaved(false);
    setClipped(false);
    setPage(next);
    if (item) setCard(item);
  }

  function reset() {
    if (note && memory) {
      setText(memory.text);
      setEnabled(memory.enabled);
    }
    select(proposal ? 'review' : current?.id || 'note', current);
  }

  async function decide(item: NexusReflection, action: 'approve' | 'dismiss') {
    if (!memory || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const api = window.ccNexusDesktop!;
      const result = await api.reviewNexusReflection({
        workspaceId: memory.workspaceId, sessionId: item.sessionId, id: item.id, action,
        card: action === 'approve' ? card : undefined,
      });
      const next = await api.getNexusMemory();
      if (result.workspaceId !== memory.workspaceId || next.workspaceId !== memory.workspaceId) throw new Error('工作区已切换');
      setMemory(next);
      select('review');
      if (action === 'approve') {
        setFilter('');
        setSearch('');
      }
      setNotice(action === 'dismiss' ? '已忽略' : !next.features.recallMemory && card.scope !== 'local'
        ? '已采纳 · 自动检索仍关闭' : '已采纳 · ' + scopes[card.scope]);
      if (!result.persisted) setError('会话审查状态无法写入磁盘，重启后可能需要重新处理。');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function save(deleting = false) {
    if (!memory || busy) return;
    if (proposal) return decide(proposal, 'approve');
    setBusy(true);
    setError('');
    try {
      if (note) {
        await window.ccNexusDesktop!.saveNexusMemory({ workspaceId: memory.workspaceId, text, enabled });
        onClose();
        return;
      }
      const updated = await window.ccNexusDesktop!.editNexusMemoryCard({
        workspaceId: memory.workspaceId, action: deleting ? 'delete' : current ? 'update' : 'create',
        id: current?.id, version: current?.version, card: deleting ? undefined : card,
      });
      if (updated.workspaceId !== memory.workspaceId) throw new Error('工作区已切换');
      setMemory({ ...memory, cards: updated.cards });
      setSearch('');
      setFilter('');
      const first = updated.cards[0];
      select(first?.id || 'note', first);
      setSaved(!deleting);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog className="nexus-dialog nexus-memory" ref={dialog} aria-labelledby="memory-heading"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      <header>
        <NotebookPen size={19} /><h3 id="memory-heading">项目记忆{memory && ' · ' + memory.projectName}</h3>
        <button type="button" disabled={busy || !!dirty} onClick={onOpenFeatures}>Nexus 功能</button>
        <button type="button" aria-label="关闭" disabled={busy} onClick={onClose}><X size={17} /></button>
      </header>
      {!memory ? <p role={error ? 'alert' : 'status'}>{error || '读取中…'}</p> : <div className="memory-layout">
        <nav aria-label="项目记忆列表">
          <button type="button" disabled={busy || !!dirty} aria-current={note} onClick={() => select('note')}>
            <Pin size={15} />固定约定
          </button>
          <button type="button" disabled={busy || !!dirty} aria-current={page === 'pending'} onClick={() => select('pending')}>
            <History size={15} />未完会话<small>{memory.unfinished.length}</small>
          </button>
          <button type="button" disabled={busy || !!dirty} aria-current={page === 'review' || !!proposal} onClick={() => select('review')}>
            <ListChecks size={15} />复盘待审<small>{memory.evolution.pending.length}</small>
          </button>
          <div className="memory-library-heading">
            <b>记忆库</b>
            <button type="button" aria-label="新增记忆" title="新增记忆" disabled={busy || !!dirty || !!memory.libraryWarning}
              onClick={() => select('new', draft('', (filter || 'lesson') as NexusMemoryCard['kind']))}>
              <Plus size={16} />新增
            </button>
          </div>
          <div className="memory-search">
            <Search size={14} /><input type="search" placeholder="搜索标题或内容" aria-label="搜索记忆"
              value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <div className="memory-filter">
            {['', ...Object.keys(kinds)].map(kind => <button key={kind} type="button" aria-pressed={filter === kind}
              onClick={() => setFilter(kind)}>{kind ? kinds[kind as keyof typeof kinds] : '全部'}</button>)}
          </div>
          <div className="memory-cards">
            {filtered.map(item => {
              const Icon = icons[item.kind];
              return <button key={item.id} type="button" aria-current={item.id === page} disabled={busy || !!dirty}
                title={item.title} onClick={() => select(item.id, item)}>
                <Icon size={15} /><span>{item.title}</span>
                <small>{item.done ? '已完成' : scopes[item.scope]}</small>
              </button>;
            })}
            {!filtered.length && <p>{memory.cards.length ? '没有匹配的记忆' : '暂无记忆'}</p>}
          </div>
        </nav>
        {page === 'review' ? <section className="memory-pending memory-review">
          <div className="nexus-memory-controls">
            <h4>任务复盘</h4>
            {notice && <span role="status">{notice}</span>}
          </div>
          {memory.libraryWarning && <p role="alert">{memory.libraryWarning}</p>}
          {error && <p role="alert">{error}</p>}
          {!memory.features.evolution ? <p>自主进化已关闭。可在「Nexus 功能」开启，已有复盘仍可审查。</p>
            : !memory.evolution.pending.length && <p>暂无待审复盘。任务产生可复用的经验后，会列在这里。</p>}
          {memory.evolution.pending.map(item => <article key={item.id}>
            <div className="memory-review-title">
              <strong>{item.title}</strong>
              <small data-result={item.result}>{outcomes[item.result]}</small>
            </div>
            <p>{item.text}</p>
            <footer>
              <button type="button" className="nexus-clear" disabled={busy || !onResume} title={item.sessionTitle}
                onClick={() => onResume?.({ id: item.sessionId, title: item.sessionTitle, updatedAt: item.createdAt })}>
                <History size={14} />来源会话
              </button>
              <button type="button" disabled={busy} onClick={() => void decide(item, 'dismiss')}>忽略</button>
              <button type="button" disabled={busy || !!memory.libraryWarning} onClick={() =>
                select('review-' + item.id, draft(item.text, item.kind, item.title))}>审查</button>
            </footer>
          </article>)}
        </section> : page === 'pending' ? <section className="memory-pending">
          <h4>未完成的计划和协作任务</h4>
          {!memory.unfinished.length && <p>{memory.features.rememberOpenWork
            ? '当前项目没有待接续的会话。' : '未完会话记录已关闭。可在「Nexus 功能」开启。'}</p>}
          {memory.unfinished.map(session => <article key={session.id}>
            <strong>{session.title}</strong>
            <ul>{session.openTasks.map(task => <li key={task}>{task}</li>)}</ul>
            <footer>
              <button type="button" disabled={!!memory.libraryWarning} onClick={() => {
                const body = session.openTasks.join('\n');
                select('new', draft(body, 'task', session.title));
                setClipped(body.length > 1200);
              }}>存为任务</button>
              <button type="button" disabled={!onResume} onClick={() => onResume?.(session)}>返回会话</button>
            </footer>
          </article>)}
        </section> : <form onSubmit={event => { event.preventDefault(); if (!remove && (dirty || proposal)) void save(); }}
          onChange={() => { setSaved(false); setRemove(false); }}>
          {memory.libraryWarning && <p role="alert">{memory.libraryWarning}</p>}
          {note ? <>
            <h4>固定约定</h4>
            {memory.warning && <p role="alert">{memory.warning}</p>}
            <textarea aria-label="项目记忆内容" placeholder="记录通用开发约定、常用命令或回答偏好"
              maxLength={6000} rows={10} spellCheck={false} disabled={busy}
              value={text} onChange={event => setText(event.target.value)} />
            <div className="nexus-memory-controls">
              <label className="nexus-forget">
                <input type="checkbox" checked={enabled} disabled={busy} onChange={event => setEnabled(event.target.checked)} />
                每轮都发送给主代理和子代理
              </label>
              <span>{text.length.toLocaleString()} / 6,000</span>
            </div>
            <p>内容保存在本机。启用后从下一轮生效，请勿填写密钥。</p>
          </> : <>
            <div className="nexus-memory-controls">
              <h4>{proposal ? '审查复盘' : current ? '编辑记忆' : '新增记忆'}</h4>
              {proposal && <span>{proposal.modelSuggested ? '模型建议' : '本地归纳'} · {outcomes[proposal.result]}</span>}
              {current && <button className="memory-delete" type="button" disabled={busy} onClick={() => setRemove(true)}>
                <Trash2 size={14} />删除
              </button>}
            </div>
            {proposal && <ul className="memory-evidence" aria-label="执行记录">
              {proposal.evidence.map(line => <li key={line}>{line}</li>)}
            </ul>}
            {usage && usage.version === current?.version && <p className="memory-usage">
              当前版本被引用 {usage.turns} 轮{usage.completed + usage.paused > 0 &&
                ' · 相关目标完成 ' + usage.completed + ' 次，暂停 ' + usage.paused + ' 次'}
            </p>}
            <input aria-label="记忆标题" required maxLength={80} placeholder="标题" value={card.title} disabled={busy}
              onChange={e => setCard({ ...card, title: e.target.value })} />
            <div className="memory-options">
              <select aria-label="记忆类型" value={card.kind} disabled={busy}
                onChange={e => setCard({ ...card, kind: e.target.value as NexusMemoryCard['kind'], done: false })}>
                {Object.entries(kinds).filter(([id]) => !proposal || id === 'lesson' || id === 'workflow')
                  .map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
              <select aria-label="共享范围" value={card.scope} disabled={busy || card.done}
                onChange={e => setCard({ ...card, scope: e.target.value as NexusMemoryCard['scope'] })}>
                {Object.entries(scopes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
              {card.kind === 'task' && <label className="nexus-forget"><input type="checkbox" checked={card.done}
                disabled={busy} onChange={e => setCard({ ...card, done: e.target.checked })} />已完成</label>}
            </div>
            <textarea aria-label="记忆内容" required rows={7} maxLength={1200} disabled={busy}
              placeholder="记录适用场景、关键文件、解决办法或待办事项" value={card.text}
              onChange={e => setCard({ ...card, text: e.target.value })} />
            <div className="nexus-memory-controls">
              <span>{clipped ? '已截取前 1,200 字，请核对' : card.done || card.scope === 'local'
                ? '不参与自动检索' : !memory.features.recallMemory ? '自动检索已关闭。可在「Nexus 功能」开启。' : card.scope === 'main'
                  ? '命中时主代理独立处理。团队模式跳过此条。' : '主代理和子代理按任务检索，请勿填写密钥'}</span>
              <span>{card.text.length.toLocaleString()} / 1,200</span>
            </div>
          </>}
          {error && <p role="alert">{error}</p>}
          <footer>
            {remove ? <>
              <span>删除这条记忆？</span>
              <button type="button" onClick={() => setRemove(false)}>取消</button>
              <button type="button" className="memory-delete" disabled={busy} onClick={() => void save(true)}>确认删除</button>
            </> : <>
              {note && memory.text && <button type="button" disabled={busy || !text} className="nexus-clear" onClick={() => setText('')}>清空</button>}
              {saved && <span role="status">已保存</span>}
              {current?.kind === 'task' && !dirty && !current.done && <button type="button" className="nexus-clear"
                onClick={() => onInsert('继续任务「' + current.title + '」\n' + current.text)}>填入输入框</button>}
              {(dirty || proposal) && <button type="button" disabled={busy} onClick={reset}>{proposal ? '返回待审' : '取消编辑'}</button>}
              <button type="submit" disabled={(!dirty && !proposal) || busy || (!note && (!!memory.libraryWarning || !card.title.trim() || !card.text.trim()))}>
                {busy ? '保存中…' : proposal ? '采纳并保存' : note && clearing ? '确认清除' : '保存'}
              </button>
            </>}
          </footer>
        </form>}
      </div>}
    </dialog>
  );
}
