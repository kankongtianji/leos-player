import express from 'express';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = express();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
app.use(express.static(root, { etag: true, maxAge: '1h' }));

function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a,b,c] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    return x === '::' || x === '::1' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe8') || x.startsWith('fe9') || x.startsWith('fea') || x.startsWith('feb') || x.startsWith('ff') || x.startsWith('::ffff:127.') || x.startsWith('::ffff:10.') || x.startsWith('::ffff:192.168.');
  }
  return true;
}
async function validate(raw) {
  const u = new URL(raw);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('只允许不带账号密码的 HTTP/HTTPS 地址');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw new Error('禁止访问本机地址');
  const records = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!records.length || records.some(x => isPrivate(x.address))) throw new Error('目标地址属于内网或保留地址，已阻止');
  return u;
}

// Public-internet proxy for source scripts. Redirects are validated hop by hop.
app.post('/api/proxy', async (req, res) => {
  const { url, options = {} } = req.body || {};
  if (typeof url !== 'string' || url.length > 4096) return res.status(400).json({ error: '无效 URL' });
  const controller = new AbortController();
  const timeout = Math.min(Math.max(Number(options.timeout) || 15000, 1000), 25000);
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    let target = await validate(url);
    const method = String(options.method || 'GET').toUpperCase();
    if (!['GET','POST','PUT','PATCH','DELETE','HEAD'].includes(method)) throw new Error('不支持的 HTTP 方法');
    const headers = {};
    for (const [k,v] of Object.entries(options.headers || {})) {
      if (/^(host|connection|content-length|cookie|origin|referer|authorization)$/i.test(k)) continue;
      if (typeof v === 'string') headers[k] = v.slice(0, 2048);
    }
    let body = options.body;
    if (options.form && typeof options.form === 'object') {
      body = new URLSearchParams(options.form).toString();
      headers['content-type'] ||= 'application/x-www-form-urlencoded';
    }
    let response;
    for (let hop = 0; hop <= 4; hop++) {
      response = await fetch(target, { method, headers, body: ['GET','HEAD'].includes(method) ? undefined : typeof body === 'string' ? body : body == null ? undefined : JSON.stringify(body), redirect: 'manual', signal: controller.signal });
      if (![301,302,303,307,308].includes(response.status)) break;
      if (hop === 4) throw new Error('重定向次数过多');
      const location = response.headers.get('location');
      if (!location) break;
      target = await validate(new URL(location, target).href);
    }
    const text = await response.text();
    if (text.length > 8_000_000) throw new Error('响应内容过大');
    res.json({ statusCode: response.status, headers: Object.fromEntries(response.headers.entries()), body: text });
  } catch (e) {
    res.status(502).json({ error: e.name === 'AbortError' ? '请求超时' : e.message || '上游请求失败' });
  } finally { clearTimeout(timer); }
});
app.get('/api/health', (_req,res) => res.json({ ok: true, name: 'Leos Player', version: '0.2.0' }));
app.get('*', (_req,res) => res.sendFile(path.join(root, 'index.html')));
const port = process.env.PORT || 4173;
app.listen(port, () => console.log(`Leos Player listening on ${port}`));
