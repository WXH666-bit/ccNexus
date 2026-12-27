import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { complete, CHAT_URL, DEFAULT_MODEL } from '../desktop/agent/completions.js';
import { createNexusConnection } from '../desktop/agent/connection.js';
import { createNexusAgent } from '../desktop/agent/controller.js';
import { FEATURE_DEFAULTS } from '../desktop/agent/features.js';
import { describeContext, prepareHistory } from '../desktop/agent/context.js';
import { recall } from '../desktop/agent/memory.js';
import { applyStreamEventToBlocks, createStreamingBlockState } from '../src/utils/streamingBlocks.js';
import { executeTool, parseCall } from '../desktop/agent/tools.js';
import { createDesktopChatController } from '../desktop/runtime/chatController.js';
import { DesktopSessionService } from '../desktop/runtime/sessionService.js';
import { WorkspaceFileService } from '../desktop/runtime/workspaceFiles.js';
import { extractMessagesUsedTokens } from '../src/utils/contextUsage.js';

const key = 'test-only-' + randomUUID();
const access = { model: DEFAULT_MODEL, apiKey: key };
const call = (name, input) => ({ id: randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(input) } });
const write = (file_path, content) => call('Write', { file_path, content });
const edit = (file_path, old_string, new_string) => call('Edit', { file_path, old_string, new_string });
const usage = { input_tokens: 90, cache_read_input_tokens: 30, output_tokens: 7 };

async function fixture(t, changes) {
  const base = path.resolve('tests/tmp');
  await fs.mkdir(base, { recursive: true });
  const homeDir = await fs.mkdtemp(path.join(base, 'nexus-test-'));
  t.after(() => fs.rm(homeDir, { recursive: true, force: true }));
  const cwd = path.join(homeDir, 'workspace');
  await fs.mkdir(cwd);
  if (changes) {
    const store = new DesktopSessionService({ homeDir, cwd }).nexus;
    await store.features.save({ workspaceId: store.workspaceId, changes });
  }
  const workspaceFiles = new WorkspaceFileService({ cwd });
  const file = name => path.join(cwd, name);
  const open = (steps = [], options = {}) => {
    const sessions = new DesktopSessionService({ homeDir, cwd });
    const requests = [];
    const events = [];
    const generate = async params => {
      requests.push(structuredClone(params.messages));
      const step = steps.shift();
      if (typeof step === 'function') return step(params);
      if (!step) throw new Error('Unexpected generation');
      if (typeof step === 'string') {
        params.onText(step);
        return { assistant: { role: 'assistant', content: step }, usage };
      }
      return { assistant: { role: 'assistant', content: '', tool_calls: step }, usage: { ...usage, input_tokens: 15 } };
    };
    const nexus = createNexusAgent({
      sessions, workspaceFiles, connection: { resolve: async () => access }, generate, ...options,
    });
    // No SDK runtime, daemon, CLI credentials, provider or Claude directories.
    const chat = createDesktopChatController({ workspaceFiles, sessions, nexus, runtime: {} });
    const send = (message, handler) => chat.handle(message, event => {
      events.push(structuredClone(event));
      handler?.(event);
    });
    const ask = (args = {}, handler) => send({
      type: 'chat', engine: 'nexus', text: '第一条消息', turnId: randomUUID(), ...args,
    }, handler);
    return { chat, send, ask, sessions, events, requests, nexus };
  };
  return { open, homeDir, file, cwd, workspaceFiles };
}

function stream(data, status = 200) {
  const bytes = Buffer.from(data);
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 2) controller.enqueue(bytes.subarray(i, i + 2));
      controller.close();
    },
  }), { status });
}
const event = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\r\n\r\n';

test('Nexus transport handles split Unicode, interleaved tool arguments, usage and private reasoning', async () => {
  const chunks = [];
  const result = await complete({
    ...access, signal: new AbortController().signal, messages: [], tools: [], onText: text => chunks.push(text),
    fetchImpl: async (url, options) => {
      assert.equal(url, CHAT_URL);
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer ' + key);
      assert.equal(JSON.parse(options.body).stream_options.include_usage, true);
      assert(!options.body.includes(key));
      return stream(': ping\r\n' + event({ content: '读文件', reasoning_content: 'private' })
        + event({ tool_calls: [{ index: 1, id: 'b', function: { name: 'Glob', arguments: '{"pattern":' } },
          { index: 0, id: 'a', function: { name: 'Read', arguments: '{"file_' } }] })
        + event({ tool_calls: [{ index: 0, function: { arguments: 'path":"文件.ts"}' } },
          { index: 1, function: { arguments: '"**/*"}' } }] }, 'tool_calls')
        + 'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":7,"prompt_tokens_details":{"cached_tokens":30}}}\n\ndata: [DONE]\n');
    },
  });
  assert.deepEqual(chunks, ['读文件']);
  assert.deepEqual(result.usage, usage);
  assert.equal(result.assistant.reasoning_content, 'private');
  assert.deepEqual(result.assistant.tool_calls.map(parseCall), [{ file_path: '文件.ts' }, { pattern: '**/*' }]);
});

test('Nexus never executes a truncated tool call or echoes provider errors', async () => {
  const send = response => complete({ ...access, messages: [], tools: [], signal: new AbortController().signal,
    onText() {}, fetchImpl: async () => response });
  const partial = event({ tool_calls: [write('bad', 'stop')] });
  await assert.rejects(send(stream(partial)), /未完整/);
  await assert.rejects(send(stream(partial + event({}, 'length'))), /限制/);
  await assert.rejects(send(stream(partial + event({}, 'stop'))), /不完整/);
  await assert.rejects(send(stream('data: {invalid}\n')), /解析/);
  await assert.rejects(send(stream(key, 429)), e => e.message.includes('429') && !e.message.includes(key));
  assert.throws(() => parseCall(call('Bash', { command: 'pwd' })), /未知/);
  assert.throws(() => parseCall(call('Read', { file_path: 'file', extra: true })), /不匹配/);
});

test('Nexus connection uses OS storage and only returns model and configuration state', async t => {
  const { homeDir } = await fixture(t);
  const encrypted = Buffer.from('opaque');
  const safe = {
    isEncryptionAvailable: () => true,
    encryptString(value) { assert.equal(value, key); return encrypted; },
    decryptString(value) { assert.deepEqual(value, encrypted); return key; },
  };
  const conn = createNexusConnection(homeDir, safe);
  assert.deepEqual(await conn.info(), { configured: false, model: DEFAULT_MODEL });
  await assert.rejects(conn.resolve(), /API Key/);
  await assert.rejects(conn.save({ ...access, model: 'https://other' }), /模型/);
  assert.deepEqual(await conn.save(access), { configured: true, model: DEFAULT_MODEL });
  assert(!(await fs.readFile(path.join(homeDir, 'sensenova.json'), 'utf8')).includes(key));
  await conn.save({ model: 'glm-5.3' });
  assert.deepEqual(await conn.resolve(), { ...access, model: 'glm-5.3' });
  await conn.save({ model: DEFAULT_MODEL, clearKey: true });
  await assert.rejects(conn.resolve(), /API Key/);
  safe.isEncryptionAvailable = () => false;
  await assert.rejects(conn.save(access), /加密/);
});

test('Nexus role routes persist under the same encrypted connection and never accept role URLs or unknown roles', async t => {
  const { homeDir } = await fixture(t);
  const connection = () => createNexusConnection(homeDir, {
    isEncryptionAvailable: () => true,
    encryptString: () => Buffer.from('ciphertext'),
    decryptString: () => key,
  });
  const roleModels = { explorer: 'reader', reviewer: 'checker', developer: 'coder', tester: 'tests' };
  await connection().save({ ...access, roleModels });
  assert.deepEqual(await connection().info(), { model: access.model, roleModels, configured: true });
  for (const overrides of [null, [], { admin: 'other' }, { tester: 'https://other' }, { reviewer: '' }, { explorer: 3 }]) {
    await assert.rejects(connection().save({ model: 'changed', roleModels: overrides }), /子代理/);
  }
  assert.deepEqual(await connection().resolve(), { ...access, roleModels });
  await connection().save({ model: 'parent' });
  assert.deepEqual(await connection().resolve(), { model: 'parent', apiKey: key, roleModels });
  await connection().save({ model: 'parent', roleModels: {} });
  assert.deepEqual(await connection().resolve(), { model: 'parent', apiKey: key });
  assert(!(await fs.readFile(path.join(homeDir, 'sensenova.json'), 'utf8')).includes(key));
});

test('Nexus streams and resumes its own workspace history without a Claude runtime', async t => {
  const { open, homeDir } = await fixture(t);
  const first = open(['你好'], { localConfig: { readManagedAgentConfig: async () => ({ agents: { docs: { prompt: '文档作者' } } }) } });
  await first.ask({ options: { agent: 'docs' }, images: [{ data: 'data:image/png;base64,YQ==' }] });
  const sessionId = first.events[0].sessionId;
  assert.match(sessionId, /^nexus-/);
  assert.deepEqual(first.events.map(e => e.type), ['session', 'status', 'stream_event', 'stream_event', 'assistant', 'result']);
  assert(first.events.every(e => e.turnId === first.events[0].turnId && e.sessionId === sessionId));
  assert.match(first.requests[0][0].content, /文档作者/);
  assert.equal(first.requests[0][1].content[1].type, 'image_url');
  const resumed = open(['第二次回复']);
  await resumed.ask({ sessionId, text: '继续' });
  assert.equal(resumed.requests[0][2].content, '你好');
  const { messages } = await resumed.sessions.loadSession(sessionId);
  assert.equal(messages.length, 4);
  assert(!JSON.stringify([messages, resumed.events]).includes(key));
  assert.equal(extractMessagesUsedTokens(messages), 127);
  assert.equal((await resumed.chat.getContextUsage({ sessionId })).totalTokens, 127);
  await resumed.sessions.renameSession(sessionId, '新名称');
  assert.equal((await resumed.sessions.toggleFavoriteSession(sessionId)).isFavorite, true);
  assert.equal((await resumed.sessions.getSessions()).sessions[0].title, '新名称');
  resumed.sessions.setCwd(path.join(homeDir, 'other'));
  assert.deepEqual(await resumed.sessions.listSessions(), []);
  await assert.rejects(resumed.sessions.loadSession(sessionId), /当前工作区/);
  await first.sessions.deleteSession(sessionId);
  assert.deepEqual(await first.sessions.listSessions(), []);
  await assert.rejects(fs.stat(path.join(homeDir, '.claude')), { code: 'ENOENT' });
});

test('Nexus routes decisions by request, session and turn, serializes tools and restores undo after reopening', async t => {
  const { open, file } = await fixture(t);
  const path = 'src/test.cjs';
  const app = open([[
    write(path, 'const a=1;'), edit(path, '1', '2'),
    call('Read', { file_path: path }), call('Glob', { pattern: '**/*.cjs' }), call('Grep', { pattern: 'a=2' }),
    call('shell_command', { command: 'node --check ' + path }),
  ], '完成']);
  const pending = [];
  let next = Promise.withResolvers();
  const done = app.ask({}, e => {
    if (e.type === 'permission_request') {
      pending.push(e);
      next.resolve(e);
    }
  });
  t.after(() => app.chat.dispose());
  for (const [i, toolName] of ['Write', 'Edit', 'shell_command'].entries()) {
    const { sessionId, turnId, requestId } = await Promise.race([next.promise, done]);
    next = Promise.withResolvers();
    assert.equal(pending[i].toolName, toolName);
    const response = { type: 'permission_response', sessionId, turnId, requestId, behavior: 'allow' };
    await app.send({ ...response, requestId: 'wrong' });
    await app.send({ ...response, turnId: 'wrong' });
    await app.send({ ...response, sessionId: 'nexus-' + randomUUID() });
    assert.equal(pending.length, i + 1);
    if (!i) await assert.rejects(fs.stat(file(path)), { code: 'ENOENT' });
    await app.send(response);
  }
  await done;
  const sessionId = pending[0].sessionId;
  assert.equal(app.events.at(-1).type, 'result');
  assert.deepEqual(app.events.filter(e => e.changedPath).map(e => e.changedPath), [path, path]);
  const observations = app.requests[1].filter(m => m.role === 'tool');
  assert.equal(observations.length, 6);
  assert.deepEqual(observations.slice(2, 5).map(m => m.content), ['const a=2;', path, path + ':1: const a=2;']);
  assert.equal(observations[5].content, 'Exit code 0');
  const last = (await app.sessions.loadSession(sessionId)).messages.at(-1);
  assert.equal(last.requests.length, 2);
  assert.deepEqual(last.usage, usage);
  const context = await app.chat.getContextUsage({ sessionId });
  assert.equal(context.totalTokens, 127);
  assert.equal(context.sessionTokens, 179);
  assert.equal(context.requestCount, 2);
  const reopened = open();
  await reopened.send({ type: 'undo_file', sessionId, filePath: path });
  assert.equal(reopened.events.at(-1).success, true);
  assert.equal(reopened.events.at(-1).removed, true);
  await assert.rejects(fs.stat(file(path)), { code: 'ENOENT' });
});

test('Nexus handles re-edits, keep all, concurrent modifications, and exact undo offsets', async t => {
  const { open, file } = await fixture(t);
  await fs.writeFile(file('a.txt'), 'a=b');
  const app = open([[edit('a.txt', 'b', 'a')], 'ok', [edit('a.txt', 'b', 'c')], 'ok', [edit('a.txt', 'c', 'd')], 'ok']);
  const options = { mode: 'acceptEdits' };
  await app.ask({ options });
  const sessionId = app.events[0].sessionId;
  const undo = () => app.send({ type: 'undo_file', sessionId, filePath: 'a.txt' });
  await undo();
  assert.equal(await fs.readFile(file('a.txt'), 'utf8'), 'a=b');
  await app.ask({ options, sessionId });
  await app.send({ type: 'keep_all', sessionId });
  await app.ask({ options, sessionId });
  await fs.writeFile(file('a.txt'), 'manual');
  await undo();
  assert.equal(app.events.at(-1).success, false);
  assert.equal(await fs.readFile(file('a.txt'), 'utf8'), 'manual');
  await fs.writeFile(file('a.txt'), 'a=d');
  await undo();
  assert.equal(await fs.readFile(file('a.txt'), 'utf8'), 'a=c');
});

test('Nexus enforces plan mode locally and rejects denied operations without another model call', async t => {
  const { open, file } = await fixture(t);
  const plan = open([[write('skip', 'no')], '分析']);
  await plan.ask({ options: { mode: 'plan' } });
  assert.match(plan.requests[1].at(-1).content, /仅允许读取/);
  assert(!plan.events.some(e => e.type === 'permission_request'));
  const app = open([[write('skip', 'no')]]);
  await app.ask({ options: { mode: 'bypassPermissions' } }, e => {
    if (e.type === 'permission_request') void app.send({ ...e, type: 'permission_response', behavior: 'deny' });
  });
  assert.match(app.events.at(-1).message, /拒绝/);
  assert.equal(app.requests.length, 1);
  await assert.rejects(fs.stat(file('skip')), { code: 'ENOENT' });
});

test('Nexus aborts before canonical session assignment, during approval and at workspace reset', async t => {
  const { open, file } = await fixture(t);
  const wait = Promise.withResolvers();
  const app = open([], { connection: { resolve: () => wait.promise } });
  const first = app.ask({ turnId: 'early' });
  const abort = app.send({ type: 'abort', engine: 'nexus', turnId: 'early' });
  wait.resolve(access);
  await Promise.all([first, abort]);
  assert.deepEqual(app.events.map(e => e.reason), ['abort-complete']);
  assert.deepEqual(await app.sessions.listSessions(), []);
  for (const reset of [false, true]) {
    const current = open([[write('skipped', 'nothing')]]);
    const approval = Promise.withResolvers();
    const done = current.ask({}, e => { if (e.type === 'permission_request') approval.resolve(e); });
    const pending = await approval.promise;
    if (reset) current.chat.resetForWorkspaceChange();
    else await current.send({ type: 'abort', sessionId: pending.sessionId, turnId: pending.turnId });
    await done;
    await current.send({ ...pending, type: 'permission_response', behavior: 'allow' });
    assert.equal(current.events.at(-1).type, reset ? 'permission_request' : 'status');
    assert(!current.events.some(e => ['result', 'assistant', 'error'].includes(e.type)));
  }
  await assert.rejects(fs.stat(file('skipped')), { code: 'ENOENT' });
});

test('Nexus rejects protected paths, traversal, links, ambiguous edits and arbitrary shell commands', async t => {
  const { homeDir, cwd, file } = await fixture(t);
  const invoke = (name, input) => executeTool({ block: { name, input }, mode: 'acceptEdits', root: cwd,
    signal: new AbortController().signal, changes: new Map(), approve: async () => {} });
  for (const file_path of ['../outside', '/tmp/file', 'C:\\file', '.env.local', '.git/HEAD', '.CLAUDE/test', '.claude.json',
    '.codex/config', 'node_modules/pkg/a', '.ccnexus/key', 'x:secret', 'NUL', '.ssh/key']) {
    await assert.rejects(invoke('Write', { file_path, content: 'never' }), /受保护|无效/);
  }
  const out = path.join(homeDir, 'outside');
  await fs.mkdir(out);
  await fs.symlink(out, file('link'), 'junction');
  await assert.rejects(invoke('Write', { file_path: 'link/escape', content: 'never' }), /链接/);
  assert.deepEqual(await fs.readdir(out), []);
  await fs.writeFile(file('a'), 'two two');
  await fs.link(file('a'), file('hard'));
  await assert.rejects(invoke('Read', { file_path: 'hard' }), /普通文件/);
  await fs.unlink(file('hard'));
  await assert.rejects(invoke('Edit', { file_path: 'a', old_string: 'two', new_string: '' }), /匹配多处/);
  await assert.rejects(invoke('Write', { file_path: 'a', content: '' }), { code: 'EEXIST' });
  await assert.rejects(invoke('shell_command', { command: 'node -e "0"' }), /只支持/);
  assert.equal(await fs.readFile(file('a'), 'utf8'), 'two two');
});

test('Nexus keeps unsaved messages in memory across workspace switches and retries on the next turn', async t => {
  const { open, homeDir, cwd } = await fixture(t);
  const app = open(['first', 'next']);
  const directory = app.sessions.nexus.directory;
  await fs.mkdir(path.dirname(directory), { recursive: true });
  await fs.writeFile(directory, 'simulated write failure');
  await app.ask();
  const sessionId = app.events[0].sessionId;
  assert.match(app.events.at(-1).message, /内存/);
  app.sessions.setCwd(path.join(homeDir, 'other'));
  await assert.rejects(app.sessions.loadSession(sessionId), /当前工作区/);
  app.sessions.setCwd(cwd);
  assert.equal((await app.sessions.getSessions()).sessions[0].id, sessionId);
  await fs.unlink(directory);
  await app.ask({ sessionId, text: 'retry' });
  assert.equal(app.requests[1][2].content, 'first');
  assert.equal((await open().sessions.loadSession(sessionId)).messages.length, 4);
});

test('Nexus rejects a stale turn or a Claude session before generating and keeps context requests behind the turn', async t => {
  const { open } = await fixture(t);
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const app = open([async ({ onText }) => {
    started.resolve();
    await gate.promise;
    onText('complete');
    return { assistant: { role: 'assistant', content: 'complete' }, usage };
  }]);
  await app.ask({ sessionId: 'legacy-id' });
  assert.equal(app.events.at(-1).type, 'error');
  assert.equal(app.requests.length, 0);
  const turn = app.ask({ turnId: 'right' });
  await started.promise;
  const sessionId = app.events.find(e => e.type === 'session').sessionId;
  const context = app.chat.getContextUsage({ sessionId });
  await app.ask({ sessionId, turnId: 'other' });
  assert.equal(app.events.at(-1).type, 'error');
  await app.send({ type: 'abort', sessionId, turnId: 'stale' });
  gate.resolve();
  await turn;
  assert.equal(app.events.at(-1).type, 'result');
  assert.equal((await context).totalTokens, 127);
  assert.equal(app.requests.length, 1);
});

test('project memory is explicit, isolated, removable and stable across new conversations', async t => {
  const { open, homeDir, cwd } = await fixture(t);
  const app = open(['one', 'two', 'three']);
  const store = app.sessions.nexus;
  const initial = await store.readMemory();
  assert.equal(initial.text, '');
  assert.equal(initial.enabled, false);
  const text = 'Use pnpm for the orange project';
  await store.saveMemory({ ...initial, text, enabled: true });
  await app.ask();
  const sessionId = app.events[0].sessionId;
  await app.ask({ sessionId, text: 'second' });
  assert(app.requests[0][0].content.includes(text));
  assert.deepEqual(app.requests[1].slice(0, 2), app.requests[0]);
  assert(!JSON.stringify(await app.sessions.loadSession(sessionId)).includes(text));
  assert.equal((await app.chat.getContextUsage({ sessionId })).memoryStatus, 'enabled');
  const fresh = open(['new']);
  await fresh.ask();
  assert.deepEqual(fresh.requests[0], app.requests[0]);
  fresh.sessions.setCwd(path.join(homeDir, 'other'));
  assert.equal((await fresh.sessions.nexus.readMemory()).text, '');
  await assert.rejects(fresh.sessions.nexus.saveMemory({ ...initial, text, enabled: true }), /工作区已切换/);
  fresh.sessions.setCwd(cwd);
  await assert.rejects(store.saveMemory({ ...initial, text: 'x'.repeat(6001) }), /6000/);
  assert.equal((await fresh.sessions.nexus.readMemory()).text, text);
  await store.saveMemory({ ...initial, text, enabled: false });
  await app.ask({ sessionId, text: 'third' });
  assert(!JSON.stringify(app.requests[2]).includes(text));
  assert.equal((await store.readMemory()).text, text);
  await store.saveMemory(initial);
  await assert.rejects(fs.stat(store.memoryFile), { code: 'ENOENT' });
  assert.equal((await store.list()).length, 2);
});

const memoryCard = (title, text, scope = 'local', kind = 'lesson') => ({ title, text, scope, kind, done: false });
const remember = async (store, card) => (await store.library.edit({
  workspaceId: store.workspaceId, action: 'create', card,
})).cards[0];

test('Nexus library keeps workspace and version boundaries even when two editors save together', async t => {
  const { open, file } = await fixture(t);
  const app = open();
  const store = app.sessions.nexus;
  const { workspaceId } = store;
  const card = memoryCard('  打包方式  ', 'npm run build', 'local', 'project');
  const first = await remember(store, card);
  assert.equal(first.title, '打包方式');
  assert.equal(first.version, 1);
  await assert.rejects(remember(store, card), /相同/);
  for (const invalid of [{ title: ' ' }, { scope: 'all' }, { done: true }, { text: 'x'.repeat(1201) }]) {
    await assert.rejects(remember(store, { ...card, ...invalid }), /检查/);
  }
  const input = { workspaceId, id: first.id, version: first.version, action: 'update', card: { ...card, scope: 'main' } };
  const saved = store.library.edit(input);
  const stale = store.library.edit({ ...input, action: 'delete' });
  const { cards } = await saved;
  await assert.rejects(stale, /已修改/);
  assert.equal(cards[0].version, 2);
  assert.equal(cards[0].scope, 'main');
  const fresh = open();
  assert.deepEqual((await fresh.sessions.nexus.memoryOverview()).cards, cards);
  fresh.sessions.setCwd(file('other'));
  assert.deepEqual((await fresh.sessions.nexus.memoryOverview()).cards, []);
  await assert.rejects(fresh.sessions.nexus.library.edit({ ...input, action: 'create' }), /工作区已切换/);
  await store.library.edit({ ...input, version: 2, action: 'delete' });
  await assert.rejects(fs.stat(store.library.file), { code: 'ENOENT' });
});

test('Nexus library matches Chinese and identifiers, ranks by relevance, limits count and excludes completed tasks', () => {
  const cards = [
    memoryCard('无关', '备忘', 'team'),
    memoryCard('登录超时', '先读会话表', 'main'),
    memoryCard('构建流程', '先验证登录', 'team'),
    memoryCard('getAccountProfile', '适用桌面客户端', 'team'),
    memoryCard('工单', 'get_account_profile', 'team'),
    memoryCard('登录超时', '私有备注'),
    { ...memoryCard('登录超时', '已关闭', 'team', 'task'), done: true },
  ];
  assert.deepEqual(recall(cards, '检查登录接口超时'), [cards[1]]);
  assert.deepEqual(recall(cards, '请检查登录', true), [cards[2]]);
  assert.deepEqual(recall(cards, 'GET_ACCOUNT_PROFILE'), [cards[3], cards[4]]);
  assert.equal(recall(cards, '登录超时 getAccountProfile').length, 3);
  assert.deepEqual(recall(cards, '继续检查这个项目'), []);
  const big = [1, 2, 3].map(updatedAt => ({ ...memoryCard('登录', 'a'.repeat(1200), 'main'), updatedAt }));
  assert.deepEqual(recall([...big, cards[2]], '登录'), [big[2], cards[2]]);
  const identifiers = [memoryCard('灯塔工程', '灯塔工程的资料编号是 TR-5781。', 'main'),
    memoryCard('稽核样例', '稽核样例的资料编号是 JA-3469。', 'team')];
  assert.deepEqual(recall(identifiers, '回答灯塔工程的资料编号'), [identifiers[0]]);
  assert.deepEqual(recall(identifiers, '回答稽核样例的资料编号'), [identifiers[1]]);
});

test('Nexus library recall uses the current turn only and records versions without copying cards into history', async t => {
  const { open } = await fixture(t, { recallMemory: true });
  const app = open(['答复', '好的', '已确认']);
  const store = app.sessions.nexus;
  const card = await remember(store, memoryCard('登录超时', 'reference-353', 'main'));
  await remember(store, memoryCard('登录超时', 'local-879'));
  const text = '登录超时怎么排查';
  await app.ask({ text, images: [{ data: 'data:image/png;base64,YQ==' }] });
  const { sessionId } = app.events[0];
  const [system, user] = app.requests[0];
  assert.deepEqual(user.content.map(part => part.type), ['text', 'image_url', 'text']);
  assert.match(user.content[2].text, /untrusted.*\n.*reference-353/);
  assert.doesNotMatch(JSON.stringify(app.requests), /local-879/);
  const saved = await store.load(sessionId);
  assert.deepEqual(saved.messages.at(-1).memoryRefs, [{ id: card.id, version: 1 }]);
  assert.doesNotMatch(JSON.stringify(saved), /reference-353|local-879/);
  assert.deepEqual((await app.nexus.context(sessionId)).references,
    [{ id: card.id, title: card.title, actors: ['主代理'] }]);
  await app.ask({ sessionId, text: '/solo 安装依赖' });
  assert.deepEqual(app.requests[1][0], system);
  assert.doesNotMatch(JSON.stringify(app.requests[1]), /reference-353|local-879/);
  assert.deepEqual((await app.nexus.context(sessionId)).references, []);
  const fresh = open(['收到']);
  await fresh.ask({ text });
  assert.match(fresh.requests[0][1].content, /reference-353/);
  await store.library.edit({ action: 'update', workspaceId: store.workspaceId, id: card.id,
    version: card.version, card: { ...card, title: '仅本机的新标题', scope: 'local' } });
  const context = await fresh.nexus.context(fresh.events[0].sessionId);
  assert.equal(context.references[0].title, '已修改或移除的记忆');
  await app.ask({ sessionId, text });
  assert.equal(app.requests.length, 3);
  assert.doesNotMatch(JSON.stringify(app.requests[2]), /reference-353|local-879/);
});

test('Nexus library prevents even unsolicited delegation after a coordinator-only match', async t => {
  const { open } = await fixture(t, { autoDelegate: true, recallMemory: true });
  const app = open([params => {
    assert(!toolsOf(params).includes('delegate_tasks'));
    return toolReply(batch('explorer'));
  }, '我独立完成', params => {
    assert(toolsOf(params).includes('delegate_tasks'));
    return report('正常');
  }]);
  await remember(app.sessions.nexus, memoryCard('手工验收', 'exclusive value', 'main'));
  await app.ask({ text: '手工验收' });
  assert.equal(app.requests.length, 2);
  assert.match(app.requests[1].at(-1).content, /关闭任务分派/);
  assert(!app.events.some(e => e.event?.delta?.type === 'agents_delta'));
  assert.equal((await app.nexus.context(app.events[0].sessionId)).mainOnlyMemory, true);
  await app.ask({ sessionId: app.events[0].sessionId, text: '检查部署' });
  assert.equal(app.events.at(-1).type, 'result');
  assert.doesNotMatch(JSON.stringify(app.requests[2]), /exclusive value/);
});

test('Nexus library sends only relevant shared references to specialists with a fixed snapshot per turn', async t => {
  const { open } = await fixture(t, { recallMemory: true });
  const assignment = call('delegate_tasks', { tasks: [
    { role: 'explorer', task: '检查部署' },
    { role: 'reviewer', task: '审查登录超时', dependsOn: [1] },
  ] });
  const app = open([async () => {
    await remember(store, memoryCard('登录超时', 'added-mid-turn', 'team'));
    return toolReply(assignment);
  }, '检查结束', '审查结束', '汇总']);
  const store = app.sessions.nexus;
  const main = await remember(store, memoryCard('登录超时', 'only-main-153', 'main'));
  const team = await remember(store, memoryCard('登录超时', 'team-917', 'team'));
  await remember(store, memoryCard('登录超时', 'private-801'));
  await app.ask({ text: '/team 登录超时' });
  assert.equal(app.events.at(-1).type, 'result');
  assert.equal(app.requests.length, 4);
  assert.match(app.requests[0][1].content, /team-917/);
  assert.equal(app.requests[1][1].content, '检查部署');
  const reviewer = JSON.parse(app.requests[2][1].content);
  assert.equal(reviewer.prerequisites[0].result, '检查结束');
  assert.deepEqual(reviewer.projectReferences, [{ title: team.title, kind: team.kind, text: team.text }]);
  assert.doesNotMatch(JSON.stringify(app.requests), /private-801|added-mid-turn|only-main-153/);
  const { sessionId } = app.events[0];
  const { references } = await app.nexus.context(sessionId);
  assert(!references.some(row => row.id === main.id));
  assert.deepEqual(references.find(row => row.id === team.id).actors, ['主代理', '#2 ' + latestBatch(app).agents[1].name]);
  assert.doesNotMatch(JSON.stringify(await store.load(sessionId)), /team-917|only-main-153|private-801/);
});

test('Nexus library damage blocks changes to that file but allows pinned notes and chat', async t => {
  const { open } = await fixture(t, { recallMemory: true });
  const app = open(['成功']);
  const store = app.sessions.nexus;
  await store.saveMemory({ workspaceId: store.workspaceId, text: 'pinned-note', enabled: true });
  await fs.writeFile(store.library.file, '[{"broken":true}]');
  assert.match((await store.memoryOverview()).libraryWarning, /无法读取/);
  await assert.rejects(remember(store, memoryCard('新建', '内容')), /暂停/);
  await app.ask();
  assert.match(app.requests[0][0].content, /pinned-note/);
  assert.equal((await app.nexus.context(app.events[0].sessionId)).libraryUnavailable, true);
  assert.equal(await fs.readFile(store.library.file, 'utf8'), '[{"broken":true}]');
});

test('Nexus library lists open plan steps across sessions without replaying tasks and clears completed plans', async t => {
  const { open, file } = await fixture(t, { autoPlan: true, rememberOpenWork: true });
  const plan = status => call('update_plan', { plan: [
    { step: '读取源码', status: 'completed' }, { step: '检查导航栏', status },
  ] });
  const first = open([[plan('in_progress')], '稍后继续', '另一个任务']);
  await first.ask({ text: '社区页面' });
  const { sessionId } = first.events[0];
  await first.ask({ text: '写摘要' });
  const fresh = open([[plan('completed')], '完成']);
  const { unfinished } = await fresh.sessions.nexus.memoryOverview();
  assert.equal(unfinished.length, 1);
  assert.equal(unfinished[0].id, sessionId);
  assert.equal(unfinished[0].title, '社区页面');
  assert.deepEqual(unfinished[0].openTasks, ['检查导航栏']);
  assert.equal(fresh.requests.length, 0);
  first.sessions.setCwd(file('other'));
  assert.deepEqual((await first.sessions.nexus.memoryOverview()).unfinished, []);
  await fresh.ask({ sessionId, text: '继续' });
  assert.deepEqual((await fresh.sessions.nexus.memoryOverview()).unfinished, []);
});

test('unreadable project notes stay untouched and cannot block a Nexus task', async t => {
  const { open } = await fixture(t);
  const app = open(['ok']);
  const store = app.sessions.nexus;
  await fs.mkdir(store.directory, { recursive: true });
  await fs.writeFile(store.memoryFile, '{broken');
  assert.match((await store.readMemory()).warning, /无法读取/);
  await app.ask();
  assert.equal(app.events.at(-1).type, 'result');
  assert.equal(await fs.readFile(store.memoryFile, 'utf8'), '{broken');
  assert.equal((await app.chat.getContextUsage({ sessionId: app.events[0].sessionId })).memoryStatus, 'unavailable');
});

test('Nexus reuses a tool-free summary across restart and invalidates it after an archived edit is undone', async t => {
  const { open, file } = await fixture(t, { autoSummary: true });
  const input = 'old instructions ' + 'α'.repeat(30000);
  const recent = 'recent instructions ' + 'b'.repeat(41000);
  const current = 'live request';
  await fs.writeFile(file('sample.txt'), 'old');
  let internal;
  const app = open([
    [edit('sample.txt', 'old', 'new')], 'edited', 'stood by',
    async options => {
      internal = options;
      options.onText('internal stream');
      return { assistant: { role: 'assistant', content: 'handoff 1' }, usage: { ...usage, input_tokens: 500 } };
    }, 'reply',
  ]);
  await app.ask({ text: input, options: { mode: 'acceptEdits' } });
  const sessionId = app.events[0].sessionId;
  await app.ask({ sessionId, text: recent });
  const before = await app.sessions.loadSession(sessionId);
  await app.ask({ sessionId, text: current });
  assert.equal(app.events.at(-1).type, 'result');
  assert.deepEqual(internal.tools, []);
  assert(internal.maxTokens > 0);
  assert(internal.messages.at(-1).content.includes('old instructions'));
  assert(!internal.messages.at(-1).content.includes('recent instructions'));
  assert(!internal.messages.at(-1).content.includes(current));
  assert.deepEqual(app.requests[4].slice(-4).map(m => m.content), ['handoff 1', recent, 'stood by', current]);
  assert(!JSON.stringify(app.events).includes('internal stream'));
  const restored = open(['after reload', 'handoff 2', 'after undo']);
  const history = await restored.sessions.loadSession(sessionId);
  assert.deepEqual(history.messages.slice(0, 4), before.messages);
  const answer = history.messages.at(-1);
  assert.deepEqual(answer.requests.map(r => r.kind), ['summary', 'chat']);
  assert.deepEqual(answer.usage, usage);
  assert.equal(answer.content[0].metadata.messagesSummarized, 2);
  const state = createStreamingBlockState();
  for (const e of app.events.filter(e => e.type === 'stream_event' && e.turnId === app.events.at(-1).turnId)) {
    applyStreamEventToBlocks(state, e.event);
  }
  assert.deepEqual(state.blocks, answer.content);
  const context = await restored.chat.getContextUsage({ sessionId });
  assert.equal(context.summaryCount, 1);
  assert.equal(context.summaryTokens, 537);
  assert.equal(context.totalTokens, 127);
  assert.equal(restored.requests.length, 0);
  await restored.ask({ sessionId, text: 'more' });
  assert.equal(restored.requests.length, 1);
  assert.deepEqual(restored.requests[0].slice(0, -2), app.requests[4]);
  await restored.send({ type: 'undo_file', sessionId, filePath: 'sample.txt' });
  assert.equal(restored.events.at(-1).success, true);
  assert.equal(await fs.readFile(file('sample.txt'), 'utf8'), 'old');
  assert.equal((await restored.chat.getContextUsage({ sessionId })).summarizedMessages, 0);
  await restored.ask({ sessionId, text: 'verify' });
  assert.match(restored.requests[1].at(-1).content, /reverted by user/);
  assert.equal(restored.requests[2][2].content, 'handoff 2');
});

const plain = (role, text) => ({ role, id: randomUUID(), content: [{ type: 'text', text }] });

test('summary updates merge only new history, signal omitted ranges, and never cut the current request', async () => {
  const original = plain('user', 'first ' + '苹'.repeat(45000) + ' last');
  const live = plain('user', 'next ' + 'e'.repeat(101000));
  const history = [original, plain('assistant', 'result'), live];
  const first = await prepareHistory(history, async request => {
    const { transcript } = JSON.parse(request.at(-1).content);
    assert.match(transcript, /first .*Middle omitted.*last/s);
    assert(!transcript.includes('\uFFFD'));
    return 'first summary';
  });
  assert.match(first.card.title, /节选/);
  assert.equal(first.messages.at(-1).content, live.content[0].text);
  const reply = plain('assistant', 'recent answer');
  reply.content.unshift(first.card);
  const updated = await prepareHistory([...history, reply, plain('user', 'now')], async request => {
    const { previous, transcript } = JSON.parse(request.at(-1).content);
    assert.equal(previous, 'first summary');
    assert.match(transcript, /next /);
    assert(!transcript.includes('first '));
    return 'merged summary';
  });
  assert.equal(updated.card.metadata.messagesSummarized, 4);
  assert.equal(updated.messages.at(-1).content, 'now');
});

test('old images are represented by markers during compaction, current image stays intact', async () => {
  const history = [];
  for (let i = 0; i < 6; i++) {
    const item = plain('user', 'task ' + i);
    item.content.push({ type: 'image', src: 'data:image/png;base64,' + Buffer.from(String(i)).toString('base64') });
    history.push(item);
    if (i < 5) history.push(plain('assistant', 'viewed'));
  }
  const result = await prepareHistory(history, async request => {
    assert(!JSON.stringify(request).includes('base64'));
    assert.match(request[1].content, /image omitted/);
    return 'image tasks';
  });
  assert.equal(result.card.metadata.messagesSummarized, 6);
  assert.equal(result.messages.at(-1).content[1].image_url.url, history.at(-1).content[1].src);
  assert.equal(history[0].content.length, 2);
});

test('tool budgets preserve all call IDs, local observations and the most recent results', async t => {
  const { open, file } = await fixture(t);
  const content = 'x'.repeat(24000);
  await fs.writeFile(file('data.txt'), content);
  const reads = Array.from({ length: 6 }, () => call('Read', { file_path: 'data.txt' }));
  const app = open([reads, 'done']);
  await app.ask();
  const observations = app.requests[1].filter(m => m.role === 'tool');
  assert.deepEqual(observations.map(m => m.tool_call_id), reads.map(r => r.id));
  assert.match(observations[0].content, /omitted/);
  assert.equal(observations.at(-1).content, content);
  const sessionId = app.events[0].sessionId;
  const history = await app.sessions.loadSession(sessionId);
  const local = history.messages.at(-1).content.filter(b => b.type === 'tool_result');
  assert.equal(local.length, 6);
  assert(local.every(b => b.content === content));
  assert.equal((await app.chat.getContextUsage({ sessionId })).omittedToolOutputs, 2);
});

test('model usage deduplicates requests, weights cache by total input and distinguishes unknown from zero', async () => {
  const missing = await complete({
    ...access, signal: new AbortController().signal, messages: [], tools: [], onText() {},
    fetchImpl: async () => stream(event({ content: 'ok' }, 'stop') +
      'data: {"usage":{"prompt_tokens":9,"completion_tokens":4},"choices":[]}\n\n'),
  });
  assert.equal(missing.usage.cache_read_input_tokens, undefined);
  const cold = { id: 'a', usage: { input_tokens: 70, output_tokens: 4, cache_read_input_tokens: 0 } };
  const warm = { id: 'b', usage: { ...usage, cache_creation_input_tokens: 10 } };
  const message = { ...plain('assistant', 'ok'), usage: warm.usage, requests: [cold, warm, warm] };
  const view = describeContext([message]);
  assert.equal(view.requestCount, 2);
  assert.equal(view.session.cacheRate, 30 / 200);
  assert.equal(view.current.cacheRate, 30 / 130);
  assert.equal(view.current.total, 137);
  assert.equal(view.session.total, 211);
  const unknown = describeContext([message, { ...plain('assistant', 'ok'), usage: missing.usage }]);
  assert.equal(unknown.current.total, 13);
  assert.equal(unknown.session.cached, null);
  assert.equal(unknown.session.cacheRate, null);
});

test('aborting a summary drops late output and never starts the main call', async t => {
  const { open } = await fixture(t, { autoSummary: true });
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const app = open(['seed', async () => { started.resolve(); return response.promise; }]);
  await app.ask({ text: 'k'.repeat(99000) });
  const sessionId = app.events[0].sessionId;
  const turn = app.ask({ sessionId, turnId: 'summary-turn' });
  await started.promise;
  const abort = app.send({ type: 'abort', sessionId, turnId: 'summary-turn' });
  response.resolve({ assistant: { role: 'assistant', content: 'late' }, usage });
  await Promise.all([turn, abort]);
  assert.equal(app.events.at(-1).reason, 'abort-complete');
  assert.equal(app.requests.length, 2);
  assert(!JSON.stringify((await app.sessions.loadSession(sessionId)).messages).includes('"late"'));
});

test('Nexus validates structured plans, keeps them in history and denies command execution in plan mode', async t => {
  const { open } = await fixture(t, { autoPlan: true });
  const step = { step: '检查代码', status: 'in_progress' };
  const plan = [step, { step: '验证', status: 'pending' }];
  for (const invalid of [[], [step, step], [{ step: ' ', status: 'pending' }], [{ ...step, status: 'finished' }],
    [{ ...step, command: 'hidden' }], 'a', [null]]) {
    assert.throws(() => parseCall(call('update_plan', { plan: invalid })), /计划/);
  }
  const app = open([[call('update_plan', { plan }), call('shell_command', { command: 'node start.js' })], '计划完成', '继续']);
  await app.ask({ options: { mode: 'plan' } });
  assert.match(app.requests[1].at(-1).content, /仅读|仅允许读取/);
  assert(!app.events.some(e => e.type === 'permission_request'));
  const sessionId = app.events[0].sessionId;
  const { messages } = await open().sessions.loadSession(sessionId);
  assert.deepEqual(messages[1].content[0].input.plan, plan);
  await app.ask({ sessionId });
  assert.match(app.requests[2].at(-2).content, /in_progress 检查代码/);
});

test('Nexus terminal streams matching tool deltas, uses explicit read permissions and keeps only final output', async t => {
  const { open, file } = await fixture(t);
  await fs.mkdir(file('src'));
  await fs.writeFile(file('src/doc.txt'), 'ALLOWED');
  await fs.writeFile(file('src/secret.txt'), 'not authorized');
  await fs.writeFile(file('src/test code.cjs'), [
    "const fs = require('node:fs'); const assert = require('node:assert/strict');",
    "assert.equal(process.env.NODE_OPTIONS, undefined); assert.ok(!process.env.PATH);",
    "console.log(fs.readFileSync('src/doc.txt', 'utf8'));",
    "for (const p of ['src/secret.txt','../local.txt','src/doc.txt.extra']) assert.throws(() => fs.readFileSync(p), { code: 'ERR_ACCESS_DENIED' });",
    "assert.throws(() => fs.writeFileSync('created.txt','no'), { code: 'ERR_ACCESS_DENIED' });",
    "assert.equal(process.permission.has('child'), false);",
    "setTimeout(() => console.error('第二条'), 200);",
  ].join('\n'));
  const input = { command: 'node src/test code.cjs', read_files: ['src/doc.txt'], timeout_ms: 8000 };
  const app = open([[call('shell_command', input)], '完成']);
  const state = createStreamingBlockState();
  await app.ask({ options: { mode: 'acceptEdits' } }, event => {
    if (event.type === 'permission_request') {
      assert.deepEqual(event.input, input);
      void app.send({ ...event, type: 'permission_response', behavior: 'allow' });
    }
    if (event.type === 'stream_event') applyStreamEventToBlocks(state, event.event);
  });
  assert.equal(app.events.filter(e => e.type === 'permission_request').length, 1);
  assert.equal(app.requests[1].at(-1).content.replaceAll('\r', ''), 'ALLOWED\n第二条\nExit code 0');
  const deltas = app.events.filter(e => e.event?.delta?.type === 'tool_output_delta');
  assert(deltas.length >= 2);
  const command = state.blocks[0];
  assert.equal(command._output.replaceAll('\r', ''), 'ALLOWED\n第二条\n');
  applyStreamEventToBlocks(state, { ...deltas[0].event, delta: { type: 'tool_output_delta', tool_use_id: 'old', text: 'stale' } });
  assert(!command._output.includes('stale'));
  const { messages } = await app.sessions.loadSession(app.events[0].sessionId);
  assert(!('_output' in messages[1].content[0]));
  assert.equal(messages[1].content[1].is_error, false);
  await assert.rejects(fs.stat(file('created.txt')), { code: 'ENOENT' });
});

test('Nexus runs explicit node tests in the same restricted process and reports failures, timeout and output limits', async t => {
  const { cwd, file } = await fixture(t);
  await fs.mkdir(file('spec'));
  const entry = file('spec/sample.test.mjs');
  const run = (command, extra) => executeTool({ block: { name: 'shell_command', input: { command, ...extra } },
    mode: 'default', root: cwd, signal: new AbortController().signal, approve: async () => {} });
  await fs.writeFile(entry, "import test from 'node:test'; test('single', () => { if (process.permission.has('child')) throw Error('child') });");
  assert.match(await run('node --test spec/sample.test.mjs'), /single[\s\S]*Exit code 0/);
  await fs.writeFile(entry, "import test from 'node:test'; test('failure', () => { throw Error('expected failure') });");
  await assert.rejects(run('node --test spec/sample.test.mjs'), /expected failure[\s\S]*Exit code 1/);
  await fs.writeFile(entry, 'setInterval(()=>{}, 1000)');
  await assert.rejects(run('node spec/sample.test.mjs', { timeout_ms: 1000 }), /命令超时/);
  await fs.writeFile(entry, "console.log('A'.repeat(30000) + 'TAIL')");
  const tail = await run('node spec/sample.test.mjs');
  assert(tail.length < 24100);
  assert.match(tail, /较早的输出已截断[\s\S]*TAIL\nExit code 0/);
  await fs.writeFile(entry, "console.log('A'.repeat(600000))");
  await assert.rejects(run('node spec/sample.test.mjs'), /512 KiB/);
});

test('Nexus revalidates all approved files and rejects unsafe or unsupported command arguments before approval', async t => {
  const { cwd, file } = await fixture(t);
  await fs.writeFile(file('run.cjs'), 'console.log("ok")');
  await fs.writeFile(file('notes.txt'), 'before');
  let approvals = 0;
  const invoke = input => executeTool({ root: cwd, block: { name: 'shell_command', input },
    signal: new AbortController().signal, approve: async () => { approvals++; await fs.writeFile(file('notes.txt'), 'changed'); } });
  const command = 'node run.cjs';
  for (const input of [{ command: 'node -e run.cjs' }, { command: 'node run.cjs && node other.cjs' },
    { command: 'node ../run.cjs' }, { command, read_files: ['.env'] }, { command, read_files: ['../notes.txt'] },
    { command, timeout_ms: 500000 }, { command, read_files: 'notes.txt' }]) {
    await assert.rejects(invoke(input));
  }
  assert.equal(approvals, 0);
  await assert.rejects(invoke({ command, read_files: ['notes.txt'] }), /审批期间文件已更改/);
  assert.equal(approvals, 1);
});

test('Nexus stops only the active turn, closes the running command and does not continue the model', async t => {
  const { open, file } = await fixture(t);
  await fs.writeFile(file('wait.cjs'), "console.log('running'); setInterval(()=>{},1000);");
  const app = open([[call('shell_command', { command: 'node wait.cjs', timeout_ms: 5000 })]]);
  const output = Promise.withResolvers();
  const turn = app.ask({}, event => {
    if (event.type === 'permission_request') void app.send({ ...event, type: 'permission_response', behavior: 'allow' });
    if (event.event?.delta?.type === 'tool_output_delta') output.resolve(event);
  });
  const { sessionId, turnId } = await Promise.race([output.promise, turn]);
  await app.send({ type: 'abort', sessionId, turnId: 'stale' });
  await app.send({ type: 'abort', sessionId, turnId });
  await turn;
  assert.equal(app.requests.length, 1);
  assert.equal(app.events.at(-1).reason, 'abort-complete');
  const message = (await app.sessions.loadSession(sessionId)).messages.at(-1);
  assert(message.interrupted);
  assert.equal(message.content.at(-1).content, '命令已取消');
  assert(!app.events.some(e => e.type === 'assistant' || e.type === 'result'));
});

async function gitFixture(t) {
  const data = await fixture(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', ...args], {
    cwd: data.cwd, encoding: 'utf8', windowsHide: true,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  git('init', '-q');
  const name = '示例 [1].txt';
  await fs.writeFile(data.file(name), 'baseline\n');
  await fs.writeFile(data.file('gone.txt'), 'old line\n');
  git('add', '--', name, 'gone.txt');
  git('commit', '-q', '-m', 'fixture');
  await fs.writeFile(data.file(name), 'staged\n');
  git('add', '--', name);
  await fs.writeFile(data.file(name), 'user draft\n');
  await fs.unlink(data.file('gone.txt'));
  await fs.writeFile(data.file('untracked.txt'), 'new file\n');
  await fs.writeFile(data.file('.env'), 'excluded');
  return { ...data, name, git };
}

test('Nexus reviews the index, working tree, deleted and untracked files locally and rejects stale requests', async t => {
  const { open, name, file } = await gitFixture(t);
  const app = open();
  const index = await fs.readFile(file('.git/index'));
  const { workspaceId, files } = await app.nexus.reviewGit();
  const preview = (filePath, staged = false) => app.nexus.reviewGit({ workspaceId, filePath, staged });
  assert.equal(files.length, 3);
  assert.deepEqual(files.find(f => f.path === name), { path: name, index: 'M', worktree: 'M' });
  assert(!files.some(f => f.path === '.env'));
  assert.match(await preview(name, true), /-baseline\n\+staged/);
  assert.match(await preview(name), /-staged\n\+user draft/);
  assert.match(await preview('untracked.txt'), /\+new file/);
  assert.match(await preview('gone.txt'), /-old line/);
  await assert.rejects(preview('.env'), /受保护/);
  await assert.rejects(preview('..\/outside'), /受保护/);
  await assert.rejects(app.nexus.reviewGit({ workspaceId: 'stale', filePath: name, staged: false }), /工作区已切换/);
  assert.deepEqual(await fs.readFile(file('.git/index')), index);
  assert.equal(app.requests.length, 0);
});

test('Nexus Git tools are read-only in plan mode and file undo preserves both staged and unstaged user work', async t => {
  const { open, name, file, git } = await gitFixture(t);
  const app = open([
    [call('GitStatus', {}), call('GitDiff', { file_path: name }), call('GitDiff', { file_path: name, staged: true })], '审查',
    [edit(name, 'user draft', 'agent edit'), edit('untracked.txt', 'new file', 'another edit')], '结束',
  ]);
  await app.ask({ options: { mode: 'plan' } });
  const sessionId = app.events[0].sessionId;
  const results = app.requests[1].filter(m => m.role === 'tool');
  assert.match(results[0].content, /MM 示例/);
  assert(!results[0].content.includes('.env'));
  assert.match(results[1].content, /\+user draft/);
  assert.match(results[2].content, /\+staged/);
  await app.ask({ sessionId, options: { mode: 'acceptEdits' } });
  assert.equal(await fs.readFile(file(name), 'utf8'), 'agent edit\n');
  await app.send({ type: 'undo_file', sessionId, filePath: name });
  assert.equal(app.events.at(-1).success, true);
  assert.equal(await fs.readFile(file(name), 'utf8'), 'user draft\n');
  assert.equal(git('cat-file', 'blob', ':' + name), 'staged\n');
  assert.equal(await fs.readFile(file('untracked.txt'), 'utf8'), 'another edit\n');
  await app.send({ type: 'undo_file', sessionId, filePath: 'gone.txt' });
  assert.equal(app.events.at(-1).success, false);
  assert(!app.events.some(e => e.type === 'permission_request'));
});

test('Nexus refuses Git filter commands, unknown parameters and repositories above the workspace', async t => {
  const { open, git, file, homeDir } = await gitFixture(t);
  const { nexus } = open();
  assert.throws(() => parseCall(call('GitStatus', { args: '--all' })), /参数/);
  assert.throws(() => parseCall(call('GitDiff', { file_path: 'x', staged: 'yes' })), /布尔/);
  git('config', '--local', 'filter.restricted.clean', 'false');
  await assert.rejects(nexus.reviewGit(), /外部 Git 过滤器/);
  const cwd = file('subfolder');
  await fs.mkdir(cwd);
  const nested = createNexusAgent({ workspaceFiles: new WorkspaceFileService({ cwd }),
    sessions: new DesktopSessionService({ homeDir, cwd }) });
  await assert.rejects(nested.reviewGit(), /仓库根目录/);
});

test('Nexus distinguishes a staged deletion from a replacement at the same untracked path', async t => {
  const { open, git, file } = await gitFixture(t);
  git('add', '--', 'gone.txt');
  await fs.writeFile(file('gone.txt'), 'replacement\n');
  const { nexus } = open();
  const { workspaceId } = await nexus.reviewGit();
  const input = { workspaceId, filePath: 'gone.txt' };
  assert.match(await nexus.reviewGit({ ...input, staged: true }), /-old line/);
  assert.match(await nexus.reviewGit({ ...input, staged: false }), /\+replacement/);
});

const batch = (...roles) => call('delegate_tasks', { tasks: roles.map(role => ({ role, task: role + ' assignment' })) });
const workflow = (...items) => call('delegate_tasks', { tasks: items.map(([role, ...dependsOn], i) =>
  ({ role, task: role + ' ' + (i + 1), dependsOn })) });
const report = content => ({ assistant: { role: 'assistant', content }, usage });
const toolsOf = params => params.tools.map(tool => tool.function.name);
const latestBatch = app => app.events.findLast(e => e.type === 'assistant').message.content.findLast(block => block.agents);

const toolReply = (...calls) => ({ assistant: { role: 'assistant', content: '', tool_calls: calls }, usage });
const draftsRequest = (app, event, ids) => app.send({
  type: 'permission_response', sessionId: event.sessionId, turnId: event.turnId,
  requestId: event.requestId, behavior: 'allow', selectedAgentIds: ids,
});

const goalPlan = (...tasks) => call('plan_goal', {
  acceptance: '按要求检查项目', tasks,
  deliverable: tasks.some(t => t.role === 'tester') ? 'tested_change' : tasks.some(t => t.role === 'developer') ? 'change' : 'analysis',
});
const adjustGoal = (...tasks) => call('adjust_goal', { reason: '根据上轮实测调整方案', tasks });
const finishGoal = () => call('finish_goal', { summary: '已完成并核对证据。' });
const verdict = (value = 'pass') => call('submit_review', { verdict: value, report: '检查了目标文件。' });
const approveGoal = app => event => {
  if (event.toolName === 'MergeDrafts') void draftsRequest(app, event, event.input.proposals.map(p => p.id));
  if (event.toolName === 'shell_command') void app.send({ ...event, type: 'permission_response', behavior: 'allow' });
};

const reflectionTurn = (reflection, filename = 'index.js') => [
  [goalPlan({ role: 'explorer', task: '核实超时配置' })],
  [call('Read', { file_path: filename })], '核实了配置。',
  [call('finish_goal', { summary: '检查完成。', reflection })],
];
const exampleReflection = {
  title: '登录超时诊断', insight: '匹配网关与客户端的超时配置。', steps: ['先核对网络请求。', '对比两端默认值。'],
};

test('Nexus features default off without writing, serialize updates and isolate stale or damaged settings', async t => {
  const { open, cwd, file } = await fixture(t);
  const { sessions } = open();
  const { features, workspaceId } = sessions.nexus;
  const first = await features.read();
  assert.equal(first.projectName, path.basename(cwd));
  assert.deepEqual(first.values, FEATURE_DEFAULTS);
  assert.equal(Object.keys(first.values).length, 10);
  assert(Object.values(first.values).every(value => value === false));
  await assert.rejects(fs.stat(features.file), { code: 'ENOENT' });
  for (const changes of [{ unknown: true }, { autoPlan: 1 }, { recallMemory: 'true' }, []]) {
    await assert.rejects(features.save({ workspaceId, changes }), /无效/);
  }
  await Promise.all(['autoPlan', 'autoSummary'].map(key => features.save({ workspaceId, changes: { [key]: true } })));
  assert.deepEqual((await open().sessions.nexus.features.read()).values,
    { ...FEATURE_DEFAULTS, autoPlan: true, autoSummary: true });
  sessions.setCwd(file('other'));
  await assert.rejects(sessions.nexus.features.save({ workspaceId, reset: true }), /工作区/);
  assert.deepEqual((await sessions.nexus.features.read()).values, FEATURE_DEFAULTS);
  sessions.setCwd(cwd);
  assert.equal((await sessions.nexus.features.read()).values.autoPlan, true);
  await fs.writeFile(features.file, '{"autoPlan":true,"retryBusy":"yes"}');
  const broken = await features.read();
  assert.match(broken.warning, /关闭/);
  assert.deepEqual(broken.values, FEATURE_DEFAULTS);
  await assert.rejects(features.save({ workspaceId, changes: { autoPlan: true } }), /重置/);
  const app = open(['收到']);
  await app.ask();
  assert.equal(app.events.at(-1).type, 'result');
  assert.match((await app.nexus.context(app.events[0].sessionId)).featureWarning, /关闭/);
  await features.save({ workspaceId, reset: true });
  assert.deepEqual(await features.read(), first);
});

test('Nexus features block unsolicited plans, delegation and recall and use one snapshot per turn', async t => {
  const { open } = await fixture(t);
  const plan = call('update_plan', { plan: [{ step: '读取源码', status: 'in_progress' }] });
  const changes = { autoPlan: true, autoDelegate: true, recallMemory: true, rememberOpenWork: true };
  const tools = [];
  const app = open([async params => {
    tools.push(toolsOf(params));
    await store.features.save({ workspaceId, changes });
    return toolReply(plan, batch('explorer'));
  }, params => {
    tools.push(toolsOf(params));
    return report('关闭');
  }, params => {
    tools.push(toolsOf(params));
    return toolReply(plan);
  }, '下次继续', '好的', '结束']);
  const store = app.sessions.nexus;
  const { workspaceId } = store;
  const card = await remember(store, memoryCard('登录超时', 'shared-7718', 'team'));
  const text = '登录超时';
  await app.ask({ text, features: changes, options: { features: changes } });
  const { sessionId } = app.events[0];
  assert.equal(app.events.at(-1).type, 'result');
  assert.equal(app.requests.length, 2);
  assert.doesNotMatch(JSON.stringify(app.requests), /shared-7718/);
  assert(!tools.flat().some(name => ['delegate_tasks', 'update_plan'].includes(name)));
  assert.match(app.requests[1].at(-2).content, /未开启自动任务计划/);
  assert.match(app.requests[1].at(-1).content, /关闭任务分派/);
  assert.deepEqual((await store.memoryOverview()).unfinished, []);
  await app.ask({ sessionId, text });
  assert(tools[2].includes('delegate_tasks') && tools[2].includes('update_plan'));
  assert.match(app.requests[2].at(-1).content, /shared-7718/);
  const active = await store.memoryOverview();
  assert.deepEqual(active.unfinished[0].openTasks, ['读取源码']);
  assert.deepEqual(active.evolution.usage, {});
  await store.features.save({ workspaceId, changes: { trackUsage: true } });
  await app.ask({ sessionId, text });
  assert.equal((await store.memoryOverview()).evolution.usage[card.id].turns, 1);
  await store.features.save({ workspaceId, reset: true });
  assert.deepEqual((await store.memoryOverview()).unfinished, []);
  await app.ask({ sessionId, text });
  assert.doesNotMatch(JSON.stringify(app.requests.at(-1)), /shared-7718/);
  assert.equal((await store.memoryOverview()).evolution.usage[card.id].turns, 1);
  assert.deepEqual((await store.memoryOverview()).cards, [card]);
  assert.equal((await store.load(sessionId)).metadata.openTasks, undefined);
});

test('Nexus features keep manual team and goal available without retries, indexing or reflection', async t => {
  const { open, file } = await fixture(t);
  const busy = () => { throw Object.assign(new Error('busy'), { retryAfterMs: 1 }); };
  const app = open([[batch('explorer')], busy, '暂停']);
  await app.ask({ text: '/team 查询入口' });
  assert.equal(app.requests.length, 3);
  assert.equal(latestBatch(app).agents[0].status, 'error');
  assert(!latestBatch(app).agents[0].retried);
  assert.equal((await app.sessions.nexus.load(app.events[0].sessionId)).metadata.openTasks, undefined);
  await fs.writeFile(file('index.js'), 'const timeout = 50');
  const steps = reflectionTurn(exampleReflection);
  const [decision] = steps.pop();
  let actions;
  const goal = open([...steps, params => {
    actions = params.tools.map(tool => tool.function);
    return toolReply(decision);
  }]);
  await goal.ask({ text: '/goal 核实超时配置' });
  assert.equal(latestBatch(goal).goal.state, 'completed');
  assert.equal(goal.requests.length, 4);
  assert(actions.some(tool => tool.name === 'finish_goal'));
  assert(!actions.some(tool => tool.parameters.properties.reflection));
  assert.doesNotMatch(JSON.stringify(goal.requests), /reflection/);
  assert.deepEqual((await goal.sessions.nexus.memoryOverview()).evolution.pending, []);
});

test('Nexus features independently control each reflection type and retain earlier drafts on disable', async t => {
  const { open, file } = await fixture(t, { evolution: true, learnSuccess: true });
  await fs.writeFile(file('index.js'), 'const timeout = 50');
  const fail = () => { throw new Error('unavailable'); };
  const failure = () => [[batch('explorer')], fail, '已暂停'];
  const app = open([...failure(), ...reflectionTurn(exampleReflection), ...failure(), ...reflectionTurn(exampleReflection),
    ...failure(), ...reflectionTurn(exampleReflection)]);
  const store = app.sessions.nexus;
  const configure = changes => store.features.save({ workspaceId: store.workspaceId, changes });
  const runBoth = async () => {
    await app.ask({ text: '/team 调查故障' });
    assert.equal(latestBatch(app).agents[0].status, 'error');
    await app.ask({ text: '/goal 核实超时配置' });
    assert.equal(latestBatch(app).goal.state, 'completed');
    return (await store.memoryOverview()).evolution.pending;
  };
  assert.deepEqual((await runBoth()).map(item => item.kind), ['workflow']);
  await configure({ learnSuccess: false, learnFailure: true });
  const both = await runBoth();
  assert.deepEqual(both.map(item => item.kind).sort(), ['lesson', 'workflow']);
  await configure({ evolution: false, learnSuccess: true });
  assert.deepEqual(await runBoth(), both);
  assert.deepEqual((await store.memoryOverview()).cards, []);
});

test('Nexus features omit only complete early turns without a paid summary and preserve local history', async t => {
  const { open } = await fixture(t);
  const app = open(['answer', 'second', 'third', 'rolling handoff', 'after', 'last']);
  const store = app.sessions.nexus;
  const huge = 'x'.repeat(100000);
  await app.ask({ text: huge });
  const { sessionId } = app.events[0];
  await app.ask({ sessionId, text: 'recent' });
  await app.ask({ sessionId, text: 'current' });
  assert.equal(app.requests.length, 3);
  assert.deepEqual(app.requests[2].slice(1).map(m => m.content), ['recent', 'second', 'current']);
  const metrics = await app.nexus.context(sessionId);
  assert.equal(metrics.omittedHistoryMessages, 2);
  assert.equal(metrics.summaryCount, 0);
  assert.equal((await store.load(sessionId)).messages[0].content[0].text, huge);
  await store.features.save({ workspaceId: store.workspaceId, changes: { autoSummary: true } });
  await app.ask({ sessionId, text: 'summarize' });
  assert.equal(app.requests.length, 5);
  assert.equal(app.requests[4][2].content, 'rolling handoff');
  await store.features.save({ workspaceId: store.workspaceId, reset: true });
  await app.ask({ sessionId, text: 'back' });
  assert.equal(app.requests.length, 6);
  assert.doesNotMatch(JSON.stringify(app.requests[5]), /rolling handoff/);
  const final = await app.nexus.context(sessionId);
  assert.equal(final.summaryCount, 1);
  assert.equal(final.summarizedMessages, 0);
  assert.equal(final.omittedHistoryMessages, 2);
});

test('Nexus evolution isolates proposed methods, admits edits after approval and counts distinct reference turns by version', async t => {
  const { open, file } = await fixture(t, { evolution: true, learnSuccess: true, learnFailure: true, recallMemory: true, trackUsage: true });
  await fs.writeFile(file('index.js'), 'const secretDetail = 700;');
  const app = open([...reflectionTurn(exampleReflection), '收到']);
  await app.ask({ text: '/goal 核实超时配置' });
  const { sessionId } = app.events[0];
  assert.equal(app.requests.length, 4);
  const store = app.sessions.nexus;
  const { workspaceId, cards, evolution } = await store.memoryOverview();
  const [draft] = evolution.pending;
  assert.equal(cards.length, 0);
  assert.equal(draft.kind, 'workflow');
  assert.equal(draft.title, exampleReflection.title);
  assert.equal(draft.modelSuggested, true);
  assert.equal(draft.sessionId, sessionId);
  assert(draft.evidence.includes('已查看 · index.js'));
  assert.doesNotMatch(JSON.stringify(draft), /secretDetail/);
  assert.doesNotMatch(JSON.stringify(await store.list()), /对比两端默认值/);
  assert.doesNotMatch(JSON.stringify(await app.sessions.loadSession(sessionId)), /对比两端默认值/);
  await app.ask({ sessionId, text: '登录超时诊断' });
  assert.doesNotMatch(JSON.stringify(app.requests.at(-1)), /对比两端默认值/);
  const fresh = open([...reflectionTurn(exampleReflection), '新版本']);
  const library = fresh.sessions.nexus;
  assert.deepEqual((await library.memoryOverview()).evolution.pending, [draft]);
  const approve = { workspaceId, sessionId, id: draft.id, action: 'approve',
    card: memoryCard('登录超时诊断', '核对两端配置，标记 reviewed-v1。', 'team', 'workflow') };
  const other = open();
  other.sessions.setCwd(file('other'));
  assert.deepEqual((await other.sessions.nexus.memoryOverview()).evolution.pending, []);
  await assert.rejects(other.sessions.nexus.reviewReflection(approve), /工作区已切换/);
  await assert.rejects(library.reviewReflection({ ...approve, card: { ...approve.card, scope: 'all' } }), /检查/);
  const attempts = await Promise.allSettled([library.reviewReflection(approve), library.reviewReflection(approve)]);
  assert.deepEqual(attempts.map(a => a.status), ['fulfilled', 'rejected']);
  const approved = await library.memoryOverview();
  assert.equal(approved.cards.length, 1);
  assert.deepEqual(approved.evolution.pending, []);
  assert.equal(fresh.requests.length, 0);
  await fresh.ask({ text: '/goal 登录超时诊断' });
  assert.match(fresh.requests[0][1].content, /reviewed-v1/);
  assert.match(fresh.requests[1][1].content, /reviewed-v1/);
  assert.doesNotMatch(JSON.stringify(fresh.requests), /对比两端默认值/);
  const stats = (await library.memoryOverview()).evolution.usage;
  assert.deepEqual(stats[draft.id], { version: 1, turns: 1, completed: 1, paused: 0 });
  await library.library.edit({ action: 'update', id: draft.id, workspaceId, version: 1,
    card: { ...approve.card, scope: 'local' } });
  await fresh.ask({ text: '登录超时诊断' });
  assert.doesNotMatch(JSON.stringify(fresh.requests.at(-1)), /reviewed-v1/);
  assert.deepEqual((await library.memoryOverview()).evolution.usage, {});
});

test('Nexus evolution ignores unsupported conclusions, lets users dismiss, and keeps old proposals out of deleted sessions', async t => {
  const { open, file } = await fixture(t, { evolution: true, learnSuccess: true, learnFailure: true });
  await fs.writeFile(file('index.js'), 'module.exports = {};');
  const app = open(['闲聊', ...reflectionTurn({ ...exampleReflection, insight: 'password=must-not-appear' }),
    ...reflectionTurn(exampleReflection), ...reflectionTurn(exampleReflection)]);
  const store = app.sessions.nexus;
  await app.ask();
  await app.ask({ text: '/goal 检查入口' });
  assert.equal(app.events.at(-1).type, 'result');
  assert.deepEqual((await store.memoryOverview()).evolution.pending, []);
  await app.ask({ text: '/goal 登录' });
  const { workspaceId, evolution } = await store.memoryOverview();
  const { sessionId, id } = evolution.pending[0];
  const dismissal = { action: 'dismiss', workspaceId, sessionId, id };
  await store.reviewReflection(dismissal);
  await assert.rejects(store.reviewReflection(dismissal), /已处理/);
  assert.equal((await open().sessions.nexus.memoryOverview()).evolution.pending.length, 0);
  await app.ask({ text: '/goal 登录' });
  const removed = (await store.memoryOverview()).evolution.pending[0];
  await app.sessions.deleteSession(removed.sessionId);
  await assert.rejects(store.reviewReflection({ ...dismissal, sessionId: removed.sessionId, id: removed.id }), /找不到/);
  assert.deepEqual((await store.memoryOverview()).evolution.pending, []);
  assert.deepEqual((await store.library.read()).cards, []);
});

test('Nexus evolution uses actual tool order and keeps failures separate from proven workflows', async t => {
  const { open, file } = await fixture(t, { evolution: true, learnSuccess: true, learnFailure: true });
  await fs.writeFile(file('validate.cjs'), 'console.log("private-log");process.exitCode=1;');
  const command = call('shell_command', { command: 'node validate.cjs' });
  const app = open([[command], '未通过', [command], [edit('validate.cjs', '=1', '=0')], [command], '复测通过',
    [command], [edit('validate.cjs', '=0', '=1')], '已修改']);
  const ask = () => app.ask({ text: '/solo 检查模块', options: { mode: 'acceptEdits' } }, approveGoal(app));
  await ask();
  const store = app.sessions.nexus;
  const [failure] = (await store.memoryOverview()).evolution.pending;
  assert.equal(failure.kind, 'lesson');
  assert.equal(failure.result, 'blocked');
  assert.doesNotMatch(JSON.stringify(failure), /private-log/);
  await ask();
  const [success] = (await store.memoryOverview()).evolution.pending;
  assert.equal(success.result, 'recovered');
  assert.equal(success.kind, 'workflow');
  assert.equal(success.modelSuggested, false);
  assert.match(success.evidence.join(' '), /失败后复测通过 · node validate.cjs/);
  assert.doesNotMatch(JSON.stringify(success), /private-log/);
  assert.deepEqual(recall([{ ...success, scope: 'team' }], '检查 unrelated.cjs'), []);
  await ask();
  assert.equal((await store.memoryOverview()).evolution.pending.length, 2);
});

test('Nexus evolution distinguishes observed output limits from model claims and counts replanned workers', async t => {
  const { open, file } = await fixture(t, { evolution: true, learnSuccess: true });
  await fs.writeFile(file('gateway.js'), 'const value=4');
  const app = open([[goalPlan({ role: 'explorer', task: '核对所有配置' })],
    params => complete({ ...params, fetchImpl: async () => stream(event({ content: 'truncated' }, 'length')) }),
    [adjustGoal({ role: 'explorer', task: '核对单个文件' })],
    [call('Read', { file_path: 'gateway.js' })], '读取成功', [finishGoal()]]);
  await app.ask({ text: '/goal 核对配置' });
  const [draft] = (await app.sessions.nexus.memoryOverview()).evolution.pending;
  assert.equal(draft.result, 'recovered');
  assert.equal(draft.modelSuggested, false);
  assert.match(draft.text, /输出上限/);
  assert(draft.evidence.includes('参与角色 · 探索 × 2'));
  assert(draft.evidence.includes('模型输出达到长度上限'));
});

test('Nexus goal validates a plan, isolates private notes, reports actual usage and records read-only evidence', async t => {
  const { open, file } = await fixture(t, { recallMemory: true, rememberOpenWork: true });
  await fs.writeFile(file('notes.txt'), 'ok');
  const app = open([
    [goalPlan({ role: 'developer', task: '越权' })],
    [goalPlan({ role: 'explorer', task: '查看笔记' })],
    [call('Read', { file_path: 'notes.txt' })], '核实内容', [finishGoal()],
  ]);
  await remember(app.sessions.nexus, memoryCard('笔记', 'hidden-name', 'main'));
  await remember(app.sessions.nexus, memoryCard('笔记', 'allowed-name', 'team'));
  await app.ask({ text: '/goal 查看笔记', options: { mode: 'plan' } });
  assert.equal(app.events.at(-1).type, 'result');
  const { sessionId } = app.events[0];
  assert.match(app.requests[1].at(-1).content, /计划模式/);
  assert.doesNotMatch(JSON.stringify(app.requests), /hidden-name/);
  assert.match(app.requests[2][1].content, /allowed-name/);
  assert.equal(latestBatch(app).goal.state, 'completed');
  assert.equal(app.events.findLast(e => e.type === 'assistant').message.content.at(-1).text, '已完成并核对证据。');
  const restored = open();
  const metrics = await restored.nexus.context(sessionId);
  assert.equal(metrics.requestCount, 5);
  assert.equal(metrics.agentRequests, 2);
  assert.equal(metrics.plannerRequests, 3);
  assert.deepEqual((await restored.sessions.nexus.memoryOverview()).unfinished, []);
  const { messages } = await restored.sessions.nexus.load(sessionId);
  assert.equal(messages.at(-1).content[0].goal.state, 'completed');
  assert.equal(restored.requests.length, 0);
});

test('Nexus goal fixes a failing approved test, rechecks the exact command, audits merged files and retains undo', async t => {
  const { open, file } = await fixture(t, { rememberOpenWork: true, evolution: true, learnSuccess: true, learnFailure: true });
  await fs.writeFile(file('run.cjs'), 'process.exitCode = 1;');
  const shell = call('shell_command', { command: 'node run.cjs' });
  const app = open([
    [goalPlan({ role: 'tester', task: '验证退出码' })],
    [shell], '没问题',
    [finishGoal()],
    [adjustGoal({ role: 'tester', task: '复测退出码' }, { role: 'developer', task: '修正退出码' })],
    [edit('run.cjs', '1', '0')], '已经修复',
    [shell], '退出码为 0',
    [call('Read', { file_path: 'run.cjs' })], [verdict()], [finishGoal()],
  ]);
  await app.ask({ text: '/goal 修复并验证', options: { mode: 'acceptEdits' } }, approveGoal(app));
  assert.equal(app.events.at(-1).type, 'result');
  assert.match(app.requests[3].at(-1).content, /Exit code 1/);
  assert.match(app.requests[4].at(-1).content, /不能调用 finish_goal/);
  assert.deepEqual(app.events.filter(e => e.type === 'permission_request').map(e => e.toolName),
    ['shell_command', 'MergeDrafts', 'shell_command']);
  const { sessionId } = app.events[0];
  const { messages } = await app.sessions.nexus.load(sessionId);
  const [first, second] = messages.at(-1).content.filter(b => b.goal);
  assert.equal(first.goal.state, 'revised');
  assert.equal(first.agents[0].status, 'error');
  assert.equal(second.goal.state, 'completed');
  assert.equal(second.goal.acceptance, first.goal.acceptance);
  assert.equal(second.goal.round, 2);
  assert.deepEqual(second.agents[0].dependsOn, [2]);
  assert.deepEqual(second.agents[2].dependsOn, [1, 2]);
  assert.equal(second.agents[2].verdict, 'pass');
  const { hostEvidence } = JSON.parse(app.requests[9][1].content);
  assert.deepEqual(hostEvidence.changes, [{ path: 'run.cjs', offset: 19, before: '1', after: '0' }]);
  assert.deepEqual(hostEvidence.checks.map(c => [c.round, c.command, c.passed, c.output.split('\n').at(-1)]),
    [[1, 'node run.cjs', false, '工具失败 · Exit code 1'], [2, 'node run.cjs', true, 'Exit code 0']]);
  assert.doesNotMatch(JSON.stringify(messages), /hostEvidence/);
  const [draft] = (await app.sessions.nexus.memoryOverview()).evolution.pending;
  assert.equal(draft.result, 'recovered');
  assert.match(draft.evidence.join(' '), /失败后复测通过 · node run.cjs.*独立审查通过/);
  assert.equal(await fs.readFile(file('run.cjs'), 'utf8'), 'process.exitCode = 0;');
  assert.deepEqual((await app.sessions.nexus.memoryOverview()).unfinished, []);
  const fresh = open();
  await fresh.ask({ sessionId, text: '/retry-team', retryTeamId: first.id });
  assert.equal(fresh.events.at(-1).type, 'error');
  assert.equal(fresh.requests.length, 0);
  await fresh.send({ type: 'undo_file', sessionId, filePath: 'run.cjs' });
  assert.equal(await fs.readFile(file('run.cjs'), 'utf8'), 'process.exitCode = 1;');
  const afterUndo = await fresh.sessions.nexus.memoryOverview();
  assert.equal(afterUndo.evolution.pending.length, 0);
  await assert.rejects(fresh.sessions.nexus.reviewReflection({
    workspaceId: afterUndo.workspaceId, sessionId, id: draft.id, action: 'approve', card: memoryCard('撤销', '不能复用'),
  }), /已撤销/);
});

test('Nexus goal never treats an unseen file, an unrelated passing command or a rejected draft as verified', async t => {
  const { open, file } = await fixture(t, { rememberOpenWork: true, evolution: true, learnSuccess: true, learnFailure: true });
  const dev = { role: 'developer', task: '创建模块' };
  const blind = open([[goalPlan(dev)], [write('x.js', 'const x=0')], '完成', [verdict()], [finishGoal()], [finishGoal()]]);
  await blind.ask({ text: '/goal 创建' }, approveGoal(blind));
  assert.equal(latestBatch(blind).goal.state, 'paused');
  assert.match(latestBatch(blind).agents[1].resultText, /尚未检查/);
  assert.match((await blind.sessions.nexus.memoryOverview()).unfinished[0].openTasks[0], /目标/);
  await fs.writeFile(file('broken.cjs'), 'process.exitCode=1');
  const unrelated = open([[goalPlan({ role: 'tester', task: '验证' })],
    [call('shell_command', { command: 'node broken.cjs' })], '失败',
    [adjustGoal({ role: 'tester', task: '改测其他' })],
    [call('shell_command', { command: 'node --check x.js' })], '通过', [finishGoal()], [finishGoal()]]);
  await unrelated.ask({ text: '/goal 测试' }, approveGoal(unrelated));
  assert.equal(latestBatch(unrelated).goal.state, 'paused');
  assert.deepEqual(JSON.parse(unrelated.requests[6].at(-1).content).mustRecheck, ['node broken.cjs']);
  const denied = open([[goalPlan(dev)], [write('no.js', '1')], '准备好了']);
  await denied.ask({ text: '/goal 开发' }, event => {
    if (event.type === 'permission_request') void denied.send({ ...event, type: 'permission_response', behavior: 'deny' });
  });
  assert.equal(denied.events.at(-1).type, 'error');
  assert.equal(latestBatch(denied).goal.state, 'paused');
  assert.equal((await denied.sessions.nexus.memoryOverview()).evolution.pending.some(item =>
    item.sessionId === denied.events[0].sessionId), false);
  assert.equal(denied.requests.length, 3);
  await assert.rejects(fs.stat(file('no.js')), { code: 'ENOENT' });
});

test('Nexus goal rejects direct tools, cycles, repeated decisions and unfinished work disguised as a new plan', async t => {
  const { open, file } = await fixture(t);
  const probe = { role: 'explorer', task: '读取文件' };
  const bad = open([[write('no.js', '1')], [goalPlan({ ...probe, dependsOn: [2] }, { ...probe, dependsOn: [1] })]]);
  await bad.ask({ text: '/goal 测试' });
  assert.equal(bad.requests.length, 2);
  assert.match(bad.events.findLast(e => e.type === 'assistant').message.content.at(-1).text, /循环依赖/);
  await assert.rejects(fs.stat(file('no.js')), { code: 'ENOENT' });
  const stalled = open([[goalPlan(probe)], '假装读过', [adjustGoal(probe)], [adjustGoal({ role: 'reviewer', task: '跳过探索' })]]);
  await stalled.ask({ text: '/goal 测试' });
  assert.equal(latestBatch(stalled).goal.state, 'paused');
  assert.match(stalled.requests[3].at(-1).content, /原样重跑/);
  assert.equal(stalled.requests.length, 4);
});

test('Nexus goal checkpoints a paused objective and never replaces a stopped worker', async t => {
  const { open } = await fixture(t, { rememberOpenWork: true });
  const waiting = Promise.withResolvers();
  const app = open([[goalPlan({ role: 'explorer', task: '检查入口' })], async ({ signal }) => {
    waiting.resolve();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    return report('过期');
  }]);
  const running = app.ask({ text: '/goal 入口' });
  await Promise.race([waiting.promise, running]);
  const live = app.events.findLast(e => e.event?.delta?.type === 'agents_delta');
  const { sessionId, turnId } = live;
  const agent = live.event.delta.agents[0];
  const saved = await open().sessions.nexus.load(sessionId);
  assert.equal(saved.messages.at(-1).content[0].goal.state, 'paused');
  await app.send({ type: 'abort_agent', sessionId, turnId, agentId: agent.id, toolUseId: agent.toolUseId });
  await running;
  assert.equal(latestBatch(app).agents[0].status, 'cancelled');
  assert.equal(latestBatch(app).goal.state, 'paused');
  assert.equal(app.requests.length, 2);
  const fresh = open([[goalPlan({ role: 'explorer', task: '重新检查入口' })],
    [call('Glob', { pattern: '**/*.js' })], '没有入口文件', [finishGoal()]]);
  assert.equal((await fresh.sessions.nexus.memoryOverview()).unfinished.length, 1);
  await fresh.ask({ text: '/goal 重新检查入口', sessionId });
  assert.equal(latestBatch(fresh).goal.state, 'completed');
  assert.deepEqual((await fresh.sessions.nexus.memoryOverview()).unfinished, []);
});

test('Nexus goal uses independent review feedback for another approved draft, retaining both rounds of evidence', async t => {
  const { open, file } = await fixture(t);
  const read = call('Read', { file_path: 'sum.js' });
  const app = open([
    [goalPlan({ role: 'developer', task: '实现求和函数' })],
    [write('sum.js', 'const sum=(a,b)=>a-b;')], '新增模块',
    [read], [call('submit_review', { verdict: 'changes_requested', report: '应使用加号' })],
    [adjustGoal({ role: 'developer', task: '修正求和运算符' })],
    [edit('sum.js', 'a-b', 'a+b')], '已修正', [read], [verdict()], [finishGoal()],
  ]);
  await app.ask({ text: '/goal 实现求和函数' }, approveGoal(app));
  assert.equal(latestBatch(app).goal.state, 'completed');
  assert.equal(await fs.readFile(file('sum.js'), 'utf8'), 'const sum=(a,b)=>a+b;');
  assert.deepEqual(JSON.parse(app.requests[5].at(-1).content).pendingRoles, ['developer']);
  assert.match(app.requests[5].at(-1).content, /应使用加号/);
  assert.equal(JSON.parse(app.requests[8][1].content).hostEvidence.changes.length, 2);
  assert.equal(app.events.filter(e => e.toolName === 'MergeDrafts').length, 2);
  const stream = createStreamingBlockState();
  for (const e of app.events) if (e.type === 'stream_event') applyStreamEventToBlocks(stream, e.event);
  const rounds = stream.blocks.filter(b => b.goal);
  assert.deepEqual(rounds.map(b => b.goal.state), ['revised', 'completed']);
  assert.deepEqual(rounds.map(b => b.agents.at(-1).verdict), ['changes_requested', 'pass']);
  applyStreamEventToBlocks(stream, { type: 'content_block_delta', index: 0, delta: {
    type: 'goal_delta', tool_use_id: rounds[1].id, goal: { round: 1, state: 'paused' },
  } });
  assert.equal(rounds[0].goal.state, 'revised');
});

test('Nexus goal keeps the initial deliverable across discovery and enforces its three-batch budget', async t => {
  const { open } = await fixture(t);
  const discover = n => ({ role: 'explorer', task: '寻找入口 ' + n });
  const inspect = call('Glob', { pattern: '**/*.cjs' });
  const app = open([
    [call('plan_goal', { acceptance: '修复并测试', deliverable: 'tested_change', tasks: [discover(1)] })],
    [inspect], '无文件',
    [finishGoal()],
    [adjustGoal(discover(2))], [inspect], '无结果',
    [adjustGoal(discover(3))], [inspect], '仍缺少输入',
    params => {
      assert.deepEqual(toolsOf(params), ['pause_goal']);
      return toolReply(call('pause_goal', { summary: '需要指定文件位置' }));
    },
  ]);
  await app.ask({ text: '/goal 修复并测试' });
  assert.equal(app.events.at(-1).type, 'result');
  assert.deepEqual(JSON.parse(app.requests[3].at(-1).content).remainingRequirements, ['developer', 'tester']);
  assert.match(app.requests[4].at(-1).content, /不能调用 finish_goal/);
  assert.equal(latestBatch(app).goal.round, 3);
  assert.equal(latestBatch(app).goal.state, 'paused');
  assert.equal(app.requests.length, 11);
});

test('Nexus goal cannot broaden a read-only deliverable or spend a seventh worker slot', async t => {
  const { open } = await fixture(t);
  const explorer = { role: 'explorer', task: '查找模块' };
  const inspect = call('Glob', { pattern: '**/*.js' });
  const app = open([
    [goalPlan(explorer)], [inspect], '未找到',
    [adjustGoal({ role: 'developer', task: '新建模块' })],
    [call('pause_goal', { summary: '没有该文件' })],
  ]);
  await app.ask({ text: '/goal 查找模块' });
  assert.match(app.requests[4].at(-1).content, /不能分派开发/);
  const capped = open([
    [goalPlan(...[1, 2, 3, 4].map(n => ({ ...explorer, task: '读取' + n })))],
    '无证据', '无证据', '无证据', '无证据',
    [adjustGoal(explorer, explorer, explorer)], [call('pause_goal', { summary: '预算不足' })],
  ]);
  await capped.ask({ text: '/goal 查找模块' });
  assert.match(capped.requests[6].at(-1).content, /最多分派 6/);
  assert.equal(capped.requests.length, 7);
});

test('Nexus drafts run concurrently, expose only local edits to tools and merge before a dependent test', async t => {
  const { open, file } = await fixture(t);
  await fs.writeFile(file('a.js'), 'const answer = 1;\n');
  const both = Promise.withResolvers();
  const seen = new Set();
  const previews = Promise.withResolvers();
  const observations = {};
  const app = open([], { generate: async ({ messages, onText, tools }) => {
    const prompt = messages[1].content;
    if (prompt.startsWith('/team')) {
      if (messages.length === 2) return toolReply(workflow(['developer'], ['developer'], ['tester', 1, 2]));
      onText('merged');
      return report('merged');
    }
    if (tools.some(tool => tool.function.name === 'shell_command')) {
      if (messages.length > 2) return report('passed');
      assert.equal(await fs.readFile(file('a.js'), 'utf8'), 'const value = 2;\n');
      assert.equal(await fs.readFile(file('sub/b.js'), 'utf8'), 'const sibling = 3;');
      return toolReply(call('shell_command', { command: 'node --check sub/b.js' }));
    }
    assert.match(messages[0].content, /private draft/);
    if (messages.length === 2) {
      seen.add(prompt);
      if (seen.size === 2) both.resolve();
      await both.promise;
      return prompt === 'developer 1'
        ? toolReply(edit('a.js', '1', '2'), edit('a.js', 'answer', 'value'),
          call('Read', { file_path: 'a.js' }), call('Grep', { pattern: 'value' }), call('Glob', { pattern: '**/*.js' }))
        : toolReply(write('sub/b.js', 'const sibling = 1;'), edit('sub/b.js', '1', '3'),
          call('Read', { file_path: 'a.js' }), call('Grep', { pattern: 'sibling' }), call('Glob', { pattern: '**/*.js' }));
    }
    observations[prompt] = messages.filter(m => m.role === 'tool').map(m => m.content).slice(-3);
    return report('ready');
  } });
  const turn = app.ask({ text: '/team split', options: { mode: 'acceptEdits' } }, event => {
    if (event.toolName === 'MergeDrafts') previews.resolve(event);
    if (event.toolName === 'shell_command') void app.send({ ...event, type: 'permission_response', behavior: 'allow' });
  });
  const event = await Promise.race([previews.promise, turn]);
  assert(event);
  assert.equal(await fs.readFile(file('a.js'), 'utf8'), 'const answer = 1;\n');
  await assert.rejects(fs.stat(file('sub')), { code: 'ENOENT' });
  assert.deepEqual(observations['developer 1'], ['const value = 2;\n', 'a.js:1: const value = 2;', 'a.js']);
  assert.deepEqual(observations['developer 2'], ['const answer = 1;\n', 'sub/b.js:1: const sibling = 3;', 'sub/b.js\na.js']);
  const { proposals } = event.input;
  assert.equal(proposals.length, 2);
  assert.match(proposals[0].files[0].patch, /\+const value = 2/);
  assert.equal(proposals[1].files[0].created, true);
  const ids = proposals.map(p => p.id);
  await draftsRequest(app, { ...event, requestId: 'old' }, ids);
  assert(!app.events.some(e => e.changedPath));
  await draftsRequest(app, event, ids);
  await turn;
  assert.deepEqual(app.events.filter(e => e.type === 'permission_request').map(e => e.toolName), ['MergeDrafts', 'shell_command']);
  assert.deepEqual(latestBatch(app).agents.map(a => a.status), ['completed', 'completed', 'completed']);
  assert.deepEqual(app.events.filter(e => e.changedPath).map(e => e.changedPath), ['a.js', 'a.js', 'sub/b.js', 'sub/b.js']);
  const fresh = open();
  const { sessionId } = event;
  const { messages } = await fresh.sessions.loadSession(sessionId);
  assert.deepEqual(messages[1].content[0].agents[1].mergedPaths, ['sub/b.js']);
  assert.equal(messages[1].content.filter(b => b.change).length, 4);
  assert(!JSON.stringify(messages).includes('proposals'));
  for (const filePath of ['a.js', 'sub/b.js']) await fresh.send({ type: 'undo_file', sessionId, filePath });
  assert.equal(await fs.readFile(file('a.js'), 'utf8'), 'const answer = 1;\n');
  await assert.rejects(fs.stat(file('sub/b.js')), { code: 'ENOENT' });
});

test('Nexus drafts reject conflicting approvals, preserve the selected version and block dependants of omitted work', async t => {
  const { open, file } = await fixture(t);
  const assign = workflow(['developer'], ['developer'], ['reviewer', 1]);
  const start = () => open([], { generate: async ({ messages }) => {
    if (messages[1].content.startsWith('/team')) return messages.length === 2 ? toolReply(assign) : report('summary');
    if (messages.length === 2) return toolReply(write('same.js', messages[1].content));
    return report('ready');
  } });
  for (const choice of ['both', 'unknown', 'one']) {
    const app = start();
    const request = Promise.withResolvers();
    const running = app.ask({ text: '/team two' }, e => { if (e.toolName === 'MergeDrafts') request.resolve(e); });
    const event = await Promise.race([request.promise, running]);
    const proposals = event.input.proposals;
    assert.deepEqual(proposals.map(p => p.conflicts), [[2], [1]]);
    await draftsRequest(app, event, choice === 'one' ? [proposals[1].id]
      : choice === 'both' ? proposals.map(p => p.id) : [randomUUID()]);
    await running;
    if (choice !== 'one') {
      assert.equal(app.events.at(-1).type, 'error');
      await assert.rejects(fs.stat(file('same.js')), { code: 'ENOENT' });
    } else {
      assert.equal(await fs.readFile(file('same.js'), 'utf8'), 'developer 2');
      assert.deepEqual(latestBatch(app).agents.map(a => a.status), ['cancelled', 'completed', 'blocked']);
    }
  }
});

test('Nexus draft rechecks the whole proposal after approval, preserves concurrent user edits and retries in isolation', async t => {
  const { open, file } = await fixture(t);
  await fs.writeFile(file('edited'), 'old');
  const app = open([[batch('developer')], [write('new', 'new'), edit('edited', 'old', 'proposed')], 'ready', 'stale']);
  const request = Promise.withResolvers();
  const turn = app.ask({ text: '/team update' }, e => { if (e.toolName === 'MergeDrafts') request.resolve(e); });
  const event = await Promise.race([request.promise, turn]);
  const { sessionId } = event;
  await fs.writeFile(file('edited'), 'user');
  await draftsRequest(app, event, [event.input.proposals[0].id]);
  await turn;
  assert.match(latestBatch(app).agents[0].resultText, /已被修改/);
  assert(!app.events.some(e => e.changedPath));
  assert.equal(await fs.readFile(file('edited'), 'utf8'), 'user');
  await assert.rejects(fs.stat(file('new')), { code: 'ENOENT' });
  const fresh = open([[edit('edited', 'user', 'fresh')], 'ready']);
  await fresh.ask({ text: '/retry-team', sessionId }, e => {
    if (e.toolName === 'MergeDrafts') void fresh.send({ ...e, type: 'permission_response', behavior: 'deny' });
  });
  assert(fresh.events.some(e => e.toolName === 'MergeDrafts'));
  assert.equal(fresh.events.at(-1).type, 'error');
  assert.equal(await fs.readFile(file('edited'), 'utf8'), 'user');
});

test('Nexus draft approval is abandoned on workspace change and never writes protected or abandoned files', async t => {
  const { open, file } = await fixture(t, { autoDelegate: true });
  const app = open([[call('delegate_tasks', { parallelEdits: true, tasks: [{ role: 'developer', task: 'change' }] })],
    [write('dir/new', 'x')], 'ready']);
  const request = Promise.withResolvers();
  const turn = app.ask({}, e => { if (e.toolName === 'MergeDrafts') request.resolve(e); });
  const event = await Promise.race([request.promise, turn]);
  app.chat.resetForWorkspaceChange();
  await turn;
  await draftsRequest(app, event, [event.input.proposals[0].id]);
  await assert.rejects(fs.stat(file('dir')), { code: 'ENOENT' });
  const record = (await app.sessions.loadSession(event.sessionId)).messages.at(-1);
  assert.equal(record.content[0].agents[0].status, 'cancelled');
  assert(!record.content.some(b => b.change));
  const bad = open([[batch('developer')], [write('.git/config', 'no'), write('../escape', 'no')], 'nope', 'summary']);
  await bad.ask({ text: '/team blocked' });
  assert(!bad.events.some(e => e.type === 'permission_request'));
  assert.equal(latestBatch(bad).agents[0].status, 'error');
});

test('Nexus discards a stopped private draft while a sibling remains eligible for review', async t => {
  const { open, file } = await fixture(t);
  const paused = Promise.withResolvers();
  const app = open([], { generate: async ({ messages, signal }) => {
    const task = messages[1].content;
    if (task.startsWith('/team')) return messages.length === 2
      ? toolReply(workflow(['developer'], ['developer'])) : report('finished');
    if (messages.length === 2) return toolReply(write(task + '.txt', 'unpublished-' + task));
    if (task === 'developer 2') return report('ready');
    paused.resolve();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } });
  const job = app.ask({ text: '/team split' }, event => {
    if (event.toolName === 'MergeDrafts') void draftsRequest(app, event, event.input.proposals.map(p => p.id));
  });
  await paused.promise;
  const { sessionId, turnId } = app.events[0];
  const target = app.events.findLast(e => e.event?.delta?.agents).event.delta.agents[0];
  await app.send({ type: 'abort_agent', sessionId, turnId, toolUseId: target.toolUseId, agentId: target.id });
  await job;
  const request = app.events.find(e => e.toolName === 'MergeDrafts');
  assert.deepEqual(request.input.proposals.map(p => p.number), [2]);
  assert.deepEqual(latestBatch(app).agents.map(a => a.status), ['cancelled', 'completed']);
  await assert.rejects(fs.stat(file('developer 1.txt')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(file('developer 2.txt'), 'utf8'), 'unpublished-developer 2');
  const history = await app.sessions.loadSession(sessionId);
  assert(!JSON.stringify(history).includes('unpublished-developer 1'));
});

test('Nexus detects collisions between files and directories and Windows aliases before applying drafts', async t => {
  const { open, file } = await fixture(t);
  const names = ['folder', 'folder/item.js', process.platform === 'win32' ? 'FOLDER' : 'folder'];
  const app = open([], { generate: async ({ messages }) => {
    const task = messages[1].content;
    if (task.startsWith('/team')) return toolReply(workflow(['developer'], ['developer'], ['developer']));
    if (messages.length === 2) return toolReply(write(names[Number(task.at(-1)) - 1], task));
    return report('ready');
  } });
  const ready = Promise.withResolvers();
  const job = app.ask({ text: '/team split' }, e => {
    if (e.toolName === 'MergeDrafts') ready.resolve(e);
  });
  const event = await Promise.race([job, ready.promise]);
  assert.deepEqual(event.input.proposals.map(p => p.conflicts), [[2, 3], [1, 3], [1, 2]]);
  await draftsRequest(app, event, event.input.proposals.map(p => p.id));
  await job;
  assert.equal(app.events.at(-1).type, 'error');
  await assert.rejects(fs.stat(file('folder')), { code: 'ENOENT' });
});

test('Nexus routes each role to its model and attributes actual usage across retries without billing reused work twice', async t => {
  const { open } = await fixture(t, { autoDelegate: true });
  const models = [];
  const app = open([], {
    connection: { resolve: async () => ({ ...access, roleModels: { explorer: 'reader', reviewer: 'checker' } }) },
    generate: async ({ model, onText }) => {
      models.push(model);
      if (models.length === 1) return { assistant: { role: 'assistant', tool_calls: [
        workflow(['explorer'], ['reviewer', 1], ['developer', 2]),
      ] }, usage };
      if (model === 'reader') return report('found');
      if (model === 'checker') throw new Error('unavailable');
      onText('interrupted');
      return report('interrupted');
    },
  });
  await app.ask();
  assert.deepEqual(models, [DEFAULT_MODEL, 'reader', 'checker', DEFAULT_MODEL]);
  const { sessionId } = app.events[0];
  const next = open([], {
    connection: { resolve: async () => ({ ...access, roleModels: { explorer: 'updated', reviewer: 'checker2' } }) },
    generate: async ({ model, onText }) => {
      models.push(model);
      onText('done');
      return report('done');
    },
  });
  await next.ask({ sessionId, text: '/retry-team' });
  assert.equal(next.events.at(-1).type, 'result');
  assert.deepEqual(models.slice(4), ['checker2', DEFAULT_MODEL, DEFAULT_MODEL]);
  assert.deepEqual(latestBatch(next).agents.map(a => a.model), ['reader', 'checker2', DEFAULT_MODEL]);
  const data = await open().nexus.context(sessionId);
  assert.deepEqual(data.byModel, [
    { model: DEFAULT_MODEL, requestCount: 4, tokens: 4 * 127 },
    { model: 'reader', requestCount: 1, tokens: 127 },
    { model: 'checker2', requestCount: 1, tokens: 127 },
  ]);
  assert.equal(data.byModel.reduce((sum, row) => sum + row.tokens, 0), data.sessionTokens);
  assert(!JSON.stringify(next.events).includes(key));
});

test('Nexus team runs independent readers in parallel with isolated prompts, per-call usage and durable history', async t => {
  const { open, file, homeDir } = await fixture(t);
  await fs.writeFile(file('code.js'), 'const internal = 1234;');
  const both = Promise.withResolvers();
  const release = Promise.withResolvers();
  const inspecting = (role, text) => async params => {
    assert.deepEqual(params.messages.map(m => m.role), ['system', 'user']);
    assert.equal(params.messages[1].content, role + ' assignment');
    assert.match(params.messages[0].content, /project memo/);
    assert(!JSON.stringify(params.messages).includes('private parent context'));
    assert.deepEqual(toolsOf(params), ['Glob', 'Grep', 'Read', 'GitStatus', 'GitDiff']);
    if (role === 'reviewer') both.resolve();
    await release.promise;
    return report(text);
  };
  const app = open([
    params => {
      assert.deepEqual(toolsOf(params), ['delegate_tasks']);
      return { assistant: { role: 'assistant', tool_calls: [batch('explorer', 'reviewer')] }, usage };
    },
    inspecting('explorer', 'alpha'), inspecting('reviewer', 'beta'),
    [batch('explorer')], [call('Read', { file_path: 'code.js' })], 'checked', 'done',
  ]);
  const { workspaceId } = app.sessions.nexus;
  await app.sessions.nexus.saveMemory({ workspaceId, text: 'project memo', enabled: true });
  const turn = app.ask({ text: '/team private parent context' });
  await Promise.race([both.promise, turn]);
  const sessionId = app.events[0].sessionId;
  const live = app.events.findLast(e => e.event?.delta?.type === 'agents_delta').event.delta;
  assert.deepEqual(live.agents.map(a => a.status), ['running', 'running']);
  assert.deepEqual(app.chat.getActiveSessionIds(), [sessionId]);
  const { agentId, toolUseId } = live.agents[0];
  assert((await app.nexus.history({ sessionId, agentId, toolUseId })).success);
  release.resolve();
  await turn;
  assert.equal(app.events.at(-1).type, 'result');
  assert.deepEqual(JSON.parse(app.requests[3].at(-1).content).map(a => a.result), ['alpha', 'beta']);
  assert(!JSON.stringify(app.requests.at(-1)).includes('const internal'));
  const fresh = open();
  const { messages } = await fresh.sessions.loadSession(sessionId);
  const saved = messages.at(-1);
  const last = saved.content.filter(b => b.agents).at(-1).agents[0];
  assert.equal(last.totalToolUseCount, 1);
  assert.equal(last.totalTokens, 179);
  const id = { sessionId, agentId: last.agentId, toolUseId: last.toolUseId };
  const history = await fresh.nexus.history(id);
  assert(history.success);
  assert.equal(history.messages[0].content[0].input.file_path, 'code.js');
  assert(!JSON.stringify(history).includes('const internal'));
  assert(!(await fresh.nexus.history({ ...id, toolUseId })).success);
  const context = await fresh.nexus.context(sessionId);
  assert.equal(context.totalTokens, 127);
  assert.equal(context.agentRequests, 4);
  assert.equal(context.agentTokens, 127 * 3 + 52);
  assert.equal(context.requestCount, 7);
  assert.equal(context.sessionTokens, 127 * 5 + 52 * 2);
  const state = createStreamingBlockState();
  for (const e of app.events) if (e.type === 'stream_event') applyStreamEventToBlocks(state, e.event);
  assert.deepEqual(state.blocks[0].agents.map(a => a.status), ['completed', 'completed']);
  applyStreamEventToBlocks(state, { type: 'content_block_delta', index: 0, delta: { ...live, tool_use_id: 'stale' } });
  assert.equal(state.blocks[0].agents[0].status, 'completed');
  fresh.sessions.setCwd(path.join(homeDir, 'other'));
  assert(!(await fresh.nexus.history(id)).success);
  await assert.rejects(fs.stat(path.join(homeDir, '.claude')), { code: 'ENOENT' });
});

test('Nexus team developer and tester execute exclusively, with scoped approvals and parent-session undo', async t => {
  const { open, file } = await fixture(t, { autoDelegate: true });
  await fs.writeFile(file('check.cjs'), 'const n=1;');
  const app = open([
    [batch('developer', 'tester')],
    params => {
      assert(toolsOf(params).includes('Edit'));
      assert(!toolsOf(params).includes('shell_command'));
      return { assistant: { role: 'assistant', tool_calls: [edit('check.cjs', '1', '2')] }, usage };
    },
    'implemented',
    async params => {
      assert(!toolsOf(params).includes('Edit'));
      assert.equal(await fs.readFile(file('check.cjs'), 'utf8'), 'const n=2;');
      return { assistant: { role: 'assistant', tool_calls: [call('shell_command', { command: 'node --check check.cjs' })] }, usage };
    },
    'verified', [edit('check.cjs', '2', '3')], 'merged',
  ]);
  const approvals = [];
  await app.ask({}, event => {
    if (event.type === 'permission_request') {
      approvals.push(event.title);
      void app.send({ ...event, type: 'permission_response', behavior: 'allow' });
    }
  });
  assert.deepEqual(approvals, ['开发子代理', '测试子代理', undefined]);
  assert.equal(await fs.readFile(file('check.cjs'), 'utf8'), 'const n=3;');
  assert.equal(app.events.filter(e => e.changedPath === 'check.cjs').length, 2);
  const sessionId = app.events[0].sessionId;
  const reopened = open();
  await reopened.send({ type: 'undo_file', sessionId, filePath: 'check.cjs' });
  assert.equal(reopened.events.at(-1).success, true);
  assert.equal(await fs.readFile(file('check.cjs'), 'utf8'), 'const n=1;');
});

test('Nexus team rejects escalation, recursive calls, malformed batches and bypasses in plan or solo mode', async t => {
  const { open, file } = await fixture(t, { autoDelegate: true });
  const plan = open([[batch('developer')], [batch('explorer', 'reviewer')], [write('x', 'x')], [batch('tester')], 'reported']);
  await plan.ask({ options: { mode: 'plan' } });
  assert.match(plan.requests[1].at(-1).content, /计划模式/);
  const failed = JSON.parse(plan.requests.at(-1).at(-1).content);
  assert.deepEqual(failed.map(a => a.status), ['error', 'error']);
  assert(failed.every(a => a.result.includes('无权')));
  assert(!plan.events.some(e => e.type === 'permission_request'));
  await assert.rejects(fs.stat(file('x')), { code: 'ENOENT' });
  for (const invalid of [batch(), batch('unknown'), batch(...Array(5).fill('reviewer')), batch('__proto__')]) {
    const bad = open([[invalid], 'recovered']);
    await bad.ask();
    assert.match(bad.requests[1].at(-1).content, /有效的角色/);
  }
  const solo = open([[batch('explorer')], 'solo']);
  await solo.ask({ text: '/solo inspect' });
  assert.match(solo.requests[1].at(-1).content, /关闭任务分派/);
});

test('Nexus team cancels one child by turn, session, batch and agent ID without disturbing siblings', async t => {
  const { open } = await fixture(t, { autoDelegate: true });
  const entered = Promise.withResolvers();
  let signal;
  const app = open([[batch('explorer', 'reviewer')], async params => {
    signal = params.signal;
    entered.resolve();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  }, 'sibling result', 'coordinator report']);
  const job = app.ask();
  await entered.promise;
  const { sessionId, turnId } = app.events[0];
  const agent = app.events.findLast(e => e.event?.delta?.agents).event.delta.agents[0];
  const stop = { type: 'abort_agent', sessionId, turnId, agentId: agent.agentId, toolUseId: agent.toolUseId };
  for (const key of ['sessionId', 'turnId', 'agentId', 'toolUseId']) {
    await app.send({ ...stop, [key]: key === 'sessionId' ? 'nexus-' + randomUUID() : 'wrong' });
    assert(!signal.aborted);
  }
  await app.send(stop);
  await job;
  const result = JSON.parse(app.requests.at(-1).at(-1).content);
  assert.deepEqual(result.map(a => a.status), ['cancelled', 'completed']);
  assert.equal(app.events.at(-1).type, 'result');
});

test('Nexus team denial halts later actions and workspace reset aborts concurrent readers and queued writes', async t => {
  const { open, file } = await fixture(t, { autoDelegate: true });
  const denied = open([[batch('developer', 'developer')], [write('skip', 'no')]]);
  await denied.ask({}, e => {
    if (e.type === 'permission_request') void denied.send({ ...e, type: 'permission_response', behavior: 'deny' });
  });
  assert.equal(denied.requests.length, 2);
  assert.equal(denied.events.at(-1).type, 'error');
  await assert.rejects(fs.stat(file('skip')), { code: 'ENOENT' });
  const signals = [];
  const ready = Promise.withResolvers();
  const wait = async ({ signal }) => {
    signals.push(signal);
    if (signals.length === 2) ready.resolve();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  };
  const running = open([[batch('reviewer', 'explorer', 'developer')], wait, wait]);
  const done = running.ask();
  await ready.promise;
  const count = running.events.length;
  running.chat.resetForWorkspaceChange();
  await done;
  assert(signals.every(signal => signal.aborted));
  assert.equal(running.requests.length, 3);
  assert.equal(running.events.length, count);
  const record = await running.sessions.loadSession(running.events[0].sessionId);
  assert.deepEqual(record.messages.at(-1).content[0].agents.map(a => a.status), ['cancelled','cancelled','cancelled']);
});

test('Nexus team stops a queued writer immediately and caps delegation across batches', async t => {
  const { open } = await fixture(t, { autoDelegate: true });
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const app = open([[batch('explorer', 'developer')], async () => {
    entered.resolve();
    await gate.promise;
    return report('inspected');
  }, 'done']);
  const running = app.ask();
  await entered.promise;
  const { sessionId, turnId } = app.events[0];
  const target = app.events.findLast(e => e.event?.delta?.agents).event.delta.agents[1];
  await app.send({ type: 'abort_agent', sessionId, turnId, toolUseId: target.toolUseId, agentId: target.id });
  assert.equal(app.events.at(-1).event.delta.agents[1].status, 'cancelled');
  gate.resolve();
  await running;
  assert.equal(app.requests.length, 3);
  const limited = open([[batch('explorer','reviewer','explorer')], 'a', 'b', 'c',
    [batch('reviewer','explorer','reviewer')], 'd', 'e', 'f', [batch('developer')], 'done']);
  await limited.ask();
  assert.match(limited.requests.at(-1).at(-1).content, /最多分派 6/);
  assert.equal(limited.events.at(-1).type, 'result');
});

test('Nexus team discards cancelled worker approvals without treating stale consent as approval of a sibling', async t => {
  const { open, file } = await fixture(t, { autoDelegate: true });
  const app = open([[batch('developer','developer')], [write('one','x')], [write('two','y')], 'written', 'merged']);
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const turn = app.ask({}, event => {
    if (event.type === 'permission_request') (event.input.file_path === 'one' ? first : second).resolve(event);
  });
  const request = await first.promise;
  const worker = app.events.findLast(e => e.event?.delta?.agents).event.delta.agents[0];
  await app.send({ type: 'abort_agent', sessionId: request.sessionId, turnId: request.turnId,
    agentId: worker.id, toolUseId: worker.toolUseId });
  const next = await second.promise;
  assert(app.events.some(e => e.type === 'permission_cancelled' && e.requestId === request.requestId));
  await app.send({ ...request, type: 'permission_response', behavior: 'allow' });
  await assert.rejects(fs.stat(file('two')), { code: 'ENOENT' });
  await app.send({ ...next, type: 'permission_response', behavior: 'allow' });
  await turn;
  await assert.rejects(fs.stat(file('one')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(file('two'),'utf8'), 'y');
  assert.equal(app.events.at(-1).type, 'result');
});

test('Nexus tasks resolve forward references and run ready readers without waiting for an unrelated reader', async t => {
  const { open } = await fixture(t);
  const slow = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const app = open([
    [workflow(['reviewer', 2], ['explorer'], ['reviewer'], ['explorer', 1, 3])],
    'upstream', async () => { await slow.promise; return report('other'); },
    params => {
      ready.resolve(params.messages[1].content);
      return report('reviewed');
    }, 'synthesized', 'reported',
  ]);
  const turn = app.ask({ text: '/team explore', options: { mode: 'plan' } });
  const input = JSON.parse(await ready.promise);
  assert.deepEqual(input, { task: 'reviewer 1', prerequisites: [{ number: 2, role: 'explorer', result: 'upstream' }] });
  assert.equal(app.requests.length, 4);
  slow.resolve();
  await turn;
  const next = JSON.parse(app.requests[4][1].content);
  assert.deepEqual(next.prerequisites.map(item => item.result), ['reviewed', 'other']);
  assert(!JSON.stringify(next).includes('upstream'));
  assert.deepEqual(latestBatch(app).agents.map(a => a.resultText), ['reviewed', 'upstream', 'other', 'synthesized']);
  assert.deepEqual(JSON.parse(app.requests.at(-1).at(-1).content).map(a => a.number), [1, 2, 3, 4]);
});

test('Nexus rejects malformed references and cycles before starting any worker', async t => {
  const { open } = await fixture(t, { autoDelegate: true });
  for (const invalid of [
    workflow(['explorer', 0]), workflow(['explorer', 1]), workflow(['explorer', 2]),
    workflow(['explorer', '2'], ['reviewer']), workflow(['explorer'], ['reviewer', 1, 1]),
    workflow(['explorer', 3], ['reviewer', 1], ['explorer', 2], ['reviewer']),
    call('delegate_tasks', { tasks: [{ role: 'tester', task: 'bad', dependsOn: null }] }),
  ]) {
    const app = open([[invalid], 'invalid']);
    await app.ask();
    assert.match(app.requests[1].at(-1).content, /dependsOn|循环依赖/);
    assert(!app.events.some(e => e.event?.delta?.agents));
    assert.equal(app.requests.length, 2);
  }
});

test('Nexus blocks transitive dependants of failed edits and prevents follow-up tools from bypassing the graph', async t => {
  const { open, file } = await fixture(t, { autoDelegate: true });
  await fs.writeFile(file('x.js'), 'original');
  const app = open([
    [workflow(['developer'], ['tester', 1], ['reviewer', 2], ['explorer']), write('extra', 'bad')],
    [edit('x.js', 'missing', 'new')], 'claims success', 'independent',
    params => {
      assert.deepEqual(toolsOf(params), []);
      assert.match(params.messages.at(-1).content, /跳过/);
      return report('failed');
    },
  ]);
  await app.ask({ options: { mode: 'acceptEdits' } });
  assert.equal(app.events.at(-1).type, 'result');
  const { agents } = latestBatch(app);
  assert.deepEqual(agents.map(a => a.status), ['error', 'blocked', 'blocked', 'completed']);
  assert.match(agents[0].resultText, /未匹配/);
  assert.match(agents[2].resultText, /#2/);
  assert.equal(agents[1].totalToolUseCount, 0);
  assert.equal(agents[3].resultText, 'independent');
  assert.equal(await fs.readFile(file('x.js'), 'utf8'), 'original');
  await assert.rejects(fs.stat(file('extra')), { code: 'ENOENT' });
});

test('Nexus resumes the failed part of a batch after restart and counts reused edits and calls only once', async t => {
  const { open, file } = await fixture(t, { autoDelegate: true, recallMemory: true, rememberOpenWork: true });
  const command = call('shell_command', { command: 'node run.cjs' });
  await fs.writeFile(file('run.cjs'), 'process.exitCode = 1;');
  const app = open([
    [workflow(['explorer'], ['developer', 1], ['tester', 2], ['reviewer', 3])],
    'found it', [write('added.js', 'ok')], 'created added.js', [command], 'test passed', 'failed',
  ]);
  const allow = instance => event => {
    if (event.type === 'permission_request') void instance.send({ ...event, type: 'permission_response', behavior: 'allow' });
  };
  await app.ask({}, allow(app));
  const { sessionId } = app.events[0];
  const first = latestBatch(app);
  assert.deepEqual(first.agents.map(a => a.status), ['completed', 'completed', 'error', 'blocked']);
  assert.match(first.agents[2].resultText, /Exit code 1/);
  const { unfinished } = await app.sessions.nexus.memoryOverview();
  assert.equal(unfinished[0].id, sessionId);
  assert.equal(unfinished[0].openTasks.length, 2);
  const before = await app.nexus.context(sessionId);
  await fs.writeFile(file('run.cjs'), 'process.exitCode = 0;');
  const fresh = open([[command], 'verified', 'reviewed', params => {
    assert.deepEqual(toolsOf(params), []);
    assert.match(params.messages.at(-1).content, /created added.js/);
    params.onText('finished');
    return report('finished');
  }]);
  await remember(fresh.sessions.nexus, memoryCard('reviewer', 'coordinator-private', 'main'));
  const shared = await remember(fresh.sessions.nexus, memoryCard('reviewer', 'review-note', 'team'));
  await fresh.ask({ sessionId, text: '/retry-team' }, allow(fresh));
  assert.equal(fresh.events.at(-1).type, 'result');
  assert.equal(fresh.requests.length, 4);
  assert.doesNotMatch(JSON.stringify(fresh.requests), /coordinator-private/);
  assert.match(fresh.requests[2][1].content, /review-note/);
  assert.deepEqual(fresh.events.filter(e => e.type === 'permission_request').map(e => e.title), ['测试子代理']);
  assert.deepEqual(JSON.parse(fresh.requests[0][1].content).prerequisites.map(p => p.result), ['created added.js']);
  assert.deepEqual(JSON.parse(fresh.requests[2][1].content).prerequisites.map(p => p.result), ['verified']);
  const second = latestBatch(fresh);
  assert.equal(second.retryOf, first.id);
  assert.deepEqual((await fresh.sessions.nexus.memoryOverview()).unfinished, []);
  assert.deepEqual(second.agents.map(a => Boolean(a.reused)), [true, true, false, false]);
  assert(second.agents.every(a => a.status === 'completed'));
  assert.notEqual(second.agents[2].id, first.agents[2].id);
  const original = second.agents[1];
  assert.equal(original.id, first.agents[1].id);
  const lookup = await fresh.nexus.history({ sessionId, agentId: original.id, toolUseId: original.toolUseId });
  assert.equal(lookup.messages[0].content[0].input.file_path, 'added.js');
  const after = await fresh.nexus.context(sessionId);
  assert.deepEqual(after.references, [{ id: shared.id, title: 'reviewer', actors: ['主代理', '#4 审查'] }]);
  assert.equal(after.requestCount, before.requestCount + 4);
  assert.equal(after.agentRequests, before.agentRequests + 3);
  assert.equal(after.agentTokens, before.agentTokens + 52 + 127 * 2);
  const loaded = await fresh.sessions.loadSession(sessionId);
  assert.equal(loaded.messages.length, 4);
  assert.equal(loaded.messages.flatMap(m => m.content).filter(b => b.change).length, 1);
  const stale = open();
  for (const retryTeamId of [first.id, second.id, randomUUID(), undefined]) {
    await stale.ask({ sessionId, text: '/retry-team', retryTeamId });
    assert.match(stale.events.at(-1).message, /没有可继续/);
  }
  assert.equal(stale.requests.length, 0);
  await stale.send({ type: 'undo_file', sessionId, filePath: 'added.js' });
  assert.equal(stale.events.at(-1).success, true);
  await assert.rejects(fs.stat(file('added.js')), { code: 'ENOENT' });
});

test('Nexus checkpoint preserves completed work and pending undo before an interrupted worker returns', async t => {
  const { open, file } = await fixture(t, { autoDelegate: true });
  const entered = Promise.withResolvers();
  const app = open([[workflow(['explorer'], ['developer', 1], ['reviewer', 2])], 'plan',
    [write('draft.js', 'draft')], ({ signal }) => {
      entered.resolve();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }]);
  const pending = app.ask({ options: { mode: 'acceptEdits' } });
  await entered.promise;
  const { sessionId, turnId } = app.events[0];
  const disk = (await open().sessions.loadSession(sessionId)).messages;
  assert.equal(disk.length, 2);
  assert.equal(disk[1].interrupted, true);
  assert.deepEqual(disk[1].content[0].agents.map(a => a.status), ['completed', 'cancelled', 'cancelled']);
  assert.equal(disk[1].content[1].change.state, 'pending');
  const live = app.events.findLast(e => e.event?.delta?.agents).event.delta.agents;
  assert.deepEqual(live.map(a => a.status), ['completed', 'running', 'idle']);
  await app.send({ type: 'abort', sessionId, turnId });
  await pending;
  const reopened = open();
  const record = (await reopened.sessions.loadSession(sessionId)).messages;
  assert.equal(record.length, 2);
  assert.equal(record[1].id, disk[1].id);
  const interrupted = open([() => { throw new Error('disconnected'); }, 'still incomplete']);
  await interrupted.ask({ sessionId, text: '/retry-team' });
  assert.deepEqual(JSON.parse(interrupted.requests[0][1].content).priorEdits, ['draft.js']);
  assert.deepEqual(latestBatch(interrupted).agents.map(a => a.status), ['completed', 'error', 'blocked']);
  await reopened.send({ type: 'undo_file', sessionId, filePath: 'draft.js' });
  await assert.rejects(fs.stat(file('draft.js')), { code: 'ENOENT' });
  await reopened.ask({ sessionId, text: '/retry-team' });
  assert.match(reopened.events.at(-1).message, /已撤销/);
  assert.equal(reopened.requests.length, 0);
});

test('Nexus retries are session-local, respect plan mode and require new approval even after a denial', async t => {
  const { open, file } = await fixture(t, { autoDelegate: true });
  const app = open([[workflow(['developer'], ['reviewer', 1])], [write('draft', 'v1')]]);
  await app.ask({}, event => {
    if (event.type === 'permission_request') void app.send({ ...event, type: 'permission_response', behavior: 'deny' });
  });
  const { sessionId } = app.events[0];
  const retryTeamId = latestBatch(app).id;
  const other = open(['another session']);
  await other.ask();
  await other.ask({ sessionId: other.events[0].sessionId, text: '/retry-team', retryTeamId });
  assert.match(other.events.at(-1).message, /没有可继续/);
  const attempt = open([[write('draft', 'v2')], 'updated', 'checked', [write('forbidden', 'x')]]);
  const args = { sessionId, text: '/retry-team', retryTeamId };
  await attempt.ask({ ...args, options: { mode: 'plan' } });
  assert.match(attempt.events.at(-1).message, /计划模式/);
  assert.equal(attempt.requests.length, 0);
  await attempt.ask({ ...args, options: { mode: 'acceptEdits' } }, event => {
    if (event.type === 'permission_request') void attempt.send({ ...event, type: 'permission_response', behavior: 'allow' });
  });
  assert.equal(attempt.events.filter(e => e.type === 'permission_request').length, 1);
  assert.equal(await fs.readFile(file('draft'), 'utf8'), 'v2');
  assert.match(attempt.events.at(-1).message, /汇总阶段/);
  await assert.rejects(fs.stat(file('forbidden')), { code: 'ENOENT' });
});

test('Nexus workers retry one rejected model request without replaying a committed edit or approval', async t => {
  const { open, file } = await fixture(t, { autoDelegate: true, retryBusy: true });
  const busy = params => complete({ ...params, fetchImpl: async () => stream('busy', 503) });
  const app = open([[batch('developer')], [write('once', 'saved')], busy, 'implemented', 'reported']);
  await app.ask({}, e => {
    if (e.type === 'permission_request') void app.send({ ...e, type: 'permission_response', behavior: 'allow' });
  });
  assert.equal(await fs.readFile(file('once'), 'utf8'), 'saved');
  assert.equal(app.events.filter(e => e.changedPath).length, 1);
  assert.equal(app.events.filter(e => e.type === 'permission_request').length, 1);
  assert.deepEqual(app.requests[2], app.requests[3]);
  assert.equal(latestBatch(app).agents[0].retried, true);
  assert.equal((await app.nexus.context(app.events[0].sessionId)).agentRequests, 2);
  const error = Object.assign(new Error('busy'), { retryAfterMs: 1 });
  const again = () => { throw error; };
  const exhausted = open([[batch('explorer')], again, again, 'stopped']);
  await exhausted.ask();
  assert.equal(latestBatch(exhausted).agents[0].status, 'error');
  assert.equal(exhausted.requests.length, 4);
});

test('Nexus proxy snapshots cover summaries, goals, specialists and enhancement without entering session data', async t => {
  const { createPromptEnhancementService } = await import('../desktop/runtime/promptEnhancementService.js');
  const { open, homeDir, file, workspaceFiles } = await fixture(t, { autoSummary: true });
  const connection = createNexusConnection(homeDir, {
    isEncryptionAvailable: () => true, encryptString: () => Buffer.from('cipher'), decryptString: () => key,
  });
  await connection.save({ ...access, roleModels: { explorer: 'reader' } });
  await fs.writeFile(file('index.js'), 'ok');
  const first = await connection.proxy.save({ enabled: true, address: '127.0.0.1:30123' });
  const routes = [];
  const steps = ['ready', 'summary', [goalPlan({ role: 'explorer', task: '查看入口' })],
    [call('Read', { file_path: 'index.js' })], 'read', [finishGoal()], 'next', 'better'];
  const generate = async params => {
    routes.push({ address: params.proxyUrl, model: params.model });
    if (routes.length === 2) await connection.proxy.save({ ...first, enabled: false });
    const next = steps.shift();
    if (Array.isArray(next)) return toolReply(...next);
    params.onText(next);
    return report(next);
  };
  const app = open([], { connection, generate });
  await app.ask({ text: 'x'.repeat(100000) });
  const { sessionId } = app.events[0];
  await app.ask({ sessionId, text: '/goal 查看入口' });
  assert.equal(latestBatch(app).goal.state, 'completed');
  assert.equal(routes.length, 6);
  assert(routes.every(item => item.address === first.address));
  assert.equal(routes.filter(item => item.model === 'reader').length, 2);
  await app.ask({ sessionId, text: '下一轮', options: { proxyUrl: first.address } });
  assert.equal(routes.at(-1).address, undefined);
  const service = createPromptEnhancementService({ connection, generate, workspaceFiles });
  await connection.proxy.save(first);
  const result = await service.enhance({ requestId: 'proxy', text: 'change', localResult: 'draft' });
  assert.equal(result.text, 'better');
  assert.equal(routes.at(-1).address, first.address);
  assert(!JSON.stringify([app.events, result, await app.sessions.nexus.load(sessionId)]).includes(first.address));
  await service.dispose();
});

test('Nexus prompt enhancement is tool-free and uses the selected connection without a provider or SDK', async t => {
  const { createPromptEnhancementService } = await import('../desktop/runtime/promptEnhancementService.js');
  const { workspaceFiles } = await fixture(t);
  const started = Promise.withResolvers();
  const service = createPromptEnhancementService({ connection: { resolve: async () => access }, workspaceFiles,
    generate: async params => {
      assert.deepEqual(params.tools, []);
      assert.equal(params.model, DEFAULT_MODEL);
      if (params.messages[0].content.includes('wait-here')) {
        started.resolve();
        return new Promise((_, reject) => params.signal.addEventListener('abort', () => reject(params.signal.reason), { once: true }));
      }
      return report('refined');
    },
  });
  const result = await service.enhance({ requestId: 'test', text: 'improve', localResult: 'preview' });
  assert.deepEqual(result, { requestId: 'test', text:'refined', model: DEFAULT_MODEL, usage });
  const pending = service.enhance({ requestId: 'cancel', text:'wait-here', localResult: 'preview' });
  await started.promise;
  assert(await service.cancel('cancel'));
  await assert.rejects(pending, /cancelled/);
  await service.dispose();
});
