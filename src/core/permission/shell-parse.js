/**
 * Shell command → permission resources + "always allow" save patterns.
 *
 * Parsing is OpenCode v2.4.3's portable scanner (shell-scan.js) plus the
 * arity/prefix save-pattern logic from packages/core/src/shell/parse.ts.
 *
 * PowerShell alias canonicalization and write-redirect matching are Codemini
 * additions so Windows aliases and `git status > file` cannot slip past a
 * read-only allow rule.
 */

import { prefix, savePattern as aritySave, PREFIX_LENGTH } from './arity.js';
import { scan as scanBash, scanPowerShell } from './shell-scan.js';
import { match as wildcardMatch } from './wildcard.js';

const DIRECTORY_COMMANDS = new Set([
  'cd',
  'chdir',
  'popd',
  'pushd',
  'push-location',
  'set-location',
  'sl',
]);

/** Common PowerShell aliases → canonical cmdlet / command names (lowercase keys). */
export const POWERSHELL_ALIASES = {
  ri: 'Remove-Item',
  rm: 'Remove-Item',
  del: 'Remove-Item',
  erase: 'Remove-Item',
  rd: 'Remove-Item',
  rmdir: 'Remove-Item',
  'remove-item': 'Remove-Item',
  sc: 'Set-Content',
  'set-content': 'Set-Content',
  ni: 'New-Item',
  'new-item': 'New-Item',
  gi: 'Get-Item',
  'get-item': 'Get-Item',
  gci: 'Get-ChildItem',
  ls: 'Get-ChildItem',
  dir: 'Get-ChildItem',
  'get-childitem': 'Get-ChildItem',
  gc: 'Get-Content',
  cat: 'Get-Content',
  type: 'Get-Content',
  'get-content': 'Get-Content',
  sls: 'Select-String',
  'select-string': 'Select-String',
  mi: 'Move-Item',
  move: 'Move-Item',
  mv: 'Move-Item',
  'move-item': 'Move-Item',
  cpi: 'Copy-Item',
  copy: 'Copy-Item',
  cp: 'Copy-Item',
  'copy-item': 'Copy-Item',
  echo: 'Write-Output',
  'write-output': 'Write-Output',
  'write-host': 'Write-Host',
  sl: 'Set-Location',
  cd: 'Set-Location',
  chdir: 'Set-Location',
  'set-location': 'Set-Location',
  gl: 'Get-Location',
  pwd: 'Get-Location',
  'get-location': 'Get-Location',
  sah: 'Set-Alias',
  'set-alias': 'Set-Alias',
  si: 'Set-Item',
  'set-item': 'Set-Item',
};

const WRITE_REDIRECT_RE = /(^|[0-9]|&)?(>>?|>>?\|)(?!&)/;
const NULL_TARGET_RE = /^(?:\/dev\/null|NUL|nul|\$null)$/i;

export function isPowerShellName(shell) {
  const name = String(shell || '').toLowerCase();
  return name === 'powershell' || name === 'pwsh' || name === 'cmd';
}

export function canonicalizeToken(token, powershell) {
  const raw = String(token || '');
  if (!powershell) return raw;
  const bare = raw.replace(/^(?:Get-|Set-|Remove-|New-|Move-|Copy-|Write-|Select-|Test-|Push-|Pop-)/, (m) => m)
    .replace(/\.exe$/i, '');
  const mapped = POWERSHELL_ALIASES[bare.toLowerCase()];
  return mapped || raw;
}

export function canonicalizeWords(words, powershell) {
  if (!powershell || !Array.isArray(words) || words.length === 0) return [...(words || [])];
  const next = [...words];
  next[0] = canonicalizeToken(next[0], true);
  return next;
}

function hasWriteRedirect(resource) {
  const text = String(resource || '');
  // Iterate write redirects; ignore 2>, 2>>, stderr-only, and targets that are the null device.
  const re = /(?:^|[\s;|&])(?:\d*)(>>?)\s*([^\s;|&]+)/g;
  let match;
  while ((match = re.exec(text))) {
    const target = String(match[2] || '').replace(/^['"]|['"]$/g, '');
    if (NULL_TARGET_RE.test(target)) continue;
    // A bare `>` after 2 is stderr; still a file if the target is not /dev/null,
    // which is already handled. Treat remaining targets as writes.
    return true;
  }
  return false;
}

function isRelativeWorkspaceDir(target) {
  const value = String(target || '').trim().replace(/^['"]|['"]$/g, '');
  if (!value || value === '-') return false;
  if (value.startsWith('-')) return false;
  if (value === '/' || value === '~' || value.startsWith('~/') || value.startsWith('~\\')) return false;
  if (/^([A-Za-z]:[\\/]|\\\\|\/)/.test(value)) return false;
  if (value.split(/[\\/]/).includes('..')) return false;
  return true;
}

/**
 * @param {string} command
 * @param {{ shell?: string, powershell?: boolean }} [options]
 * @returns {{
 *   ok: boolean,
 *   reason?: string,
 *   commands: Array<{ resource: string, matchResource: string, save: string, words: string[], writeRedirect: boolean, directoryOnly: boolean }>,
 * }}
 */
export function parseShellCommand(command, { shell = 'bash', powershell } = {}) {
  const text = String(command || '');
  const isPs = powershell ?? isPowerShellName(shell);
  const scanned = isPs ? scanPowerShell(text) : scanBash(text, 'bash');
  if (scanned.kind === 'opaque') {
    return {
      ok: false,
      reason: scanned.reason,
      commands: [{
        resource: text,
        matchResource: text,
        save: undefined,
        words: [],
        writeRedirect: hasWriteRedirect(text),
        directoryOnly: false,
        opaque: true,
      }],
    };
  }

  const commands = [];
  for (const item of scanned.commands || []) {
    if (item.declaration) continue;
    const rawWords = Array.isArray(item.rawWords) ? item.rawWords : [];
    const words = canonicalizeWords(
      item.redirectWordCount === undefined ? rawWords : rawWords.slice(0, item.redirectWordCount),
      isPs,
    );
    const resource = String(item.resource || text);
    const writeRedirect = hasWriteRedirect(resource);
    const head = String(words[0] || '').toLowerCase();
    const directoryOnly = DIRECTORY_COMMANDS.has(head)
      && words.length >= 2
      && words.slice(1).every((word) => !String(word).startsWith('-') || isPs)
      && isRelativeWorkspaceDir(words.find((word, index) => index > 0 && !String(word).startsWith('-')) || words[1]);

    if (item.redirectPrefixEnd !== undefined) {
      const prefixText = resource.slice(0, item.redirectPrefixEnd);
      const next = resource[item.redirectPrefixEnd];
      const separator = next === '\t' || next === '\n' ? next : ' ';
      commands.push({
        resource,
        matchResource: resource,
        save: `${prefixText}${separator}*`,
        words,
        writeRedirect,
        directoryOnly: false,
      });
      continue;
    }

    if (directoryOnly && !writeRedirect) {
      commands.push({
        resource,
        matchResource: words.join(' '),
        save: aritySave(words.slice(0, PREFIX_LENGTH)),
        words,
        writeRedirect: false,
        directoryOnly: true,
      });
      continue;
    }

    const selected = prefix(words.slice(0, PREFIX_LENGTH));
    const conventional = aritySave(selected.length ? selected : words.slice(0, 1));
    const matchResource = words.join(' ') || resource;
    commands.push({
      resource,
      matchResource,
      save: conventional,
      words,
      writeRedirect,
      directoryOnly: false,
    });
  }

  return { ok: true, commands };
}

/**
 * A write redirect must not inherit a read-only prefix allow such as `git status *`.
 * Universal `*` still matches. Patterns that themselves contain `>` are explicit.
 */
export function redirectSafeMatch(resource, pattern, writeRedirect) {
  if (!writeRedirect) return wildcardMatch(resource, pattern);
  if (isUniversal(pattern)) return wildcardMatch(resource, pattern);
  if (/[>]/.test(pattern)) return wildcardMatch(resource, pattern);
  return false;
}

function isUniversal(pattern) {
  return /^\*+(?: \*)?$/.test(String(pattern || ''));
}

export { hasWriteRedirect, isRelativeWorkspaceDir, WRITE_REDIRECT_RE };
