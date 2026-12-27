import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DEFAULT_MODEL } from './completions.js';
import { createModelProxy } from './modelProxy.js';

const validModel = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,100}$/.test(value);

function modelSettings(model, roleModels = {}) {
  if (!validModel(model)) throw new Error('模型 ID 无效');
  if (!roleModels || typeof roleModels !== 'object' || Array.isArray(roleModels) ||
      Object.entries(roleModels).some(([role, value]) =>
        !['explorer', 'reviewer', 'developer', 'tester'].includes(role) || !validModel(value))) {
    throw new Error('子代理角色或模型 ID 无效');
  }
  return Object.keys(roleModels).length ? { model, roleModels } : { model };
}

// No renderer-provided URL can receive the stored credential.
export function createNexusConnection(directory, safeStorage) {
  const file = path.join(directory, 'sensenova.json');
  const proxy = createModelProxy(directory);
  async function read() {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return { model: DEFAULT_MODEL };
      throw new Error('无法读取 Nexus 连接设置');
    }
  }
  async function info() {
    const { model, roleModels, encrypted } = await read();
    return { ...modelSettings(model, roleModels), configured: Boolean(encrypted) };
  }
  return {
    info,
    proxy,
    async save({ model, roleModels, apiKey, clearKey = false }) {
      const previous = (clearKey || apiKey) && roleModels !== undefined ? {} : await read();
      const settings = modelSettings(model, roleModels === undefined ? previous.roleModels : roleModels);
      let encrypted = clearKey ? undefined : previous.encrypted;
      if (!clearKey && apiKey) {
        if (typeof apiKey !== 'string' || !/^[!-~]{8,512}$/.test(apiKey)) throw new Error('API Key 格式无效');
        if (!safeStorage.isEncryptionAvailable()) throw new Error('系统加密服务不可用，未保存密钥');
        encrypted = safeStorage.encryptString(apiKey).toString('base64');
      }
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(file + '.tmp', JSON.stringify({ ...settings, encrypted }), { mode: 0o600 });
      await fs.rename(file + '.tmp', file);
      return { ...settings, configured: Boolean(encrypted) };
    },
    async resolve() {
      const [{ model, roleModels, encrypted }, route] = await Promise.all([read(), proxy.read()]);
      if (!encrypted) throw new Error('请点击输入框的 Nexus 按钮，配置 SenseNova API Key');
      const settings = modelSettings(model, roleModels);
      if (route.enabled) settings.proxyUrl = route.address;
      try {
        return { ...settings, apiKey: safeStorage.decryptString(Buffer.from(encrypted, 'base64')) };
      } catch {
        throw new Error('无法解密 Nexus 密钥，请重新配置');
      }
    },
  };
}
