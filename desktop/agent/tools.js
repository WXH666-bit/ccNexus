import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { blocked, checkName, checkWorkspace, MAX_FILE_BYTES, MAX_RESULT, readText, resolveFile } from './workspace.js';
import { commandOptions, runCommand } from './terminal.js';
import { gitStatus, gitDiff } from './git.js';

function tool(name, description, fields, options = {}) {
  const properties = { ...Object.fromEntries(fields.map(field => [field, { type: 'string' }])), ...options };
  return { type: 'function', function: {
    name, description,
    parameters: { type: 'object', properties, required: fields, additionalProperties: false },
  } };
}

export const readTools = [
  tool('Glob', 'List workspace files by glob, e.g. **/*.js or **/*.', ['pattern']),
  tool('Grep', 'Search workspace text files for a literal string. Returns path, line and match.', ['pattern']),
  tool('Read', 'Read a UTF-8 file using its workspace-relative path.', ['file_path']),
  tool('GitStatus', 'List staged, working tree and untracked changes in this workspace. Read only.', []),
  tool('GitDiff', 'Preview the current file against the index, including untracked files. Set staged=true to compare index with HEAD.', ['file_path'], {
    staged: { type: 'boolean' },
  }),
  tool('update_plan', 'Replace the visible task list. Provide all steps, with at most one in_progress. Use the user’s language.', ['plan'], {
    plan: { type: 'array', minItems: 1, maxItems: 12, items: {
      type: 'object', additionalProperties: false, required: ['step', 'status'], properties: {
        step: { type: 'string', maxLength: 180 },
        status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
      },
    } },
  }),
];
export const tools = [
  ...readTools,
  tool('Edit', 'Replace one exact, unique substring in an existing text file. Read it first.', ['file_path', 'old_string', 'new_string']),
  tool('Write', 'Create a NEW UTF-8 file. For existing files use Edit.', ['file_path', 'content']),
  tool('shell_command', 'With approval run node --check <file>, node --test <file> or node <file>. One workspace-relative JS file, no shell syntax. Only the entry file and explicit read_files can be read. No writes or subprocesses.', ['command'], {
    read_files: { type: 'array', items: { type: 'string' }, maxItems: 24, description: 'Additional workspace-relative input files, including imported modules. No directories.' },
    timeout_ms: { type: 'integer', minimum: 1000, maximum: 120000 },
  }),
];

export async function replaceText(file, expected, content, signal) {
  const tmp = path.join(path.dirname(file), '.nexus-' + randomUUID() + '.tmp');
  try {
    if (content !== null) await fs.writeFile(tmp, content, { flag: 'wx', mode: (await fs.stat(file)).mode });
    if (await readText(file) !== expected) throw new Error('文件已被其他操作修改，已取消覆盖');
    signal?.throwIfAborted();
    if (content === null) await fs.unlink(file);
    else await fs.rename(tmp, file);
  } finally {
    if (content !== null) await fs.unlink(tmp).catch(() => {});
  }
}

async function search(root, pattern, grep, signal, draft) {
  if (!pattern || pattern.length > 256) throw new Error('无效的搜索条件');
  const results = [];
  let visited = 0;
  function match(relative, content) {
    if (!grep) {
      if (path.matchesGlob(relative, pattern)) results.push(relative);
      return;
    }
    if (!content) return;
    for (const [index, line] of content.split('\n').entries()) {
      if (line.includes(pattern)) results.push(relative + ':' + (index + 1) + ': ' + line.slice(0, 400));
      if (results.length >= 100) return;
    }
  }
  for (const file of draft?.files() || []) {
    if (results.length >= 100) break;
    match(file.path, file.text);
  }
  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      signal.throwIfAborted();
      if (results.length >= 100 || ++visited > 5000) return;
      if (blocked.test(entry.name) || entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const name = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['dist', 'build', 'coverage'].includes(entry.name)) await walk(name);
        continue;
      }
      if (!entry.isFile()) continue;
      const relative = path.relative(root, name).replaceAll('\\', '/');
      if (draft?.changed(relative)) continue;
      match(relative, grep ? await readText(name).catch(() => null) : null);
    }
  }
  await walk(root);
  if (visited > 5000 || results.length >= 100) results.push('[搜索达到上限]');
  return results.join('\n').slice(0, MAX_RESULT) || '无匹配项';
}

export function parseCall(call) {
  const spec = tools.find(item => item.function.name === call.function.name)?.function;
  if (!spec) throw new Error('未知工具');
  let input;
  try { input = JSON.parse(call.function.arguments); } catch { throw new Error('工具参数 JSON 无效'); }
  const { required, properties } = spec.parameters;
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || required.some(k => !Object.hasOwn(input, k))
      || Object.keys(input).some(k => !Object.hasOwn(properties, k)
        || (properties[k].type === 'string' && typeof input[k] !== 'string'))) throw new Error('工具参数不匹配');
  if (spec.name === 'GitDiff' && 'staged' in input && typeof input.staged !== 'boolean') throw new Error('staged 必须为布尔值');
  if (spec.name === 'shell_command') commandOptions(input);
  if (spec.name === 'update_plan') {
    if (!Array.isArray(input.plan) || !input.plan.length || input.plan.length > 12 || input.plan.some(item =>
      !item || Object.keys(item).length !== 2 || typeof item.step !== 'string' || !item.step.trim() || item.step.length > 180
      || !['pending', 'in_progress', 'completed'].includes(item.status))
      || input.plan.filter(item => item.status === 'in_progress').length > 1) {
      throw new Error('计划需包含 1 至 12 个步骤，最多一个步骤进行中');
    }
  }
  if (input.file_path) input.file_path = input.file_path.replaceAll('\\', '/');
  return input;
}

// The conversation already contains the exact replacement. Keeping its offset
// and a content digest lets us undo across restarts without copying whole files.
export function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function pendingEdits(messages) {
  const changes = new Map();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const block of message.content) {
      if (block.type !== 'tool_use' || block.change?.state !== 'pending') continue;
      const file = block.input.file_path;
      if (!changes.has(file)) changes.set(file, []);
      changes.get(file).push(block);
    }
  }
  return changes;
}

export async function executeTool({ block, root, signal, mode, approve, changes, onOutput, draft }) {
  const { name, input } = block;
  signal.throwIfAborted();
  checkWorkspace(root);
  if (name === 'update_plan') return '已更新任务列表';
  if (name === 'GitStatus') {
    const { files, truncated } = await gitStatus(root, signal);
    const rows = files.map(item => item.index + item.worktree + ' ' + item.path).join('\n');
    if (!rows) return '没有可见的 Git 变更';
    return 'Index / Worktree / Path\n' + rows.slice(0, MAX_RESULT) +
      (truncated || rows.length > MAX_RESULT ? '\n[列表已截断]' : '');
  }
  if (name === 'GitDiff') return gitDiff(root, input.file_path, input.staged ?? false, signal);
  if (name === 'Glob' || name === 'Grep') return search(root, input.pattern, name === 'Grep', signal, draft);
  if (name === 'Read') {
    const text = draft ? await draft.read(input.file_path) : await readText(await resolveFile(root, input.file_path));
    return text.length > MAX_RESULT ? text.slice(0, MAX_RESULT) + '\n[内容已截断]' : text;
  }
  if (mode === 'plan') throw new Error('计划模式仅允许读取');
  if (name === 'shell_command') return runCommand(root, input, signal, approve, onOutput);
  if (name !== 'Write' && name !== 'Edit') throw new Error('未知工具');
  input.file_path.replaceAll('\\', '/').split('/').forEach(checkName);
  if (!draft && mode !== 'acceptEdits') await approve();
  signal.throwIfAborted();
  const create = name === 'Write';
  const file = draft ? null : await resolveFile(root, input.file_path, create);
  const before = draft ? await draft.read(input.file_path, create) : create ? null : await readText(file);
  let after = input.content;
  if (!create) {
    const target = input.old_string;
    if (!target || !before.includes(target) || before.indexOf(target) !== before.lastIndexOf(target)) {
      throw new Error('原文未匹配或匹配多处，请重新读取并提供唯一片段');
    }
    after = before.replace(target, () => input.new_string);
    if (after === before) throw new Error('内容无变化');
  }
  if (Buffer.byteLength(after) > MAX_FILE_BYTES || after.includes('\0')) throw new Error('只支持 1 MiB 以内的文本');
  if (draft) {
    signal.throwIfAborted();
    draft.stage(block, after);
    return '已更新独立草稿，等待用户合并。尚未写入项目。';
  }
  const edits = changes.get(input.file_path) || [];
  const previous = edits.at(-1);
  if (previous && (create || previous.change.hash !== digest(before))) throw new Error('文件在上次编辑后已变更，请先审查');
  signal.throwIfAborted();
  if (create) await fs.writeFile(file, after, { flag: 'wx' });
  else await replaceText(file, before, after, signal);
  block.change = { state: 'pending', hash: digest(after), offset: create ? 0 : before.indexOf(input.old_string) };
  edits.push(block);
  changes.set(input.file_path, edits);
  return create ? '已创建文件' : '已完成精确替换';
}

export async function undoChange(root, relative, changes, signal) {
  checkWorkspace(root);
  const edits = changes.get(relative);
  if (!edits?.length) throw new Error('当前会话没有待撤销的编辑');
  const file = await resolveFile(root, relative);
  const current = await readText(file);
  let original = current;
  for (const { change, input, name } of [...edits].reverse()) {
    if (original === null || digest(original) !== change.hash) throw new Error('文件已被其他操作修改，已取消撤销');
    if (name === 'Write' && original === input.content) {
      original = null;
    } else if (name === 'Edit' && original.startsWith(input.new_string, change.offset)) {
      original = original.slice(0, change.offset) + input.old_string + original.slice(change.offset + input.new_string.length);
    } else throw new Error('撤销记录不匹配');
  }
  await replaceText(file, current, original, signal);
  for (const block of edits) block.change.state = 'undone';
  return original === null;
}
