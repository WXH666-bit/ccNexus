// A reflection is a local review draft. Only observed actions can produce one.
// Neither raw tool output nor source code is used as template text.
const confidential = /(?:\b(?:sk|ghp|github_pat|xox[baprs])[-_][\w-]{8,}|\bBearer\s+\S+|(?:api[-_ ]?key|password|secret|token|密码|密钥)\s*[:=]\s*\S+|-----BEGIN [\w ]*PRIVATE KEY-----)/i;

function safeText(value, limit) {
  return typeof value === 'string' && value.trim().length <= limit && !confidential.test(value) ? value.trim() : '';
}

function suggestion(value) {
  const title = safeText(value?.title, 80);
  const insight = safeText(value?.insight, 400);
  if (!title || !insight || !Array.isArray(value.steps) || !value.steps.length || value.steps.length > 4) return;
  const steps = value.steps.map(step => safeText(step, 160));
  if (steps.every(Boolean)) return { title, text: [insight, '', ...steps.map((s, i) => (i + 1) + '. ' + s)].join('\n') };
}

// A team block precedes its published edits in the transcript even when the
// testers run afterwards. Record checks in execution order, never display order.
export function observeTool(turn, block, failed = false) {
  if (!turn.features.evolution) return;
  if (block.change) {
    for (const check of turn.observedChecks?.values() || []) check.stale = true;
  }
  if (block.name !== 'shell_command') return;
  const command = safeText(block.input.command, 160);
  if (!command) return;
  const checks = turn.observedChecks ??= new Map();
  const earlier = checks.get(command);
  checks.set(command, { failed, retried: earlier?.failed || earlier?.retried || false });
}

function observations({ answer, observedChecks }) {
  const files = new Set();
  const inspected = new Set();
  const roles = new Map();
  let exceeded = false;
  let reviewed = false;
  let requested = false;
  let failure;
  let goal;
  for (const block of answer.content) {
    if (block.type !== 'tool_use') continue;
    if (block.change && block.change.state !== 'undone') {
      const file = safeText(block.input.file_path, 160);
      if (file) files.add(file);
    }
    if (block.goal) goal = block.goal;
    for (const agent of block.agents || []) {
      if (agent.reused) continue;
      if (agent.status === 'cancelled') return;
      roles.set(agent.name, (roles.get(agent.name) || 0) + 1);
      if (agent.failureCode === 'NEXUS_OUTPUT_LIMIT') exceeded = true;
      for (const entry of answer.agentRuns?.[agent.id]?.content || []) {
        if (entry.failed || !['Read', 'GitDiff'].includes(entry.name)) continue;
        const file = safeText(entry.input.file_path, 160);
        if (file) inspected.add(file);
      }
      if (agent.status === 'error') failure = agent.name;
      if (agent.verdict === 'changes_requested') requested = true;
      if (agent.verdict === 'pass') reviewed = true;
    }
  }
  const failed = [], passed = [], recovered = [];
  for (const [command, check] of observedChecks || []) {
    if (check.failed) failed.push(command);
    else if (!check.stale) (check.retried ? recovered : passed).push(command);
  }
  return { goal, roles: [...roles].map(([name, count]) => count > 1 ? name + ' × ' + count : name),
    files: [...files], inspected: [...inspected], reviewed, requested, exceeded, failure, failed, passed, recovered };
}

function propose(turn) {
  if (turn.denied || turn.cancelledAgent || turn.answer.interrupted) return;
  const facts = observations(turn);
  if (!facts) return;
  const { goal, files, inspected, roles, reviewed, requested, exceeded, failure, failed, passed, recovered } = facts;
  const paused = goal ? goal.state !== 'completed' : Boolean(failure || failed.length);
  if (paused ? !turn.features.learnFailure : !turn.features.learnSuccess) return;
  const idea = suggestion(turn.reflection);
  if (paused && !failure && !failed.length && !requested) return;
  if (!paused && !recovered.length && !reviewed && !(passed.length && (goal || files.length))
      && !(goal && (idea || exceeded) && roles.length)) return;
  const kind = paused ? 'lesson' : 'workflow';
  const result = paused ? 'blocked' : recovered.length || requested || failure ? 'recovered' : 'verified';
  const check = recovered[0] || passed[0];
  const topic = files[0] || failed[0] || check || inspected[0] || (failure || '项目') + '任务';
  const evidence = [
    goal && '规划 ' + goal.round + ' 轮',
    roles.length && '参与角色 · ' + roles.join('、'),
    !files.length && inspected.length && '已查看 · ' + inspected.slice(0, 3).join('、') + (inspected.length > 3 ? ' 等 ' + inspected.length + ' 个文件' : ''),
    files.length && '已写入 · ' + files.slice(0, 3).join('、') + (files.length > 3 ? ' 等 ' + files.length + ' 个文件' : ''),
    ...failed.slice(0, 2).map(cmd => '未通过 · ' + cmd),
    ...recovered.slice(0, 2).map(cmd => '失败后复测通过 · ' + cmd),
    ...passed.slice(0, 2).map(cmd => '检查通过 · ' + cmd),
    requested && '独立审查曾要求修改',
    reviewed && '独立审查通过',
    exceeded && '模型输出达到长度上限',
    failure && !failed.length && !requested && !exceeded && failure + '任务曾失败',
  ].filter(Boolean);
  const draft = idea || {
    title: (topic + (paused ? ' · 排查记录' : ' · 验证流程')).slice(0, 80),
    text: (paused ? [
      failed[0] ? '检查未通过，先在相同条件下复现 ' + failed[0] + '。' : exceeded
        ? '模型输出达到长度上限，缩小单次检查范围，限制报告长度。' : (failure || '审查') + '环节未通过，先核对原会话的失败记录。',
      requested && '核对审查提出的具体问题，修正后重新审查。',
      files.length && '复查变更文件 ' + files.slice(0, 3).join('、') + '。',
      '确认原因并重新验证后，再判断任务是否完成。',
    ] : [
      recovered.length && '先用 ' + check + ' 复现问题，记录失败条件。',
      exceeded && '上次触发了模型输出上限。先按文件或问题拆分任务，每项只报告关键证据，再汇总结论。',
      files.length && '核对 ' + files.slice(0, 3).join('、') + ' 的相关实现和修改范围。',
      check && '使用 ' + check + ' 验证修改，检查退出码与预期结果。',
      reviewed && '逐个检查已合并文件，对照验收条件完成独立审查。',
    ]).filter(Boolean).join('\n'),
  };
  return { id: turn.answer.id, createdAt: turn.answer.timestamp, kind, result, evidence, modelSuggested: Boolean(idea), ...draft };
}

// One observation per card version per actual turn, even if several workers
// received it. A completed goal is not proof that a card caused the outcome.
function recordUsage(metadata, answer) {
  const refs = new Map();
  const collect = source => {
    for (const ref of source.memoryRefs || []) refs.set(ref.id, ref.version);
  };
  collect(answer);
  let state;
  for (const block of answer.content) {
    if (block.goal) state = block.goal.state;
    for (const agent of block.agents || []) if (!agent.reused) collect(agent);
  }
  for (const [id, version] of refs) {
    const stats = metadata.memoryUsage ??= {};
    const row = stats[id]?.version === version ? stats[id] : { version, turns: 0, completed: 0, paused: 0 };
    row.turns++;
    if (state === 'completed' || state === 'paused') row[state]++;
    stats[id] = row;
  }
}

export function recordEvolution(metadata, turn) {
  if (turn.answer.interrupted) return;
  if (turn.features.trackUsage) recordUsage(metadata, turn.answer);
  if (!turn.features.evolution) return;
  const draft = propose(turn);
  if (!draft) return;
  const matches = item => item.kind === draft.kind && item.title === draft.title && item.text === draft.text;
  if (turn.cards?.some(matches)) return;
  const queue = metadata.reflections ??= [];
  if (queue.some(matches)) return;
  queue.push(draft);
}

export function learningOverview(sessions, cards) {
  const pending = [];
  const usage = {};
  const versions = new Map(cards.map(card => [card.id, card.version]));
  for (const session of sessions) {
    for (const draft of session.reflections || []) {
      if (!versions.has(draft.id)) pending.push({ ...draft, sessionId: session.id, sessionTitle: session.title });
    }
    for (const [id, record] of Object.entries(session.memoryUsage || {})) {
      if (versions.get(id) !== record.version) continue;
      const total = usage[id] ??= { turns: 0, completed: 0, paused: 0, version: record.version };
      total.turns += record.turns;
      total.completed += record.completed;
      total.paused += record.paused;
    }
  }
  return { pending: pending.sort((a, b) => b.createdAt - a.createdAt), usage };
}
