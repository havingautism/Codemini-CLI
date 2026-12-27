import { setTimeout as delay } from 'node:timers/promises';
import tls from 'node:tls';
import { Agent, Dispatcher1Wrapper } from 'undici';

// Windows applications can trust local TLS inspection roots that Node's bundled CAs omit.
// Keep Node's existing roots and add the Windows trust store without disabling verification.
if (process.platform === 'win32'
  && typeof tls.getCACertificates === 'function'
  && typeof tls.setDefaultCACertificates === 'function') {
  const systemCAs = tls.getCACertificates('system');
  if (systemCAs.length) {
    tls.setDefaultCACertificates([...new Set([...tls.getCACertificates('default'), ...systemCAs])]);
  }
}

// Node 26's built-in fetch negotiates HTTP/2 by default. Some gateways and
// HTTPS inspection proxies reject larger chat requests with ERR_HTTP2_ERROR.
// The wrapper also adapts the legacy handler used by Node 22/24's built-in
// fetch to Undici 8 and passes modern handlers through.
const providerDispatcher = new Dispatcher1Wrapper(new Agent({ allowH2: false }));

// Node only applies HTTP(S)_PROXY when NODE_USE_ENV_PROXY/--use-env-proxy is enabled, and an
// explicit dispatcher bypasses that proxy entirely. Prefer Node's global dispatcher whenever a
// proxy is configured so provider calls keep working behind corporate or sandbox proxies.
function shouldDeferToEnvProxy() {
  const enabled = /^(1|true|yes)$/i.test(String(process.env.NODE_USE_ENV_PROXY || '').trim())
    || process.execArgv.some((arg) => arg === '--use-env-proxy' || arg.startsWith('--use-env-proxy='));
  if (!enabled) return false;
  return [
    process.env.HTTPS_PROXY, process.env.https_proxy,
    process.env.HTTP_PROXY, process.env.http_proxy,
    process.env.ALL_PROXY, process.env.all_proxy,
  ].some((value) => String(value || '').trim());
}

export function gatewayHttpError(prefix, response, text) {
  const retryAfter = response.headers?.get('retry-after');
  const seconds = retryAfter ? Number(retryAfter) : NaN;
  const delayMs = Number.isFinite(seconds) ? seconds * 1000
    : retryAfter ? Date.parse(retryAfter) - Date.now() : NaN;
  return Object.assign(new Error(`${prefix} ${response.status}: ${text || response.statusText}`), {
    httpStatus: response.status,
    ...(Number.isFinite(delayMs) ? { retryAfterMs: Math.max(0, delayMs) } : {}),
  });
}

export function normalizeMaxRetries(maxRetries) {
  return Number.isFinite(Number(maxRetries)) ? Math.max(0, Math.min(10, Math.floor(Number(maxRetries)))) : 2;
}

export async function fetchWithRetry(url, init, { maxRetries = 2 } = {}) {
  const retries = normalizeMaxRetries(maxRetries);
  const dispatcher = init?.dispatcher || (shouldDeferToEnvProxy() ? null : providerDispatcher);
  const requestInit = dispatcher ? { ...init, dispatcher } : { ...init };
  for (let attempt = 0; ; attempt++) {
    let waitMs = Math.min(30000, 250 * 2 ** attempt);
    try {
      const response = await fetch(url, requestInit);
      if (response.ok || ![408, 409, 425, 429].includes(response.status) && response.status < 500 || attempt >= retries) return response;
      const retryAfter = response.headers.get('retry-after');
      if (retryAfter) {
        const seconds = Number(retryAfter);
        const requested = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
        if (Number.isFinite(requested)) waitMs = Math.max(waitMs, requested);
      }
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      if (init?.signal?.aborted || ['AbortError', 'TimeoutError'].includes(error?.name)) throw error;
      const code = error?.cause?.code || error?.cause?.errors?.[0]?.code;
      const message = String(error?.message);
      const temporaryDnsFailure = (code || error?.code) === 'EAI_AGAIN' || /\bEAI_AGAIN\b/i.test(message);
      const retryable = temporaryDnsFailure || /fetch failed|network|socket|ECONNRESET|ETIMEDOUT/i.test(message);
      if (attempt >= retries || !retryable) {
        if (code && /^[A-Z][A-Z0-9_]+$/.test(code)) {
          // Include a useful transport cause without exposing headers, keys or URLs.
          throw Object.assign(new Error(`${error.message} (${code})`, { cause: error }), { name: error.name });
        }
        throw error;
      }
      // Retrying a transient DNS failure immediately can hit the same outage.
      if (temporaryDnsFailure) waitMs = Math.min(30000, 1000 * 2 ** attempt);
    }
    await delay(Math.min(2147483647, waitMs), undefined, { signal: init?.signal });
  }
}
