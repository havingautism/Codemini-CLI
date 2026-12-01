import { loginPage } from './login-page.js';
import { isWebConfigReadOnly } from '../shared/web-config-policy.js';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '::1', '0:0:0:0:0:0:0:1']);
const HOST_LABEL = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/i;

function stripBrackets(host) {
  const value = String(host || '').trim();
  return value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
}

function normalizeBindHost(host) {
  return stripBrackets(host).toLowerCase();
}

export function isLoopbackBind(host) {
  return LOOPBACK_NAMES.has(normalizeBindHost(host));
}

export function isWildcardBind(host) {
  const value = normalizeBindHost(host);
  return value === '0.0.0.0' || value === '::' || value === '0:0:0:0:0:0:0:0';
}

export function isLiteralIp(hostname) {
  return isIP(stripBrackets(hostname)) !== 0;
}

export function formatHostname(hostname) {
  const value = stripBrackets(hostname);
  return isIP(value) === 6 ? `[${value}]` : value;
}

export function formatHttpOrigin(hostname, port) {
  return `http://${formatHostname(hostname)}:${port}`;
}

export function formatHttpsOrigin(hostname, port) {
  const host = formatHostname(hostname);
  return Number(port) === 443 ? `https://${host}` : `https://${host}:${port}`;
}

export function parseHostHeader(header) {
  if (typeof header !== 'string' || !header) return null;
  if (header.startsWith('[')) {
    const end = header.indexOf(']');
    if (end === -1) return null;
    const hostname = header.slice(1, end);
    const rest = header.slice(end + 1);
    if (!hostname) return null;
    if (rest === '') return { hostname, port: null };
    if (!rest.startsWith(':') || !/^\d+$/.test(rest.slice(1))) return null;
    return { hostname, port: rest.slice(1) };
  }
  const idx = header.lastIndexOf(':');
  if (idx === -1) return { hostname: header, port: null };
  const hostname = header.slice(0, idx);
  const port = header.slice(idx + 1);
  if (!hostname || !/^\d+$/.test(port)) return null;
  return { hostname, port };
}

function isValidHostname(name) {
  const host = stripBrackets(name).toLowerCase();
  if (!host || host.length > 253) return false;
  if (host === 'localhost') return true;
  if (isLiteralIp(host)) return true;
  if (host.includes('..') || host.startsWith('.') || host.endsWith('.')) return false;
  return host.split('.').every((label) => label.length > 0 && label.length <= 63 && HOST_LABEL.test(label));
}

function hostnameMatches(hostname, entry) {
  const host = stripBrackets(hostname).toLowerCase();
  const pattern = entry.hostname;
  if (!entry.wildcard) return host === pattern;
  return host === pattern || host.endsWith(`.${pattern}`);
}

function formatAllowedHost(entry) {
  const name = entry.wildcard ? `.${entry.hostname}` : formatHostname(entry.hostname);
  return entry.port == null ? name : `${name}:${entry.port}`;
}

export function parseAllowedHostEntry(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) throw new Error('Invalid allowed host');
  let value = trimmed;
  if (/^https?:\/\//i.test(value)) {
    let url;
    try { url = new URL(value); } catch { throw new Error(`Invalid allowed host: ${trimmed}`); }
    if (url.username || url.password || (url.pathname && url.pathname !== '/') || url.search || url.hash) {
      throw new Error(`Invalid allowed host: ${trimmed}`);
    }
    value = url.host;
  }
  if (value.startsWith('*.')) {
    throw new Error('Use a leading-dot pattern such as .example.com');
  }
  const wildcard = value.startsWith('.');
  const parsed = parseHostHeader(wildcard ? value.slice(1) : value);
  if (!parsed || !isValidHostname(parsed.hostname)) throw new Error(`Invalid allowed host: ${trimmed}`);
  const hostname = stripBrackets(parsed.hostname).toLowerCase();
  if (wildcard && hostname !== 'local' && !hostname.includes('.')) {
    throw new Error('Leading-dot allowed hosts need a name like .example.com');
  }
  const port = parsed.port == null ? null : Number(parsed.port);
  if (port != null && (port < 1 || port > 65535)) throw new Error(`Invalid allowed host: ${trimmed}`);
  const entry = { hostname, port, wildcard };
  entry.raw = formatAllowedHost(entry);
  return entry;
}

export function parseAllowedHostList(values = []) {
  const entries = [];
  const seen = new Set();
  for (const value of values.flatMap((item) => Array.isArray(item) ? item : [item])) {
    if (value == null || value === false || value === '') continue;
    for (const part of String(value).split(',')) {
      if (!part.trim()) continue;
      const entry = parseAllowedHostEntry(part);
      if (seen.has(entry.raw)) continue;
      seen.add(entry.raw);
      entries.push(entry);
    }
  }
  return entries;
}

function allowedPortMatches(entry, headerPort, { listenPort, https }) {
  const implicit = headerPort == null;
  const actual = implicit ? (https ? 443 : 80) : Number(headerPort);
  if (entry.port != null) {
    if (actual === entry.port) return true;
    return implicit && (entry.port === 80 || entry.port === 443);
  }
  if (implicit) return true;
  const listen = Number(listenPort);
  return actual === listen || actual === 80 || actual === 443;
}

export function matchAllowedHost(header, entries, { listenPort, https = false } = {}) {
  const parsed = parseHostHeader(header);
  if (!parsed || !entries?.length) return false;
  return entries.some((entry) => hostnameMatches(parsed.hostname, entry)
    && allowedPortMatches(entry, parsed.port, { listenPort, https }));
}

function isEncryptedSocket(req) {
  return Boolean(req?.socket?.encrypted);
}

export function isTrustedForwardedHttps(req, { allowedHosts, listenPort } = {}) {
  if (!matchAllowedHost(req?.headers?.host, allowedHosts, { listenPort, https: true })
    && !matchAllowedHost(req?.headers?.host, allowedHosts, { listenPort, https: false })) {
    return false;
  }
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

export function isHttpsRequest(req, { allowedHosts, listenPort } = {}) {
  return isEncryptedSocket(req) || isTrustedForwardedHttps(req, { allowedHosts, listenPort });
}

export function isAllowedOrigin(originHeader, hostHeader, { allowedHosts = [], listenPort, https = false } = {}) {
  if (!originHeader) return true;
  let origin;
  try { origin = new URL(originHeader); } catch { return false; }
  if (origin.origin !== originHeader) return false;
  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') return false;
  const requestHost = parseHostHeader(hostHeader);
  if (!requestHost) return false;
  if (stripBrackets(origin.hostname).toLowerCase() !== stripBrackets(requestHost.hostname).toLowerCase()) return false;
  const originPort = origin.port ? Number(origin.port) : (origin.protocol === 'https:' ? 443 : 80);
  const hostPort = requestHost.port == null
    ? (https || origin.protocol === 'https:' ? 443 : 80)
    : Number(requestHost.port);
  if (originPort !== hostPort) return false;
  if (origin.protocol === 'http:') return true;
  return https || matchAllowedHost(hostHeader, allowedHosts, { listenPort, https: true });
}

function isLinkLocalAddress(address, family) {
  if (family === 'IPv4' || family === 4) return address.startsWith('169.254.');
  const hex = address.toLowerCase();
  return hex === 'fe80::' || hex.startsWith('fe80:');
}

export function listPublicInterfaceAddresses() {
  const seen = new Set();
  const ipv4 = [];
  const ipv6 = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (!entry || entry.internal || !entry.address) continue;
      const family = entry.family;
      if (isLinkLocalAddress(entry.address, family)) continue;
      const key = entry.address.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (family === 'IPv4' || family === 4) ipv4.push(entry.address);
      else ipv6.push(entry.address);
    }
  }
  ipv4.sort();
  ipv6.sort();
  return [...ipv4, ...ipv6];
}

export function listListenDisplayHosts(bindHost) {
  if (isWildcardBind(bindHost)) return ['localhost', ...listPublicInterfaceAddresses()];
  if (bindHost === '127.0.0.1' || bindHost === 'localhost') return [bindHost];
  if (isLoopbackBind(bindHost)) return [formatHostname(bindHost)];
  return [bindHost];
}

function hostHeaderCandidates(hostname, port) {
  const host = formatHostname(hostname);
  const headers = [`${host}:${port}`];
  if (Number(port) === 80) headers.push(host);
  return headers;
}

function allowedHostOrigins(entries) {
  const origins = [];
  const seen = new Set();
  for (const entry of entries || []) {
    if (entry.wildcard) continue;
    const origin = formatHttpsOrigin(entry.hostname, entry.port == null ? 443 : entry.port);
    if (seen.has(origin)) continue;
    seen.add(origin);
    origins.push(origin);
  }
  return origins;
}

export function createHostGate({ host, port, devOrigin = '', allowedHosts = [] }) {
  const bindHost = String(host || '127.0.0.1').trim() || '127.0.0.1';
  const allowed = new Set();
  const allowedHostEntries = Array.isArray(allowedHosts) && allowedHosts[0]?.hostname
    ? allowedHosts
    : parseAllowedHostList(allowedHosts);

  function addHostname(name) {
    for (const header of hostHeaderCandidates(name, port)) {
      allowed.add(header);
      allowed.add(header.toLowerCase());
    }
  }

  if (isLoopbackBind(bindHost) || isWildcardBind(bindHost)) {
    addHostname('localhost');
    addHostname('127.0.0.1');
    addHostname('::1');
  }
  if (!isWildcardBind(bindHost)) addHostname(stripBrackets(bindHost));
  if (isWildcardBind(bindHost)) {
    for (const addr of listPublicInterfaceAddresses()) addHostname(addr);
  }
  if (devOrigin) {
    const parsed = new URL(devOrigin);
    if (parsed.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]', '::1'].includes(parsed.hostname)
        || parsed.origin !== devOrigin) throw new Error('Dev origin must be an exact loopback HTTP origin');
    allowed.add(parsed.host);
  }

  return {
    allowed,
    allowedHosts: allowedHostEntries,
    accepts(header, { https = false } = {}) {
      if (typeof header !== 'string' || !header) return false;
      if (allowed.has(header) || allowed.has(header.toLowerCase())) return true;
      if (matchAllowedHost(header, allowedHostEntries, { listenPort: port, https })) return true;
      if (!isWildcardBind(bindHost)) return false;
      const parsed = parseHostHeader(header);
      if (!parsed || !isLiteralIp(parsed.hostname)) return false;
      const actual = parsed.port == null ? 80 : Number(parsed.port);
      return actual === Number(port);
    },
  };
}

export function formatWebStartupBanner({
  host,
  port,
  projectDir,
  tokenPath,
  token,
  skipLoginInstructions = false,
  allowedHosts = [],
}) {
  const allowedHostEntries = Array.isArray(allowedHosts) && allowedHosts[0]?.hostname
    ? allowedHosts
    : parseAllowedHostList(allowedHosts);
  const displayHosts = listListenDisplayHosts(host);
  const origins = [
    ...displayHosts.map((name) => formatHttpOrigin(name, port)),
    ...allowedHostOrigins(allowedHostEntries),
  ];
  const lines = ['', '  Codemini Web UI'];
  if (displayHosts[0] === 'localhost' && displayHosts.length > 1) {
    lines.push(`  Local:    ${formatHttpOrigin(displayHosts[0], port)}`);
    lines.push(`  Network:  ${formatHttpOrigin(displayHosts[1], port)}`);
    for (const name of displayHosts.slice(2)) lines.push(`            ${formatHttpOrigin(name, port)}`);
  } else {
    for (const name of displayHosts) lines.push(`  ${formatHttpOrigin(name, port)}`);
  }
  if (allowedHostEntries.length) {
    lines.push(`  Allowed hosts: ${allowedHostEntries.map((entry) => entry.raw).join(', ')}`);
  }
  lines.push(`  Project: ${projectDir}`);
  lines.push(`  Login token file: ${tokenPath}`);
  if (!isLoopbackBind(host) || allowedHostEntries.length) {
    lines.push(
      '',
      `  Warning: the Web UI is bound to ${host} and can run shell commands and edit files.`,
      '  Access requires the login token below. Do not expose this to untrusted networks.',
    );
  }
  const login = skipLoginInstructions ? '' : `${formatLoginInstructions(origins, token, tokenPath)}\n`;
  return {
    text: `${lines.join('\n')}\n`,
    login,
    origins,
    shouldAutoOpen: isLoopbackBind(host),
    openUrl: `http://localhost:${port}`,
  };
}

export const isSecretConfigKey = key => /(?:api_?key|access_?token|refresh_?token|auth_?token|secret|password|authorization)$|^token$/i.test(key);
export function assertConfigPath(key) {
  if (typeof key !== 'string' || key.split('.').some(p => !p || forbidden.has(p))) throw new Error('Invalid configuration path');
}
export function assertWebConfigWritable(key) {
  assertConfigPath(key);
  if (isWebConfigReadOnly(key)) throw new Error('Security configuration is read-only in Web UI; use the local CLI');
}
export function publicConfig(value) {
  if (Array.isArray(value)) return value.map(publicConfig);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (forbidden.has(key)) continue;
    if (isSecretConfigKey(key)) {
      out[key === 'api_key' ? 'hasApiKey' : `has${key.replace(/(^|_)(\w)/g, (_, a, b) => b.toUpperCase())}`] = Boolean(item);
    } else out[key] = publicConfig(item);
  }
  return out;
}
export function buildLoginUrl(origin, token) {
  const url = new URL('/login', origin);
  url.hash = new URLSearchParams({ token }).toString();
  return url.href;
}
export function formatLoginInstructions(origin, token, tokenPath) {
  const origins = (Array.isArray(origin) ? origin : [origin]).filter(Boolean);
  const lines = [
    '  点击下面的 Login 链接自动登录，或把 Token 后的内容粘贴到登录页。',
  ];
  for (const item of origins) lines.push(`  Login: ${buildLoginUrl(item, token)}`);
  lines.push(`  Token: ${token}`);
  lines.push(`  Token 文件: ${tokenPath}`);
  lines.push('  服务重启后请使用新的登录信息。');
  return lines.join('\n');
}
export async function createWebSecurity({ directory, host, port, terminalEnabled = false, devOrigin = '', allowedHosts = [] }) {
  const token = randomBytes(32).toString('hex');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const tokenPath = path.join(directory, `web-token-${port}-${randomBytes(6).toString('hex')}`);
  await fs.writeFile(tokenPath, token, { mode: 0o600, flag: 'wx' });
  const hosts = createHostGate({ host, port, devOrigin, allowedHosts });
  const matches = value => typeof value === 'string' && Buffer.byteLength(value) === Buffer.byteLength(token) && timingSafeEqual(Buffer.from(value), Buffer.from(token));
  return { tokenPath, loginInstructions: origin => formatLoginInstructions(origin, token, tokenPath), async handle(req, res, url) {
    const deny = (status, message) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: true, message })); return true; };
    const https = isHttpsRequest(req, { allowedHosts: hosts.allowedHosts, listenPort: port });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!hosts.accepts(req.headers.host, { https })) return deny(403, 'Invalid Host');
    if (!isAllowedOrigin(req.headers.origin, req.headers.host, { allowedHosts: hosts.allowedHosts, listenPort: port, https })) {
      return deny(403, 'Cross-origin request denied');
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') return deny(403, 'Cross-site request denied');
    const showLogin = () => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "frame-ancestors 'none'; default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'" });
      res.end(loginPage); return true;
    };
    if (req.method === 'GET' && url.pathname === '/login') return showLogin();
    if (req.method === 'POST' && url.pathname === '/auth') {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 1024) return deny(413, 'Request too large'); }
      let supplied; try { supplied = JSON.parse(body).token; } catch {}
      if (!matches(supplied)) return deny(401, 'Unauthorized');
      const cookie = `codemini_session=${token}; HttpOnly; SameSite=Strict; Path=/${https ? '; Secure' : ''}`;
      res.setHeader('Set-Cookie', cookie);
      res.writeHead(204); res.end(); return true;
    }
    const cookie = String(req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith('codemini_session='))?.slice('codemini_session='.length);
    if (!matches(String(req.headers.authorization || '').replace(/^Bearer /, '')) && !matches(cookie)) {
      if (req.method === 'GET' && !url.pathname.startsWith('/api/') && String(req.headers.accept || '').includes('text/html')) {
        return showLogin();
      }
      return deny(401, 'Unauthorized');
    }
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { return deny(400, 'Invalid URL'); }
    if (/^\/api\/terminal(?:\/|$)/.test(pathname) && !terminalEnabled) return deny(403, 'Web terminal is disabled; enable webui.terminal_enabled using the local CLI');
    return false;
  }};
}
