import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const LIMIT = 200;
const KINDS = ['project', 'lesson', 'task', 'workflow'];
const SCOPES = ['local', 'main', 'team'];

function fields(value) {
  if (!KINDS.includes(value?.kind) || !SCOPES.includes(value.scope)
      || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 80
      || typeof value.text !== 'string' || !value.text.trim() || value.text.length > 1200
      || typeof value.done !== 'boolean' || (value.done && value.kind !== 'task')) {
    throw new Error('请检查记忆类型和共享范围，标题最多 80 字，内容最多 1200 字');
  }
  return { title: value.title.trim(), text: value.text.trim(), kind: value.kind, scope: value.scope, done: value.done };
}

// The original memory.json remains a separately controlled, always-on note.
export class MemoryLibrary {
  constructor(directory, workspaceId) {
    this.workspaceId = workspaceId;
    this.file = path.join(directory, 'memories.json');
    this.writes = Promise.resolve();
  }

  async read() {
    try {
      const items = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (!Array.isArray(items) || items.length > LIMIT || new Set(items.map(c => c.id)).size !== items.length) {
        throw new Error('无效的记忆库');
      }
      const cards = items.map(item => {
        const { id, version, updatedAt } = item;
        if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) ||
            !Number.isSafeInteger(version) || version < 1 || !Number.isFinite(updatedAt)) throw new Error('无效的记忆条目');
        return { id, version, updatedAt, ...fields(item) };
      });
      return { cards };
    } catch (error) {
      if (error.code === 'ENOENT') return { cards: [] };
      return { cards: [], warning: '无法读取项目记忆库，已暂停检索和写入。原文件保持不变。' };
    }
  }

  edit(input, approvedId) {
    const operation = this.writes.then(async () => {
      if (input?.workspaceId !== this.workspaceId) throw new Error('工作区已切换，请重新打开项目记忆');
      const { cards, warning } = await this.read();
      if (warning) throw new Error(warning);
      const { action, id, version } = input;
      if (!['create', 'update', 'delete'].includes(action)) throw new Error('无效的记忆操作');
      const existing = cards.find(item => item.id === id);
      if (approvedId && (!/^[a-f0-9-]{36}$/.test(approvedId) || cards.some(item => item.id === approvedId))) {
        throw new Error('复盘已处理，请重新打开项目记忆');
      }
      if (action !== 'create' && (!existing || existing.version !== version)) {
        throw new Error('这条记忆已修改或已删除，请重新打开记忆库');
      }
      if (action === 'create' && cards.length >= LIMIT) throw new Error('该项目已有 200 条记忆，请先整理');
      if (action !== 'create') cards.splice(cards.indexOf(existing), 1);
      if (action !== 'delete') {
        const content = fields(input.card);
        if (cards.some(item => item.kind === content.kind && item.text === content.text && item.title === content.title)) {
          throw new Error('已存在相同的记忆');
        }
        cards.unshift({ ...content, id: action === 'create' ? approvedId || randomUUID() : id,
          version: action === 'create' ? 1 : version + 1, updatedAt: Date.now() });
      }
      if (!cards.length) await fs.unlink(this.file);
      else {
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        const tmp = this.file + '.' + randomUUID() + '.tmp';
        try {
          await fs.writeFile(tmp, JSON.stringify(cards), { flag: 'wx', mode: 0o600 });
          await fs.rename(tmp, this.file);
        } finally {
          await fs.unlink(tmp).catch(() => {});
        }
      }
      return { workspaceId: this.workspaceId, cards };
    });
    this.writes = operation.catch(() => {});
    return operation;
  }
}

// Lexical recall is local. Split identifiers and use adjacent Han characters
// so e.g. "登录超时" still matches "修复登录接口超时".
const common = new Set([
  'the and for from this that with use check fix please file code project task team solo retry goal',
  '帮我 请帮 请你 一下 文件 项目 代码 检查 继续 任务 当前 问题 修复 需要 如何 使用',
  '这个 这些 可以 分析 查看 相关 执行 修改 进行 实现 处理 开发 功能 以及 是否 完成',
].join(' ').split(' '));
// Template wording and generic file extensions do not identify a workflow.
const workflowNoise = new Set('node js ts tsx jsx cjs mjs json md txt 流程 验证 核对 确认 相关 命令 默认 结果 独立 审查 通过 预期 复测 失败 修改 问题'.split(' '));
function terms(text) {
  const words = new Set();
  const normalized = text.normalize('NFKC').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  for (const word of normalized.match(/[\p{Script=Han}]+|[a-z][a-z0-9]+|[0-9]{3,}/gu) || []) {
    if (/^\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length; i++) words.add(word.slice(i - 1, i + 1));
    } else words.add(word);
  }
  for (const token of common) words.delete(token);
  return words;
}

export function recall(cards, query, teamOnly = false) {
  const wanted = terms(query.slice(0, 4000));
  if (!wanted.size) return [];
  const matches = cards.filter(c => !c.done && (c.scope === 'team' || (!teamOnly && c.scope === 'main')))
    .map(card => {
      const title = terms(card.title);
      const body = terms(card.text);
      const hits = new Set();
      let score = 0;
      for (const token of wanted) {
        if (card.kind === 'workflow' && workflowNoise.has(token)) continue;
        if (title.has(token)) score += 4;
        else if (body.has(token)) score += token.length >= 4 || /^\p{Script=Han}/u.test(token) ? 2 : 1;
        else continue;
        hits.add(token);
      }
      return { card, score, hits };
    })
    .filter(item => item.score >= 2)
    .sort((a, b) => b.score - a.score || b.card.updatedAt - a.card.updatedAt);
  const selected = [];
  let remaining = 2400;
  for (const match of matches) {
    const { card, hits } = match;
    // Shared boilerplate such as "资料编号" should not retrieve a second
    // project's record when its hits are a strict subset of a better match.
    if (selected.some(top => top.score > match.score && top.hits.size > hits.size && hits.isSubsetOf(top.hits))) continue;
    const size = card.title.length + card.text.length;
    if (remaining < size) continue;
    selected.push(match);
    remaining -= size;
    if (selected.length === 3) break;
  }
  return selected.map(match => match.card);
}

// Only the current model input receives the body. History and agent logs
// retain identifiers so that old cards are not replayed or summarized.
export function referencesFor(cards, query, target, teamOnly = false) {
  if (!cards?.length) return;
  const selected = recall(cards, query, teamOnly);
  if (!selected.length) return;
  target.memoryRefs = selected.map(({ id, version }) => ({ id, version }));
  if (selected.some(card => card.scope === 'main')) target.mainOnlyMemory = true;
  return selected.map(({ kind, title, text }) => ({ kind, title, text }));
}

export function referenceUsage(answer, cards) {
  const used = new Map();
  const collect = (refs, actor) => {
    for (const { id, version } of refs || []) {
      if (!used.has(id)) {
        const card = cards.find(item => item.id === id && item.version === version);
        used.set(id, { id, title: card?.title || '已修改或移除的记忆', actors: [] });
      }
      const actors = used.get(id).actors;
      if (!actors.includes(actor)) actors.push(actor);
    }
  };
  collect(answer.memoryRefs, '主代理');
  for (const block of answer.content) {
    for (const agent of block.agents || []) {
      if (!agent.reused) collect(agent.memoryRefs, '#' + agent.number + ' ' + agent.name);
    }
  }
  return [...used.values()];
}

// Read the session index to show resumable work, without opening transcripts
// from other sessions or giving them to the model.
export function openWork(messages) {
  let plan;
  let team;
  let goal;
  const replaced = new Set();
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'assistant') continue;
    const applied = new Set();
    for (const block of messages[i].content.toReversed()) {
      if (block.type === 'tool_result' && !block.is_error) applied.add(block.tool_use_id);
      if (block.type !== 'tool_use') continue;
      if (block.name === 'update_plan' && !plan && applied.has(block.id) && Array.isArray(block.input.plan)) {
        plan = block.input.plan.filter(step => step.status !== 'completed').map(step => step.step);
      }
      if (block.name !== 'delegate_tasks' || !block.agents) continue;
      if (block.goal) {
        // A new explicit goal supersedes the previous goal in this session.
        // Its older batches remain visible in history, never queued for retry.
        goal ??= block.goal.state === 'completed' ? [] : ['目标 · ' + block.goal.acceptance];
        continue;
      }
      if (block.retryOf) replaced.add(block.retryOf);
      if (team || replaced.has(block.id)) continue;
      const unfinished = block.agents.filter(a => a.status !== 'completed');
      if (unfinished.length) team = unfinished.map(a => a.name + ' · ' + a.prompt.slice(0, 160));
    }
    if (plan && team && goal) break;
  }
  return [...new Set([...(goal || []), ...(team || []), ...(plan || [])])];
}
