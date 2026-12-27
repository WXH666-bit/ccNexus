import { promises as fs } from 'node:fs';
import { createTwoFilesPatch } from 'diff';
import { checkName, checkWorkspace, readText, resolveFile } from './workspace.js';
import { digest, replaceText } from './tools.js';

// Relative paths are slash-normalized by parseCall. On Windows two spellings
// of the same name must share one baseline, one approval and one undo chain.
const keyOf = name => process.platform === 'win32' ? name.toLowerCase() : name;
const overlaps = (a, b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/');

async function currentText(root, path) {
  try {
    return await readText(await resolveFile(root, path));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// A private view over the project. Only explicit reads and edits need memory.
// The host never creates a worktree, a copy of the repository or a draft file.
export class AgentDraft {
  constructor(root, changes) {
    this.root = root;
    this.changes = changes;
    this.entries = new Map();
  }

  async read(path, create = false) {
    path.split('/').forEach(checkName);
    const key = keyOf(path);
    let entry = this.entries.get(key);
    if (!entry) {
      const original = await currentText(this.root, path);
      const canonical = [...this.changes.keys()].find(name => keyOf(name) === key) || path;
      entry = { key, path: canonical, original, text: original, edits: [] };
      this.entries.set(key, entry);
    }
    if (create && entry.text !== null) throw new Error('目标文件已存在，请用 Edit');
    if (!create && entry.text === null) throw new Error('文件不存在');
    return entry.text;
  }

  files() {
    return [...this.entries.values()].filter(file => file.original !== file.text);
  }

  changed(path) {
    const file = this.entries.get(keyOf(path));
    return file && file.original !== file.text;
  }

  stage(block, text) {
    const file = this.entries.get(keyOf(block.input.file_path));
    if (this.files().some(other => other !== file && overlaps(file.key, other.key))) {
      throw new Error('草稿内存在文件与目录重名');
    }
    block.input.file_path = file.path;
    const offset = file.text === null ? 0 : file.text.indexOf(block.input.old_string);
    file.edits.push({ block, change: { state: 'pending', offset, hash: digest(text) } });
    file.text = text;
  }

  conflicts(other) {
    return this.files().some(a => other.files().some(b => overlaps(a.key, b.key)));
  }

  preview() {
    return this.files().map(({ path, original, text }) => {
      const patch = createTwoFilesPatch('a/' + path, 'b/' + path, original ?? '', text, '', '',
        { timeout: 150, context: 3 });
      if (!patch || patch.length > 200_000) throw new Error(path + ' 差异过大，无法完整审查，请拆分任务');
      return { path, patch, created: original === null };
    });
  }

  async validate(signal) {
    checkWorkspace(this.root);
    for (const { path, original } of this.files()) {
      signal.throwIfAborted();
      const previous = this.changes.get(path)?.at(-1);
      if (await currentText(this.root, path) !== original ||
          (previous && (original === null || previous.change.hash !== digest(original)))) {
        throw new Error(path + ' 已被修改，请基于最新内容重试');
      }
    }
  }

  async merge({ signal, publishEdit, checkpoint }, agent) {
    // Check every path again after the user has reviewed the diff. Each write
    // also verifies its exact baseline immediately before replacement.
    await this.validate(signal);
    for (const file of this.files()) {
      signal.throwIfAborted();
      const create = file.original === null;
      const target = await resolveFile(this.root, file.path, create);
      signal.throwIfAborted();
      if (create) await fs.writeFile(target, file.text, { flag: 'wx' });
      else await replaceText(target, file.original, file.text, signal);
      const pending = this.changes.get(file.path) || [];
      this.changes.set(file.path, pending);
      for (const { block, change } of file.edits) {
        block.change = change;
        pending.push(block);
        publishEdit(block, '已合并开发代理 #' + agent.number + ' 的修改');
      }
      (agent.mergedPaths ??= []).push(file.path);
      await checkpoint();
    }
  }
}

export async function reviewDrafts(options, group, notify) {
  const { turn, block, approve } = options;
  const { signal } = turn;
  const ready = [];
  for (const { agent, draft } of group) {
    if (agent.status !== 'review') continue;
    try {
      await draft.validate(signal);
      ready.push({ agent, draft, files: draft.preview() });
    } catch (error) {
      agent.status = signal.aborted ? 'cancelled' : 'error';
      agent.resultText = signal.aborted ? '任务已停止' : error.message;
    }
  }
  if (!ready.length) return notify();
  const proposals = ready.map(({ agent, draft, files }) => {
    agent.conflicts = ready.filter(other => other.draft !== draft && draft.conflicts(other.draft))
      .map(other => other.agent.number);
    return { id: agent.id, number: agent.number, conflicts: agent.conflicts, files };
  });
  notify();
  let selection;
  try {
    selection = await approve('MergeDrafts', { batchId: block.id, proposals }, block.id);
    const chosen = proposals.filter(p => Array.isArray(selection) && selection.includes(p.id));
    if (!chosen.length || chosen.length !== selection.length ||
        chosen.some(p => chosen.some(other => p.conflicts.includes(other.number)))) {
      turn.denied = true;
      throw new Error('选择无效或草稿冲突，未执行合并');
    }
  } catch (error) {
    for (const { agent } of ready) {
      agent.status = signal.aborted ? 'cancelled' : 'error';
      agent.resultText = signal.aborted ? '任务已停止' : error.message;
    }
    notify();
    return;
  }
  for (const { agent, draft } of ready) {
    if (!selection.includes(agent.id)) {
      agent.status = 'cancelled';
      agent.resultText = '未选择此草稿，未写入项目';
    } else {
      try {
        await draft.merge({ ...options, signal }, agent);
        agent.status = 'completed';
      } catch (error) {
        agent.status = signal.aborted ? 'cancelled' : 'error';
        agent.resultText = (agent.mergedPaths?.length ? '已合并 ' + agent.mergedPaths.length + ' 个文件。' : '')
          + (signal.aborted ? '任务已停止' : error.message);
      }
    }
    notify();
  }
}
