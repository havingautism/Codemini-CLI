/**
 * Default and compatibility rulesets for Codemini.
 *
 * OpenCode v2.4.3's built-in Build agent starts from `* allow` (with .env / skill
 * exceptions). Copying that verbatim would auto-allow `git push` and would be a
 * step backwards from Codemini's previous review default.
 *
 * Instead, when the user has not written a `permission` / `permissions` block,
 * `execution.approval_mode` selects the default ruleset:
 * - review (default): every shell command asks, including git status / ls;
 *   edit / delete / webfetch ask; destructive prefixes (git push, git reset
 *   --hard, sudo) stay deny. Dedicated read tools (read / grep / glob) allow.
 * - auto: also allow inspection and routine shell (npm test, etc.) and edits;
 *   delete still asks; destructive prefixes still deny.
 * - full_access: * allow, with doom_loop / .env still asked.
 *
 * `execution.mode` (normal / plan / crew) is the Daily / Coding / Crew work
 * mode and is not the approval switch.
 */

export const READONLY_SHELL_ALLOWS = [
  'ls *',
  'dir *',
  'pwd *',
  'whoami *',
  'uname *',
  'hostname *',
  'which *',
  'where *',
  'date *',
  'cat *',
  'head *',
  'tail *',
  'wc *',
  'file *',
  'stat *',
  'tree *',
  'rg *',
  'grep *',
  'git status *',
  'git diff *',
  'git log *',
  'git show *',
  'git rev-parse *',
  'git describe *',
  'git ls-files *',
  'git ls-tree *',
  'git blame *',
  'git remote -v *',
  'git remote *',
  'npm list *',
  'npm ls *',
  'npm view *',
  'npm outdated *',
  'node --version *',
  'python --version *',
  'python3 --version *',
  'Get-ChildItem *',
  'Get-Content *',
  'Get-Location *',
  'Get-Command *',
  'Get-Help *',
  'Get-Item *',
  'Get-Process *',
  'Select-String *',
  'Test-Path *',
  'Write-Output *',
  'Write-Host *',
];

// `git remote *` would allow `git remote add`. Keep only inspection-shaped remotes.
// Override: drop the bare `git remote *` and keep `git remote -v *` only.
const READONLY_SHELL_ALLOWS_SAFE = READONLY_SHELL_ALLOWS.filter((pattern) => pattern !== 'git remote *');

export const ROUTINE_SHELL_ALLOWS = [
  'npm test *',
  'npm run *',
  'pnpm test *',
  'pnpm run *',
  'yarn test *',
  'yarn run *',
  'cargo test *',
  'cargo build *',
  'cargo check *',
  'cargo clippy *',
  'cargo fmt *',
  'go test *',
  'go build *',
  'go fmt *',
  'go vet *',
  'pytest *',
  'python -m pytest *',
  'python3 -m pytest *',
  'vitest *',
  'jest *',
  'eslint *',
  'prettier *',
  'tsc *',
  'node --test *',
  'dotnet test *',
  'dotnet build *',
];

export const DESTRUCTIVE_SHELL_DENIES = [
  'git push *',
  'git reset --hard *',
  'git clean *',
  'sudo *',
  'doas *',
];

function shellRules(patterns, effect) {
  return patterns.map((resource) => ({ action: 'shell', resource, effect }));
}

function envReadRules() {
  return [
    { action: 'read', resource: '*.env', effect: 'ask' },
    { action: 'read', resource: '*.env.*', effect: 'ask' },
    { action: 'read', resource: '*.env.example', effect: 'allow' },
  ];
}

/**
 * Baseline used when the user has not set `permission`.
 * `approvalMode` is the legacy execution.approval_mode compatibility switch.
 */
export function defaultRules({ approvalMode = 'review', planReadOnly = false } = {}) {
  const mode = String(approvalMode || 'review').toLowerCase().replace(/-/g, '_');
  if (mode === 'full_access') {
    return [
      { action: '*', resource: '*', effect: 'allow' },
      { action: 'doom_loop', resource: '*', effect: 'ask' },
      ...envReadRules(),
      ...(planReadOnly ? [{ action: 'edit', resource: '*', effect: 'deny' }, { action: 'delete', resource: '*', effect: 'deny' }] : []),
    ];
  }

  const rules = [
    // Unknown tools (tool_search, skill, tasks, ...) are allowed. Later
    // last-match rules still ask/deny shell, edit, delete, webfetch, etc.
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'read', resource: '*', effect: 'allow' },
    ...envReadRules(),
    { action: 'shell', resource: '*', effect: 'ask' },
    ...shellRules(DESTRUCTIVE_SHELL_DENIES, 'deny'),
    { action: 'edit', resource: '*', effect: mode === 'auto' ? 'allow' : 'ask' },
    // Delete stays ask even in auto — Codemini has a dedicated delete tool, and
    // auto-approving directory removal was a review finding.
    { action: 'delete', resource: '*', effect: 'ask' },
    { action: 'webfetch', resource: '*', effect: 'ask' },
    { action: 'websearch', resource: '*', effect: 'allow' },
    { action: 'doom_loop', resource: '*', effect: 'ask' },
    { action: 'external_directory', resource: '*', effect: 'ask' },
  ];

  if (mode === 'auto') {
    // Inspection and routine commands are allow-listed only in auto.
    // Review asks for every shell command, including git status / ls.
    rules.push(...shellRules(READONLY_SHELL_ALLOWS_SAFE, 'allow'));
    rules.push(...shellRules(ROUTINE_SHELL_ALLOWS, 'allow'));
  }

  if (planReadOnly) {
    rules.push({ action: 'edit', resource: '*', effect: 'deny' });
    rules.push({ action: 'delete', resource: '*', effect: 'deny' });
  }

  return rules;
}

export const DEPRECATED_SETTINGS = {
  'execution.always_allow_tools': 'Use permission.<tool> or permission.bash patterns instead. The list is still honoured as a blanket allow for those tool names.',
  'execution.approval_mode': 'Prefer a permission block. review/auto/full_access still select a default ruleset when permission is unset.',
  'execution.doom_loop': 'Use permission.doom_loop (ask/allow/deny). The old key is still read as a fallback.',
  'policy.command_allowlist': 'No longer used for approval. Write permission.bash allow rules instead.',
  'policy.safe_mode': 'No longer gates command approval. Dangerous-command hard denies and the sandbox still apply.',
};
