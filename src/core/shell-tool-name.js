export function shellToolName({ platform = process.platform, shell = '' } = {}) {
  const normalized = String(shell || '').trim().toLowerCase();
  if (normalized === 'bash') return 'Bash';
  if (normalized === 'powershell' || normalized === 'pwsh') return 'Powershell';
  return 'Bash';
}

export function isShellToolName(name = '') {
  return ['run', 'bash', 'shell', 'powershell'].includes(String(name || '').trim().toLowerCase());
}

export function canonicalShellToolName(name = '') {
  return isShellToolName(name) ? 'run' : String(name || '').trim();
}

export function toolNameAllowed(allowed = [], name = '') {
  return allowed.includes(name) || (isShellToolName(name) && allowed.includes('run'));
}

// Names models commonly emit for the shell tool: the legacy internal name
// (`run`), the interpreter names, and generic "shell" spellings.
const SHELL_TOOL_ALIASES = new Set([
  'run', 'shell', 'run_shell', 'shell_command', 'run_command', 'execute_command',
  'bash', 'sh', 'zsh', 'terminal', 'powershell', 'pwsh', 'cmd',
]);

function isRegisteredShellTool(name) {
  const lower = String(name || '').trim().toLowerCase();
  return lower === 'bash' || lower === 'powershell' || lower === 'run';
}

/**
 * Map a model-emitted tool name onto a registered one.
 * 1. exact match wins;
 * 2. unique case-insensitive match (e.g. `PowerShell`/`powershell` -> `Powershell`);
 * 3. a shell alias resolves to the single registered shell tool, when exactly one exists.
 * Returns the requested name unchanged when nothing resolves.
 */
export function resolveToolCallName(requested, registeredNames = []) {
  const raw = String(requested || '').trim();
  if (!raw) return raw;
  const names = [...registeredNames].map((name) => String(name || '').trim()).filter(Boolean);
  if (names.includes(raw)) return raw;
  const lower = raw.toLowerCase();
  const caseMatches = names.filter((name) => name.toLowerCase() === lower);
  if (caseMatches.length === 1) return caseMatches[0];
  if (caseMatches.length > 1) return raw;
  if (SHELL_TOOL_ALIASES.has(lower)) {
    const shells = names.filter(isRegisteredShellTool);
    if (shells.length === 1) return shells[0];
  }
  return raw;
}
