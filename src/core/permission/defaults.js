/**
 * Default and compatibility rulesets for Codemini.
 *
 * OpenCode v2.4.3's built-in Build agent starts from `* allow` (with .env / skill
 * exceptions). Copying that verbatim would auto-allow `git push` and would be a
 * step backwards from Codemini's previous review default.
 *
 * When there is no explicit permission block, every approval mode uses
 * these defaults. The caller decides how to handle an `ask`.
 *
 * `execution.mode` (normal / code / crew) is the Daily / Coding / Crew work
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

// Keep the built-in fallback distinct from an explicit user rule with the same fields.
export const DEFAULT_EXTERNAL_ASK = Object.freeze({ action: 'external_directory', resource: '*', effect: 'ask' });

function envReadRules() {
  return [
    { action: 'read', resource: '*.env', effect: 'ask' },
    { action: 'read', resource: '*.env.*', effect: 'ask' },
    { action: 'read', resource: '*.env.example', effect: 'allow' },
  ];
}

/**
 * Baseline used when the user has not set `permission`.
 */
export function defaultRules({ planReadOnly = false, allowAllCommands = false } = {}) {
  const rules = [
    // Unknown tools (tool_search, skill, tasks, ...) are allowed. Later
    // last-match rules still ask/deny shell, edit, delete, webfetch, etc.
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'read', resource: '*', effect: 'allow' },
    ...envReadRules(),
    { action: 'shell', resource: '*', effect: 'ask' },
    ...(allowAllCommands ? [] : shellRules(DESTRUCTIVE_SHELL_DENIES, 'deny')),
    ...shellRules(READONLY_SHELL_ALLOWS_SAFE, 'allow'),
    ...shellRules(ROUTINE_SHELL_ALLOWS, 'allow'),
    { action: 'edit', resource: '*', effect: 'ask' },
    { action: 'delete', resource: '*', effect: 'ask' },
    { action: 'webfetch', resource: '*', effect: 'ask' },
    { action: 'websearch', resource: '*', effect: 'allow' },
    { action: 'doom_loop', resource: '*', effect: 'ask' },
    DEFAULT_EXTERNAL_ASK,
  ];

  if (planReadOnly) {
    rules.push({ action: 'edit', resource: '*', effect: 'deny' });
    rules.push({ action: 'delete', resource: '*', effect: 'deny' });
  }

  return rules;
}

export const DEPRECATED_SETTINGS = {
  'execution.always_allow_tools': 'Use permission.<tool> or permission.bash patterns instead. The list is still honoured as a blanket allow for those tool names.',
  'execution.doom_loop': 'Use permission.doom_loop (ask/allow/deny). The old key is still read as a fallback.',
  'policy.command_allowlist': 'No longer used for approval. Write permission.bash allow rules instead.',
  'policy.safe_mode': 'No longer gates command approval. Dangerous-command hard denies and the sandbox still apply.',
};
