import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildDefaultSystemPrompt } from '../src/core/default-system-prompt.js';
import { buildSubAgentShellRulesPrompt } from '../src/core/shell-profile.js';
import { __setSandboxProbeTestHooks } from '../src/core/sandbox-probe.js';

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

test('buildDefaultSystemPrompt tells the model to embed Markdown images', () => {
  const prompt = buildDefaultSystemPrompt({});
  assert.match(prompt, /This UI renders Markdown images/);
  assert.match(prompt, /!\[description\]\(url\)/);
  assert.match(prompt, /Never claim you cannot display images/);
});

test('OS confinement prompt keeps the host cwd and Seatbelt', () => {
  const prompt = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' },
  }, { workspaceRoot: process.cwd(), platform: 'darwin' });
  assert.match(prompt, /OS confinement \(Seatbelt, workspace-write\)/);
  assert.match(prompt, /Sandbox: workspace-write \(Seatbelt\)/);
  assert.match(prompt, new RegExp(`Working directory: ${process.cwd().replace(/[\\.^$*+?()[\]{}|]/g, '\\$&')}`));
  assert.doesNotMatch(prompt, /Microsandbox guest/);
  assert.doesNotMatch(prompt, /Use project-relative paths/i);
});

test('sandboxed prompt keeps the host command environment', () => {
  const prompt = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' },
  }, { workspaceRoot: process.cwd(), platform: 'linux' });
  assert.match(prompt, /Command platform: linux/);
  assert.match(prompt, /Sandbox: workspace-write \(bubblewrap\/Landlock\)/);
  assert.match(prompt, /Network: denied by default/);
  assert.doesNotMatch(prompt, /Microsandbox|microVM|\/workspace/);
});

test('Windows prompt uses host PowerShell under the Windows sandbox', () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  try {
  const confined = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' },
  }, { workspaceRoot: process.cwd(), platform: 'win32' });
  assert.match(confined, /PowerShell coding guidelines/);
  assert.match(confined, /Host platform: win32/);
  assert.match(confined, /Command platform: win32/);
  assert.match(confined, /Shell: powershell/);
  assert.match(confined, /Sandbox: workspace-write \(Windows Sandbox \(srt-win\)\)/);
  assert.match(confined, /OS confinement \(Windows Sandbox \(srt-win\), workspace-write\)/);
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
  }, { workspaceRoot: process.cwd(), platform: 'win32' });
  assert.match(unrestricted, /PowerShell coding guidelines/);
  assert.match(unrestricted, /Command platform: win32/);
  assert.match(unrestricted, /Shell: powershell/);
  assert.match(unrestricted, /Sandbox: danger-full-access/);
  assert.doesNotMatch(unrestricted, /Windows Sandbox|Microsandbox/);

  const disabled = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: false, mode: 'workspace-write' },
  }, { workspaceRoot: process.cwd(), platform: 'win32' });
  assert.match(disabled, /PowerShell coding guidelines/);
  assert.match(disabled, /Host platform: win32/);
  assert.match(disabled, /Command platform: win32/);
  assert.match(disabled, /Shell: powershell/);
  assert.match(disabled, /Sandbox: danger-full-access/);
  assert.doesNotMatch(disabled, /Windows Sandbox|Working directory: \/workspace|Bash coding guidelines/);
  assert.match(disabled, /"file_path":/);
  assert.match(disabled, /apply_patch/);
  assert.doesNotMatch(disabled, /staged writes/);
});

test('tool guidance follows command platform and sandbox backend across host types', () => {
  const linuxDirect = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: false },
  }, { workspaceRoot: process.cwd(), platform: 'linux' });
  assert.match(linuxDirect, /Bash coding guidelines/);
  assert.match(linuxDirect, /"file_path":/);
  assert.match(linuxDirect, /No filesystem sandbox is active/);
  assert.doesNotMatch(linuxDirect, /apply_patch|staged writes/);

  const linuxConfined = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: true, mode: 'read-only', backend: 'os' },
  }, { workspaceRoot: process.cwd(), platform: 'linux' });
  assert.match(linuxConfined, /OS confinement \(bubblewrap\/Landlock, read-only\)/);
  assert.match(linuxConfined, /sandbox is read-only/i);
  assert.match(linuxConfined, /absolute host paths/i);

  const windowsDirect = buildDefaultSystemPrompt({
    shell: { default: 'bash' },
    sandbox: { enabled: false },
  }, { workspaceRoot: process.cwd(), platform: 'win32' });
  assert.match(windowsDirect, /PowerShell coding guidelines/);
  assert.match(windowsDirect, /"file_path":/);
  assert.match(windowsDirect, /apply_patch/);
  assert.match(windowsDirect, /Resolve-Path -LiteralPath/);
  assert.doesNotMatch(windowsDirect, /staged writes/);
});

test('buildDefaultSystemPrompt includes compact natural-writing defaults', () => {
  const prompt = buildDefaultSystemPrompt({});

  assert.match(prompt, /# Natural writing/);
  assert.match(prompt, /Never invent details/);
  assert.match(prompt, /Technical, legal, research, and reference writing should remain precise and neutral/);
  assert.match(prompt, /Explicit user instructions about tone, formatting, terminology, emoji, or voice override these defaults/);
  assert.doesNotMatch(prompt, /quality score|\/50|rewrite every problematic passage/i);
});

test('buildDefaultSystemPrompt stays compact enough for layered turn context', () => {
  const prompt = buildDefaultSystemPrompt({}, { workspaceRoot: process.cwd() });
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
    const prompt = buildDefaultSystemPrompt({}, { platform });
    assert.match(prompt, /prefer dedicated web tools over shell commands for online research/);
    assert.match(prompt, /tool_search\(\{"query":"web_search"\}\)/);
    assert.match(prompt, /tool_search\(\{"query":"web_fetch"\}\)/);
    assert.match(prompt, /Tool: web_search\(/);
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
