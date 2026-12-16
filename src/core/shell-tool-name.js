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

// Generic aliases do not specify command syntax. Explicit interpreter names
// must not fall back to an unrelated shell.
const GENERIC_SHELL_ALIASES = new Set([
  'run', 'shell', 'run_shell', 'shell_command', 'run_command', 'execute_command', 'terminal',
]);

function isRegisteredShellTool(name) {
  const lower = String(name || '').trim().toLowerCase();
  return lower === 'bash' || lower === 'powershell' || lower === 'run';
}

/**
 * Map a model-emitted tool name onto a registered one.
 * 1. exact match wins;
 * 2. unique case-insensitive match (e.g. `PowerShell`/`powershell` -> `Powershell`);
 * 3. `pwsh` is a shorthand for the registered PowerShell tool;
 * 4. a generic alias resolves to the sole registered shell tool.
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
  if (lower === 'pwsh') {
    const powerShells = names.filter((name) => name.toLowerCase() === 'powershell');
    if (powerShells.length === 1) return powerShells[0];
  }
  if (GENERIC_SHELL_ALIASES.has(lower)) {
    const shells = names.filter(isRegisteredShellTool);
    if (shells.length === 1) return shells[0];
  }
  return raw;
}
