import { AlertTriangle, ArrowUp, Bot, ChevronDown, ListOrdered, Sparkles, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import ConfigSelect from '../ConfigSelect';
import ReasoningSelect from '../ReasoningSelect';
import ModeSelect from './ModeSelect';
import ModelSelect from './ModelSelect';
import NexusProxyControl from '../NexusProxyControl';
import type { PermissionMode } from '../../types';

interface Props {
  nexus?: NexusConnection | null;
  proxyBusy: boolean;
  agents: Array<{ id?: string; name: string }>;
  onOpenEngine: () => void;
  hasInputContent: boolean;
  hasPromptText: boolean;
  isStreaming: boolean;
  mode: PermissionMode;
  setMode: (mode: PermissionMode) => void;
  model: string;
  setModel: (model: string) => void;
  reasoning: string;
  setReasoning: (reasoning: string) => void;
  selectedAgent: string;
  setSelectedAgent: (agent: string) => void;
  streaming: boolean;
  setStreaming: (streaming: boolean) => void;
  alwaysThinking: boolean;
  setAlwaysThinking: (thinking: boolean) => void;
  longContextEnabled: boolean;
  setLongContextEnabled: (enabled: boolean) => void;
  showToolAnchors: boolean;
  setShowToolAnchors: (visible: boolean) => void;
  onProviderSwitch?: () => void;
  onSubmit: (queue?: boolean) => void;
  onEnhancePrompt: () => void;
  onStop: () => void;
}

const EFFORT_SUPPORTED_CLAUDE_MODELS = new Set([
  'claude-fable-5',
  'claude-opus-4-8',
  'claude-opus-4-6',
  'claude-opus-4-6[1m]',
  'claude-sonnet-5',
  'claude-sonnet-4-6',
]);

const XHIGH_EFFORT_CLAUDE_MODELS = new Set([
  'claude-fable-5',
  'claude-opus-4-8',
]);

const MAX_EFFORT_CLAUDE_MODELS = new Set([
  'claude-fable-5',
  'claude-opus-4-8',
  'claude-opus-4-6',
  'claude-opus-4-6[1m]',
  'claude-sonnet-5',
  'claude-sonnet-4-6',
]);

export default function ButtonArea({
  nexus,
  proxyBusy,
  agents,
  onOpenEngine,
  hasInputContent,
  hasPromptText,
  isStreaming,
  mode,
  setMode,
  model,
  setModel,
  reasoning,
  setReasoning,
  selectedAgent,
  setSelectedAgent,
  streaming,
  setStreaming,
  alwaysThinking,
  setAlwaysThinking,
  longContextEnabled,
  setLongContextEnabled,
  showToolAnchors,
  setShowToolAnchors,
  onProviderSwitch,
  onSubmit,
  onEnhancePrompt,
  onStop,
}: Props) {
  const { t } = useTranslation();
  const native = nexus !== undefined;

  return (
    <div className="button-area" data-provider={native ? 'nexus' : 'claude'}>
      <div className="button-area-left">
        <button type="button" className="selector-button nexus-engine-button" disabled={isStreaming}
          onClick={onOpenEngine} title="对话引擎与模型" aria-haspopup="dialog">
          <Bot size={15} />
          <strong>{native ? 'Nexus' : 'Claude'}</strong>
          {native && <span className="selector-button-text">{nexus?.configured ? nexus.model : '连接模型'}</span>}
          <ChevronDown size={13} />
        </button>
        {native && <NexusProxyControl />}
        {native && agents.length > 0 && (
          <select aria-label="智能体角色" className="nexus-role" value={selectedAgent} onChange={event => setSelectedAgent(event.target.value)}>
            <option value="">默认角色</option>
            {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
          </select>
        )}
        {!native && <ConfigSelect
          selectedAgent={selectedAgent}
          onAgentChange={setSelectedAgent}
          streaming={streaming}
          onStreamingChange={setStreaming}
          alwaysThinking={alwaysThinking}
          onAlwaysThinkingChange={setAlwaysThinking}
          showToolAnchors={showToolAnchors}
          onShowToolAnchorsChange={setShowToolAnchors}
          onProviderSwitch={onProviderSwitch}
        />}
        <ModeSelect value={mode} onChange={setMode} native={native} disabled={native && isStreaming} />
        {!native && <ModelSelect
          value={model}
          onChange={setModel}
          longContextEnabled={longContextEnabled}
          onLongContextChange={setLongContextEnabled}
        />}
        {!native && <ReasoningSelect
          value={reasoning}
          onChange={setReasoning}
          currentModel={model}
          effortSupportedModels={EFFORT_SUPPORTED_CLAUDE_MODELS}
          xhighEffortModels={XHIGH_EFFORT_CLAUDE_MODELS}
          maxEffortModels={MAX_EFFORT_CLAUDE_MODELS}
          disabled={!alwaysThinking}
        />}
      </div>

      <div className="button-area-right">
        <div className="button-divider" />
        <button
          type="button"
          className="enhance-prompt-button"
          disabled={!hasPromptText || isStreaming}
          onClick={onEnhancePrompt}
          title={t('chat.promptEnhancer.trigger', 'Enhance prompt preview')}
        >
          <Sparkles size={16} />
        </button>
        {isStreaming ? (
          <>
            <button
              type="button"
              className="enhance-prompt-button"
              disabled={!hasInputContent || proxyBusy}
              onClick={() => onSubmit(true)}
              title="加入队列"
            >
              <ListOrdered size={16} />
            </button>
            <button type="button" className="submit-button stop-button" onClick={onStop} title="停止">
              <Square size={16} />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="submit-button"
            onClick={() => onSubmit(false)}
            disabled={!hasInputContent || proxyBusy}
            title="Enter 发送"
          >
            <ArrowUp size={20} strokeWidth={2.5} />
          </button>
        )}
        {mode === 'auto' && (
          <span className="auto-mode-badge" title="自动模式：由模型判断">
            自动模式
          </span>
        )}
        {mode === 'bypassPermissions' && (
          <span className="full-access-mode-badge" title="完全访问模式：跳过所有权限检查">
            <AlertTriangle size={13} /> 完全访问
          </span>
        )}
      </div>
    </div>
  );
}
