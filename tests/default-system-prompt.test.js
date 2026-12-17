import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildDefaultSystemPrompt, getDailyModePromptAdditions } from '../src/core/default-system-prompt.js';
import { buildExecutionModePromptBlock } from '../src/core/chat-runtime.js';

// Fixed fake root: assertions must not depend on where the suite runs.
const FAKE_ROOT = '/home/dev/project';
import { buildSubAgentShellRulesPrompt } from '../src/core/shell-profile.js';
import { __setSandboxProbeTestHooks } from '../src/core/sandbox-probe.js';
import { __setSandboxOsTestHooks, wrapShellCommandForSandbox } from '../src/core/sandbox-os.js';

test('buildDefaultSystemPrompt uses workspaceRoot instead of process.cwd()', async () => {
  const projectRoot = 'E:\\Git Projects\\demo-app';
  const resolvedRoot = path.resolve(projectRoot);
  const escapedRoot = resolvedRoot.replace(/[\\.^$*+?()[\]{}|]/g, '\\$&');
  const prompt = await buildDefaultSystemPrompt({ sandbox: { enabled: false } }, { workspaceRoot: projectRoot });
  assert.match(prompt, new RegExp(`Working directory: ${escapedRoot}`, 'i'));
  assert.doesNotMatch(prompt, /Current working directory:/);
  assert.doesNotMatch(
    prompt,
    /codemini-global[\\/]+workspace/i,
  );
});

test('tool examples keep the prefix identical across workspaces', async () => {
  const prefix = async (workspaceRoot) => (await buildDefaultSystemPrompt(
    { sandbox: { enabled: false } }, { workspaceRoot, platform: 'win32' },
  )).split('<environment>')[0];
  assert.equal(await prefix('/work/first'), await prefix('/work/second'));
});

test('Markdown image guidance lives in the daily mode block, not the shared base', async () => {
  const base = await buildDefaultSystemPrompt({}, { workspaceRoot: FAKE_ROOT });
  assert.doesNotMatch(base, /This UI renders Markdown images/);
  const daily = buildExecutionModePromptBlock('normal', 'linux', 'bash', {});
  assert.match(daily, /This UI renders Markdown images/);
  assert.match(daily, /!\[description\]\(url\)/);
  assert.match(daily, /Never claim you cannot display images/);
  assert.doesNotMatch(buildExecutionModePromptBlock('code', 'linux', 'bash', {}), /Markdown images/);
});

test('OS confinement prompt keeps the host cwd and Seatbelt', async () => {
  const prompt = await buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' },
  }, { workspaceRoot: FAKE_ROOT, platform: 'darwin' });
  assert.match(prompt, /OS confinement \(Seatbelt, workspace-write\)/);
  assert.match(prompt, /Sandbox: workspace-write \(Seatbelt\)/);
  assert.match(prompt, new RegExp(`Working directory: ${path.resolve(FAKE_ROOT).replace(/[\\.^$*+?()[\]{}|]/g, '\\$&')}`));
  assert.doesNotMatch(prompt, /Microsandbox guest/);
  assert.doesNotMatch(prompt, /Use project-relative paths/i);
});

test('sandboxed prompt keeps the host command environment', async () => {
  const prompt = await buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' },
  }, { workspaceRoot: FAKE_ROOT, platform: 'linux' });
  assert.match(prompt, /Platform: linux/);
  assert.doesNotMatch(prompt, /OS Version|Host platform|Command platform/);
  assert.match(prompt, /Sandbox: workspace-write \(bubblewrap\/Landlock\)/);
  assert.match(prompt, /Network: shell commands denied by default; web tools unaffected/);
  assert.doesNotMatch(prompt, /Microsandbox|microVM|\/workspace/);
});

test('Windows prompt uses host PowerShell under the Windows sandbox', async () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  try {
  const confined = await buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' },
  }, { workspaceRoot: FAKE_ROOT, platform: 'win32' });
  assert.match(confined, /PowerShell coding guidelines/);
  assert.match(confined, /Platform: win32/);
  assert.match(confined, /Shell: powershell/);
  assert.match(confined, /Sandbox: workspace-write \(Windows Sandbox \(srt-win\)\)/);
  assert.match(confined, /OS confinement \(Windows Sandbox \(srt-win\), workspace-write\)/);
  assert.match(confined, /prefer Node\.js fetch with certificate verification over Invoke-WebRequest/);
  assert.match(confined, /Follow the active network policy/);
  assert.match(confined, /"file_path":/);
  assert.match(confined, /apply_patch/);
  assert.doesNotMatch(confined, /staged writes|tool_search\(\{"query":"glob"\}\)/);
  assert.doesNotMatch(confined, /Microsandbox|microVM|Bash coding guidelines/);
  } finally {
    __setSandboxProbeTestHooks(null);
  }

  const unrestricted = await buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'danger-full-access' },
  }, { workspaceRoot: FAKE_ROOT, platform: 'win32' });
  assert.match(unrestricted, /PowerShell coding guidelines/);
  assert.match(unrestricted, /Platform: win32/);
  assert.match(unrestricted, /Shell: powershell/);
  assert.match(unrestricted, /PowerShell version: (?:\d+\.\d+|unknown)/);
  assert.match(unrestricted, /Sandbox: danger-full-access/);
  assert.doesNotMatch(unrestricted, /Windows Sandbox|Microsandbox|prefer Node\.js fetch/);

  const disabled = await buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: false, mode: 'workspace-write' },
  }, { workspaceRoot: FAKE_ROOT, platform: 'win32' });
  assert.match(disabled, /PowerShell coding guidelines/);
  assert.match(disabled, /Platform: win32/);
  assert.match(disabled, /Shell: powershell/);
  assert.match(disabled, /Sandbox: danger-full-access/);
  assert.doesNotMatch(disabled, /Windows Sandbox|Working directory: \/workspace|Bash coding guidelines/);
  assert.match(disabled, /"file_path":/);
  assert.match(disabled, /apply_patch/);
  assert.doesNotMatch(disabled, /staged writes/);
});

test('Windows sandbox prompt reports the PowerShell selected for execution', async (t) => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  t.after(() => {
    __setSandboxOsTestHooks(null);
    __setSandboxProbeTestHooks(null);
  });
  const msi = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const store = 'C:\\Codemini\\shell-runtimes\\powershell\\cached\\pwsh.exe';
  const cases = [
    { preference: 'auto', msi, store, expectedShell: msi, version: '7.5.4' },
    { preference: 'auto', store, expectedShell: store, version: '7.4.13' },
    { preference: 'auto', expectedShell: 'powershell', version: '5.1.26100.7462' },
    { preference: '5.1', msi, store, expectedShell: 'powershell', version: '5.1.26100.7462' },
  ];
  for (const fixture of cases) {
    const { preference, expectedShell, version } = fixture;
    let probedExecutable;
    let storeWorkspace;
    __setSandboxOsTestHooks({
      findWindowsPwsh: () => fixture.msi,
      prepareWindowsStorePowerShell: async (policy) => {
        storeWorkspace = policy.workspaceRoot;
        return fixture.store;
      },
      probeWindowsPowerShellVersion: (executable) => {
        probedExecutable = executable;
        return version;
      },
    });
    const config = {
      sandbox: { enabled: true, mode: 'workspace-write', backend: 'os', powershell_version: preference },
    };
    const prompt = await buildDefaultSystemPrompt(config, { workspaceRoot: FAKE_ROOT, platform: 'win32' });
    const legacy = expectedShell === 'powershell';
    assert.ok(prompt.includes('PowerShell version: ' + (legacy ? 'Windows ' : '') + 'PowerShell ' + version + '.'));
    assert.doesNotMatch(prompt, /\$PSVersionTable|7 or 5\.1/);
    if (legacy) {
      assert.equal(path.win32.basename(probedExecutable), 'powershell.exe');
    } else {
      assert.equal(probedExecutable, expectedShell);
    }
    assert.equal(storeWorkspace, preference === 'auto' && !fixture.msi ? path.resolve(FAKE_ROOT) : undefined);

    const prepared = await wrapShellCommandForSandbox({
      config, cwd: path.resolve(FAKE_ROOT), platform: 'win32', binShell: 'pwsh', command: 'Get-Location',
    });
    const { binShell, runtimeConfig } = JSON.parse(prepared.args[1]);
    assert.equal(binShell, expectedShell);
    if (binShell === store) assert.ok(runtimeConfig.filesystem.allowRead.includes(path.win32.dirname(store)));
  }
});

test('tool guidance follows command platform and sandbox backend across host types', async () => {
  const linuxDirect = await buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: false },
  }, { workspaceRoot: FAKE_ROOT, platform: 'linux' });
  assert.match(linuxDirect, /Bash coding guidelines/);
  assert.doesNotMatch(linuxDirect, /prefer Node\.js fetch/);
  assert.match(linuxDirect, /"file_path":/);
  assert.match(linuxDirect, /No filesystem sandbox is active/);
  assert.doesNotMatch(linuxDirect, /apply_patch|staged writes/);

  const linuxConfined = await buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'read-only', backend: 'os' },
  }, { workspaceRoot: FAKE_ROOT, platform: 'linux' });
  assert.match(linuxConfined, /OS confinement \(bubblewrap\/Landlock, read-only\)/);
  assert.match(linuxConfined, /sandbox is read-only/i);
  assert.match(linuxConfined, /absolute host paths/i);

  const windowsDirect = await buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: false },
  }, { workspaceRoot: FAKE_ROOT, platform: 'win32' });
  assert.match(windowsDirect, /PowerShell coding guidelines/);
  assert.match(windowsDirect, /"file_path":/);
  assert.match(windowsDirect, /apply_patch/);
  assert.match(windowsDirect, /Resolve-Path -LiteralPath/);
  assert.doesNotMatch(windowsDirect, /staged writes/);
});

test('buildDefaultSystemPrompt includes compact natural-writing defaults', async () => {
  const prompt = await buildDefaultSystemPrompt({}, { workspaceRoot: FAKE_ROOT });

  assert.match(prompt, /# Natural writing\nLead with the result/);
  assert.match(prompt, /never invent details/);
  assert.match(prompt, /Follow the user's requested format and terminology/);
  assert.doesNotMatch(prompt, /quality score|\/50|rewrite every problematic passage/i);
  // Mode-specific tone lines moved to the daily mode block.
  assert.match(getDailyModePromptAdditions({}), /precise and neutral/);
});

test('buildDefaultSystemPrompt stays compact enough for layered turn context', async () => {
  const prompt = await buildDefaultSystemPrompt({}, { workspaceRoot: FAKE_ROOT });
  assert.ok(prompt.length < 5000, `default prompt grew to ${prompt.length} characters`);
});

test('coding retains web discovery and concise writing guidance', async () => {
  const prompt = await buildDefaultSystemPrompt({ execution: { mode: 'normal' } }, { executionMode: ' PLAN ' });
  assert.match(prompt, /tool_search\(\{"query":"web_search"\}\)/);
  assert.doesNotMatch(prompt, /Tool: web_search\(/);
  assert.match(prompt, /# Natural writing\nLead with the result/);
  assert.match(prompt, /Follow the user's requested format and terminology/);
});

test('web tool discovery and research preference reach CLI and Web UI default prompts', async () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const prompt = await buildDefaultSystemPrompt({}, { platform, workspaceRoot: FAKE_ROOT });
    assert.match(prompt, /prefer dedicated web tools over shell commands for online research/);
    assert.match(prompt, /tool_search\(\{"query":"web_search"\}\)/);
    assert.match(prompt, /tool_search\(\{"query":"web_fetch"\}\)/);
    // The search few-shot is daily-mode only, so the shared base stays mode-independent.
    assert.doesNotMatch(prompt, /Tool: web_search\(/);
    assert.match(buildExecutionModePromptBlock('normal', platform, '', {}), /Tool: web_search\(/);
    assert.match(prompt, /API debugging, downloads, explicit user requests/);
  }
});

test('disabled search is not advertised or rediscovered in default prompts', async () => {
  const prompt = await buildDefaultSystemPrompt({ web: { search_enabled: false } });
  assert.doesNotMatch(prompt, /tool_search\(\{"query":"web_search"\}\)|Tool: web_search\(|- web_search:/);
  assert.match(prompt, /tool_search\(\{"query":"web_fetch"\}\)/);
  assert.match(prompt, /do not bypass disabled search or denied network access/);
});

test('subagents receive web guidance without changing their stable prefix by role scope', async () => {
  const explorer = await buildSubAgentShellRulesPrompt(['web_search', 'web_fetch']);
  const coder = await buildSubAgentShellRulesPrompt(['read', 'run']);
  assert.equal(explorer, coder);
  assert.match(explorer, /Within your allowed tool scope/);
  assert.match(explorer, /tool_search\(\{"query":"web_search"\}\)/);
  assert.match(explorer, /web_fetch:[^\n]*prefer it over curl\b/);
});

test('main system prompt requires keeping the task checklist current', async () => {
  for (const platform of ['linux', 'win32']) {
    const prompt = await buildDefaultSystemPrompt({ sandbox: { enabled: false } }, { workspaceRoot: FAKE_ROOT, platform });
    assert.match(prompt, /# Task tracking\nFor multi-step work or any task checklist, including after parallel-task or subagent results return/);
    assert.match(prompt, /mark it completed as soon as it is verified, and sync all statuses before the final reply/);
    assert.ok(prompt.indexOf('# Task tracking') < prompt.indexOf('# Tool discipline'), 'stable prefix placement');
  }
});
