import { inspectWindowsSandboxDeps, resetWindowsSandboxProbe, resolveSrtWinBinary } from '../../src/core/sandbox-probe.js';

const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

async function installBundledSandbox(binary) {
  const { installWindowsSandboxAsync, resolveSrtWin } = await import('@anthropic-ai/sandbox-runtime');
  return installWindowsSandboxAsync({
    srtWin: resolveSrtWin({ path: binary }),
    skipProfileGrant: true,
  });
}

export function createWindowsSandboxSetup({
  host,
  platform = process.platform,
  getBundledBinary = () => resolveSrtWinBinary({ bundledOnly: true }),
  inspect = inspectWindowsSandboxDeps,
  resetProbe = resetWindowsSandboxProbe,
  install = installBundledSandbox,
} = {}) {
  let pending;

  function bundledBinary(config, req) {
    const address = req.socket?.remoteAddress?.replace(/^::ffff:/, '');
    if (platform !== 'win32' || !loopbackHosts.has(host) || !loopbackHosts.has(address)) return null;
    if (config?.sandbox?.srt_win_path || process.env.CODEMINI_SRT_WIN_PATH) return null;
    return getBundledBinary();
  }

  return {
    canInstall: (config, req) => Boolean(bundledBinary(config, req)),
    async run(config, req) {
      const binary = bundledBinary(config, req);
      if (!binary || req.headers.origin !== `http://${req.headers.host}`) {
        return { status: 403, body: { error: true, message: 'Windows sandbox setup requires the local Codemini Web UI.' } };
      }
      if (pending) return pending;
      pending = (async () => {
        try {
          if (inspect().ready) return { status: 200, body: { ok: true } };
          const result = await install(binary);
          if (result.cancelled) return { status: 200, body: { cancelled: true } };
          const status = inspect();
          if (!status.ready) {
            return { status: 500, body: { error: true, message: status.errors[0] || 'Windows sandbox is still unavailable.' } };
          }
          return { status: 200, body: { ok: true } };
        } catch (error) {
          return { status: 500, body: { error: true, message: error.message || 'Windows sandbox setup failed.' } };
        } finally {
          resetProbe();
        }
      })();
      try {
        return await pending;
      } finally {
        pending = null;
      }
    },
  };
}
