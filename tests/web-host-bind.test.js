import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import {
  createHostGate,
  createWebSecurity,
  formatHttpOrigin,
  formatWebStartupBanner,
  isLoopbackBind,
  isWildcardBind,
  listPublicInterfaceAddresses,
  parseAllowedHostList,
} from '../codemini-web/lib/web-security.js';

function firstLanIPv4() {
  return listPublicInterfaceAddresses().find((addr) => !addr.includes(':'));
}

async function requestSecurity(security, pathname, { host, origin, method = 'GET', body = '', accept, headers = {}, encrypted = false } = {}) {
  const req = Readable.from([body]);
  Object.assign(req, {
    method,
    socket: { encrypted },
    headers: {
      host,
      ...(origin ? { origin } : {}),
      ...(accept ? { accept } : { accept: 'text/html' }),
      ...headers,
    },
  });
  const res = {
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers || {}); },
    end(payload) { this.body = payload; },
  };
  const handled = await security.handle(req, res, new URL(pathname, `http://${host}`));
  return { ...res, handled };
}

test('default web bind stays loopback and bare --host is treated as a wildcard', () => {
  assert.equal(isLoopbackBind('127.0.0.1'), true);
  assert.equal(isLoopbackBind('localhost'), true);
  assert.equal(isLoopbackBind('[::1]'), true);
  assert.equal(isWildcardBind('0.0.0.0'), true);
  assert.equal(isWildcardBind('::'), true);
  assert.equal(isLoopbackBind('0.0.0.0'), false);
  assert.equal(isLoopbackBind('192.168.1.10'), false);
});

test('loopback host gate rejects rebinding and LAN host headers', () => {
  const gate = createHostGate({ host: '127.0.0.1', port: 3210 });
  assert.equal(gate.accepts('127.0.0.1:3210'), true);
  assert.equal(gate.accepts('localhost:3210'), true);
  assert.equal(gate.accepts('[::1]:3210'), true);
  assert.equal(gate.accepts('evil.example:3210'), false);
  assert.equal(gate.accepts('192.168.1.10:3210'), false);
  assert.equal(gate.accepts('10.0.0.1:3210'), false);
});

test('wildcard host gate allows interface and literal IPs but not arbitrary hostnames', () => {
  const gate = createHostGate({ host: '0.0.0.0', port: 3210 });
  assert.equal(gate.accepts('localhost:3210'), true);
  assert.equal(gate.accepts('127.0.0.1:3210'), true);
  assert.equal(gate.accepts('10.9.8.7:3210'), true);
  assert.equal(gate.accepts('[2001:db8::1]:3210'), true);
  assert.equal(gate.accepts('evil.example:3210'), false);
  assert.equal(gate.accepts('10.9.8.7:9999'), false);
  for (const addr of listPublicInterfaceAddresses()) {
    assert.equal(gate.accepts(`${addr.includes(':') ? `[${addr}]` : addr}:3210`), true, addr);
  }
});

test('startup banner lists usable URLs and warns on non-loopback binds', () => {
  const loopback = formatWebStartupBanner({
    host: '127.0.0.1',
    port: 3210,
    projectDir: '/tmp/project',
    tokenPath: '/tmp/token',
    token: 'secret-token',
  });
  assert.equal(loopback.shouldAutoOpen, true);
  assert.match(loopback.text, /http:\/\/127\.0\.0\.1:3210/);
  assert.doesNotMatch(loopback.text, /Warning:/);
  assert.doesNotMatch(loopback.text, /http:\/\/0\.0\.0\.0/);
  assert.match(loopback.login, /Login: http:\/\/127\.0\.0\.1:3210\/login#token=secret-token/);

  const wildcard = formatWebStartupBanner({
    host: '0.0.0.0',
    port: 3456,
    projectDir: '/tmp/project',
    tokenPath: '/tmp/token',
    token: 'secret-token',
  });
  assert.equal(wildcard.shouldAutoOpen, false);
  assert.match(wildcard.text, /Local:\s+http:\/\/localhost:3456/);
  assert.match(wildcard.text, /Warning: the Web UI is bound to 0\.0\.0\.0/);
  assert.doesNotMatch(wildcard.text, /http:\/\/0\.0\.0\.0/);
  assert.match(wildcard.login, /Login: http:\/\/localhost:3456\/login#token=secret-token/);
  if (firstLanIPv4()) {
    const lanOrigin = formatHttpOrigin(firstLanIPv4(), 3456);
    assert.ok(wildcard.text.includes(`Network:  ${lanOrigin}`) || wildcard.text.includes(lanOrigin));
    assert.ok(wildcard.origins.includes(lanOrigin));
  }

  const specific = formatWebStartupBanner({
    host: '192.168.1.10',
    port: 3210,
    projectDir: '/tmp/project',
    tokenPath: '/tmp/token',
    token: 'secret-token',
    skipLoginInstructions: true,
  });
  assert.equal(specific.shouldAutoOpen, false);
  assert.match(specific.text, /http:\/\/192\.168\.1\.10:3210/);
  assert.match(specific.text, /Warning: the Web UI is bound to 192\.168\.1\.10/);
});

test('non-loopback binds accept the machine LAN IP and keep loopback-only binds local', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'web-host-bind-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const wildcard = await createWebSecurity({ directory, host: '0.0.0.0', port: 3210 });
  const lan = firstLanIPv4() || '10.9.8.7';
  const remote = await requestSecurity(wildcard, '/login', { host: `${lan}:3210` });
  assert.equal(remote.status, 200);
  assert.equal((await requestSecurity(wildcard, '/login', { host: 'evil.example:3210' })).status, 403);

  const localDir = await fs.mkdtemp(path.join(os.tmpdir(), 'web-host-local-'));
  t.after(() => fs.rm(localDir, { recursive: true, force: true }));
  const loopback = await createWebSecurity({ directory: localDir, host: '127.0.0.1', port: 3210 });
  assert.equal((await requestSecurity(loopback, '/login', { host: '127.0.0.1:3210' })).status, 200);
  assert.equal((await requestSecurity(loopback, '/login', { host: `${lan}:3210` })).status, 403);
});

test('a 0.0.0.0 server is reachable via the machine LAN IP and prints the bind warning', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'web-host-listen-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  const port = server.address().port;
  const live = await createWebSecurity({ directory, host: '0.0.0.0', port });
  server.on('request', async (req, res) => {
    const host = req.headers.host || `127.0.0.1:${port}`;
    if (await live.handle(req, res, new URL(req.url, `http://${host}`))) return;
    res.writeHead(204);
    res.end();
  });

  const local = await fetch(`http://127.0.0.1:${port}/login`);
  assert.equal(local.status, 200);
  const lan = firstLanIPv4();
  if (lan) {
    const remote = await fetch(`http://${lan}:${port}/login`);
    assert.equal(remote.status, 200, `expected LAN address ${lan}:${port} to serve the login page`);
  } else {
    t.diagnostic('no non-loopback IPv4 address is available; skipped live LAN reachability');
  }

  const banner = formatWebStartupBanner({
    host: '0.0.0.0',
    port,
    projectDir: directory,
    tokenPath: live.tokenPath,
    token: 'unused',
    skipLoginInstructions: true,
  });
  assert.match(banner.text, /Warning: the Web UI is bound to 0\.0\.0\.0/);
  assert.doesNotMatch(banner.text, /http:\/\/0\.0\.0\.0/);
});

test('allowed-host accepts listed domains and ports but rejects unlisted names', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'web-allowed-host-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const security = await createWebSecurity({
    directory,
    host: '127.0.0.1',
    port: 3210,
    allowedHosts: ['box.local', 'app.example.com:8443', '.corp.example.com'],
  });

  assert.equal((await requestSecurity(security, '/login', { host: 'box.local' })).status, 200);
  assert.equal((await requestSecurity(security, '/login', { host: 'box.local:3210' })).status, 200);
  assert.equal((await requestSecurity(security, '/login', { host: 'app.example.com:8443' })).status, 200);
  assert.equal((await requestSecurity(security, '/login', { host: 'api.corp.example.com' })).status, 200);
  assert.equal((await requestSecurity(security, '/login', { host: 'corp.example.com' })).status, 200);
  assert.equal((await requestSecurity(security, '/login', { host: 'evil.example' })).status, 403);
  assert.equal((await requestSecurity(security, '/login', { host: 'app.example.com' })).status, 403);
  assert.equal((await requestSecurity(security, '/login', { host: 'notcorp.example.com' })).status, 403);
  assert.throws(() => parseAllowedHostList(['.com']), /Leading-dot allowed hosts/);
});

test('https Origins are accepted only for allowed hosts', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'web-allowed-origin-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const allowed = await createWebSecurity({
    directory,
    host: '127.0.0.1',
    port: 3210,
    allowedHosts: ['app.example.com'],
  });
  const token = await fs.readFile(allowed.tokenPath, 'utf8');
  const ok = await requestSecurity(allowed, '/auth', {
    host: 'app.example.com',
    origin: 'https://app.example.com',
    method: 'POST',
    body: JSON.stringify({ token }),
  });
  assert.equal(ok.status, 204);

  const denied = await requestSecurity(allowed, '/auth', {
    host: 'app.example.com',
    origin: 'https://evil.example',
    method: 'POST',
    body: JSON.stringify({ token }),
  });
  assert.equal(denied.status, 403);

  const localDir = await fs.mkdtemp(path.join(os.tmpdir(), 'web-allowed-origin-local-'));
  t.after(() => fs.rm(localDir, { recursive: true, force: true }));
  const loopback = await createWebSecurity({ directory: localDir, host: '127.0.0.1', port: 3210 });
  const localToken = await fs.readFile(loopback.tokenPath, 'utf8');
  const httpsLoopback = await requestSecurity(loopback, '/auth', {
    host: '127.0.0.1:3210',
    origin: 'https://127.0.0.1:3210',
    method: 'POST',
    body: JSON.stringify({ token: localToken }),
  });
  assert.equal(httpsLoopback.status, 403);
  const httpLoopback = await requestSecurity(loopback, '/auth', {
    host: '127.0.0.1:3210',
    origin: 'http://127.0.0.1:3210',
    method: 'POST',
    body: JSON.stringify({ token: localToken }),
  });
  assert.equal(httpLoopback.status, 204);
});

test('session cookie is Secure only for HTTPS or trusted forwarded proto', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'web-secure-cookie-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const security = await createWebSecurity({
    directory,
    host: '127.0.0.1',
    port: 3210,
    allowedHosts: ['app.example.com'],
  });
  const token = await fs.readFile(security.tokenPath, 'utf8');

  const httpLan = await requestSecurity(security, '/auth', {
    host: '127.0.0.1:3210',
    origin: 'http://127.0.0.1:3210',
    method: 'POST',
    body: JSON.stringify({ token }),
  });
  assert.equal(httpLan.status, 204);
  assert.match(httpLan.headers['Set-Cookie'], /HttpOnly; SameSite=Strict; Path=\//);
  assert.doesNotMatch(httpLan.headers['Set-Cookie'], /Secure/);

  const spoofed = await requestSecurity(security, '/auth', {
    host: '127.0.0.1:3210',
    origin: 'http://127.0.0.1:3210',
    method: 'POST',
    body: JSON.stringify({ token }),
    headers: { 'x-forwarded-proto': 'https' },
  });
  assert.equal(spoofed.status, 204);
  assert.doesNotMatch(spoofed.headers['Set-Cookie'], /Secure/);

  const forwarded = await requestSecurity(security, '/auth', {
    host: 'app.example.com',
    origin: 'https://app.example.com',
    method: 'POST',
    body: JSON.stringify({ token }),
    headers: { 'x-forwarded-proto': 'https' },
  });
  assert.equal(forwarded.status, 204);
  assert.match(forwarded.headers['Set-Cookie'], /HttpOnly; SameSite=Strict; Path=\/; Secure/);

  const encrypted = await requestSecurity(security, '/auth', {
    host: 'app.example.com',
    origin: 'https://app.example.com',
    method: 'POST',
    body: JSON.stringify({ token }),
    encrypted: true,
  });
  assert.equal(encrypted.status, 204);
  assert.match(encrypted.headers['Set-Cookie'], /; Secure$/);
});
