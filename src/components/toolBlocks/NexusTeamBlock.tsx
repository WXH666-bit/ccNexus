import { useState } from 'react';
import { CheckCircle2, ChevronDown, Circle, CircleAlert, CircleSlash, GitMerge, Loader2, LockKeyhole, RotateCcw, Square, Target, UsersRound, Workflow } from 'lucide-react';
import type { SubAgentInfo, ToolUseBlock } from '../../types';
import '../nexus.css';

export const teamStatus = {
  idle: ['等待中', Circle],
  running: ['运行中', Loader2],
  completed: ['已完成', CheckCircle2],
  error: ['失败', CircleAlert],
  cancelled: ['已停止', CircleSlash],
  blocked: ['受阻', LockKeyhole],
  review: ['待合并', GitMerge],
} as const;

interface Props {
  goal?: ToolUseBlock['goal'];
  agents: SubAgentInfo[];
  onStop?: (agent: SubAgentInfo) => void;
  onRetry?: () => void;
  onOpen?: () => void;
}

const phases = { running: '执行中', evaluating: '核对结果', revised: '已调整计划', completed: '目标已完成', paused: '已暂停' };
const verdicts = { pass: '审查通过', changes_requested: '需修改', blocked: '无法验收' };

export default function NexusTeamBlock({ agents, goal, onStop, onRetry, onOpen }: Props) {
  const [open, setOpen] = useState('');
  const done = agents.filter(agent => agent.status === 'completed').length;
  const canRetry = done < agents.length && !agents.some(agent => ['running', 'idle', 'review'].includes(agent.status));

  return (
    <section className="nexus-team" aria-label={goal ? '自主规划与执行' : '多智能体协作'}>
      <header>
        {goal ? <><Target size={16} />第 {goal.round} 轮
          <strong className="nexus-goal-phase" data-state={goal.state}>{phases[goal.state]}</strong>
        </> : <><UsersRound size={15} />协作任务</>}
        <span>{done} / {agents.length} 已完成</span>
        {onOpen && <button type="button" onClick={onOpen} aria-label="打开协作工作台"><Workflow size={14} />工作台</button>}
        {canRetry && onRetry && <button type="button" onClick={onRetry} title="继续未完成的任务，编辑和命令将重新请求审批">
          <RotateCcw size={13} />重试未完成项
        </button>}
      </header>
      {goal && <div className="nexus-goal-intent">
        <p>{goal.acceptance}</p>
        {goal.reason && <p>调整原因 · {goal.reason}</p>}
      </div>}
      {agents.map(agent => {
        const [label, Icon] = teamStatus[agent.status];
        const expanded = agent.id === open;
        const active = agent.status === 'running' || agent.status === 'idle';
        const dependencies = agent.dependsOn?.map(n => '#' + n).join('、');
        const waiting = agent.status === 'idle' && agent.dependsOn?.some(n => agents[n - 1]?.status !== 'completed');
        return <div key={agent.id} className="nexus-member" data-state={agent.status}>
          <div className="nexus-member-row">
            <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? '' : agent.id)}>
              <Icon size={15} className={agent.status === 'running' ? 'status-panel-spin' : ''} />
              <strong>{agent.number && '#' + agent.number + ' '}{agent.name}</strong>
              <span title={agent.description}>{agent.activity || agent.description}</span>
              {dependencies && <small className="nexus-prerequisites" title={'前置任务 ' + dependencies}>← {dependencies}</small>}
              <small>{agent.verdict ? verdicts[agent.verdict] : agent.reused ? '已复用' : waiting ? '等待前置' : label}</small><ChevronDown size={13} />
            </button>
            {active && onStop && <button type="button" className="nexus-member-stop" title="停止此任务"
              aria-label={'停止' + agent.name + '子代理'} onClick={() => onStop(agent)}><Square size={12} /></button>}
          </div>
          {expanded && <div className="nexus-member-detail">
            <p>{agent.prompt}</p>
            {dependencies && <p className="nexus-dependencies">依赖 {agent.dependsOn?.map(n => '#' + n + ' ' + agents[n - 1]?.name).join('、')}</p>}
            {!!agent.mergedPaths?.length && <p>已合并 {agent.mergedPaths.join('、')}</p>}
            {agent.resultText && <p>{agent.resultText}</p>}
            <small>{agent.reused ? '沿用原任务报告 · ' : ''}{agent.model && agent.model + ' · '}{agent.totalToolUseCount} 次工具调用
              {agent.retried && ' · 自动重试 1 次'}
              {agent.totalTokens != null && ' · ' + agent.totalTokens.toLocaleString() + ' tokens'}
              {agent.totalDurationMs != null && ' · ' + (agent.totalDurationMs / 1000).toFixed(1) + ' 秒'}
            </small>
          </div>}
        </div>;
      })}
    </section>
  );
}
