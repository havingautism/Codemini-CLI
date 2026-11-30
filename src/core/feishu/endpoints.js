const httpOrigin = (value, label) => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let url;
  try { url = new URL(raw); } catch { throw new Error(`${label} must be an HTTP or HTTPS origin`); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
    || (url.pathname && url.pathname !== '/')) {
    throw new Error(`${label} must be an HTTP or HTTPS origin without a path, query, or credentials`);
  }
  return url.origin;
};

/** Open API origin. Empty means the public Feishu host. */
export function normalizeFeishuDomain(value) {
  return httpOrigin(value, 'feishu.domain') || 'https://open.feishu.cn';
}

/**
 * Host[:port] for the official client's connectionHost override.
 * The ticketed path still comes from `{domain}/callback/ws/endpoint`.
 */
export function connectionHostFromWsUrl(wsUrl) {
  const value = String(wsUrl || '').trim();
  if (!value) return '';
  let url;
  try { url = new URL(value); } catch { throw new Error('feishu.ws_url must be a ws:// or wss:// URL'); }
  if (!['wss:', 'ws:'].includes(url.protocol) || !url.host || url.username || url.password) {
    throw new Error('feishu.ws_url must be a ws:// or wss:// URL without credentials');
  }
  return url.host;
}

export const FEISHU_APP_ID = /^cli_[0-9a-fA-F]{16}$/;
