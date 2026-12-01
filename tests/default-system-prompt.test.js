import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildDefaultSystemPrompt, getDailyModePromptAdditions } from '../src/core/default-system-prompt.js';
import { buildExecutionModePromptBlock } from '../src/core/chat-runtime.js';

// Fixed fake root: assertions must not depend on where the suite runs.
const FAKE_ROOT = '/home/dev/project';
import { buildSubAgentShellRulesPrompt } from '../src/core/shell-profile.js';
import { __setSandboxProbeTestHooks } from '../src/core/sandbox-probe.js';
import { __setSandboxOsTestHooks } from '../src/core/sandbox-os.js';

test('buildDefaultSystemPrompt uses workspaceRoot instead of process.cwd()', () => {
  const projectRoot = 'E:\\Git Projects\\demo-app';
  const resolvedRoot = path.resolve(projectRoot);
  const escapedRoot = resolvedRoot.replace(/[\\.^$*+?()[\]{}|]/g, '\\$&');
  const prompt = buildDefaultSystemPrompt({ sandbox: { enabled: false } }, { workspaceRoot: projectRoot });
  assert.match(prompt, new RegExp(`Working directory: ${escapedRoot}`, 'i'));
  assert.doesNotMatch(prompt, /Current working directory:/);
  assert.doesNotMatch(
    prompt,
    /codemini-global[\\/]+workspace/i,
  );
});

test('Markdown image guidance lives in the daily mode block, not the shared base', () => {
  const base = buildDefaultSystemPrompt({}, { workspaceRoot: FAKE_ROOT });
  assert.doesNotMatch(base, /This UI renders Markdown images/);
  const daily = buildExecutionModePromptBlock('normal', 'linux', 'bash', {});
  assert.match(daily, /This UI renders Markdown images/);
  assert.match(daily, /!\[description\]\(url\)/);
  assert.match(daily, /Never claim you cannot display images/);
  assert.doesNotMatch(buildExecutionModePromptBlock('code', 'linux', 'bash', {}), /Markdown images/);
});

test('OS confinement prompt keeps the host cwd and Seatbelt', () => {
  const prompt = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' },
  }, { workspaceRoot: FAKE_ROOT, platform: 'darwin' });
  assert.match(prompt, /OS confinement \(Seatbelt, workspace-write\)/);
  assert.match(prompt, /Sandbox: workspace-write \(Seatbelt\)/);
  assert.match(prompt, new RegExp(`Working directory: ${path.resolve(FAKE_ROOT).replace(/[\\.^$*+?()[\]{}|]/g, '\\$&')}`));
  assert.doesNotMatch(prompt, /Microsandbox guest/);
  assert.doesNotMatch(prompt, /Use project-relative paths/i);
});

test('sandboxed prompt keeps the host command environment', () => {
  const prompt = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' },
  }, { workspaceRoot: FAKE_ROOT, platform: 'linux' });
  assert.match(prompt, /Platform: linux/);
  assert.doesNotMatch(prompt, /OS Version|Host platform|Command platform/);
  assert.match(prompt, /Sandbox: workspace-write \(bubblewrap\/Landlock\)/);
  assert.match(prompt, /Network: shell commands denied by default; web tools unaffected/);
  assert.doesNotMatch(prompt, /Microsandbox|microVM|\/workspace/);
});

test('Windows prompt uses host PowerShell under the Windows sandbox', () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  try {
  const confined = buildDefaultSystemPrompt({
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

  const unrestricted = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'danger-full-access' },
  }, { workspaceRoot: FAKE_ROOT, platform: 'win32' });
  assert.match(unrestricted, /PowerShell coding guidelines/);
  assert.match(unrestricted, /Platform: win32/);
  assert.match(unrestricted, /Shell: powershell/);
  assert.match(unrestricted, /PowerShell version: (?:\d+\.\d+|unknown)/);
  assert.match(unrestricted, /Sandbox: danger-full-access/);
  assert.doesNotMatch(unrestricted, /Windows Sandbox|Microsandbox|prefer Node\.js fetch/);

  const disabled = buildDefaultSystemPrompt({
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

test('Windows sandbox prompt follows its PowerShell selection and describes uncertain fallbacks', (t) => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  __setSandboxOsTestHooks({ findWindowsPwsh: () => '' });
  t.after(() => {
    __setSandboxOsTestHooks(null);
    __setSandboxProbeTestHooks(null);
  });
  const prompt = (powershell_version) => buildDefaultSystemPrompt({
    sandbox: { enabled: true, mode: 'workspace-write', backend: 'os', powershell_version },
  }, { workspaceRoot: FAKE_ROOT, platform: 'win32' });
  assert.match(prompt('5.1'), /PowerShell version: Windows PowerShell 5\.1/);
  assert.match(prompt('auto'), /PowerShell version: 7 or 5\.1 \(verify \$PSVersionTable\.PSVersion\)/);
});

test('tool guidance follows command platform and sandbox backend across host types', () => {
  const linuxDirect = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: false },
  }, { workspaceRoot: FAKE_ROOT, platform: 'linux' });
  assert.match(linuxDirect, /Bash coding guidelines/);
  assert.doesNotMatch(linuxDirect, /prefer Node\.js fetch/);
  assert.match(linuxDirect, /"file_path":/);
  assert.match(linuxDirect, /No filesystem sandbox is active/);
  assert.doesNotMatch(linuxDirect, /apply_patch|staged writes/);

  const linuxConfined = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'read-only', backend: 'os' },
  }, { workspaceRoot: FAKE_ROOT, platform: 'linux' });
  assert.match(linuxConfined, /OS confinement \(bubblewrap\/Landlock, read-only\)/);
  assert.match(linuxConfined, /sandbox is read-only/i);
  assert.match(linuxConfined, /absolute host paths/i);

  const windowsDirect = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: false },
  }, { workspaceRoot: FAKE_ROOT, platform: 'win32' });
  assert.match(windowsDirect, /PowerShell coding guidelines/);
  assert.match(windowsDirect, /"file_path":/);
  assert.match(windowsDirect, /apply_patch/);
  assert.match(windowsDirect, /Resolve-Path -LiteralPath/);
  assert.doesNotMatch(windowsDirect, /staged writes/);
});

test('buildDefaultSystemPrompt includes compact natural-writing defaults', () => {
  const prompt = buildDefaultSystemPrompt({}, { workspaceRoot: FAKE_ROOT });

  assert.match(prompt, /# Natural writing\nLead with the result/);
  assert.match(prompt, /never invent details/);
  assert.match(prompt, /Follow the user's requested format and terminology/);
  assert.doesNotMatch(prompt, /quality score|\/50|rewrite every problematic passage/i);
  // Mode-specific tone lines moved to the daily mode block.
  assert.match(getDailyModePromptAdditions({}), /precise and neutral/);
});

test('buildDefaultSystemPrompt stays compact enough for layered turn context', () => {
  const prompt = buildDefaultSystemPrompt({}, { workspaceRoot: FAKE_ROOT });
  assert.ok(prompt.length < 5000, `default prompt grew to ${prompt.length} characters`);
});

test('coding retains web discovery and concise writing guidance', () => {
  const prompt = buildDefaultSystemPrompt({ execution: { mode: 'normal' } }, { executionMode: ' PLAN ' });
  assert.match(prompt, /tool_search\(\{"query":"web_search"\}\)/);
  assert.doesNotMatch(prompt, /Tool: web_search\(/);
  assert.match(prompt, /# Natural writing\nLead with the result/);
  assert.match(prompt, /Follow the user's requested format and terminology/);
});

test('web tool discovery and research preference reach CLI and Web UI default prompts', () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const prompt = buildDefaultSystemPrompt({}, { platform, workspaceRoot: FAKE_ROOT });
    assert.match(prompt, /prefer dedicated web tools over shell commands for online research/);
    assert.match(prompt, /tool_search\(\{"query":"web_search"\}\)/);
    assert.match(prompt, /tool_search\(\{"query":"web_fetch"\}\)/);
    // The search few-shot is daily-mode only, so the shared base stays mode-independent.
    assert.doesNotMatch(prompt, /Tool: web_search\(/);
    assert.match(buildExecutionModePromptBlock('normal', platform, '', {}), /Tool: web_search\(/);
    assert.match(prompt, /API debugging, downloads, explicit user requests/);
  }
});

test('disabled search is not advertised or rediscovered in default prompts', () => {
  const prompt = buildDefaultSystemPrompt({ web: { search_enabled: false } });
  assert.doesNotMatch(prompt, /tool_search\(\{"query":"web_search"\}\)|Tool: web_search\(|- web_search:/);
  assert.match(prompt, /tool_search\(\{"query":"web_fetch"\}\)/);
  assert.match(prompt, /do not bypass disabled search or denied network access/);
});

test('subagents receive web guidance without changing their stable prefix by role scope', () => {
  const explorer = buildSubAgentShellRulesPrompt(['web_search', 'web_fetch']);
  const coder = buildSubAgentShellRulesPrompt(['read', 'run']);
  assert.equal(explorer, coder);
  assert.match(explorer, /Within your allowed tool scope/);
  assert.match(explorer, /tool_search\(\{"query":"web_search"\}\)/);
  assert.match(explorer, /web_fetch:[^\n]*prefer it over curl\b/);
});
