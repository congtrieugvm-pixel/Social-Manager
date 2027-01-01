import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { proxyProblem } from '../dist/proxy.js';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

test('a failed proxy is told apart: refused login, no answer, something else', async () => {
  const expected = `Basic ${Buffer.from('user:p:ss').toString('base64')}`;
  const proxy = http.createServer();
  proxy.on('connect', (req, socket) => {
    socket.on('error', () => {});
    socket.end(req.headers['proxy-authorization'] === expected ? 'HTTP/1.1 200 OK\r\n\r\n' : 'HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
  });
  const port = await listen(proxy), server = `http://127.0.0.1:${port}`;
  assert.equal(await proxyProblem({ server, username: 'user', password: 'old' }), 'PROXY_AUTH');
  assert.equal(await proxyProblem({ server }), 'PROXY_AUTH');
  assert.equal(await proxyProblem({ server, username: 'user', password: 'p:ss' }), 'PROXY_FAILED', 'the proxy works: another reason');
  await new Promise(resolve => proxy.close(resolve));
  assert.equal(await proxyProblem({ server }), 'PROXY_DOWN', 'nothing listens there');

  const silent = net.createServer(socket => { socket.on('error', () => {}); });
  const silentPort = await listen(silent);
  assert.equal(await proxyProblem({ server: `http://127.0.0.1:${silentPort}` }, 300), 'PROXY_DOWN', 'never answers');
  silent.close();
  assert.equal(await proxyProblem({ server: 'not a url' }), 'PROXY_FAILED');
});
