import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isUtf8 } from 'node:buffer';

export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_RESULT = 24_000;
export const blocked = /^(?:\.git|\.claude(?:\.json)?|\.codex|\.ccnexus|node_modules|\.env(?:\..*)?|\.npmrc|\.ssh|\.aws|\.gnupg|credentials(?:\.json)?|.*\.(?:key|pem|pfx))$/i;

export function checkName(part) {
  if (!part || part === '.' || part === '..' || blocked.test(part) || /[:*?"<>|\x00-\x1f]|[. ]$/.test(part)
      || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) throw new Error('受保护或无效的路径');
}

export function checkWorkspace(root) {
  if (root.split(path.sep).some(part => blocked.test(part))) throw new Error('当前目录受保护，请选择项目工作区');
}

// Validate each component, including parents of paths that do not yet exist.
export async function resolveFile(root, relative, createParents = false) {
  const parts = relative.replaceAll('\\', '/').split('/');
  parts.forEach(checkName);
  let dir = root;
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part);
    if (createParents) await fs.mkdir(dir).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const stat = await fs.lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(dir, await fs.realpath(dir))) {
      throw new Error('不允许目录链接或别名');
    }
  }
  return path.join(dir, parts.at(-1));
}

export async function readText(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE_BYTES || path.relative(file, await fs.realpath(file))) {
    throw new Error('仅支持工作区内 1 MiB 以内的普通文件');
  }
  const data = await fs.readFile(file);
  if (!isUtf8(data) || data.includes(0)) throw new Error('仅支持 UTF-8 文本');
  return data.toString('utf8');
}
