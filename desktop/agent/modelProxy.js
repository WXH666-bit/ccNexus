import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Agent, ProxyAgent } from 'undici';

function parseSettings(input) {
  if (typeof input?.enabled !== 'boolean' || typeof input.address !== 'string' || input.address.length > 320) {
    throw new Error('模型代理设置无效');
  }
  const address = input.address.trim();
  if (!address && !input.enabled) return { enabled: false, address: '' };
  const value = /^\d+$/.test(address) ? '127.0.0.1:' + address : address;
  // Parse the port explicitly. URL strips the default HTTP and HTTPS ports.
  const match = /^(?:(https?|socks5):\/\/)?([a-z0-9._-]+|\[[a-f0-9:]+\]):(\d{1,5})\/?$/i.exec(value);
  if (!match || +match[3] < 1 || +match[3] > 65535) {
    throw new Error('请输入 1–65535 的本机代理端口，或包含端口的代理地址。请勿填写账号、密码或路径。');
  }
  const [, scheme = 'http', host, port] = match;
  const url = URL.parse('http://' + host);
  if (!url?.hostname || url.hostname !== host.toLowerCase()) throw new Error('请检查代理主机名或 IP 地址');
  return { enabled: input.enabled, address: scheme.toLowerCase() + '://' + url.hostname + ':' + Number(port) };
}

// Keep routing preferences separate from the API key and workspace data.
export function createModelProxy(directory) {
  const file = path.join(directory, 'model-proxy.json');
  let writes = Promise.resolve();
  return {
    async read() {
      await writes;
      try {
        return parseSettings(JSON.parse(await fs.readFile(file, 'utf8')));
      } catch (error) {
        if (error.code === 'ENOENT') return { enabled: false, address: '' };
        throw new Error('无法读取模型代理设置，已暂停请求。请重新保存代理地址或关闭代理。');
      }
    },
    save(input) {
      const operation = writes.then(async () => {
        const settings = parseSettings(input);
        await fs.mkdir(directory, { recursive: true });
        const tmp = file + '.' + randomUUID() + '.tmp';
        try {
          await fs.writeFile(tmp, JSON.stringify(settings), { flag: 'wx', mode: 0o600 });
          await fs.rename(tmp, file);
        } finally {
          await fs.unlink(tmp).catch(() => {});
        }
        return settings;
      });
      writes = operation.catch(() => {});
      return operation;
    },
  };
}

// Only the model fetch receives this dispatcher. Graceful close lets a
// previous route finish its in-flight streams without serving new calls.
const direct = new Agent();
let proxy;
export function modelDispatcher(address) {
  if (proxy?.address !== address) {
    const previous = proxy;
    proxy = address ? { address, agent: new ProxyAgent(address) } : undefined;
    void previous?.agent.close().catch(() => {});
  }
  return proxy?.agent ?? direct;
}
