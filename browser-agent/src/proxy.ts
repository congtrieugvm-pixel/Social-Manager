import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export type ProxyProblem = 'PROXY_AUTH' | 'PROXY_DOWN' | 'PROXY_FAILED';
const TARGET = 'api.ipify.org:443';

/** After a window failed to open through its proxy: why? Asks the proxy itself for a tunnel, with its
 *  saved login (sent to that proxy only).
 *  PROXY_AUTH: it answers but refuses the login (wrong username/password, or expired).
 *  PROXY_DOWN: its server does not answer. PROXY_FAILED: anything else. */
export function proxyProblem(proxy: { server: string; username?: string; password?: string }, timeoutMs = 10000): Promise<ProxyProblem> {
  return new Promise(resolve => {
    let url: URL;
    try { url = new URL(proxy.server); } catch { resolve('PROXY_FAILED'); return; }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const port = Number(url.port) || (url.protocol === 'https:' ? 443 : url.protocol === 'http:' ? 80 : 1080);
    let destroy = () => {};
    const end = (problem: ProxyProblem) => { clearTimeout(timer); destroy(); resolve(problem); };
    const timer = setTimeout(() => end('PROXY_DOWN'), timeoutMs);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      // SOCKS: only whether its server answers.
      const socket = net.connect(port, host, () => end('PROXY_FAILED'));
      destroy = () => socket.destroy();
      socket.on('error', () => end('PROXY_DOWN'));
      return;
    }
    const headers: Record<string, string> = { Host: TARGET };
    if (proxy.username) headers['Proxy-Authorization'] = `Basic ${Buffer.from(`${proxy.username}:${proxy.password ?? ''}`).toString('base64')}`;
    const request = (url.protocol === 'https:' ? https : http).request({ host, port, method: 'CONNECT', path: TARGET, headers, agent: false });
    destroy = () => request.destroy();
    const answered = (status = 0) => end([401, 402, 403, 407].includes(status) ? 'PROXY_AUTH' : 'PROXY_FAILED');
    request.on('connect', (response, socket) => { socket.on('error', () => {}); socket.destroy(); answered(response.statusCode); });
    request.on('response', response => answered(response.statusCode));
    request.on('error', () => end('PROXY_DOWN'));
    request.end();
  });
}
