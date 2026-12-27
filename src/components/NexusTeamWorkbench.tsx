import { useEffect, useRef, useState } from 'react';
import { FileCode2, GitMerge, Square, Workflow, X } from 'lucide-react';
import type { SubAgentInfo, SubagentHistoryResponse } from '../types';
import { formatSubagentDuration } from '../utils/subagentProcess';
import { teamStatus } from './toolBlocks/NexusTeamBlock';
import './nexus-workbench.css';

interface Proposal {
  id: string;
  number: number;
  conflicts: number[];
  files: { path: string; patch: string; created: boolean }[];
}

export interface MergeReview {
  batchId: string;
  proposals: Proposal[];
}

interface Props {
  sessionId: string;
  agents: SubAgentInfo[];
  review?: MergeReview;
  onStop?: (agent: SubAgentInfo) => void;
  onClose: () => void;
  onDecide: (ids: string[]) => void;
}

function TaskMap({ agents, selected, select }: {
  agents: SubAgentInfo[]; selected: string; select: (id: string) => void;
}) {
  // One column per dependency depth. Independent batches fit in a single row.
  const depth = agents.map(() => 0);
  for (let pass = 0; pass < agents.length; pass++) {
    agents.forEach((agent, i) => {
      depth[i] = Math.max(0, ...(agent.dependsOn || []).map(n => (depth[n - 1] ?? 0) + 1));
    });
  }
  const levels = Math.max(...depth);
  const columns = levels ? levels + 1 : agents.length;
  const gap = levels ? 56 : 16;
  const width = Math.min(260, (840 - (columns - 1) * gap) / columns);
  const count = (level: number) => depth.filter(d => d === level).length;
  const rows = levels ? Math.max(...depth.map(count)) : 1;
  const height = rows * 82;
  const positions = agents.map((_, i) => {
    const layer = levels ? depth[i] : i;
    const row = depth.slice(0, i).filter(d => d === layer).length;
    return {
      x: (840 - columns * (width + gap) + gap) / 2 + layer * (width + gap),
      y: levels ? height * (row + 0.5) / count(layer) : height / 2,
    };
  });
  return <div className="nexus-map" aria-label="任务依赖图">
    <div style={{ height }}>
      <svg aria-hidden="true" viewBox={'0 0 840 ' + height} preserveAspectRatio="none">
        {agents.map((agent, i) => agent.dependsOn?.map(n => {
          const from = positions[n - 1];
          const to = positions[i];
          if (!from) return null;
          const x = from.x + width;
          const d = depth[i] - depth[n - 1] > 1
            ? `M${x} ${from.y} C${x + 30} ${from.y},${x + 12} 2,${x + 32} 2 H${to.x - 32} C${to.x - 12} 2,${to.x - 30} ${to.y},${to.x} ${to.y}`
            : `M${x} ${from.y} C${x + gap / 2} ${from.y},${to.x - gap / 2} ${to.y},${to.x} ${to.y}`;
          return <path key={n} d={d} data-focus={agent.id === selected || agents[n - 1].id === selected} />;
        }))}
      </svg>
      {agents.map((agent, i) => {
        const [label, Icon] = teamStatus[agent.status];
        const { x, y } = positions[i];
        return <button key={agent.id} type="button" className="nexus-map-node"
          data-state={agent.status} aria-pressed={agent.id === selected} title={agent.prompt}
          style={{ left: x / 8.4 + '%', top: y - 34, width: width / 8.4 + '%' }} onClick={() => select(agent.id)}>
          <span><Icon size={14} className={agent.status === 'running' ? 'status-panel-spin' : ''} />
            #{agent.number ?? i + 1} {agent.name}<small>{agent.reused ? '已复用' : label}</small>
          </span>
          <strong>{agent.description}</strong>
        </button>;
      })}
    </div>
  </div>;
}

function ToolLog({ agent, sessionId }: { agent: SubAgentInfo; sessionId: string }) {
  const { agentId, toolUseId, totalToolUseCount, status } = agent;
  const [history, setHistory] = useState<SubagentHistoryResponse>();
  useEffect(() => {
    if (!totalToolUseCount || !agentId || !toolUseId) return;
    let disposed = false;
    window.ccNexusDesktop!.loadSubagentHistory({ sessionId, agentId, toolUseId }).then(data => {
      if (!disposed && data.sessionId === sessionId && data.agentId === agentId && data.toolUseId === toolUseId) setHistory(data);
    }).catch(() => {
      if (!disposed) setHistory({ success: false, error: '无法读取工具记录' });
    });
    return () => { disposed = true; };
  }, [sessionId, agentId, toolUseId, totalToolUseCount, status]);
  if (!totalToolUseCount) return <p>暂无工具调用</p>;
  if (!history) return <p role="status">读取中…</p>;
  if (!history.success) return <p role="alert">{history.error}</p>;
  const record = history.messages?.[0] as { content?: {
    id: string; name: string; input: Record<string, string>; failed?: boolean;
  }[] } | undefined;
  return <ol className="nexus-trace">
    {record?.content?.map(({ id, name, input, failed }) => <li key={id} data-failed={failed}>
      <b>{name}</b><span>{input.file_path || input.command || input.pattern}</span>{failed && <em>失败</em>}
    </li>)}
  </ol>;
}

export default function NexusTeamWorkbench({ agents, sessionId, review, onStop, onClose, onDecide }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const proposals = review?.proposals || [];
  const [selected, setSelected] = useState(proposals[0]?.id || agents.find(a => a.status === 'running')?.id || agents[0].id);
  const [path, setPath] = useState('');
  const [chosen, setChosen] = useState(() => proposals.filter(p => !p.conflicts.length).map(p => p.id));
  const agent = agents.find(item => item.id === selected) || agents[0];
  const proposal = proposals.find(p => p.id === agent.id);
  const file = proposal?.files.find(f => f.path === path) || proposal?.files[0];
  const live = agents.filter(a => !a.reused);
  const tokens = live.reduce((sum, a) => sum + (a.totalTokens || 0), 0);
  const calls = live.reduce((sum, a) => sum + (a.totalToolUseCount || 0), 0);
  const files = proposals.filter(p => chosen.includes(p.id)).reduce((sum, p) => sum + p.files.length, 0);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function select(id: string, filePath = '') {
    setSelected(id);
    setPath(filePath);
  }

  function toggle(p: Proposal) {
    select(p.id);
    setChosen(previous => previous.includes(p.id) ? previous.filter(id => id !== p.id)
      : proposals.filter(other => other.id === p.id ||
        (previous.includes(other.id) && !p.conflicts.includes(other.number))).map(other => other.id));
  }

  return <dialog ref={dialog} className="nexus-dialog nexus-workbench" aria-labelledby="nexus-workbench-title"
    onCancel={event => { event.preventDefault(); if (!review) onClose(); }}>
    <header>
      <Workflow size={20} /><h3 id="nexus-workbench-title">{review ? '审查开发草稿' : '协作工作台'}</h3>
      <span>{agents.filter(a => a.status === 'completed').length}/{agents.length} 已完成</span>
      <span>{calls} 次工具调用</span>
      {!!tokens && <span>{tokens.toLocaleString()} tokens</span>}
      {!review && <button type="button" aria-label="关闭工作台" onClick={onClose}><X size={18} /></button>}
    </header>
    <TaskMap agents={agents} selected={selected} select={select} />
    <div className="nexus-bench-body">
      {review && <nav aria-label="选择要合并的草稿">
        {proposals.map(p => <section key={p.id}>
          <label><input type="checkbox" checked={chosen.includes(p.id)} onChange={() => toggle(p)} />
            #{p.number} 开发<span>{p.files.length} 个文件</span>
          </label>
          {!!p.conflicts.length && <p className="nexus-conflict">与 {p.conflicts.map(n => '#' + n).join('、')} 路径冲突，仅选其一</p>}
          {p.files.map(f => <button key={f.path} type="button" title={f.path}
            aria-pressed={agent.id === p.id && file?.path === f.path} onClick={() => select(p.id, f.path)}>
            <FileCode2 size={14} /><span>{f.path}</span><small>{f.created ? '新增' : '修改'}</small>
          </button>)}
        </section>)}
      </nav>}
      {file ? <section className="nexus-bench-patch" aria-label="草稿差异">
        <h4>#{agent.number} · {file.path}</h4>
        <pre>{file.patch.split('\n').map((line, i) => (
          <span key={i} data-sign={i > 2 ? line[0] : ''}>{line}{'\n'}</span>
        ))}</pre>
      </section> : <section className="nexus-bench-detail">
        <div className="nexus-bench-meta">
          <b>#{agent.number ?? agents.indexOf(agent) + 1} {agent.name}</b>
          <span>{agent.model}</span>
          {agent.totalTokens != null && <span>{agent.totalTokens.toLocaleString()} tokens</span>}
          {agent.totalDurationMs != null && <span>{formatSubagentDuration(agent.totalDurationMs)}</span>}
          {onStop && (agent.status === 'idle' || agent.status === 'running') && <button type="button"
            onClick={() => onStop(agent)}><Square size={12} />停止此任务</button>}
        </div>
        <p>{agent.prompt}</p>
        {!!agent.dependsOn?.length && <p>前置任务 {agent.dependsOn.map(n => '#' + n).join('、')}</p>}
        {agent.activity && <p role="status">{agent.activity}</p>}
        {!!agent.draftPaths?.length && <ul>{agent.draftPaths.map(name => <li key={name}>
          {agent.mergedPaths?.includes(name) ? '已合并' : '未合并'} · {name}
        </li>)}</ul>}
        {agent.resultText && <p className="nexus-bench-report">{agent.resultText}</p>}
      </section>}
      {!review && <aside><h4>工具记录</h4><ToolLog key={agent.id} sessionId={sessionId} agent={agent} /></aside>}
    </div>
    {review && <footer>
      <span>已选 {chosen.length} 项 · {files} 个文件</span>
      <button type="button" onClick={() => onDecide([])}>放弃全部</button>
      <button type="button" className="nexus-merge" disabled={!chosen.length} onClick={() => onDecide(chosen)}>
        <GitMerge size={15} />合并所选
      </button>
    </footer>}
  </dialog>;
}
