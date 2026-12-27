import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { MemoryLibrary } from './memory.js';
import { learningOverview } from './evolution.js';
import { NexusFeatures } from './features.js';

export function isNexusSession(id) {
  return typeof id === 'string' && /^nexus-[0-9a-f-]{36}$/.test(id);
}

const MEMORY_LIMIT = 6000;

function memoryContent({ text, enabled }) {
  if (typeof text !== 'string' || text.length > MEMORY_LIMIT || typeof enabled !== 'boolean') {
    throw new Error('项目记忆格式无效，最多可保存 6000 个字符');
  }
  return { text: text.trim(), enabled: enabled && Boolean(text.trim()) };
}

// Each workspace owns its own files. The first line is sufficient for listing.
export class NexusSessions {
  constructor(homeDir, cwd) {
    const workspace = createHash('sha256').update(path.resolve(cwd)).digest('hex');
    this.workspaceId = workspace;
    this.projectName = path.basename(cwd) || cwd;
    this.directory = path.join(homeDir, '.ccnexus', 'nexus', workspace);
    this.memoryFile = path.join(this.directory, 'memory.json');
    this.library = new MemoryLibrary(this.directory, workspace);
    this.features = new NexusFeatures(this.directory, workspace, this.projectName);
    this.unsaved = new Map();
    this.writes = Promise.resolve();
  }

  async readMemory() {
    let value;
    try {
      value = memoryContent(JSON.parse(await fs.readFile(this.memoryFile, 'utf8')));
    } catch (error) {
      value = { text: '', enabled: false };
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) {
        value.warning = '原有记忆无法读取，本次未使用。保存新内容将替换原文件。';
      }
    }
    return { workspaceId: this.workspaceId, projectName: this.projectName, ...value };
  }

  async memoryOverview() {
    const [note, library, sessions, features] = await Promise.all([
      this.readMemory(), this.library.read(), this.list(true), this.features.read(),
    ]);
    const unfinished = sessions.filter(session => features.values.rememberOpenWork && session.openTasks?.length)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(({ id, title, updatedAt, openTasks }) => ({ id, title, updatedAt, openTasks }));
    return { ...note, cards: library.cards, libraryWarning: library.warning, unfinished, features: features.values,
      evolution: learningOverview(sessions, library.cards) };
  }

  async reviewReflection(input) {
    if (input?.workspaceId !== this.workspaceId) throw new Error('工作区已切换，请重新打开项目记忆');
    const { sessionId, id, action, card } = input;
    if (!['approve', 'dismiss'].includes(action)) throw new Error('无效的复盘操作');
    // Serialize with undo and session saves. The original answer ID also
    // identifies its approved card if the session write fails after approval.
    const record = await this.update(sessionId, async ({ metadata, messages }) => {
      const item = metadata.reflections?.find(draft => draft.id === id);
      const source = messages.find(m => m.role === 'assistant' && m.id === id && m.sessionId === sessionId);
      if (!item || !source || source.interrupted || source.content.some(b => b.change?.state === 'undone')) {
        throw new Error('复盘已处理或原修改已撤销，请重新打开项目记忆');
      }
      if (action === 'approve') {
        if (!['lesson', 'workflow'].includes(card?.kind)) throw new Error('复盘只能保存为经验或流程');
        await this.library.edit({ workspaceId: this.workspaceId, action: 'create', card }, id);
      }
      metadata.reflections = metadata.reflections.filter(draft => draft.id !== id);
      if (!metadata.reflections.length) delete metadata.reflections;
    });
    return { workspaceId: this.workspaceId, persisted: record.persisted };
  }

  async saveMemory(input) {
    if (input?.workspaceId !== this.workspaceId) throw new Error('工作区已切换，请重新打开项目记忆');
    const next = memoryContent(input);
    if (!next.text) {
      await fs.unlink(this.memoryFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
    } else {
      await fs.mkdir(this.directory, { recursive: true });
      const tmp = this.memoryFile + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
        await fs.rename(tmp, this.memoryFile);
      } finally {
        await fs.unlink(tmp).catch(() => {});
      }
    }
    return { workspaceId: this.workspaceId, projectName: this.projectName, ...next };
  }

  file(id) {
    if (!isNexusSession(id)) throw new Error('无效的 Nexus 会话');
    return path.join(this.directory, id + '.jsonl');
  }

  async list(includeEvolution = false) {
    const entries = new Map();
    const names = await fs.readdir(this.directory).catch(error => {
      if (error.code === 'ENOENT' || this.unsaved.size) return [];
      throw error;
    });
    for (const name of names) {
      const id = name.slice(0, -6);
      if (!name.endsWith('.jsonl') || !isNexusSession(id)) continue;
      let handle;
      try {
        handle = await fs.open(this.file(id), 'r');
        for await (const line of handle.readLines()) {
          const metadata = JSON.parse(line);
          if (metadata.id === id) entries.set(id, metadata);
          break;
        }
      } catch (error) {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      } finally {
        await handle?.close();
      }
    }
    for (const [id, record] of this.unsaved) entries.set(id, record.metadata);
    const all = [...entries.values()];
    return includeEvolution ? all : all.map(({ reflections, memoryUsage, openTasks, ...session }) => session);
  }

  async load(id) {
    if (this.unsaved.has(id)) return this.unsaved.get(id);
    const source = await fs.readFile(this.file(id), 'utf8').catch(() => {
      throw new Error('当前工作区找不到该 Nexus 会话');
    });
    const [metadata, ...messages] = source.trimEnd().split('\n').map(line => JSON.parse(line));
    if (metadata.id !== id) throw new Error('Nexus 会话内容与标识不匹配');
    return { metadata, messages };
  }

  update(id, edit, create = false) {
    const operation = this.writes.then(async () => {
      const file = this.file(id);
      const record = create ? { metadata: { id }, messages: [] } : await this.load(id);
      await edit(record);
      const tmp = file + '.' + randomUUID() + '.tmp';
      try {
        await fs.mkdir(this.directory, { recursive: true });
        await fs.writeFile(tmp, [record.metadata, ...record.messages].map(item => JSON.stringify(item)).join('\n') + '\n');
        await fs.rename(tmp, file);
        this.unsaved.delete(id);
      } catch {
        this.unsaved.set(id, record);
        await fs.unlink(tmp).catch(() => {});
      }
      return { ...record, persisted: !this.unsaved.has(id) };
    });
    this.writes = operation.catch(() => {});
    return operation;
  }

  async delete(id) {
    await this.writes;
    await fs.unlink(this.file(id)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    this.unsaved.delete(id);
  }
}
