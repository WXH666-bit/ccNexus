import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const FEATURE_DEFAULTS = Object.freeze({
  autoPlan: false,
  autoDelegate: false,
  retryBusy: false,
  autoSummary: false,
  recallMemory: false,
  trackUsage: false,
  rememberOpenWork: false,
  evolution: false,
  learnSuccess: false,
  learnFailure: false,
});

function validate(changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) ||
      Object.entries(changes).some(([key, value]) => !Object.hasOwn(FEATURE_DEFAULTS, key) || typeof value !== 'boolean')) {
    throw new Error('无效的 Nexus 功能设置');
  }
  return changes;
}

// Workspace policy is owned by the host, never supplied by the chat payload.
export class NexusFeatures {
  constructor(directory, workspaceId, projectName) {
    this.file = path.join(directory, 'features.json');
    this.workspaceId = workspaceId;
    this.projectName = projectName;
    this.writes = Promise.resolve();
  }

  async load() {
    const snapshot = { workspaceId: this.workspaceId, projectName: this.projectName, values: { ...FEATURE_DEFAULTS } };
    try {
      const data = validate(JSON.parse(await fs.readFile(this.file, 'utf8')));
      Object.assign(snapshot.values, data);
    } catch (error) {
      if (error.code !== 'ENOENT') snapshot.warning = '功能设置无法读取，自动功能已关闭。请检查文件或重置设置。';
    }
    return snapshot;
  }

  async read() {
    await this.writes;
    return this.load();
  }

  save(input) {
    const operation = this.writes.then(async () => {
      if (input?.workspaceId !== this.workspaceId) throw new Error('工作区已切换，请重新打开功能设置');
      const current = await this.load();
      const reset = input.reset === true;
      if (current.warning && !reset) throw new Error(current.warning);
      const values = reset ? { ...FEATURE_DEFAULTS } : { ...current.values, ...validate(input.changes) };
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(tmp, JSON.stringify(values), { flag: 'wx', mode: 0o600 });
        await fs.rename(tmp, this.file);
      } finally {
        await fs.unlink(tmp).catch(() => {});
      }
      return { workspaceId: this.workspaceId, projectName: this.projectName, values };
    });
    this.writes = operation.catch(() => {});
    return operation;
  }
}
