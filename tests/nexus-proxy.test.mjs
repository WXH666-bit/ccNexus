import assert from 'node:assert/strict';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { CHAT_URL, complete, DEFAULT_MODEL } from '../desktop/agent/completions.js';
import { createNexusConnection } from '../desktop/agent/connection.js';
import { modelDispatcher } from '../desktop/agent/modelProxy.js';

async function fixture(t) {
  const base = path.resolve('tests/tmp');
  await fs.mkdir(base, { recursive: true });
  const directory = await fs.mkdtemp(path.join(base, 'model-proxy-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const open = () => createNexusConnection(directory, {
    isEncryptionAvailable: () => true,
    encryptString: () => Buffer.from('encrypted'),
    decryptString: () => 'test-credential',
  });
  const connection = open();
  await connection.save({ model: DEFAULT_MODEL, roleModels: { tester: 'test-model' }, apiKey: 'test-credential' });
  return { directory, open, connection, proxy: connection.proxy };
}

test('Nexus proxy is disabled by default, remembers its port and leaves model credentials untouched', async t => {
  const { directory, open, connection, proxy } = await fixture(t);
  const credential = path.join(directory, 'sensenova.json');
  const original = await fs.readFile(credential, 'utf8');
  assert.deepEqual(await proxy.read(), { enabled: false, address: '' });
  assert.deepEqual(await fs.readdir(directory), ['sensenova.json']);
  const direct = await connection.resolve();
  assert.equal(direct.proxyUrl, undefined);
  const saving = proxy.save({ address: ' 7890 ', enabled: true });
  const resolving = connection.resolve();
  const settings = await saving;
  assert.deepEqual(settings, { address: 'http://127.0.0.1:7890', enabled: true });
  assert.deepEqual(await resolving, { ...direct, proxyUrl: settings.address });
  assert.deepEqual(await open().proxy.read(), settings);
  assert.equal(await fs.readFile(credential, 'utf8'), original);
  await proxy.save({ ...settings, enabled: false });
  assert.deepEqual(await open().resolve(), direct);
  assert.equal((await open().proxy.read()).address, settings.address);
  assert.doesNotMatch(await fs.readFile(path.join(directory, 'model-proxy.json'), 'utf8'), /test-credential|encrypted/);
});

test('Nexus proxy validates addresses before saving and blocks requests if the configured route is unreadable', async t => {
  const { proxy, connection, directory } = await fixture(t);
  for (const [raw, expected] of [
    ['localhost:8080', 'http://localhost:8080'], ['https://example.test:443/', 'https://example.test:443'],
    ['SOCKS5://127.0.0.1:1080', 'socks5://127.0.0.1:1080'], ['http://[::1]:80', 'http://[::1]:80'],
  ]) {
    await proxy.save({ address: raw, enabled: true });
    assert.equal((await connection.resolve()).proxyUrl, expected);
  }
  const before = await proxy.read();
  for (const address of ['', '0', '65536', 'localhost', 'https://example.test', '12.2.0.999:80',
    'http://localhost:7890/a', '127.0.0.1:7890?x=y', 'socks4://localhost:1080', 'http://user:pass@host:456',
    'file:///foo:80', 'addr:123\nhost:456', null]) {
    await assert.rejects(proxy.save({ enabled: true, address }), /代理/);
  }
  await assert.rejects(proxy.save({ enabled: 'false', address: '8888' }), /无效/);
  assert.deepEqual(await proxy.read(), before);
  await fs.writeFile(path.join(directory, 'model-proxy.json'), '{"enabled":true}');
  await assert.rejects(connection.resolve(), /暂停请求/);
  await proxy.save({ address: '', enabled: false });
  assert.equal((await connection.resolve()).proxyUrl, undefined);
});

async function listen(t, server) {
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    modelDispatcher();
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return '127.0.0.1:' + server.address().port;
}

// Only the test fetch substitutes a loopback origin. The request, dispatcher
// and streaming response use the production transport.
function send(access, origin, signal = AbortSignal.timeout(5000)) {
  return complete({ ...access, messages: [{ role: 'user', content: 'example' }], tools: [], signal, onText() {},
    fetchImpl(url, options) {
      assert.equal(url, CHAT_URL);
      return fetch(origin + new URL(url).pathname, options);
    },
  });
}

test('Nexus proxy sends only selected requests through CONNECT, keeps SSE intact and never retries direct', async t => {
  const { connection, proxy } = await fixture(t);
  const requests = [];
  const model = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    requests.push({ route: req.socket.localPort, body, url: req.url, auth: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' });
    res.write('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');
    res.end('data: [DONE]\n\n');
  });
  const destination = await listen(t, model);
  const origin = 'http://' + destination;
  const tunnel = http.createServer();
  const connections = [];
  tunnel.on('connect', (req, socket) => {
    connections.push({ host: req.url, auth: req.headers.authorization });
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    model.emit('connection', socket);
  });
  const address = await listen(t, tunnel);
  await proxy.save({ enabled: false, address });
  await send(await connection.resolve(), origin);
  await proxy.save({ enabled: true, address });
  const snapshot = await connection.resolve();
  await proxy.save({ enabled: false, address });
  assert.equal((await send(snapshot, origin)).assistant.content, 'ok');
  await send(await connection.resolve(), origin);
  assert.deepEqual(connections, [{ host: destination, auth: undefined }]);
  assert.deepEqual(requests.map(r => r.route), [model.address().port, tunnel.address().port, model.address().port]);
  assert(requests.every(r => r.auth === 'Bearer test-credential' && r.url === '/v1/chat/completions'
    && !r.body.includes('proxyUrl') && !r.body.includes(address)));
  const rejected = http.createServer();
  let attempts = 0;
  rejected.on('connect', (_req, socket) => {
    attempts++;
    socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
  });
  await proxy.save({ address: await listen(t, rejected), enabled: true });
  await assert.rejects(send(await connection.resolve(), origin), /未尝试直连/);
  assert.equal(attempts, 1);
  assert.equal(requests.length, 3);
});

test('Nexus proxy performs a SOCKS5 handshake for HTTPS and preserves cancellation', async t => {
  const { proxy, connection } = await fixture(t);
  const server = net.createServer();
  const address = await listen(t, server);
  await proxy.save({ enabled: true, address: 'socks5://' + address });
  const handshake = Promise.withResolvers();
  server.on('connection', socket => {
    socket.once('data', greeting => {
      socket.write(Buffer.from([5, 0]));
      socket.once('data', connect => {
        handshake.resolve({ greeting, connect });
        socket.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]));
      });
    });
  });
  const snapshot = await connection.resolve();
  await assert.rejects(send(snapshot, 'https://127.0.0.1:9443'), /未尝试直连/);
  const { greeting, connect } = await handshake.promise;
  assert.equal(greeting[0], 5);
  assert.deepEqual([...connect.slice(0, 3)], [5, 1, 0]);
  assert.equal(connect.readUInt16BE(connect.length - 2), 9443);
  await assert.rejects(send(snapshot, 'https://127.0.0.1:9443', AbortSignal.abort()), { name: 'AbortError' });
});
