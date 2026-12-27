import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { MAX_RESULT, readText, resolveFile } from './workspace.js';

// Using an explicit list avoids the CLI runner's glob walk, which would need
// directory-wide read permission. No model text is interpolated into this code.
const TEST_RUNNER = [
  "const tests = require('node:test').run({ files: [process.argv[1]], isolation: 'none' })",
  "tests.on('test:fail', () => { process.exitCode = 1 })",
  "tests.compose(new (require('node:test/reporters').spec)()).pipe(process.stdout)",
].join(';\n');

export function commandOptions(input) {
  const { command, read_files = [], timeout_ms = 45_000 } = input;
  const match = /^node (?:(--test|--check) )?([^\r\n]+)$/.exec(command);
  if (!match || !/\.[cm]?js$/i.test(match[2]) || /^[- ]|[;&\x60$()!]|[\u202a-\u202e\u2066-\u2069]/.test(match[2])) {
    throw new Error('只支持 node [--check 或 --test] 加一个工作区内的 JS 文件路径');
  }
  if (!Number.isInteger(timeout_ms) || timeout_ms < 1000 || timeout_ms > 120_000) throw new Error('超时范围为 1–120 秒');
  if (!Array.isArray(read_files) || read_files.length > 24 || read_files.some(file => typeof file !== 'string')) {
    throw new Error('最多允许 24 个额外只读文件');
  }
  return { flag: match[1], paths: [...new Set([match[2], ...read_files])], timeout: timeout_ms };
}

export async function runCommand(root, input, signal, approve, onOutput) {
  const { flag, paths, timeout } = commandOptions(input);
  const inspect = async relative => {
    const file = await resolveFile(root, relative);
    if (file.includes('*') || /[\u202a-\u202e\u2066-\u2069]/.test(file)) throw new Error('无效的命令路径');
    return { file, content: await readText(file) };
  };
  const files = await Promise.all(paths.map(inspect));
  const args = ['--permission', ...files.map(({ file }) => '--allow-fs-read=' + file)];
  if (flag === '--test') args.push('-e', TEST_RUNNER, '--', files[0].file);
  else args.push(...(flag ? [flag] : []), files[0].file);
  if (args.join(' ').length > 28_000) throw new Error('文件路径过长，请减少附加文件');
  signal.throwIfAborted();
  await approve();
  for (const [index, relative] of paths.entries()) {
    signal.throwIfAborted();
    if ((await inspect(relative)).content !== files[index].content) throw new Error('审批期间文件已更改，请重新确认');
  }
  signal.throwIfAborted();

  // This is a guard against unintended operations in trusted code. Node's
  // permission model does not isolate malicious code or restrict networking.
  const env = { ELECTRON_RUN_AS_NODE: '1', NO_COLOR: '1', PATH: '', NODE_V8_COVERAGE: '' };
  for (const key of ['SystemRoot', 'LANG']) if (process.env[key]) env[key] = process.env[key];
  const child = spawn(process.execPath, args, {
    env, cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let output = '';
    let truncated = false;
    let total = 0;
    let queued = '';
    let flushTimer;
    let stopped;
    const stop = reason => {
      if (stopped) return;
      stopped = reason;
      child.kill('SIGKILL');
    };
    const abort = () => stop('命令已取消');
    const deadline = setTimeout(() => stop('命令超时（' + timeout / 1000 + ' 秒）'), timeout);
    signal.addEventListener('abort', abort, { once: true });
    const flush = () => {
      if (queued && !signal.aborted) onOutput?.(queued);
      queued = '';
      flushTimer = undefined;
    };
    const consume = chunk => {
      if (stopped) return;
      total += Buffer.byteLength(chunk);
      if (total > 512 * 1024) return stop('命令输出超过 512 KiB，已停止');
      const text = stripVTControlCharacters(chunk);
      if (output.length + text.length > MAX_RESULT) truncated = true;
      output = (output + text).slice(-MAX_RESULT);
      queued = (queued + text).slice(-MAX_RESULT);
      flushTimer ??= setTimeout(flush, 60);
    };
    child.stdout.setEncoding('utf8').on('data', consume);
    child.stderr.setEncoding('utf8').on('data', consume);
    child.on('error', error => { stopped ||= '命令启动失败 · ' + error.message; });
    child.on('close', (code, reason) => {
      signal.removeEventListener('abort', abort);
      clearTimeout(deadline);
      clearTimeout(flushTimer);
      flush();
      const status = stopped || (reason ? '命令终止 · ' + reason : 'Exit code ' + code);
      const result = (truncated ? '[较早的输出已截断]\n' : '') + (output ? output.trimEnd() + '\n' : '') + status;
      if (stopped || code !== 0) reject(new Error(result));
      else resolve(result);
    });
  });
}
