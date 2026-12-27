import { execFile } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import { checkName, checkWorkspace, MAX_RESULT, MAX_FILE_BYTES, resolveFile, readText } from './workspace.js';

const runFile = promisify(execFile);

async function gitExecutable(root) {
  // Resolve outside the project, never through the child process's cwd.
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const file = await fs.realpath(path.join(dir, name)).catch(() => null);
    if (!file) continue;
    const relative = path.relative(root, file);
    if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return file;
  }
  throw new Error('找不到 Git，请先安装 Git 并加入 PATH');
}

async function repository(root, signal) {
  checkWorkspace(root);
  const dir = path.join(root, '.git');
  const stat = await fs.lstat(dir).catch(() => null);
  if (!stat?.isDirectory() || path.relative(dir, await fs.realpath(dir))) {
    throw new Error('请打开带有 .git 目录的仓库根目录');
  }
  const executable = await gitExecutable(root);
  const env = {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1',
    GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0',
  };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const git = async (args, noMatch = false) => {
    signal.throwIfAborted();
    try {
      const { stdout } = await runFile(executable, [
        '--no-pager', '--git-dir=' + dir, '--work-tree=' + root, '-c', 'core.fsmonitor=false',
        '-c', 'core.untrackedCache=false', '-c', 'core.hooksPath=/dev/null', ...args,
      ], { cwd: root, env, signal, windowsHide: true, encoding: 'buffer', maxBuffer: MAX_FILE_BYTES, timeout: 12_000 });
      if (!isUtf8(stdout)) throw new Error('binary');
      return stdout.toString('utf8');
    } catch (error) {
      signal.throwIfAborted();
      if (noMatch && error.code === 1) return '';
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('Git 输出超过 1 MiB，请缩小范围');
      if (error.killed) throw new Error('Git 查询超时');
      throw new Error('无法读取 Git 数据，请检查仓库状态及文件编码');
    }
  };
  // Even status can launch a clean/process filter from a repository config.
  if (await git(['config', '--includes', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process)$'], true)) {
    throw new Error('仓库配置了外部 Git 过滤器，已停止读取');
  }
  return git;
}

async function changedFiles(git, paths) {
  const data = await git(['status', '--porcelain=v1', '-z', '--no-renames', '--ignore-submodules=all',
    '--untracked-files=all', '--', ...paths]);
  const files = [];
  for (const row of data.split('\0')) {
    if (!row) continue;
    const file = row.slice(3);
    try { file.split('/').forEach(checkName); } catch { continue; }
    files.push({ path: file, index: row[0] === '?' ? ' ' : row[0], worktree: row[1] });
  }
  return files;
}

export async function gitStatus(root, signal) {
  const files = await changedFiles(await repository(root, signal), []);
  return { files: files.slice(0, 500), truncated: files.length > 500 };
}

// Read exact blobs, not an external diff driver or a recursive pathspec.
// This also lets us display untracked files without staging them.
export async function gitDiff(root, file, staged, signal) {
  if (typeof file !== 'string' || typeof staged !== 'boolean' || file.includes('\\')) throw new Error('无效的 Git 参数');
  file.split('/').forEach(checkName);
  const git = await repository(root, signal);
  // A staged deletion followed by a new untracked file yields two rows.
  const entry = (await changedFiles(git, [file])).find(item =>
    item.path === file && (staged ? item.index : item.worktree) !== ' ');
  const code = staged ? entry?.index : entry?.worktree;
  if (!code || code === ' ') return '没有可显示的差异';
  if (['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(entry.index + entry.worktree)) {
    throw new Error('该文件存在合并冲突，请先检查冲突内容');
  }
  const before = code === 'A' || code === '?' ? '' : await git(['cat-file', 'blob', (staged ? 'HEAD:' : ':') + file]);
  const after = code === 'D' ? '' : staged ? await git(['cat-file', 'blob', ':' + file]) : await readText(await resolveFile(root, file));
  signal.throwIfAborted();
  if (before.includes('\0') || after.includes('\0')) throw new Error('仅支持 UTF-8 文本差异');
  const patch = createTwoFilesPatch('a/' + file, 'b/' + file, before, after, '', '',
    { stripTrailingCr: true, timeout: 150, context: 3 });
  if (!patch) throw new Error('差异过大，无法在此预览');
  return patch.length > MAX_RESULT ? patch.slice(0, MAX_RESULT) + '\n[差异已截断]' : patch;
}
