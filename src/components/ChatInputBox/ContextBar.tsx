import { GitCompareArrows, NotebookPen, Paperclip, Target, UsersRound, X } from 'lucide-react';
import TokenIndicator from './TokenIndicator';
import QueueOrb from '../QueueOrb';
import type { QueuedChatMessage } from '../../utils/abortWindowState.js';

interface Attachment {
  type: string;
  name: string;
  data: string;
}

interface Props {
  taskMode?: string;
  onTaskMode: (mode: 'goal' | 'team') => void;
  native?: boolean;
  onOpenMemory: () => void;
  onOpenChanges: () => void;
  onShowUsage: () => void;
  attachments: Attachment[];
  percentage: number;
  usedTokens?: number;
  maxTokens?: number;
  onPickFiles: (files: FileList) => void;
  onRemoveAttachment: (index: number) => void;
  queue: QueuedChatMessage[];
  onRemoveQueued: (id: string) => void;
  onUpdateQueued: (id: string, text: string) => void;
  onClearQueued: () => void;
}

export default function ContextBar({
  native,
  taskMode,
  onTaskMode,
  onOpenMemory,
  onOpenChanges,
  onShowUsage,
  attachments,
  percentage,
  usedTokens,
  maxTokens,
  onPickFiles,
  onRemoveAttachment,
  queue,
  onRemoveQueued,
  onUpdateQueued,
  onClearQueued,
}: Props) {
  return (
    <div className="context-bar">
      <div className="context-tools">
        <label className="context-tool-btn" title="添加附件">
          <Paperclip size={16} />
          <input
            type="file"
            multiple
            className="hidden-file-input"
            onChange={event => {
              if (event.target.files) onPickFiles(event.target.files);
              event.currentTarget.value = '';
            }}
          />
        </label>
        {native && (
          <button type="button" className="context-tool-btn" title="项目记忆" aria-label="项目记忆" onClick={onOpenMemory}>
            <NotebookPen size={15} />
          </button>
        )}
        {native && (
          <button type="button" className="context-tool-btn" title="Git 变更" aria-label="Git 变更" onClick={onOpenChanges}>
            <GitCompareArrows size={16} />
          </button>
        )}
        {native && <>
          <button type="button" className="context-tool-btn nexus-team-mode" aria-pressed={taskMode === 'team'}
            onClick={() => onTaskMode('team')} title="本次使用多智能体协作 · /team" aria-label="多智能体协作">
            <UsersRound size={16} /><span>多智能体</span>
          </button>
          <button type="button" className="context-tool-btn nexus-team-mode" aria-pressed={taskMode === 'goal'}
            onClick={() => onTaskMode('goal')} title="自主规划与执行 · /goal" aria-label="自主规划与执行">
            <Target size={16} /><span>自主规划</span>
          </button>
        </>}
        <div className="context-token-indicator">
          {native ? (usedTokens != null && (
            <button type="button" className="nexus-tokens" title="查看模型用量" onClick={onShowUsage}>
              {usedTokens.toLocaleString()} tokens
            </button>
          )) : <TokenIndicator
            percentage={percentage}
            usedTokens={usedTokens}
            maxTokens={maxTokens}
            size={14}
          />}
        </div>
        <div className="context-tool-divider" />
        <QueueOrb queue={queue} onRemove={onRemoveQueued} onUpdate={onUpdateQueued} onClear={onClearQueued} />
      </div>

      {attachments.length > 0 && attachments.map((attachment, index) => (
        <span key={`${attachment.name}-${index}`} className="context-item attachment-chip">
          <span className="context-text">{attachment.name}</span>
          <button
            type="button"
            className="context-close-btn"
            onClick={event => {
              event.stopPropagation();
              onRemoveAttachment(index);
            }}
            title="移除附件"
          >
            <X size={12} />
          </button>
        </span>
      ))}
    </div>
  );
}
