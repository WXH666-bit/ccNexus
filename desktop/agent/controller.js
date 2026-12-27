import { randomUUID } from 'node:crypto';
import { assistantEvent, permissionRequestEvent, sessionEvent } from '../../server/protocol.js';
import { runAgent, userMessage } from './loop.js';
import { pendingEdits, undoChange } from './tools.js';
import { isNexusSession } from './sessions.js';
import { describeContext } from './context.js';
import { gitDiff, gitStatus } from './git.js';
import { agentHistory, retryBatch } from './team.js';
import { openWork } from './memory.js';
import { recordEvolution } from './evolution.js';

function approval(turn, emit, name, input, toolUseId, worker) {
  const requestId = randomUUID();
  const signal = worker?.signal || turn.signal;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const finish = (reason, selectedAgentIds) => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      turn.pending = null;
      if (reason) {
        if (!signal.aborted) turn.denied = true;
        reject(new Error(reason));
      } else resolve(selectedAgentIds);
    };
    const abort = () => {
      finish('操作已取消');
      emit({ type: 'permission_cancelled', requestId });
    };
    const timeout = setTimeout(() => {
      finish('审批超时，操作未执行');
      emit({ type: 'permission_cancelled', requestId });
    }, 300_000);
    turn.pending = { requestId, finish };
    signal.addEventListener('abort', abort, { once: true });
    emit(permissionRequestEvent({ requestId, toolName: name, input, toolUseId, sessionId: turn.sessionId,
      title: worker && worker.agent.name + '子代理' }));
  });
}

export function createNexusAgent({ sessions, workspaceFiles, connection, localConfig, generate }) {
  const active = new Map();
  let workspace = new AbortController();

  async function chat(request, send) {
    const sessionId = request.sessionId || 'nexus-' + randomUUID();
    const turnId = request.turnId;
    const store = sessions.nexus;
    const root = workspaceFiles.getWorkspace().cwd;
    const controller = new AbortController();
    const { signal } = controller;
    const answer = { id: randomUUID(), sessionId, role: 'assistant', content: [], timestamp: Date.now() };
    const turn = { turnId, sessionId, root, controller, signal, answer, mode: request.options?.mode,
      agents: new Map(), team: 'auto' };
    const current = () => active.get(sessionId) === turn && sessions.nexus === store && workspaceFiles.getWorkspace().cwd === root;
    const emit = event => {
      if (current() && !signal.aborted) send({ ...event, sessionId, turnId });
    };
    // A checkpoint is a recoverable version of this same assistant message.
    // Only the durable copy marks unfinished workers as stopped on restart.
    const saveAnswer = (partial = false) => {
      const entry = partial ? structuredClone(answer) : answer;
      entry.timestamp = Date.now();
      if (partial) {
        entry.interrupted = true;
        for (const block of entry.content) {
          if (block.goal && ['running', 'evaluating'].includes(block.goal.state)) block.goal.state = 'paused';
          for (const agent of block.agents || []) {
            if (!['running', 'idle', 'review'].includes(agent.status)) continue;
            agent.status = 'cancelled';
            agent.resultText = '任务中断，尚未完成';
            delete agent.activity;
          }
        }
      }
      return store.update(sessionId, ({ metadata, messages }) => {
        const index = messages.findLastIndex(item => item.id === entry.id);
        if (index < 0) messages.push(entry);
        else messages[index] = entry;
        metadata.updatedAt = entry.timestamp;
        if (!partial && (turn.features.evolution || turn.features.trackUsage)) recordEvolution(metadata, turn);
        const remaining = turn.features.rememberOpenWork ? openWork(messages) : [];
        if (remaining.length) metadata.openTasks = remaining;
        else delete metadata.openTasks;
      });
    };
    if (!turnId || !isNexusSession(sessionId) || active.has(sessionId)) {
      send({ type: 'error', message: '会话无效或本轮尚未结束', sessionId: request.sessionId, turnId });
      return;
    }
    // Register before any awaited work. The first Stop can address turnId
    // even before the renderer receives the canonical session id.
    active.set(sessionId, turn);
    let savedUser = false;
    let errorMessage;
    try {
      const user = userMessage(request, sessionId);
      const retry = /^\/retry-team$/i.test(user.content[0].text);
      if (retry && (!request.sessionId || user.content.length !== 1)) throw new Error('请在原会话单独发送 /retry-team');
      const command = /^\/(team|solo|goal)(?:\s|$)/i.exec(user.content[0].text);
      if (command) {
        turn.team = command[1].toLowerCase();
        if (!user.content[0].text.slice(command[0].length).trim()) throw new Error('请在命令后输入任务');
      }
      const features = await store.features.read();
      signal.throwIfAborted();
      turn.features = features.values;
      if (features.warning) answer.featureWarning = features.warning;
      if (!retry && turn.team === 'auto' && !turn.features.autoDelegate) turn.team = 'solo';
      const [access, memory, library] = await Promise.all([
        connection.resolve(), store.readMemory(), turn.features.recallMemory ? store.library.read() : { cards: [] },
      ]);
      signal.throwIfAborted();
      turn.cards = library.cards;
      if (library.warning) answer.libraryUnavailable = true;
      answer.model = access.model;
      answer.memoryStatus = memory.warning ? 'unavailable' : memory.enabled ? 'enabled' : 'disabled';
      const roleId = request.options?.agent;
      let role;
      if (roleId) {
        const config = await localConfig.readManagedAgentConfig();
        if (!Object.hasOwn(config.agents, roleId)) throw new Error('请选择 ccNexus 托管的智能体');
        role = config.agents[roleId].prompt;
      }
      signal.throwIfAborted();
      const record = await store.update(sessionId, ({ metadata, messages }) => {
        signal.throwIfAborted();
        if (retry) turn.retry = retryBatch(messages, turn, request.retryTeamId);
        metadata.title ??= (request.displayText || user.content[0].text || '图片任务').trim().slice(0, 60);
        metadata.updatedAt = user.timestamp;
        messages.push(user);
      }, !request.sessionId);
      savedUser = true;
      signal.throwIfAborted();
      emit(sessionEvent(sessionId, record.metadata));
      emit({ type: 'status', status: 'thinking' });
      await runAgent({
        turn, role, memory: memory.enabled ? memory.text : '', connection: access, history: record.messages, emit, generate,
        checkpoint: () => saveAnswer(true),
        approve: (name, input, id, worker) => approval(turn, emit, name, input, id, worker),
      });
    } catch (error) {
      if (!signal.aborted) errorMessage = error.message || 'Nexus 运行失败';
    } finally {
      try {
        if (savedUser && answer.content.length) {
          if (signal.aborted || errorMessage) answer.interrupted = true;
          const saved = await saveAnswer();
          if (!saved.persisted) errorMessage ||= '会话仅保存在内存中，无法写入磁盘';
          emit(assistantEvent(answer));
        }
        if (!savedUser && !request.sessionId && !signal.aborted && current()) {
          send({ type: 'error', message: errorMessage, turnId });
        } else if (errorMessage) emit({ type: 'error', message: errorMessage });
        else emit({ type: 'result', subtype: 'success', is_error: false });
      } finally {
        if (active.get(sessionId) === turn) active.delete(sessionId);
      }
    }
  }

  function find(message) {
    const turn = message.sessionId ? active.get(message.sessionId)
      : [...active.values()].find(t => t.turnId === message.turnId);
    return turn && turn.turnId === message.turnId ? turn : null;
  }

  async function abortSession(sessionId) {
    const turn = active.get(sessionId);
    if (!turn) return false;
    turn.controller.abort();
    await turn.done;
    return true;
  }

  return {
    async handle(message, emit) {
      const { type, sessionId, turnId } = message;
      if (type === 'chat') {
        const done = chat(message, emit);
        const turn = find(message);
        if (turn && !turn.done) turn.done = done;
        await done;
      } else if (type === 'abort') {
        const turn = find(message);
        if (turn) await abortSession(turn.sessionId);
        emit({ type: 'status', status: 'idle', reason: 'abort-complete', sessionId, turnId });
      } else if (type === 'abort_agent') {
        const turn = find(message);
        const item = turn?.agents.get(message.agentId);
        if (item && sessionId === turn.sessionId && item.agent.toolUseId === message.toolUseId
            && ['idle', 'running'].includes(item.agent.status)) {
          turn.cancelledAgent = true;
          item.controller.abort();
        }
      } else if (type === 'permission_response') {
        const turn = find(message);
        if (turn && turn.sessionId === sessionId && turn.pending?.requestId === message.requestId) {
          turn.pending.finish(message.behavior === 'allow' ? null : '用户拒绝了本次操作', message.selectedAgentIds);
        }
      } else if (type === 'undo_file' || type === 'keep_all') {
        const root = workspaceFiles.getWorkspace().cwd;
        const { signal } = workspace;
        let removed = false;
        try {
          if (active.has(sessionId)) throw new Error('请等待本轮结束后再审查');
          await sessions.nexus.update(sessionId, async ({ metadata, messages }) => {
            signal.throwIfAborted();
            const edits = pendingEdits(messages);
            if (type === 'undo_file') {
              removed = await undoChange(root, message.filePath, edits, signal);
              const first = messages.findIndex(m => m.content.includes(edits.get(message.filePath)[0]));
              if (metadata.reflections) {
                const affected = new Set(messages.filter(m => m.content.some(b =>
                  b.change?.state === 'undone' && b.input.file_path === message.filePath)).map(m => m.id));
                metadata.reflections = metadata.reflections.filter(draft => !affected.has(draft.id));
              }
              for (const message of messages) {
                for (const block of message.content) {
                  if (block.type === 'compact_summary' && block.metadata?.messagesSummarized > first) {
                    block.metadata.invalidated = true;
                  }
                }
              }
            } else {
              for (const group of edits.values()) {
                for (const block of group) block.change.state = 'kept';
              }
            }
          });
          if (!signal.aborted && type === 'undo_file') {
            emit({ type: 'undo_complete', sessionId, success: true, filePath: message.filePath, removed });
          }
        } catch (error) {
          if (!signal.aborted) emit({ type: 'undo_complete', sessionId, success: false, error: error.message });
        }
      }
    },
    async history(input) {
      const turn = active.get(input.sessionId);
      if (turn && Object.hasOwn(turn.answer.agentRuns || {}, input.agentId)) return agentHistory(turn.answer, input);
      return sessions.loadSubagentHistory(input);
    },
    async reviewGit(input) {
      const store = sessions.nexus;
      const root = workspaceFiles.getWorkspace().cwd;
      const { signal } = workspace;
      if (input && input.workspaceId !== store.workspaceId) throw new Error('工作区已切换');
      const result = input
        ? await gitDiff(root, input.filePath, input.staged, signal)
        : { ...await gitStatus(root, signal), workspaceId: store.workspaceId, projectName: store.projectName };
      signal.throwIfAborted();
      if (sessions.nexus !== store || workspaceFiles.getWorkspace().cwd !== root) throw new Error('工作区已切换');
      return result;
    },
    async context(sessionId) {
      if (!isNexusSession(sessionId)) throw new Error('还没有模型用量记录');
      const store = sessions.nexus;
      await active.get(sessionId)?.done;
      const [{ messages }, library] = await Promise.all([store.load(sessionId), store.library.read()]);
      if (sessions.nexus !== store) throw new Error('工作区已切换');
      return describeContext(messages, library.cards);
    },
    abortSession,
    activeSessions: () => [...active.keys()],
    reset() {
      for (const turn of active.values()) turn.controller.abort();
      active.clear();
      workspace.abort();
      workspace = new AbortController();
    },
  };
}
