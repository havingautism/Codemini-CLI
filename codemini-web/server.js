import { mergeModelProfileConnectionKeys } from './lib/model-profile-connections.js';
import { getModelProfileSettings, resolveModelProfileRequest } from '../src/core/model-profiles.js';
import { getTokenActivity, getSessionTokenUsage } from '../src/core/token-usage-store.js';
import { isScheduledSessionActive, getScheduledChangeState } from '../src/core/scheduled-task-store.js';
import { createScheduledTaskNotifier } from './lib/scheduled-task-notifier.js';
import { startScheduledWorker } from '../src/core/scheduled-worker-process.js';
import { registerScheduledTaskRoutes } from './lib/scheduled-task-api.js';
import { createProjectFolder } from './lib/project-folder.js';
import { pickSkillFolder } from './lib/skill-folder-picker.js';
import { readLimitedJson, stageSkillFolder } from './lib/stage-skill-folder.js';
import { decodeSessionCursor, getSessionGroupPage, getSessionSidebarSnapshot, searchSessionSidebar } from './lib/session-pages.js';
import { modelConnectionChanged, validateModelConnection, validatePresetConnection, validateWebConfigValue } from './shared/web-config-policy.js';
import gatewayCatalog from './shared/gateway-provider-catalog.json' with { type: 'json' };
import { DOCUMENT_EXTENSIONS, SCRAPBOOK_TEXT_EXTENSIONS } from './shared/document-formats.js';
import { createWebSecurity, publicConfig, isSecretConfigKey, assertConfigPath, assertWebConfigWritable, formatWebStartupBanner, parseAllowedHostList } from './lib/web-security.js';
import { createWindowsSandboxSetup } from './lib/windows-sandbox-setup.js';
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exec, execSync } from "node:child_process";
import { createRequire } from "node:module";
import { parseArgs as parseNodeArgs } from "node:util";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { Readable } from "node:stream";
import fg from "fast-glob";
import { Hono } from "hono";
import { serve } from "@hono/node-server";

import {
  loadConfig,
  saveConfig,
  setConfigValue,
  setConfigValues,
  getConfigValue,
} from "../src/core/config-store.js";
import { resolveSandboxAvailability } from "../src/core/sandbox-policy.js";
import { detectWindowsSandboxPowerShellVersions } from "../src/core/sandbox-os.js";
import {
  loadWebuiActiveProjects,
  normalizeProjectDirKey,
  patchWebuiActiveProjects,
  sessionMatchesActiveProjects,
} from "../src/core/webui-sidebar-config.js";
import { createChatRuntime } from "../src/core/chat-runtime.js";
import {
  createSession,
  loadSession,
  listSessions,
  resolveSession,
  deleteSession,
  saveSession,
} from "../src/core/session-store.js";
import { hasUiTranscriptInSqlite, listAgentActivity } from "../src/core/session-sqlite-store.js";
import { closeProjectDatabasesUnderDir } from "../src/core/sqlite-database.js";
import { createHarnessSqliteStore } from "../src/core/harness/audit/harness-sqlite-store.js";
import { createToolReliabilityStore } from "../src/core/harness/tool-reliability.js";
import {
  forkIdleSession,
  sessionForkBlockedReason,
} from "../src/core/session-fork.js";
import { buildDefaultSystemPrompt } from "../src/core/default-system-prompt.js";
import {
  parseFrontmatter,
  serializeFrontmatter,
} from "../src/core/frontmatter.js";
import {
  loadPersistedUiMessages,
  RuntimeBridge,
  serializeSessionMessages,
} from "./lib/runtime-bridge.js";
import {
  closeVisualFeedbackSession,
  openVisualFeedbackSession,
  visualFeedbackStatus,
} from "./lib/visual-feedback-host.js";
import { RuntimePool, startRuntimeEvictionTimer } from "./lib/runtime-pool.js";
import { getAgentTerminal, listAgentTerminals, subscribeAgentTerminals } from "../src/core/agent-terminals.js";
import { createEmptySessionAllocator } from "./lib/empty-session-allocator.js";
import { resolveGitCwd, shouldAdoptGitCwd } from "./lib/git-project.js";
import { gitRoot, readGitWorkspace, performGitAction } from "./lib/git-actions.js";
import { generateCommitMessage } from "./lib/git-commit-message.js";
import { withTokenUsageSession } from "../src/core/token-usage-context.js";
import {
  createGitInfoReader,
  createGitWorktree,
  listGitBranches,
  readGitDiffData,
  readGitInfoBatch,
  removeGitWorktree,
} from "./lib/git-status.js";
import {
  clearTerminal,
  closeTerminal,
  closeTerminalsUnderDir,
  getTerminalSnapshot,
  resizeTerminal,
  restartTerminal,
  runTerminalCommand,
  disposeTerminals,
  stopTerminal,
  subscribeTerminal,
  writeTerminalInput,
} from "./lib/web-terminal.js";
import {
  listWorkspaceChildren,
  previewWorkspaceFile,
  readWorkspaceHtmlArtifact,
  resolveWorkspacePath,
  searchWorkspaceFiles,
  isPreviewableImagePath,
} from "./lib/workspace-files.js";
import {
  parseScrapbookAttachmentFromModelContent,
  pickScrapbookAttachments,
} from "./lib/message-context-parsers.js";
import {
  attachmentMetaPath,
  extractAttachmentText,
  getAttachmentUploadDir,
  preflightAttachment,
  publicAttachment,
  resolveAttachmentSubmission,
  safeUploadFileName,
  saveAttachment,
} from "../src/core/attachments.js";
import {
  addScrapbookSource,
  buildScrapbookAskPayload,
  createChatAnswerScrapbookEntryWithSummary,
  createManualScrapbookEntry,
  createMultiSourceScrapbookEntry,
  createUrlScrapbookEntry,
  deleteScrapbookEntryForApi,
  getScrapbookEntryForApi,
  getScrapbookSummaryJobForApi,
  generateScrapbookArtifact,
  listScrapbookEntriesForApi,
  removeScrapbookSource,
  setScrapbookSourceSelection,
  startScrapbookSummaryJob,
  subscribeScrapbookSummaryJob,
} from "./lib/scrapbook-service.js";
import {
  abortResearchSessionForApi,
  confirmResearchPlanForApi,
  createResearchSessionForApi,
  deleteResearchSessionForApi,
  getResearchSessionForApi,
  listResearchSessionsForApi,
  startResearchRunForApi,
  subscribeResearchRun,
  updateResearchPlanForApi,
} from "./lib/research-service.js";
import { createPooledSessionEnsurer } from "./lib/pooled-session-ensurer.js";
import { loadSessionForSwitch } from "./lib/session-switch-loader.js";
import { resolveEmbed } from "./lib/embed-resolver.js";
import {
  canUpdateSkillPackage,
  installSkillSource,
  listSkillEntries,
  previewSkillPackageUpdate,
  previewSkillSource,
  updateSkillPackage,
} from "../src/commands/skill.js";
import { buildSkillIndexPreview } from "../src/core/command-loader.js";
import {
  computeFileSha256,
  readSkillRegistry,
  upsertSkillRegistryEntry,
  writeSkillRegistry,
} from "../src/core/skill-registry.js";
import { getMemoryMetrics } from "../src/core/memory-metrics.js";
import { inferMemoryFamily } from "../src/core/memory-policy.js";
import { getRuntimeMemoryEngine, prepareSqliteMemory } from "../src/core/memory/runtime.js";
import { normalizeSkillContexts } from "../src/core/skill-contexts.js";
import {
  getBaseConfigDir,
  getProjectSpecsDir,
  getSkillsDir,
} from "../src/core/paths.js";
import { INDEX_SKIP_DIRS } from "../src/core/constants.js";
import { VERSION } from "../src/core/version.js";
import {
  getSqliteStorageInfo,
  openSqliteStorageFolder,
} from "../src/core/storage-info.js";
import { launchWorkspacePath } from "../src/core/file-launcher.js";
import {
  loadAttachmentMetadata,
  readRuntimeStatuses,
  recoverRuntimeStatuses,
  removeRuntimeStatus,
  saveAttachmentMetadata,
  setRuntimeStatus,
} from "../src/core/web-metadata-sqlite-store.js";
import {
  closeMcpClient,
  inspectMcpServer,
  normalizeMcpServer,
  validateMcpServer,
} from "../src/core/mcp-client.js";
import {
  discoverSkillHooks,
  disableSkillHooks,
  readHooksJsonRaw,
  writeSkillHooksJson,
} from "../src/core/skill-hooks-discover.js";
import {
  loadGlobalHooks,
  loadProjectHooks,
  readWorkspaceHooksFile,
  saveGlobalHooks,
  saveProjectHooks,
} from "../src/core/project-hooks.js";
import {
  deleteCustomHookProfile,
  hookActivationFromContexts,
  listCustomHookProfiles,
  saveCustomHookProfile,
  savePackageHookProfile,
} from "../src/core/hook-profiles.js";
import {
  createSoul,
  deleteSoul,
  getActiveSoulName,
  listSouls,
  normalizeSoulCategory,
  readSoulContent,
  soulNameEquals,
  updateSoulContent,
} from "../src/core/soul.js";

const GENERAL_PROJECT_DIR = (() => {
  const base = getBaseConfigDir();
  return path.join(base, "workspace");
})();

const SKILL_CATALOG_FILE = "codemini.skills.json";
const SKILL_MODES = new Set(["always", "agent_requested", "manual"]);
const MEMORY_SCOPES = new Set(["user", "global", "project"]);

function normalizeMemoryScope(scope) {
  const value = String(scope || "")
    .trim()
    .toLowerCase();
  return MEMORY_SCOPES.has(value) ? value : "user";
}

function isSafeSkillName(name = "") {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name);
}

export function normalizeSkillMetadataPatch(input = {}) {
  const out = {};
  if (typeof input.description === "string")
    out.description = input.description.trim();
  if (typeof input.mode === "string") {
    const mode = input.mode === "auto_attach" ? "agent_requested" : input.mode;
    if (SKILL_MODES.has(mode)) out.mode = mode;
  }
  if (input.enabled !== undefined) out.enabled = input.enabled !== false;
  if (input.priority !== undefined) {
    const priority = Number(input.priority);
    if (Number.isFinite(priority))
      out.priority = Math.max(0, Math.min(100, Math.round(priority)));
  }
  if (Array.isArray(input.triggers)) {
    out.triggers = input.triggers
      .map((item) => String(item || "").trim())
      .filter(Boolean);
  } else if (typeof input.triggers === "string") {
    out.triggers = input.triggers
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (input.contexts !== undefined) {
    out.contexts = normalizeSkillContexts(input.contexts);
  }
  if (input.disableModelInvocation !== undefined) {
    out.disableModelInvocation = input.disableModelInvocation === true;
  }
  if (input.userInvocable !== undefined) {
    out.userInvocable = input.userInvocable !== false;
  }
  if (input.routingAuthorLocked !== undefined) {
    out.routingAuthorLocked = input.routingAuthorLocked === true;
  }
  return out;
}

const AUTHOR_LOCKED_ROUTING_KEYS = new Set([
  "mode",
  "triggers",
  "priority",
  "disableModelInvocation",
  "userInvocable",
  "routingAuthorLocked",
]);

export function stripAuthorLockedRoutingPatch(
  patch = {},
  { routingAuthorLocked = false } = {},
) {
  if (!routingAuthorLocked) return { ...patch };
  const out = { ...patch };
  for (const key of AUTHOR_LOCKED_ROUTING_KEYS) {
    delete out[key];
  }
  return out;
}

function parseSkillFrontmatter(raw = "") {
  const normalized = String(raw || "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    const lines = normalized.split("\n");
    const metadata = {};
    let index = 0;
    while (index < lines.length && !lines[index].trim()) index += 1;
    const start = index;
    while (index < lines.length) {
      const trimmed = lines[index].trim();
      if (!trimmed) break;
      const inlineNameDescription = trimmed.match(
        /^name\s*:\s*(.*?)\s+description\s*:\s*(.+)$/i,
      );
      if (inlineNameDescription) {
        metadata.name = inlineNameDescription[1]
          .trim()
          .replace(/^["']|["']$/g, "");
        metadata.description = inlineNameDescription[2]
          .trim()
          .replace(/^["']|["']$/g, "");
        index += 1;
        continue;
      }
      const match = trimmed.match(
        /^(name|description|version|mode|triggers|priority|enabled)\s*:\s*(.*)$/i,
      );
      if (!match) break;
      const key = match[1].toLowerCase();
      const value = match[2].trim();
      metadata[key] =
        value.startsWith("[") && value.endsWith("]")
          ? value
              .slice(1, -1)
              .split(",")
              .map((item) => item.trim().replace(/^["']|["']$/g, ""))
              .filter(Boolean)
          : value.replace(/^["']|["']$/g, "");
      index += 1;
    }
    if (index > start) {
      while (index < lines.length && !lines[index].trim()) index += 1;
      return { metadata, content: lines.slice(index).join("\n") };
    }
    return { metadata: {}, content: normalized };
  }
  return parseFrontmatter(normalized);
}

function serializeSkillMarkdown(metadata = {}, content = "") {
  const preferred = [
    "name",
    "description",
    "version",
    "mode",
    "triggers",
    "priority",
    "enabled",
  ];
  const keys = [
    ...preferred.filter(
      (key) => metadata[key] !== undefined && metadata[key] !== "",
    ),
    ...Object.keys(metadata).filter(
      (key) =>
        !preferred.includes(key) &&
        metadata[key] !== undefined &&
        metadata[key] !== "",
    ),
  ];
  return serializeFrontmatter(
    Object.fromEntries(keys.map((key) => [key, metadata[key]])),
    content,
  );
}

function patchSkillMarkdownMetadata(raw = "", patch = {}, fallbackName = "") {
  const parsed = parseSkillFrontmatter(raw);
  const normalizedPatch = normalizeSkillMetadataPatch(patch);
  delete normalizedPatch.routingAuthorLocked;
  delete normalizedPatch.contexts;
  const metadata = {
    ...(parsed.metadata || {}),
    ...(fallbackName ? { name: parsed.metadata?.name || fallbackName } : {}),
    ...normalizedPatch,
  };
  // Prefer Claude-compatible kebab keys when writing invocation flags.
  if (Object.prototype.hasOwnProperty.call(metadata, "userInvocable")) {
    metadata["user-invocable"] = metadata.userInvocable !== false;
    delete metadata.userInvocable;
  }
  if (
    Object.prototype.hasOwnProperty.call(metadata, "disableModelInvocation")
  ) {
    metadata["disable-model-invocation"] =
      metadata.disableModelInvocation === true;
    delete metadata.disableModelInvocation;
  }
  return serializeSkillMarkdown(metadata, parsed.content);
}

function metadataPatchFromSkillMarkdown(raw = "") {
  const parsed = parseSkillFrontmatter(raw);
  return normalizeSkillMetadataPatch(parsed.metadata || {});
}

async function readSkillCatalogFromDir(skillBaseDir) {
  const catalogPath = path.join(skillBaseDir, SKILL_CATALOG_FILE);
  try {
    const parsed = JSON.parse(await fs.readFile(catalogPath, "utf8"));
    return parsed && typeof parsed === "object"
      ? parsed
      : { version: 1, skills: {} };
  } catch {
    return { version: 1, skills: {} };
  }
}

async function writeSkillCatalogToDir(skillBaseDir, catalog) {
  const catalogPath = path.join(skillBaseDir, SKILL_CATALOG_FILE);
  await fs.mkdir(path.dirname(catalogPath), { recursive: true });
  const next = {
    version: 1,
    skills:
      catalog?.skills && typeof catalog.skills === "object"
        ? catalog.skills
        : {},
  };
  await fs.writeFile(catalogPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
}

async function upsertSkillCatalogMetadata(skillBaseDir, name, patch) {
  const catalog = await readSkillCatalogFromDir(skillBaseDir);
  catalog.skills = catalog.skills || {};
  const prior =
    catalog.skills[name] && typeof catalog.skills[name] === "object"
      ? catalog.skills[name]
      : {};
  catalog.skills[name] = { ...prior, ...normalizeSkillMetadataPatch(patch) };
  await writeSkillCatalogToDir(skillBaseDir, catalog);
  return catalog.skills[name];
}

async function deleteSkillCatalogMetadata(skillBaseDir, name) {
  const catalog = await readSkillCatalogFromDir(skillBaseDir);
  if (!catalog.skills?.[name]) return;
  delete catalog.skills[name];
  await writeSkillCatalogToDir(skillBaseDir, catalog);
}

async function listProjectRoots() {
  if (process.platform === "win32") {
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
    const roots = [];
    await Promise.all(
      letters.map(async (letter) => {
        const drivePath = `${letter}:\\`;
        try {
          await fs.access(drivePath);
          roots.push({
            name: `${letter}:`,
            path: drivePath,
            isGit: false,
            isDrive: true,
          });
        } catch {}
      }),
    );
    return roots.sort((a, b) => a.name.localeCompare(b.name));
  }

  const candidates = [
    { name: "/", path: path.resolve("/") },
    { name: "Home", path: process.env.HOME || process.env.USERPROFILE || "" },
    { name: "Current", path: process.cwd() },
  ];
  const seen = new Set();
  const roots = [];
  for (const candidate of candidates) {
    if (!candidate.path) continue;
    const resolved = path.resolve(candidate.path);
    if (seen.has(resolved)) continue;
    try {
      const stat = await fs.stat(resolved);
      if (!stat.isDirectory()) continue;
      seen.add(resolved);
      roots.push({
        name: candidate.name,
        path: resolved,
        isGit: false,
        isDrive: false,
      });
    } catch {}
  }
  return roots;
}

function isGeneralProjectDir(value) {
  if (!value) return false;
  return path.resolve(value) === path.resolve(GENERAL_PROJECT_DIR);
}

function isPathInside(parentDir, candidatePath) {
  const parent = path.resolve(parentDir);
  const candidate = path.resolve(candidatePath);
  const relative = path.relative(parent, candidate);
  return (
    relative === "" ||
    (!!relative && !relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

/** Resolve 8.3 short names and junctions so user paths match git-reported ones. */
async function canonicalDir(value) {
  const resolved = path.resolve(value);
  try {
    return await fs.realpath(resolved);
  } catch {
    return resolved;
  }
}

async function listProjectSpecFiles(projectDir) {
  if (!projectDir || isGeneralProjectDir(projectDir)) return [];
  const specsDir = getProjectSpecsDir(projectDir);
  const entries = await fg("**/*.md", {
    cwd: specsDir,
    absolute: true,
    onlyFiles: true,
    stats: true,
    suppressErrors: true,
    followSymbolicLinks: false,
  });
  return entries.map((entry) => ({
    name: path.basename(entry.path, path.extname(entry.path)),
    file: path.basename(entry.path),
    path: entry.path,
    relativePath: path.relative(specsDir, entry.path),
    updatedAt: entry.stats?.mtime?.toISOString?.() || "",
  })).sort((a, b) =>
    String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")),
  );
}

async function resolveProjectSpecFile(projectDir, rawPath = "") {
  if (!projectDir || isGeneralProjectDir(projectDir)) return "";
  const specsDir = getProjectSpecsDir(projectDir);
  const candidate = path.resolve(projectDir, String(rawPath || "").trim());
  if (!isPathInside(specsDir, candidate)) return "";
  try {
    const stat = await fs.stat(candidate);
    if (!stat.isFile() || !candidate.toLowerCase().endsWith(".md")) return "";
    return candidate;
  } catch {
    return "";
  }
}

function getGeneralChatSystemPromptBlock() {
  return `# General Chat Mode

This is a general conversation backed by Codemini's shared general workspace.
- The working directory is a real shared workspace for general sessions, not a user project repository.
- Filesystem and terminal tools are available when they help with the user's request. Keep all operations inside this workspace unless the user explicitly opens a project.
- When the user asks to rewrite or transform remote content, fetch or read the content and answer with the rewritten text unless they explicitly ask you to create or modify a local file.
- Before making persistent filesystem changes, make sure the user requested a local artifact and use an obvious user-facing path or file name.`;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const CLIENT_SOURCE_DIR = path.join(__dirname, "client");
let CLIENT_DIR = CLIENT_SOURCE_DIR;
try {
  const distDir = path.join(__dirname, "dist");
  const stat = await fs.stat(distDir);
  if (stat.isDirectory()) CLIENT_DIR = distDir;
} catch {}

const gzipAsync = promisify(zlib.gzip);
const execAsync = promisify(exec);
const FINGERPRINTED_ASSET = /-[A-Za-z0-9]{8,}\.[A-Za-z0-9]+$/;
const COMPRESSIBLE_EXT = new Set([".html", ".css", ".js", ".mjs", ".json", ".svg", ".md", ".txt"]);
const staticFileCache = new Map();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
};

const DEFAULT_GATEWAY_BASE_URL = "http://127.0.0.1:8000/v1";
const ATTACHMENT_UPLOAD_DIR = getAttachmentUploadDir();
const DOCUMENT_ATTACHMENT_EXTENSIONS = new Set(DOCUMENT_EXTENSIONS);
const scrapbookTextExtensions = new Set(SCRAPBOOK_TEXT_EXTENSIONS);
const SCRAPBOOK_SOURCE_EXTENSIONS = new Set([
  ...DOCUMENT_ATTACHMENT_EXTENSIONS,
  ...scrapbookTextExtensions,
]);

function normalizeBaseUrl(value) {
  return String(value || "")
    .trim()
    .replace(/\/+$/, "");
}

function getConfigStatus(config) {
  const baseUrl = normalizeBaseUrl(config?.gateway?.base_url);
  const apiKey = String(config?.gateway?.api_key || "").trim();
  const setupRequired =
    !baseUrl || (baseUrl === DEFAULT_GATEWAY_BASE_URL && !apiKey);
  return {
    setupRequired,
    baseUrl,
    hasApiKey: !!apiKey,
    reason: setupRequired ? "gateway_not_configured" : "",
    sandboxAvailability: resolveSandboxAvailability(config),
  };
}

function withDefaultHostValue(argv) {
  const args = argv.slice();
  for (let i = 2; i < args.length; i++) {
    // Bare `--host` means bind every interface.
    if (args[i] === "--host" && (args[i + 1] === undefined || args[i + 1].startsWith("-"))) {
      args.splice(i + 1, 0, "0.0.0.0");
    }
  }
  return args;
}

export function parseArgs(argv, env = process.env) {
  const { values } = parseNodeArgs({
    args: withDefaultHostValue(argv).slice(2),
    allowNegative: true,
    options: {
      port: { type: "string", short: "p" },
      session: { type: "string", short: "s" },
      model: { type: "string", short: "m" },
      project: { type: "string", short: "d" },
      open: { type: "boolean", default: true },
      host: { type: "string" },
      "allowed-host": { type: "string", multiple: true },
    },
  });
  const allowedHosts = parseAllowedHostList([
    values["allowed-host"],
    env?.CODEMINI_WEB_ALLOWED_HOSTS,
  ]).map((entry) => entry.raw);
  return {
    port: Number.parseInt(values.port, 10) || 3210,
    session: values.session,
    model: values.model,
    project: values.project,
    open: values.open,
    // Local-only by default; pass --host or --host 0.0.0.0 to expose on the LAN.
    host: String(values.host || "127.0.0.1").trim() || "127.0.0.1",
    allowedHosts,
  };
}

function createNodeRouter() {
  const router = new Hono();
  router.onError((error, context) => {
    const res = context.env.outgoing;
    if (!res.headersSent) {
      jsonResponse(
        res,
        { error: error?.message || "Internal server error" },
        500,
      );
    } else if (!res.writableEnded) {
      res.end();
    }
    return context.body(null, 500);
  });
  return router;
}

function nodeRoute(handler) {
  return async (context) => {
    context.env.routeHandled.value = true;
    await handler(
      context.env.incoming,
      context.env.outgoing,
      new URL(context.req.url),
    );
    return context.body(null);
  };
}

async function dispatchNodeRouter(router, req, res) {
  const routeHandled = { value: false };
  await router.fetch(
    new Request(new URL(req.url, "http://localhost"), { method: req.method }),
    { incoming: req, outgoing: res, routeHandled },
  );
  return routeHandled.value;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString()));
      } catch {
        resolve({});
      }
    });
    req.on("error", reject);
  });
}

function jsonResponse(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

const CHAT_CONFLICT_CODES = new Set([
  "BUSY",
  "STALE_ACTION",
  "NO_PENDING_REVIEW",
  "NO_PENDING_APPROVAL",
]);

function chatErrorResponse(res, error, fallbackCode) {
  const code = error?.code || fallbackCode;
  const status = CHAT_CONFLICT_CODES.has(code) ? 409 : 400;
  jsonResponse(
    res,
    {
      error: true,
      code,
      message: error?.message || String(error),
    },
    status,
  );
}

function ensureAcceptedBridgeResult(result) {
  if (result?.accepted === false || result?.error) {
    const error = new Error(result?.message || "Chat request was rejected");
    error.code = result?.code || "INVALID_REQUEST";
    throw error;
  }
  return result;
}

export function createEventBroker({ getConnectionData = () => ({}) } = {}) {
  const clients = new Set();
  const publish = (event) => {
    const tagged =
      event?.sessionId || !event?.state?.sessionId
        ? event
        : { ...event, sessionId: event.state.sessionId };
    const payload = `data: ${JSON.stringify(tagged)}\n\n`;
    for (const client of clients) {
      try {
        client.write(payload);
      } catch {
        clients.delete(client);
      }
    }
  };
  return {
    publish,
    get clientCount() { return clients.size; },
    addClient(res) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.write(`data: ${JSON.stringify({ type: "connected", ...getConnectionData() })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => {
        try {
          res.write(": ping\n\n");
        } catch {
          clearInterval(ping);
        }
      }, 15000);
      res.on("close", () => {
        clearInterval(ping);
        clients.delete(res);
      });
    },
  };
}

function poolBridge(pool, sessionId) {
  return pool.entries.get(sessionId)?.bridge || null;
}

function liveRuntimeStates(pool) {
  return Object.fromEntries(pool.listStates().map((state) => [
    state.sessionId,
    { ...state, ...poolBridge(pool, state.sessionId)?.getPendingInteractions?.() },
  ]));
}

function requireSessionId(res, sessionId) {
  const normalized = String(sessionId || "").trim();
  if (normalized) return normalized;
  jsonResponse(res, { error: true, message: "Missing sessionId" }, 400);
  return "";
}

const RECOVERABLE_RUNTIME_STATUSES = new Set([
  "queued",
  "running",
  "waiting_approval",
  "waiting_input",
]);
const ACTIVE_RUNTIME_STATUSES = new Set(RECOVERABLE_RUNTIME_STATUSES);
const TERMINAL_RUNTIME_STATUSES = new Set([
  "completed",
  "failed",
  "aborted",
  "interrupted",
  "idle",
]);
const APPROVAL_ACTION_NAMES = new Set(["approval.approve", "approval.always", "approval.reject"]);

function matchesEmptySessionProject(session, projectDir) {
  if (isGeneralProjectDir(projectDir)) {
    return isGeneralProjectDir(session.projectDir);
  }
  if (isGeneralProjectDir(session.projectDir)) return false;
  return (
    normalizeProjectDirKey(session.projectDir) ===
    normalizeProjectDirKey(projectDir)
  );
}

function createPooledEmptySessionAllocator(
  pool,
  {
    listSessions: listFn = listSessions,
    loadSession: loadFn = loadSession,
    createSession: createFn = createSession,
    isSessionDisplayEmpty,
  } = {},
) {
  return createEmptySessionAllocator({
    listSessions: () => listFn(1000, { includeEmpty: true }),
    loadSession: loadFn,
    createSession: createFn,
    projectKeyOf: (projectDir) =>
      isGeneralProjectDir(projectDir)
        ? "__codemini_general__"
        : normalizeProjectDirKey(projectDir) || String(projectDir || ""),
    matchesProject: matchesEmptySessionProject,
    isBusy: (sessionId) =>
      ACTIVE_RUNTIME_STATUSES.has(pool.getSessionState(sessionId)?.status),
    isSessionDisplayEmpty,
  });
}

function interactionConflict(res, status) {
  const alreadyResuming = status === "queued" || status === "running";
  jsonResponse(
    res,
    {
      error: true,
      code: alreadyResuming ? "ALREADY_RESUMING" : "NOT_WAITING",
      message: alreadyResuming
        ? "Interaction response is already queued or running"
        : "Session is not waiting for this interaction",
    },
    409,
  );
}

function staleInteractionResponse(res) {
  jsonResponse(
    res,
    {
      error: true,
      code: "STALE_INTERACTION",
      message: "Interaction request is no longer pending",
    },
    409,
  );
}

function recoveredInteractionResponse(res, extra = {}) {
  jsonResponse(
    res,
    {
      ok: true,
      recovered: true,
      ...extra,
    },
    200,
  );
}

function clearStaleApprovalInteraction(bridge, requestId, approved) {
  if (!bridge?.hasPendingApproval?.(requestId)) return false;
  return bridge.handleApproval?.(requestId, approved) === true;
}

function clearStaleUserInputInteraction(bridge, requestId) {
  if (!bridge?.hasPendingUserInput?.(requestId)) return false;
  return (
    bridge.handleUserInput?.(requestId, { status: "skipped", answers: {} }) ===
    true
  );
}

export function createServerCleanup({
  runtimeEvictionTimer,
  pool,
  runtimeStatusStore,
  server,
  exit = () => process.exit(0),
  disposeTerminals = async () => {},
}) {
  let cleanupPromise = null;
  return () => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      runtimeEvictionTimer.stop();
      await disposeTerminals();
      await Promise.allSettled(
        [...pool.entries.values()].map((entry) => entry.bridge?.dispose?.()),
      );
      pool.entries.clear();
      await runtimeStatusStore.flush();
      await new Promise((resolve) => server.close(() => resolve()));
      exit();
    })();
    return cleanupPromise;
  };
}

export function createRuntimeStatusStore(
  filePath = path.join(getBaseConfigDir(), "web-runtime-status.json"),
) {
  let writes = Promise.resolve();
  let legacyLoaded = false;
  const read = async () => {
    const stored = readRuntimeStatuses();
    if (Object.keys(stored).length > 0 || legacyLoaded) return stored;
    legacyLoaded = true;
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
      for (const [sessionId, state] of Object.entries(parsed || {})) {
        if (state?.status)
          setRuntimeStatus(sessionId, state.status, state.updatedAt);
      }
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (error) {
      if (error?.code === "ENOENT") return {};
      throw error;
    }
  };
  const update = (mutate) => {
    writes = writes.then(async () => {
      const states = await read();
      await mutate(states);
    });
    return writes;
  };
  return {
    read,
    set(sessionId, status) {
      return update((states) => {
        states[sessionId] = {
          status,
          updatedAt: new Date().toISOString(),
        };
        setRuntimeStatus(sessionId, status, states[sessionId].updatedAt);
      });
    },
    remove(sessionId) {
      return update((states) => {
        delete states[sessionId];
        removeRuntimeStatus(sessionId);
      });
    },
    flush() {
      return writes;
    },
    async recoverInterrupted() {
      await writes;
      return recoverRuntimeStatuses([...RECOVERABLE_RUNTIME_STATUSES]);
    },
  };
}

export function createWebRuntimeApi({
  pool,
  eventBroker,
  ensureSession,
  listSessions: listStoredSessions = listSessions,
  deleteSession: deleteStoredSession = deleteSession,
  createSession: createStoredSession = createSession,
  loadSession: loadStoredSession = loadSession,
  loadActiveProjects = loadWebuiActiveProjects,
  runtimeStatusStore = null,
  getDefaultProjectDir = () => process.cwd(),
  setDefaultProjectDir = null,
  loadConfig: loadRuntimeConfig = loadConfig,
  getConfigStatus: getRuntimeConfigStatus = getConfigStatus,
  allocateEmptySession = null,
  isSessionDisplayEmpty = (sessionId) => !hasUiTranscriptInSqlite(sessionId),
  resolveProjectWorktreeDirs = null,
}) {
  const loadBridge = async (res, sessionId) => {
    const id = requireSessionId(res, sessionId);
    if (!id) return null;
    if (isScheduledSessionActive(id)) {
      jsonResponse(res, { error: true, code: "SESSION_BUSY", message: "A background scheduled task is writing this session. Check Scheduled Tasks and open it after the run finishes." }, 409);
      return null;
    }
    try {
      await ensureSession(id);
    } catch (error) {
      const notFound =
        error?.code === "ENOENT" || error?.code === "SESSION_NOT_FOUND";
      jsonResponse(
        res,
        {
          error: true,
          code: notFound ? "SESSION_NOT_FOUND" : "SESSION_LOAD_FAILED",
          message: notFound
            ? "Session not found"
            : error?.message || "Failed to load session",
        },
        notFound ? 404 : 400,
      );
      return null;
    }
    return poolBridge(pool, id);
  };
  const allocateSession =
    allocateEmptySession ||
    createPooledEmptySessionAllocator(pool, {
      listSessions: listStoredSessions,
      loadSession: loadStoredSession,
      createSession: createStoredSession,
      isSessionDisplayEmpty,
    });
  // The pool runs the operation synchronously when a slot is free. Surface a
  // bridge-level rejection (BUSY) instead of answering 202 for a prompt that
  // will never run. Queued operations report a rejection as submit:rejected.
  const submitOperation = (sessionId, invoke) => {
    let inner;
    const accepted = pool.submit(sessionId, (bridge) => {
      const start = () => (inner = invoke(bridge));
      return typeof bridge.runPooled === "function" ? bridge.runPooled(start) : start();
    });
    if (accepted?.accepted && inner && typeof inner === "object" && inner.accepted === false) {
      return { ...inner, accepted: false, code: inner.code || "BUSY" };
    }
    return accepted;
  };
  const resumeOperation = (sessionId, invoke) =>
    pool.resume(sessionId, (bridge) => {
      const start = () => invoke(bridge);
      return typeof bridge.runPooled === "function"
        ? bridge.runPooled(start)
        : start();
    });

  const loadExtraDirsByGroup = async (active = []) => {
    if (typeof resolveProjectWorktreeDirs !== "function" || !active.length) {
      return null;
    }
    try {
      const resolved = await resolveProjectWorktreeDirs(active);
      return resolved && typeof resolved === "object" ? resolved : null;
    } catch {
      return null;
    }
  };

  const runtimeRoutes = createNodeRouter();
  runtimeRoutes.get("/api/sessions/sidebar", nodeRoute(async (req, res) => {
    await listStoredSessions(1); // Preserve legacy-session import before SQLite pagination.
    const { active } = await loadActiveProjects();
    const extraDirsByGroup = await loadExtraDirsByGroup(active);
    const snapshot = getSessionSidebarSnapshot(active, { extraDirsByGroup });
    snapshot.sessions = snapshot.sessions.map((session) => ({ ...session, runtime: pool.getSessionState(session.id) }));
    jsonResponse(res, snapshot);
    return true;
  }));
  runtimeRoutes.get("/api/sessions/page", nodeRoute(async (req, res, url) => {
    let cursor;
    try { cursor = decodeSessionCursor(url.searchParams.get('cursor')); }
    catch (error) { jsonResponse(res, { error: true, message: error.message }, 400); return true; }
    const { active } = await loadActiveProjects();
    const extraDirsByGroup = await loadExtraDirsByGroup(active);
    const page = getSessionGroupPage({ groupKey: url.searchParams.get('groupKey') || '__codemini_general__', active, cursor, extraDirsByGroup });
    page.sessions = page.sessions.map((session) => ({ ...session, runtime: pool.getSessionState(session.id) }));
    jsonResponse(res, page);
    return true;
  }));
  runtimeRoutes.get("/api/sessions/search", nodeRoute(async (req, res, url) => {
    const query = String(url.searchParams.get('q') || '').trim().slice(0, 200);
    if (!query) {
      jsonResponse(res, { sessions: [], hasMore: false, nextCursor: null });
      return true;
    }
    let cursor;
    try { cursor = decodeSessionCursor(url.searchParams.get('cursor')); }
    catch (error) { jsonResponse(res, { error: true, message: error.message }, 400); return true; }
    const { active } = await loadActiveProjects();
    const extraDirsByGroup = await loadExtraDirsByGroup(active);
    jsonResponse(res, searchSessionSidebar({ active, query, cursor, extraDirsByGroup }));
    return true;
  }));
  runtimeRoutes.get("/api/usage/session", nodeRoute(async (req, res, url) => {
    const sessionId = url.searchParams.get('sessionId')?.trim();
    if (!sessionId) {
      jsonResponse(res, { error: true, message: 'sessionId is required' }, 400);
      return true;
    }
    jsonResponse(res, getSessionTokenUsage(sessionId));
    return true;
  }));
  runtimeRoutes.get("/api/usage/activity", nodeRoute(async (req, res, url) => {
    const timeZone = url.searchParams.get("timeZone") || Intl.DateTimeFormat().resolvedOptions().timeZone;
    try {
      new Intl.DateTimeFormat('en', { timeZone });
    } catch {
      jsonResponse(res, { error: true, message: "Invalid time zone" }, 400);
      return true;
    }
    const year = url.searchParams.get('year');
    const month = url.searchParams.get('month');
    try {
      jsonResponse(res, getTokenActivity({
        timeZone,
        ...(year ? { year: Number(year) } : {}),
        ...(month ? { month: Number(month) } : {}),
      }));
    } catch (error) {
      if (error instanceof RangeError) {
        jsonResponse(res, { error: true, message: error.message }, 400);
        return true;
      }
      throw error;
    }
    return true;
  }));
  runtimeRoutes.get("/api/events", nodeRoute(async (req, res, url) => {
      eventBroker.addClient(res);
      return true;

  }));
  runtimeRoutes.get("/api/activity", nodeRoute(async (req, res) => {
      jsonResponse(res, { sessions: listAgentActivity().map(row => ({
        ...row, isGeneral: isGeneralProjectDir(row.projectDir),
      })) });
      return true;
  }));
  runtimeRoutes.get("/api/runtime/sessions", nodeRoute(async (req, res, url) => {
      const persisted = (await runtimeStatusStore?.read?.()) || {};
      const states = liveRuntimeStates(pool);
      for (const [sessionId, state] of Object.entries(persisted)) {
        if (!states[sessionId]) {
          states[sessionId] = {
            sessionId,
            ...state,
            reviewingAccess: false,
            pendingApprovals: [],
            pendingUserInput: null,
          };
        }
      }
      jsonResponse(res, {
        sessions: states,
      });
      return true;

  }));
  runtimeRoutes.get("/api/harness/episodes", nodeRoute(async (req, res, url) => {
      const sessionId = String(url.searchParams.get("session_id") || "").trim();
      const store = createHarnessSqliteStore();
      const episodes = store.listEpisodes({ sessionId, limit: 100 });
      const payload = episodes.map((episode) => ({
        ...episode,
        events: store.listEpisodeEvents(episode.id),
      }));
      jsonResponse(res, { episodes: payload });
      return true;
  }));
  runtimeRoutes.get("/api/harness/tool-reliability", nodeRoute(async (req, res) => {
      const store = createToolReliabilityStore();
      jsonResponse(res, { tools: store.list() });
      return true;
  }));
  runtimeRoutes.get("/api/sessions", nodeRoute(async (req, res, url) => {
      const requestedLimit = Number(url.searchParams.get("limit") || 200);
      const limit = Number.isFinite(requestedLimit)
        ? Math.max(1, Math.min(1000, Math.round(requestedLimit)))
        : 200;
      const [sessions, { active }] = await Promise.all([
        listStoredSessions(limit),
        loadActiveProjects(),
      ]);
      const activeSet = new Set(active);
      jsonResponse(
        res,
        sessions
          .map((session) => ({
            ...session,
            projectKey: normalizeProjectDirKey(session.projectDir) || "unknown",
            isGeneral: isGeneralProjectDir(session.projectDir),
            runtime: pool.getSessionState(session.id),
          }))
          .filter((session) =>
            sessionMatchesActiveProjects(session, activeSet),
          ),
      );
      return true;

  }));
  runtimeRoutes.post("/api/sessions/new", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      try {
        const projectDir =
          normalizeProjectPath(body?.projectDir || getDefaultProjectDir()) ||
          getDefaultProjectDir();
        const allocated = await allocateSession(projectDir);
        const session = allocated.session;
        await ensureSession(session.id);
        const isGeneral = isGeneralProjectDir(session.projectDir);
        jsonResponse(res, {
          ok: true,
          sessionId: session.id,
          cwd: session.projectDir,
          isGeneral,
          reusedSession: allocated.reused,
        });
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to create session",
          },
          400,
        );
      }
      return true;

  }));
  runtimeRoutes.post("/api/sessions/fork", nodeRoute(async (req, res) => {
      const body = await readBody(req);
      const sessionId = requireSessionId(res, body?.sessionId);
      if (!sessionId) return true;
      try {
        const live = pool.entries.get(sessionId);
        const state = pool.getSessionState(sessionId);
        const blocked = sessionForkBlockedReason({
          busy: live?.bridge?.busy === true || state?.busy === true,
          status: state?.status,
        });
        if (blocked) {
          jsonResponse(res, { error: true, code: "BUSY", message: blocked }, 409);
          return true;
        }
        const messageId = String(body?.messageId || "").trim();
        if (!messageId) {
          jsonResponse(res, { error: true, message: "Missing messageId" }, 400);
          return true;
        }
        const source = live?.bridge?.runtime?.getSession?.() || await loadSession(sessionId);
        const uiMessages = live?.bridge
          ? await live.bridge.getUiMessages(sessionId)
          : loadPersistedUiMessages(sessionId) || [];
        const created = await forkIdleSession(source, { uiMessages, messageId, title: body?.title });
        jsonResponse(res, { ok: true, sessionId: created.id });
      } catch (error) {
        jsonResponse(
          res,
          { error: true, message: error?.message || "Failed to fork session" },
          400,
        );
      }
      return true;

  }));
  runtimeRoutes.post("/api/attachments", nodeRoute(async (req, res, url) => {
      const sessionId = url.searchParams.get("sessionId");
      const bridge = await loadBridge(res, sessionId);
      if (!bridge) return true;
      try {
        const form = await readMultipartForm(req);
        const files = form
          .getAll("files")
          .filter((item) => item && typeof item.arrayBuffer === "function");
        if (!files.length) {
          jsonResponse(
            res,
            { error: true, message: "Missing attachment file" },
            400,
          );
          return true;
        }
        if (files.length > 8) {
          jsonResponse(res, { error: true, message: "Maximum 8 attachments per upload." }, 400);
          return true;
        }
        const attachments = [];
        for (const file of files.slice(0, 8)) {
          attachments.push(await saveUploadedAttachment({ file, sessionId }));
        }
        jsonResponse(res, { ok: true, attachments });
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to upload attachment",
          },
          400,
        );
      }
      return true;

  }));
  runtimeRoutes.post("/api/pending-reflect", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      try {
        const draft = await bridge.updatePendingReflect(body || {});
        if (!draft) {
          jsonResponse(
            res,
            { error: true, message: "No pending reflect approval" },
            409,
          );
          return true;
        }
        jsonResponse(res, { ok: true, draft });
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to update reflect",
          },
          500,
        );
      }
      return true;

  }));
  runtimeRoutes.post("/api/pending-spec", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      try {
        const spec = await bridge.updatePendingSpec(body || {});
        if (!spec) {
          jsonResponse(
            res,
            { error: true, message: "No pending spec approval" },
            409,
          );
          return true;
        }
        jsonResponse(res, { ok: true, spec });
      } catch (error) {
        jsonResponse(
          res,
          { error: true, message: error?.message || "Failed to update spec" },
          500,
        );
      }
      return true;

  }));
  runtimeRoutes.delete("/api/pending-spec", nodeRoute(async (req, res, url) => {
      const bridge = await loadBridge(res, url.searchParams.get("sessionId"));
      if (!bridge) return true;
      const result = await bridge.deletePendingSpec();
      if (!result) {
        jsonResponse(
          res,
          { error: true, message: "No pending spec approval" },
          409,
        );
        return true;
      }
      jsonResponse(res, { ok: true, ...result });
      return true;

  }));
  runtimeRoutes.get("/api/specs", nodeRoute(async (req, res, url) => {
      const sessionId = url.searchParams.get("sessionId");
      const bridge = await loadBridge(res, sessionId);
      if (!bridge) return true;
      const projectDir = pool.getSessionState(sessionId)?.projectDir;
      jsonResponse(res, { specs: await listProjectSpecFiles(projectDir) });
      return true;

  }));
  runtimeRoutes.post("/api/specs/open", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      const projectDir = pool.getSessionState(body.sessionId)?.projectDir;
      const specPath = await resolveProjectSpecFile(projectDir, body?.path);
      if (!specPath) {
        jsonResponse(res, { error: true, message: "Spec file not found" }, 404);
        return true;
      }
      const specText = await fs.readFile(specPath, "utf8");
      const spec = await bridge.setPendingSpecFromFile({
        filePath: specPath,
        specText,
      });
      if (!spec) {
        jsonResponse(res, { error: true, message: "Failed to open spec" }, 500);
        return true;
      }
      jsonResponse(res, { ok: true, spec });
      return true;

  }));
  runtimeRoutes.post("/api/chat/message", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      try {
        // Reject an existing Goal before the pool can acknowledge it as queued.
        const goalRejection = bridge.getGoalSubmitRejection?.(body.goalState);
        if (goalRejection) {
          jsonResponse(res, goalRejection, goalRejection.code === "GOAL_ALREADY_SET" ? 409 : 400);
          return true;
        }
        const attachmentData = await resolveAttachmentSubmission(
          body.sessionId,
          body.text,
          body.attachmentIds,
        );
        const mergedModelText = mergeExtraModelText(body.text, [
          body.modelText,
          attachmentData.modelText,
        ]);
        const scrapbookAttachment =
          pickScrapbookAttachments(body.attachments)[0] ||
          parseScrapbookAttachmentFromModelContent(mergedModelText);
        const attachments = scrapbookAttachment
          ? [
              ...attachmentData.attachments.filter(
                (item) => !pickScrapbookAttachments([item]).length,
              ),
              scrapbookAttachment,
            ]
          : attachmentData.attachments;
        const accepted = submitOperation(body.sessionId, (target) =>
          target.handleSubmitMessage({
            text: body.text,
            messageId: body.messageId,
            goalState: body.goalState,
            retryMessageId: body.retryMessageId,
            skillNames: body.skillNames,
            attachmentIds: body.attachmentIds,
            dismissedAlwaysSkills: body.dismissedAlwaysSkills,
            fileReferences: body.fileReferences,
            attachments,
            modelImages: attachmentData.modelImages,
            ...(mergedModelText ? { modelText: mergedModelText } : {}),
          }),
        );
        jsonResponse(res, accepted, accepted.accepted ? 202 : 409);
      } catch (error) {
        chatErrorResponse(res, error, "INVALID_REQUEST");
      }
      return true;

  }));
  runtimeRoutes.post("/api/chat/goal/control", nodeRoute(async (req, res) => {
    const body = await readBody(req);
    const bridge = await loadBridge(res, body?.sessionId);
    if (!bridge) return true;
    try {
      if (body.action === "resume") {
        if (typeof body.id !== "string" || !body.id ||
          (body.autoContinue !== undefined && typeof body.autoContinue !== "boolean")) {
          jsonResponse(res, { error: true, message: "This goal is no longer available." }, 400);
          return true;
        }
        const result = submitOperation(body.sessionId, (target) => target.handleGoalControl("resume", body.id, { autoContinue: body.autoContinue }));
        jsonResponse(res, result, result.accepted ? 202 : 409);
      } else {
        const result = bridge.handleGoalControl(body.action, body.id);
        jsonResponse(res, result || { error: true, message: "This goal is no longer available." }, result ? 200 : 400);
      }
    } catch (error) {
      chatErrorResponse(res, error, "GOAL_CONTROL_FAILED");
    }
    return true;
  }));
  runtimeRoutes.post("/api/chat/crew-wakes/drain", nodeRoute(async (req, res) => {
      const body = await readBody(req);
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      try {
        await bridge.drainCrewPendingWakes();
        jsonResponse(res, { ok: true });
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to drain crew wakes",
          },
          500,
        );
      }
      return true;

  }));
  runtimeRoutes.post("/api/submit", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      if (!body.line || typeof body.line !== "string") {
        jsonResponse(
          res,
          { error: true, message: 'Missing "line" field' },
          400,
        );
        return true;
      }
      const currentConfig = await loadRuntimeConfig();
      const configStatus = getRuntimeConfigStatus(currentConfig);
      if (configStatus.setupRequired) {
        jsonResponse(
          res,
          {
            error: true,
            code: "CONFIG_REQUIRED",
            message:
              "Gateway is not configured. Open Settings and set the API Base URL and API Key.",
            configStatus,
          },
          409,
        );
        return true;
      }
      const attachmentData = await resolveAttachmentSubmission(
        body.sessionId,
        body.line,
        body.attachmentIds,
      );
      const accepted = submitOperation(body.sessionId, (target) =>
        target.handleSubmit(body.line, {
          attachments: attachmentData.attachments,
          ...(Array.isArray(body.dismissedAlwaysSkills) &&
          body.dismissedAlwaysSkills.length > 0
            ? { dismissedAlwaysSkills: body.dismissedAlwaysSkills }
            : {}),
          ...(attachmentData.modelText
            ? { modelText: attachmentData.modelText }
            : {}),
        }),
      );
      jsonResponse(res, accepted, accepted.accepted ? 202 : 409);
      return true;

  }));
  runtimeRoutes.post("/api/chat/action", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      try {
        const status = pool.getSessionState(body.sessionId)?.status;
        const requestId = String(body.payload?.requestId || "").trim();
        if (
          APPROVAL_ACTION_NAMES.has(body.name) &&
          status === "waiting_approval"
        ) {
          if (!bridge.hasPendingApproval?.(requestId)) {
            staleInteractionResponse(res);
            return true;
          }
          const accepted = resumeOperation(body.sessionId, (target) =>
            target.handleAction({
              name: body.name,
              payload: body.payload || {},
            }),
          );
          jsonResponse(
            res,
            {
              ...accepted,
              path: "NORMAL_RESUME",
              poolStatus: status,
            },
            accepted.accepted ? 202 : 409,
          );
          return true;
        }
        if (APPROVAL_ACTION_NAMES.has(body.name)) {
          const approved = body.name === "approval.approve" || body.name === "approval.always";
          if (
            TERMINAL_RUNTIME_STATUSES.has(status) &&
            clearStaleApprovalInteraction(bridge, requestId, approved)
          ) {
            // Pool already settled (waiting freed the slot) but Bridge was still
            // pending — resolve succeeded; report success instead of a fake 409.
            recoveredInteractionResponse(res, {
              requestId,
              approved,
              path: "RECOVERED_FALLBACK",
              poolStatus: status,
            });
            return true;
          }
          interactionConflict(res, status);
          return true;
        }
        const result = ensureAcceptedBridgeResult(
          await bridge.handleAction({
            name: body.name,
            payload: body.payload || {},
          }),
        );
        jsonResponse(res, { ok: true, result });
      } catch (error) {
        chatErrorResponse(res, error, "ACTION_FAILED");
      }
      return true;

  }));
  runtimeRoutes.post("/api/abort", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const id = requireSessionId(res, body?.sessionId);
      if (!id) return true;
      const aborted = await pool.abort(id, {
        continueInPlace: body?.continueInPlace === true,
      });
      jsonResponse(res, { ok: aborted }, aborted ? 200 : 404);
      return true;

  }));
  runtimeRoutes.get("/api/visual-feedback/status", nodeRoute(async (req, res, url) => {
      const bridge = await loadBridge(res, url.searchParams.get("sessionId"));
      if (!bridge) return true;
      const status = await visualFeedbackStatus(bridge, url.searchParams.get("sessionId"), {
        locale: url.searchParams.get("locale") || undefined,
      });
      jsonResponse(res, status);
      return true;
  }));
  runtimeRoutes.post("/api/visual-feedback/open", nodeRoute(async (req, res) => {
      const body = await readBody(req);
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      try {
        const opened = await openVisualFeedbackSession(bridge, body.sessionId, {
          url: body.url,
          headless: body.headless === true,
          startIfMissing: body.startIfMissing !== false,
          locale: body.locale,
        });
        jsonResponse(res, opened, opened.ok || opened.environment ? 200 : 400);
      } catch (error) {
        jsonResponse(res, {
          error: true,
          code: error?.code || "VISUAL_FEEDBACK_OPEN_FAILED",
          message: error?.message || "Failed to open Visual Feedback",
        }, 400);
      }
      return true;
  }));
  runtimeRoutes.post("/api/visual-feedback/close", nodeRoute(async (req, res) => {
      const body = await readBody(req);
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      const closed = await closeVisualFeedbackSession(bridge, body.sessionId, {
        stopDevServer: body?.stopDevServer === true,
      });
      jsonResponse(res, closed);
      return true;
  }));
  runtimeRoutes.post("/api/sessions/switch", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const sessionId = requireSessionId(res, body?.sessionId);
      if (!sessionId) return true;
      try {
        const result = await loadSessionForSwitch({
          sessionId,
          pool,
          ensureSession,
          loadStoredSession: loadSession,
          loadStoredUiMessages: loadPersistedUiMessages,
          serializeMessages: serializeSessionMessages,
          normalizeProjectPath,
          isGeneralProjectDir,
          setDefaultProjectDir,
        });
        jsonResponse(res, result);
      } catch (error) {
        const notFound =
          error?.code === "ENOENT" || error?.code === "SESSION_NOT_FOUND";
        jsonResponse(
          res,
          {
            error: true,
            code: notFound ? "SESSION_NOT_FOUND" : "SESSION_LOAD_FAILED",
            message: notFound
              ? "Session not found"
              : error?.message || "Failed to load session",
          },
          notFound ? 404 : 400,
        );
      }
      return true;

  }));
  runtimeRoutes.get("/api/session-changes", nodeRoute(async (req, res, url) => {
      const bridge = await loadBridge(res, url.searchParams.get("sessionId"));
      if (!bridge) return true;
      jsonResponse(res, { changes: await bridge.getChangeSets() });
      return true;

  }));
  runtimeRoutes.post("/api/session-changes/undo", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      jsonResponse(res, await bridge.undoChangeSets(body.ids));
      return true;

  }));

  return async function handleWebRuntimeApi(req, res) {
    const url = new URL(req.url, "http://localhost");
    if (await dispatchNodeRouter(runtimeRoutes, req, res)) return true;
















    const directOperations = new Map([
      [
        "/api/approval",
        ({ bridge, body }) => ({
          ok: bridge.handleApproval(body.id, !!body.approved),
        }),
      ],
      [
        "/api/user-input",
        ({ bridge, body }) => {
          const customResponse = String(body.custom_response || "").trim();
          const ok = bridge.handleUserInput(body.id, {
            status: body.status,
            answers: body.answers,
            ...(customResponse ? { custom_response: customResponse } : {}),
          });
          return { ok, status: ok ? 200 : 409 };
        },
      ],
      [
        "/api/execution-mode",
        async ({ bridge, body }) => {
          const mode = ["spec", "plan", "coding", "code"].includes(body.mode)
            ? "code"
            : body.mode;
          return { ok: await bridge.setExecutionMode(mode) };
        },
      ],
      [
        "/api/crew-mode",
        async ({ bridge, body }) => {
          const active = body.active === true || body.active === "on" || body.active === "true";
          const result = await bridge.setCrewMode(active);
          if (result && typeof result === "object") return result;
          return { ok: Boolean(result), crew: result?.crew || null };
        },
      ],
      [
        "/api/crew-cancel",
        async ({ bridge, body }) => bridge.cancelCrewWorker(body?.workerId),
      ],
      [
        "/api/approval-mode",
        async ({ bridge, body }) => ({
          ok: await bridge.setApprovalMode(body.mode),
        }),
      ],
      [
        "/api/sandbox-mode",
        async ({ bridge, body }) => ({
          ok: await bridge.setSandboxMode(body.mode),
        }),
      ],
    ]);
    if (req.method === "POST" && directOperations.has(url.pathname)) {
      const body = await readBody(req);
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      if (url.pathname === "/api/user-input" && !body.id) {
        jsonResponse(
          res,
          { error: true, message: "Missing user input request id" },
          400,
        );
        return true;
      }
      if (
        url.pathname === "/api/execution-mode" &&
        !["normal", "plan", "code", "coding", "spec"].includes(body.mode)
      ) {
        jsonResponse(res, { error: true, message: "Invalid mode" }, 400);
        return true;
      }
      if (
        url.pathname === "/api/approval-mode" &&
        !["review", "auto", "full_access"].includes(body.mode)
      ) {
        jsonResponse(res, { error: true, message: "Invalid approval mode" }, 400);
        return true;
      }
      if (url.pathname === "/api/sandbox-mode") {
        const sandboxMode = String(body.mode || "")
          .toLowerCase()
          .replace(/_/g, "-");
        if (
          !["read-only", "workspace-write", "danger-full-access"].includes(
            sandboxMode,
          )
        ) {
          jsonResponse(
            res,
            { error: true, message: "Invalid sandbox mode" },
            400,
          );
          return true;
        }
        body.mode = sandboxMode;
      }
      if (
        ["/api/execution-mode", "/api/approval-mode", "/api/sandbox-mode", "/api/crew-mode"].includes(url.pathname) &&
        (ACTIVE_RUNTIME_STATUSES.has(
          pool.getSessionState(body.sessionId)?.status,
        ) ||
          bridge.isBusy?.())
      ) {
        const message =
          url.pathname === "/api/execution-mode"
            ? "Cannot switch execution mode while a request is running"
            : url.pathname === "/api/sandbox-mode"
              ? "Cannot switch sandbox mode while a request is running"
              : url.pathname === "/api/crew-mode"
                ? "Cannot switch crew while a request is running"
            : "Cannot switch approval mode while a request is running";
        jsonResponse(res, { error: true, message }, 409);
        return true;
      }
      const status = pool.getSessionState(body.sessionId)?.status;
      const expectedWaitingStatus =
        url.pathname === "/api/approval"
          ? "waiting_approval"
          : url.pathname === "/api/user-input"
            ? "waiting_input"
            : null;
      if (expectedWaitingStatus && status === expectedWaitingStatus) {
        const pendingMatches =
          url.pathname === "/api/approval"
            ? bridge.hasPendingApproval?.(body.id)
            : bridge.hasPendingUserInput?.(body.id);
        if (!pendingMatches) {
          staleInteractionResponse(res);
          return true;
        }
        const accepted = resumeOperation(body.sessionId, (target) => {
          const result = directOperations.get(url.pathname)({
            bridge: target,
            body,
          });
          return result.ok ? result : { accepted: false };
        });
        jsonResponse(res, accepted, accepted.accepted ? 202 : 409);
        return true;
      }
      if (expectedWaitingStatus) {
        if (TERMINAL_RUNTIME_STATUSES.has(status)) {
          if (url.pathname === "/api/approval") {
            const approved = !!body.approved;
            if (clearStaleApprovalInteraction(bridge, body.id, approved)) {
              recoveredInteractionResponse(res, {
                requestId: body.id,
                approved,
              });
              return true;
            }
          } else if (clearStaleUserInputInteraction(bridge, body.id)) {
            recoveredInteractionResponse(res, {
              requestId: body.id,
              skipped: true,
            });
            return true;
          }
        }
        interactionConflict(res, status);
        return true;
      }
      const result = await directOperations.get(url.pathname)({ bridge, body });
      const responseStatus = result.status || 200;
      delete result.status;
      jsonResponse(res, result, responseStatus);
      return true;
    }

    const renameTitleMatch = url.pathname.match(
      /^\/api\/sessions\/([^/]+)\/title$/,
    );
    if (req.method === "POST" && renameTitleMatch) {
      const sessionId = decodeURIComponent(renameTitleMatch[1]);
      const bridge = await loadBridge(res, sessionId);
      if (!bridge) return true;
      const body = await readBody(req);
      const result = await bridge.renameSessionTitle(body?.title);
      jsonResponse(res, result, result?.error ? 400 : 200);
      return true;
    }

    const regenerateTitleMatch = url.pathname.match(
      /^\/api\/sessions\/([^/]+)\/title\/regenerate$/,
    );
    if (req.method === "POST" && regenerateTitleMatch) {
      const sessionId = decodeURIComponent(regenerateTitleMatch[1]);
      const bridge = await loadBridge(res, sessionId);
      if (!bridge) return true;
      const result = await bridge.regenerateSessionTitle();
      jsonResponse(res, result, result?.error ? 400 : 200);
      return true;
    }


    if (req.method === "DELETE" && url.pathname.startsWith("/api/sessions/")) {
      const sessionId = requireSessionId(
        res,
        decodeURIComponent(url.pathname.slice("/api/sessions/".length)),
      );
      if (!sessionId) return true;
      if (isScheduledSessionActive(sessionId)) {
        jsonResponse(res, { error: true, message: "A background scheduled task is writing this session." }, 409);
        return true;
      }
      const state = pool.getSessionState(sessionId);
      if (
        state &&
        ["queued", "running", "waiting_approval", "waiting_input"].includes(
          state.status,
        )
      ) {
        jsonResponse(res, { error: true, message: "Session is active" }, 409);
        return true;
      }
      const entry = pool.entries.get(sessionId);
      try {
        await entry?.bridge?.dispose?.();
      } catch {}
      let result;
      try {
        result = await deleteStoredSession(sessionId);
      } finally {
        pool.entries.delete(sessionId);
      }
      await runtimeStatusStore?.remove?.(sessionId);
      jsonResponse(res, { ok: true, ...result });
      return true;
    }

    const sessionReads = new Map([
      [
        "/api/state",
        (bridge) => {
          const rawState = bridge.getState();
          const sessionId = rawState.sessionId;
          const poolEntry = sessionId ? pool.entries.get(sessionId) : undefined;
          const projectDir = poolEntry?.projectDir || "";
          if (projectDir) setDefaultProjectDir?.(projectDir);
          return {
            ...rawState,
            cwd: projectDir,
            isGeneral: isGeneralProjectDir(projectDir),
          };
        },
      ],
      ["/api/history", (bridge) => bridge.getHistory()],
      ["/api/commands", (bridge) => bridge.getCommands()],
      ["/api/startup-events", (bridge) => bridge.handleStartupEvents()],
      [
        "/api/session/messages",
        (bridge) => ({
          messages: bridge.getSessionMessages(),
          compact: bridge.getSessionCompactMeta(),
        }),
      ],
      ["/api/session/ui-messages", (bridge) => bridge.getUiMessages()],
    ]);
    if (req.method === "POST" && url.pathname === "/api/runtime/reasoning") {
      const body = await readBody(req);
      const purpose = body?.purpose ?? "main";
      const effort = body?.effort === "inherit" ? null : body?.effort;
      if (!["main", "subagent", "background"].includes(purpose) ||
          (effort !== null && !["off", "auto", "low", "medium", "high", "xhigh", "max"].includes(effort))) {
        jsonResponse(res, { error: true, message: "Invalid reasoning purpose or effort" }, 400);
        return true;
      }
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      if (ACTIVE_RUNTIME_STATUSES.has(pool.getSessionState(body.sessionId)?.status) || bridge.isBusy?.()) {
        jsonResponse(res, { error: true, message: "Cannot change reasoning while a request is running" }, 409);
        return true;
      }
      const ok = await bridge.setSessionReasoning(effort, { purpose });
      if (!ok) {
        jsonResponse(res, { error: true, message: "Session reasoning overrides are unavailable" }, 409);
        return true;
      }
      jsonResponse(res, { ok: true, state: bridge.getState() });
      return true;
    }
    if (req.method === "GET" && sessionReads.has(url.pathname)) {
      const bridge = await loadBridge(res, url.searchParams.get("sessionId"));
      if (!bridge) return true;
      jsonResponse(res, await sessionReads.get(url.pathname)(bridge));
      return true;
    }


    if (
      req.method === "GET" &&
      url.pathname.startsWith("/api/session-changes/") &&
      url.pathname.endsWith("/patch")
    ) {
      const bridge = await loadBridge(res, url.searchParams.get("sessionId"));
      if (!bridge) return true;
      const id = decodeURIComponent(
        url.pathname.slice("/api/session-changes/".length, -"/patch".length),
      );
      jsonResponse(res, { id, patch: await bridge.getChangeSetPatch(id) });
      return true;
    }

    if (
      req.method === "POST" &&
      url.pathname.startsWith("/api/session-changes/") &&
      url.pathname.endsWith("/undo")
    ) {
      const body = await readBody(req);
      const bridge = await loadBridge(res, body?.sessionId);
      if (!bridge) return true;
      const id = decodeURIComponent(
        url.pathname.slice("/api/session-changes/".length, -"/undo".length),
      );
      jsonResponse(res, await bridge.undoChangeSet(id));
      return true;
    }
    return false;
  };
}

export async function handleStructuredChatRequest(req, res, bridge) {
  const url = new URL(req.url, "http://localhost");

  if (req.method === "POST" && url.pathname === "/api/chat/message") {
    const body = await readBody(req);
    try {
      const attachmentData = await resolveAttachmentSubmission(
        bridge.getSessionId?.(),
        body?.text,
        body?.attachmentIds,
      );
      const result = ensureAcceptedBridgeResult(
        await bridge.handleSubmitMessage({
          text: body?.text,
          messageId: body?.messageId,
          goalState: body?.goalState,
          retryMessageId: body?.retryMessageId,
          skillNames: body?.skillNames,
          attachmentIds: body?.attachmentIds,
          dismissedAlwaysSkills: body?.dismissedAlwaysSkills,
          fileReferences: body?.fileReferences,
          ...attachmentData,
        }),
      );
      jsonResponse(res, { ok: true, result }, 202);
    } catch (error) {
      chatErrorResponse(res, error, "INVALID_REQUEST");
    }
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/chat/action") {
    const body = await readBody(req);
    try {
      const result = ensureAcceptedBridgeResult(
        await bridge.handleAction({
          name: body?.name,
          payload: body?.payload || {},
        }),
      );
      jsonResponse(res, { ok: true, result }, 200);
    } catch (error) {
      chatErrorResponse(res, error, "ACTION_FAILED");
    }
    return true;
  }

  return false;
}

async function readMultipartForm(req) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers || {})) {
    if (Array.isArray(value)) headers.set(key, value.join(", "));
    else if (value != null) headers.set(key, String(value));
  }
  const request = new Request("http://codemini.local/upload", {
    method: req.method,
    headers,
    body: Readable.toWeb(req),
    duplex: "half",
  });
  return request.formData();
}

async function saveUploadedAttachment({ file, sessionId }) {
  // Name and size are checked before the upload is read into memory.
  preflightAttachment({ name: file?.name, size: file?.size });
  const buffer = Buffer.from(await file.arrayBuffer());
  const meta = await saveAttachment({
    name: file?.name || "attachment",
    buffer,
    size: Number(file?.size || 0),
    type: file?.type || "",
    sessionId,
  });
  return publicAttachment(sessionId, meta);
}

function mergeExtraModelText(line, values = []) {
  const blocks = [];
  const passthrough = [];
  for (const value of values) {
    const text = String(value || "").trim();
    if (!text) continue;
    let matchedAttachment = false;
    for (const match of text.matchAll(
      /<uploaded_attachments>([\s\S]*?)<\/uploaded_attachments>/g,
    )) {
      const block = String(match[1] || "").trim();
      if (block) {
        blocks.push(block);
        matchedAttachment = true;
      }
    }
    if (!matchedAttachment) passthrough.push(text);
  }
  if (!blocks.length && !passthrough.length) return "";
  if (!blocks.length) {
    return [String(line || "").trim(), ...passthrough]
      .filter(Boolean)
      .join("\n\n");
  }
  return [
    String(line || "").trim(),
    "",
    "<uploaded_attachments>",
    blocks.join("\n\n---\n\n"),
    "</uploaded_attachments>",
    ...passthrough,
  ].join("\n");
}

export { resolveAttachmentSubmission };

export async function serveStatic(res, filePath, req) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || "application/octet-stream";
  try {
    const stat = await fs.stat(filePath);
    let entry = staticFileCache.get(filePath);
    if (!entry || entry.mtimeMs !== stat.mtimeMs) {
      entry = { mtimeMs: stat.mtimeMs, raw: await fs.readFile(filePath), gzip: null };
      staticFileCache.set(filePath, entry);
    }
    const headers = { "Content-Type": mime };
    if (ext === ".html") headers["Cache-Control"] = "no-cache";
    else if (FINGERPRINTED_ASSET.test(path.basename(filePath))) {
      headers["Cache-Control"] = "public, max-age=31536000, immutable";
    }
    const accept = String(req?.headers?.["accept-encoding"] || "");
    const useGzip = COMPRESSIBLE_EXT.has(ext) && accept.includes("gzip");
    let body = entry.raw;
    if (useGzip) {
      if (!entry.gzip) entry.gzip = await gzipAsync(entry.raw);
      body = entry.gzip;
      headers["Content-Encoding"] = "gzip";
      headers["Vary"] = "Accept-Encoding";
    }
    headers["Content-Length"] = body.length;
    res.writeHead(200, headers);
    res.end(body);
  } catch {
    staticFileCache.delete(filePath);
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  }
}

export const HTML_ARTIFACT_CSP = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'unsafe-inline' blob:",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "frame-ancestors 'self'",
].join("; ");

export async function serveHtmlArtifact(res, workspaceRoot, relativePath) {
  const artifact = await readWorkspaceHtmlArtifact(workspaceRoot, relativePath);
  const body = Buffer.from(artifact.content, "utf8");
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "Content-Security-Policy": HTML_ARTIFACT_CSP,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
  return artifact;
}

function normalizeProjectPath(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const win = raw.match(/^([A-Za-z]):[\\/](.*)$/);
  if (win && process.platform !== "win32") {
    return path.join(
      "/mnt",
      win[1].toLowerCase(),
      win[2].replace(/[\\/]+/g, "/"),
    );
  }
  return path.resolve(raw);
}

function projectNameForDir(projectDir) {
  if (isGeneralProjectDir(projectDir)) return "__codemini_general__";
  return path.basename(path.resolve(projectDir || "")) || projectDir || "";
}

async function validProjectDir(value) {
  const normalized = normalizeProjectPath(value);
  if (!normalized) return "";
  try {
    const stat = await fs.stat(normalized);
    return stat.isDirectory() ? normalized : "";
  } catch {
    return "";
  }
}

async function resolveRequestProjectDir(value, fallbackDir) {
  const resolved = await validProjectDir(value);
  return resolved || fallbackDir;
}

async function parseProjectDirsParam(url, fallbackDir) {
  const raw = url.searchParams.get("projects");
  const parsed = raw ? tryParseJson(raw) : [];
  const values = Array.isArray(parsed) ? parsed : [];
  const seen = new Set();
  const dirs = [];
  for (const candidate of [fallbackDir, ...values]) {
    const resolved = await validProjectDir(candidate);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    dirs.push(resolved);
  }
  if (dirs.length === 0 && fallbackDir) {
    dirs.push(fallbackDir);
  }
  return dirs;
}

async function enrichSkillWithHookMetadata(entry) {
  try {
    const skillRoot = entry.path ? path.dirname(entry.path) : "";
    if (!skillRoot) throw new Error("missing skill path");
    const discovered = await discoverSkillHooks({ skillRoot });
    return {
      ...entry,
      disableModelInvocation:
        entry.disableModelInvocation === true ||
        discovered.disableModelInvocation === true,
      userInvocable: entry.userInvocable !== false,
      routingAuthorLocked: entry.routingAuthorLocked === true,
      hooksProvenance: discovered.provenance || {},
      hookEvents: Object.keys(discovered.hooks || {}),
    };
  } catch {
    return {
      ...entry,
      disableModelInvocation: entry.disableModelInvocation === true,
      userInvocable: entry.userInvocable !== false,
      routingAuthorLocked: entry.routingAuthorLocked === true,
      hooksProvenance: {},
      hookEvents: [],
    };
  }
}

async function listSkillsForProjectDirs(projectDirs, fallbackDir) {
  void projectDirs;
  const entries = await listSkillEntries({ scope: "all", cwd: fallbackDir });
  const enriched = await Promise.all(entries.map(enrichSkillWithHookMetadata));
  return enriched.sort((a, b) => {
    const left = `${a.scope}:${a.name}`;
    const right = `${b.scope}:${b.name}`;
    return left.localeCompare(right);
  });
}

function sqliteMemoryForManagement(config, workspaceRoot) {
  return getRuntimeMemoryEngine({ config: { ...config, memory: { ...config.memory, enabled: true } }, workspaceRoot });
}

async function listManagedMemories({ config, scope, query, workspaceRoot }) {
  // Legacy global memories migrate into the personal scope.
  if (scope === "global") return [];
  await prepareSqliteMemory({ config, workspaceRoot });
  const engine = sqliteMemoryForManagement(config, workspaceRoot);
  const scopes = [engine.scopes[scope]];
  const entries = query
    ? engine.access.search(query, { scopes, k: 50, includeCandidates: true })
    : engine.access.list({ scopes, includeCandidates: true });
  const kinds = { preference: "preference", decision: "convention", experience: "lesson", domain: "note" };
  return entries.map((entry) => {
    const kind = kinds[entry.category] || "note";
    return {
      id: entry.factId,
      scope,
      kind,
      family: inferMemoryFamily({ scope, kind, content: entry.content, summary: entry.summary }),
      content: entry.content,
      summary: entry.summary,
      confidence: entry.confidence,
      pinned: entry.pinned,
      updatedAt: new Date(entry.validFromMs).toISOString(),
    };
  });
}

async function listMemoriesForProjectDirs({
  config,
  scope,
  query,
  projectDirs,
  fallbackDir,
}) {
  if (scope !== "project") {
    return listManagedMemories({ config, scope, query, workspaceRoot: fallbackDir });
  }
  const dirs = projectDirs.length > 0 ? projectDirs : [fallbackDir];
  const chunks = await Promise.all(
    dirs.map(async (projectDir) => {
      const items = await listManagedMemories({ config, scope, query, workspaceRoot: projectDir });
      return (items || []).map((item) => ({
        ...item,
        projectDir,
        projectName: projectNameForDir(projectDir),
      }));
    }),
  );
  return chunks.flat();
}

function tryParseJson(value) {
  try {
    return JSON.parse(String(value || ""));
  } catch {
    return null;
  }
}

function collectSessionPathHints(session) {
  const hints = [];
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  for (const msg of messages) {
    if (Array.isArray(msg?.tool_calls)) {
      for (const call of msg.tool_calls) {
        const args = tryParseJson(call?.function?.arguments ?? call?.arguments);
        for (const key of ["path", "file", "filePath", "cwd"]) {
          if (typeof args?.[key] === "string") hints.push(args[key]);
        }
      }
    }
    const content = typeof msg?.content === "string" ? msg.content : "";
    for (const match of content.matchAll(/[A-Za-z]:[\\/][^\n\r"'`<>|]+/g))
      hints.push(match[0]);
    for (const match of content.matchAll(/\/mnt\/[A-Za-z]\/[^\n\r"'`<>|]+/g))
      hints.push(match[0]);
  }
  return hints;
}

async function existingDirectoryForHint(rawHint) {
  let candidate = normalizeProjectPath(rawHint);
  if (!candidate) return "";
  const configRoot = path.resolve(getBaseConfigDir());
  const candidateLower = path.resolve(candidate).toLowerCase();
  const configRootLower = configRoot.toLowerCase();
  if (
    candidateLower === configRootLower ||
    candidateLower.startsWith(`${configRootLower}${path.sep}`)
  )
    return "";
  candidate = candidate.replace(/[),\].。；;:]+$/g, "");
  for (
    let i = 0;
    i < 8 && candidate && candidate !== path.dirname(candidate);
    i += 1
  ) {
    try {
      const stat = await fs.stat(candidate);
      return stat.isDirectory() ? candidate : path.dirname(candidate);
    } catch {
      candidate = path.dirname(candidate);
    }
  }
  return "";
}

function commonPathPrefix(paths) {
  const normalized = paths.map((p) =>
    path.resolve(p).split(path.sep).filter(Boolean),
  );
  if (!normalized.length) return "";
  const prefix = [];
  for (let i = 0; i < normalized[0].length; i += 1) {
    const part = normalized[0][i];
    if (normalized.every((parts) => parts[i] === part)) prefix.push(part);
    else break;
  }
  if (!prefix.length) return path.parse(paths[0]).root || "";
  return `${path.sep}${prefix.join(path.sep)}`;
}

async function inferSessionProjectDir(session) {
  const explicit = normalizeProjectPath(session?.projectDir);
  if (explicit) {
    try {
      if ((await fs.stat(explicit)).isDirectory()) return explicit;
    } catch {}
  }

  const dirs = [];
  for (const hint of collectSessionPathHints(session)) {
    const dir = await existingDirectoryForHint(hint);
    if (dir) dirs.push(dir);
  }
  if (dirs.length === 0) return "";

  const common = commonPathPrefix(dirs);
  let candidate = common;
  while (candidate && candidate !== path.dirname(candidate)) {
    try {
      const stat = await fs.stat(candidate);
      if (stat.isDirectory()) return candidate;
    } catch {}
    candidate = path.dirname(candidate);
  }
  return dirs[0];
}

async function findPreferredSessionForProject(projectDir) {
  const targetKey = normalizeProjectDirKey(projectDir);
  if (!targetKey) return null;
  const sessions = await listSessions(500, { includeEmpty: true });
  const matches = sessions.filter((session) => {
    if (isGeneralProjectDir(session.projectDir)) return false;
    return normalizeProjectDirKey(session.projectDir) === targetKey;
  });
  if (!matches.length) return null;

  const sorted = [...matches].sort((a, b) =>
    String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")),
  );
  const latestWithMessages = sorted.find(
    (session) => Number(session.messageCount || 0) > 0,
  );
  if (latestWithMessages?.id) return latestWithMessages.id;

  const empty = sorted.find(
    (session) => Number(session.messageCount || 0) === 0,
  );
  if (empty?.id) return empty.id;

  return sorted[0]?.id || null;
}

export async function buildRuntimeForSession({ sessionId, model, projectDir }) {
  const resolvedDir = normalizeProjectPath(projectDir || process.cwd());
  const [config, session] = await Promise.all([
    loadConfig(),
    sessionId ? loadSession(sessionId) : createSession(resolvedDir),
  ]);
  const sessionProjectDir = normalizeProjectPath(
    (projectDir ? projectDir : await inferSessionProjectDir(session)) ||
      resolvedDir,
  );
  session.projectDir = sessionProjectDir;
  const isGeneral = isGeneralProjectDir(sessionProjectDir);
  const runtime = await createChatRuntime({
    session,
    config,
    model,
    systemPromptFactory: (nextConfig, { executionMode }) => buildDefaultSystemPrompt(nextConfig, {
      workspaceRoot: sessionProjectDir,
      executionMode,
      extraPrompts: isGeneral ? [getGeneralChatSystemPromptBlock()] : [],
    }),
    workspaceRoot: sessionProjectDir,
  });
  return { runtime, config, session, cwd: sessionProjectDir, isGeneral };
}

async function main() {
  const args = parseArgs(process.argv);
  const startupConfig = await loadConfig();
  const webSecurity = await createWebSecurity({ directory: getBaseConfigDir(), host: args.host, port: args.port, terminalEnabled: startupConfig.webui?.terminal_enabled === true, devOrigin: process.env.CODEMINI_DEV_ORIGIN || "", allowedHosts: args.allowedHosts });
  const windowsSandboxSetup = createWindowsSandboxSetup({ host: args.host });
  const readGitInfoAsync = createGitInfoReader();

  // Ensure general workspace directory exists
  await fs.mkdir(GENERAL_PROJECT_DIR, { recursive: true });

  // Set initial project directory
  if (!args.project && !args.session) {
    process.chdir(GENERAL_PROJECT_DIR);
  }
  if (args.project) {
    try {
      const resolved = path.resolve(args.project);
      process.chdir(resolved);
    } catch {}
  }

  const { runtime: initialRuntime, session: initialSession } =
    await buildRuntimeForSession({
      sessionId: args.session,
      model: args.model,
    });
  const eventBroker = createEventBroker({
    getConnectionData: () => ({
      scheduled: getScheduledChangeState(),
      sessionInteractions: liveRuntimeStates(pool),
    }),
  });
  const unsubscribeAgentTerminals = subscribeAgentTerminals((sessionId) => {
    eventBroker.publish({ type: "agent-terminals:changed", sessionId });
  });
  const scheduledNotifier = createScheduledTaskNotifier({ publish: eventBroker.publish, hasClients: () => eventBroker.clientCount > 0 });
  const runtimeStatusStore = createRuntimeStatusStore();
  const recoveredSessionIds = new Set(
    await runtimeStatusStore.recoverInterrupted(),
  );
  const lifecycleWaiters = new Map();
  let initialRuntimeAvailable = true;
  const pool = new RuntimePool({
    maxConcurrent: 3,
    onEvent: (event) => {
      eventBroker.publish(event);
      if (event?.type === "runtime_pool_state" && event.state?.sessionId) {
        runtimeStatusStore
          .set(event.state.sessionId, event.state.status)
          .catch(() => {});
      }
    },
    runtimeFactory: async ({ sessionId, projectDir, model }) => {
      let runtime;
      if (initialRuntimeAvailable && sessionId === initialSession.id) {
        initialRuntimeAvailable = false;
        runtime = initialRuntime;
      } else {
        ({ runtime } = await buildRuntimeForSession({
          sessionId,
          projectDir,
          model,
        }));
      }
      const sessionBridge = new RuntimeBridge(runtime, {
        sessionId,
        onEvent: (event) => {
          eventBroker.publish(event);
        },
        onLifecycle: (lifecycle) => {
          const status = lifecycle?.status;
          if (status === "running") {
            // Pool writes running itself when a turn starts. A later running
            // signal is the approval/input queue becoming empty. Ignore it
            // while that same turn is still in progress. If the parent turn
            // has already finished, settle the leftover wait so the session
            // does not stay busy.
            if (
              sessionBridge.hasPendingApproval?.() ||
              sessionBridge.hasPendingUserInput?.() ||
              sessionBridge.isBusy?.()
            ) {
              return;
            }
            const resolve = lifecycleWaiters.get(sessionId);
            pool.releaseIdleWait(sessionId);
            if (resolve) {
              lifecycleWaiters.delete(sessionId);
              resolve({ status: "completed" });
            }
            return;
          }

          // Waiting must win even when the Pool RUN already settled (completed
          // consumed the waiter). Otherwise approval UI appears while Pool is
          // terminal and every click falls into RECOVERED_FALLBACK.
          if (status === "waiting_approval" || status === "waiting_input") {
            const resolve = lifecycleWaiters.get(sessionId);
            if (resolve) {
              lifecycleWaiters.delete(sessionId);
              resolve({ status });
              return;
            }
            try {
              pool.markWaiting(sessionId, status);
            } catch {
              // Session may have been evicted; ignore.
            }
            return;
          }

          const resolve = lifecycleWaiters.get(sessionId);
          if (!resolve) return;

          // Do not terminal-settle while Bridge still has an open interaction.
          // A premature completed would leave pending approvals stuck off the
          // waiting_* resume path.
          if (
            (status === "completed" ||
              status === "failed" ||
              status === "aborted") &&
            (sessionBridge.hasPendingApproval?.() ||
              sessionBridge.hasPendingUserInput?.())
          ) {
            return;
          }

          lifecycleWaiters.delete(sessionId);
          resolve({ status });
        },
      });
      sessionBridge.abort = (options) => sessionBridge.handleAbort(options);
      sessionBridge.runPooled = (start) =>
        new Promise((resolve, reject) => {
          lifecycleWaiters.set(sessionId, resolve);
          try {
            const accepted = start();
            Promise.resolve(accepted).then(
              (result) => {
                if (result?.accepted === false || result?.error) {
                  lifecycleWaiters.delete(sessionId);
                  resolve({ status: "failed" });
                }
              },
              (error) => {
                lifecycleWaiters.delete(sessionId);
                reject(error);
              },
            );
          } catch (error) {
            lifecycleWaiters.delete(sessionId);
            reject(error);
          }
        });
      return sessionBridge;
    },
  });
  const initialEntry = await pool.ensureSession({
    sessionId: initialSession.id,
    projectDir: initialSession.projectDir || process.cwd(),
    model: args.model,
  });
  const runtimeEvictionTimer = startRuntimeEvictionTimer(pool);
  if (recoveredSessionIds.has(initialSession.id)) {
    initialEntry.status = "interrupted";
  } else {
    await runtimeStatusStore.set(initialSession.id, "idle");
  }
  let bridge = initialEntry.bridge;
  let currentProjectDir = process.cwd();
  const ensurePooledSession = createPooledSessionEnsurer({
    pool,
    loadSession,
    model: args.model,
    resolveProjectDir: (session) =>
      normalizeProjectPath(session.projectDir) ||
      session.projectDir ||
      currentProjectDir,
    prepareSession: async (session, resolvedProjectDir) => {
      // Keep the stored session cwd absolute so later pool lookups / git cwd
      // never fall back to the general workspace by accident.
      if (resolvedProjectDir && session.projectDir !== resolvedProjectDir) {
        session.projectDir = resolvedProjectDir;
        await saveSession(session).catch(() => {});
      }
      return session;
    },
    onCreated: async (entry, session) => {
      if (recoveredSessionIds.has(session.id)) entry.status = "interrupted";
      else await runtimeStatusStore.set(session.id, "idle");
    },
  });
  const isSessionDisplayEmpty = (sessionId) => !hasUiTranscriptInSqlite(sessionId);
  const allocateEmptySession = createPooledEmptySessionAllocator(pool, {
    isSessionDisplayEmpty,
  });
  const runtimeApi = createWebRuntimeApi({
    pool,
    eventBroker,
    ensureSession: ensurePooledSession,
    runtimeStatusStore,
    allocateEmptySession,
    isSessionDisplayEmpty,
    getDefaultProjectDir: () => currentProjectDir,
    setDefaultProjectDir: (dir) => {
      const next = String(dir || "").trim();
      if (next) currentProjectDir = next;
    },
    resolveProjectWorktreeDirs: async (activeDirs = []) => {
      const activeKeys = new Set(activeDirs.map(normalizeProjectDirKey).filter(Boolean));
      if (!activeKeys.size) return {};
      const batch = await readGitInfoBatch(activeDirs, {
        reader: readGitInfoAsync,
        concurrency: 4,
        includeCounts: false,
        includeWorktrees: true,
      });
      const extraByGroup = {};
      const claimed = new Set(activeKeys);
      for (const dir of activeDirs) {
        const groupKey = normalizeProjectDirKey(dir);
        const info = batch[dir];
        const worktrees = Array.isArray(info?.worktrees) ? info.worktrees : [];
        const extras = [];
        for (const wt of worktrees) {
          const wtKey = normalizeProjectDirKey(wt?.key || wt?.path);
          if (!wtKey || wtKey === groupKey || claimed.has(wtKey)) continue;
          claimed.add(wtKey);
          extras.push(wtKey);
        }
        if (extras.length) extraByGroup[groupKey] = extras;
      }
      return extraByGroup;
    },
  });

  const resolveTerminalCwd = async (url, body = {}) => {
    const sessionId = String(
      body?.sessionId || url.searchParams.get("sessionId") || "",
    ).trim();
    if (sessionId) {
      try {
        await ensurePooledSession(sessionId);
      } catch {}
    }
    const cwd =
      resolveGitCwd({
        sessionId,
        getSessionProjectDir: (id) =>
          pool.getSessionState(id)?.projectDir || "",
        fallbackDir: currentProjectDir,
      }) ||
      currentProjectDir ||
      process.cwd();
    if (shouldAdoptGitCwd(cwd, currentProjectDir)) currentProjectDir = cwd;
    return cwd;
  };

  const terminalTabId = (url, body = {}) => {
    const id = body?.terminalId ?? url.searchParams.get("terminalId") ?? "";
    if (id !== "" && (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(id))) {
      throw new Error("Invalid terminal tab ID");
    }
    return id;
  };

  const routes = createNodeRouter();
  registerScheduledTaskRoutes({ routes, nodeRoute, readBody, jsonResponse, generalDir: GENERAL_PROJECT_DIR });
  startScheduledWorker().catch(error => console.error('Scheduled worker startup:', error?.message || String(error)));
  routes.get("/api/embed", nodeRoute(async (req, res, url) => {
      const target = String(url.searchParams.get("url") || "").trim();
      if (!target) {
        jsonResponse(
          res,
          { error: true, message: "Missing url parameter" },
          400,
        );
        return;
      }
      try {
        const embed = await resolveEmbed(target);
        jsonResponse(res, embed);
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error instanceof Error ? error.message : String(error),
          },
          400,
        );
      }
      return;

  }));
  routes.get("/api/version", nodeRoute(async (req, res, url) => {
      let latest = null;
      try {
        // Registry delays must not block local requests such as opening Settings.
        const { stdout } = await execAsync("npm view codemini-cli version --fetch-retries=0 --fetch-timeout=5000", {
          encoding: "utf-8",
          windowsHide: true,
          timeout: 8000,
        });
        latest = stdout.trim();
      } catch {}
      jsonResponse(res, { current: VERSION, latest });
      return;

  }));
  routes.post("/api/update", nodeRoute(async (req, res, url) => {
      try {
        const output = execSync("npm update -g codemini-cli", {
          encoding: "utf-8",
          stdio: ["pipe", "pipe", "pipe"],
          timeout: 60000,
        });
        jsonResponse(res, { ok: true, output: output.trim() });
      } catch (err) {
        jsonResponse(res, { ok: false, error: err.message }, 500);
      }
      return;

  }));
  routes.get("/api/project", nodeRoute(async (req, res, url) => {
      jsonResponse(res, {
        cwd: currentProjectDir,
        isGeneral: isGeneralProjectDir(currentProjectDir),
      });
      return;

  }));
  // A named session must never inherit another tab's current project.
  async function gitSessionDir(id) {
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      throw Object.assign(new Error("Invalid Git session"), { statusCode: 400 });
    }
    const project = pool.getSessionState(id)?.projectDir || (await loadSession(id))?.projectDir;
    if (!project || project === "__codemini_general__" || isGeneralProjectDir(project)) {
      throw Object.assign(new Error("Session project not found"), { statusCode: 404 });
    }
    return normalizeProjectPath(project);
  }
  routes.get("/api/git", nodeRoute(async (req, res, url) => {
      try {
        const sessionId = String(
          url.searchParams.get("sessionId") || "",
        ).trim();
        const gitCwd = sessionId ? await gitSessionDir(sessionId) : currentProjectDir;
        jsonResponse(res, await readGitInfoAsync(gitCwd));
      } catch {
        jsonResponse(res, {
          isGit: false,
          branch: null,
          dirty: false,
          staged: 0,
          modified: 0,
          untracked: 0,
          linesAdded: 0,
          linesRemoved: 0,
          files: [],
        });
      }
      return;

  }));
  routes.get("/api/workspace/tree", nodeRoute(async (req, res, url) => {
      const cwd = await resolveTerminalCwd(url);
      try {
        const relativePath = String(url.searchParams.get("path") || "").trim();
        const result = await listWorkspaceChildren(cwd, relativePath);
        jsonResponse(res, result);
      } catch (err) {
        const message = String(err?.message || "Unable to list workspace");
        const status = /outside|does not exist|not a directory/i.test(message)
          ? 400
          : 500;
        jsonResponse(res, { error: true, message }, status);
      }
      return;

  }));
  routes.get("/api/workspace/search", nodeRoute(async (req, res, url) => {
      const cwd = await resolveTerminalCwd(url);
      try {
        const query = String(url.searchParams.get("q") || "").trim();
        const result = await searchWorkspaceFiles(cwd, query);
        jsonResponse(res, result);
      } catch (err) {
        const message = String(err?.message || "Unable to search workspace");
        const status = /outside|does not exist|not a directory/i.test(message)
          ? 400
          : 500;
        jsonResponse(res, { error: true, message }, status);
      }
      return;

  }));
  routes.get("/api/workspace/preview", nodeRoute(async (req, res, url) => {
      const cwd = await resolveTerminalCwd(url);
      try {
        const relativePath = String(url.searchParams.get("path") || "").trim();
        const result = await previewWorkspaceFile(cwd, relativePath);
        jsonResponse(res, result);
      } catch (err) {
        const message = String(err?.message || "Unable to preview file");
        const status =
          /outside|does not exist|not a file|requires a file path/i.test(
            message,
          )
            ? 400
            : 500;
        jsonResponse(res, { error: true, message }, status);
      }
      return;

  }));
  routes.get("/api/artifacts/html", nodeRoute(async (req, res, url) => {
      const cwd = await resolveTerminalCwd(url);
      try {
        const relativePath = String(url.searchParams.get("path") || "").trim();
        if (!relativePath) {
          jsonResponse(res, { error: true, message: "HTML artifact path required" }, 400);
          return;
        }
        await serveHtmlArtifact(res, cwd, relativePath);
      } catch (error) {
        const message = String(error?.message || "Unable to load HTML artifact");
        const status = /outside|does not exist|not a file|require|exceeds/i.test(message)
          ? 400
          : 500;
        jsonResponse(res, { error: true, message }, status);
      }
      return;

  }));
  routes.get("/api/workspace/file", nodeRoute(async (req, res, url) => {
      const cwd = await resolveTerminalCwd(url);
      try {
        const relativePath = String(url.searchParams.get("path") || "").trim();
        if (!relativePath) {
          jsonResponse(res, { error: true, message: "File path required" }, 400);
          return;
        }
        if (!isPreviewableImagePath(relativePath)) {
          jsonResponse(
            res,
            { error: true, message: "Only image files can be served" },
            400,
          );
          return;
        }
        const { absolutePath } = await resolveWorkspacePath(cwd, relativePath);
        const stat = await fs.stat(absolutePath);
        if (!stat.isFile()) {
          jsonResponse(res, { error: true, message: "Path is not a file" }, 400);
          return;
        }
        const ext = path.extname(absolutePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || "application/octet-stream";
        const data = await fs.readFile(absolutePath);
        res.writeHead(200, {
          "Content-Type": contentType,
          "Content-Length": data.length,
          "Cache-Control": "private, max-age=120",
        });
        res.end(data);
      } catch (err) {
        const message = String(err?.message || "Unable to read file");
        const status = /outside|does not exist/i.test(message) ? 400 : 500;
        jsonResponse(res, { error: true, message }, status);
      }
      return;

  }));
  routes.get("/api/agent-terminals", nodeRoute((req, res, url) => {
    const sessionId = url.searchParams.get("sessionId") || "";
    const id = url.searchParams.get("id");
    if (!id) {
      jsonResponse(res, { commands: listAgentTerminals(sessionId) });
      return;
    }
    const command = getAgentTerminal(sessionId, id);
    jsonResponse(res, { command }, command ? 200 : 404);
  }));
  routes.get("/api/terminal", nodeRoute(async (req, res, url) => {
      const config = await loadConfig();
      const cwd = await resolveTerminalCwd(url);
      jsonResponse(res, getTerminalSnapshot(cwd, config.shell?.default, terminalTabId(url)));
      return;

  }));
  routes.get("/api/terminal/stream", nodeRoute(async (req, res, url) => {
      const config = await loadConfig();
      const cwd = await resolveTerminalCwd(url);
      const id = terminalTabId(url);
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      subscribeTerminal(cwd, res, config.shell?.default, id);
      return;

  }));
  routes.post("/api/terminal/run", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const config = await loadConfig();
      const cwd = await resolveTerminalCwd(url, body);
      const result = runTerminalCommand({
        cwd,
        command: body?.command,
        shellDefault: config.shell?.default,
        terminalId: terminalTabId(url, body),
      });
      jsonResponse(res, result, result.ok ? 200 : 400);
      return;

  }));
  routes.post("/api/terminal/input", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const config = await loadConfig();
      const cwd = await resolveTerminalCwd(url, body);
      jsonResponse(
        res,
        writeTerminalInput(cwd, body?.data, config.shell?.default, terminalTabId(url, body)),
      );
      return;

  }));
  routes.post("/api/terminal/resize", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const config = await loadConfig();
      const cwd = await resolveTerminalCwd(url, body);
      jsonResponse(
        res,
        resizeTerminal(cwd, body?.cols, body?.rows, config.shell?.default, terminalTabId(url, body)),
      );
      return;

  }));
  routes.post("/api/terminal/stop", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const config = await loadConfig();
      const cwd = await resolveTerminalCwd(url, body);
      jsonResponse(res, stopTerminal(cwd, config.shell?.default, terminalTabId(url, body)));
      return;

  }));
  routes.post("/api/terminal/clear", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const config = await loadConfig();
      const cwd = await resolveTerminalCwd(url, body);
      const snapshot = clearTerminal(cwd, config.shell?.default, terminalTabId(url, body));
      jsonResponse(res, { ok: Boolean(snapshot), snapshot });
      return;

  }));
  routes.post("/api/terminal/restart", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const config = await loadConfig();
      const cwd = await resolveTerminalCwd(url, body);
      jsonResponse(res, restartTerminal(cwd, config.shell?.default, terminalTabId(url, body)));
      return;

  }));
  routes.post("/api/terminal/close", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      const cwd = await resolveTerminalCwd(url, body);
      const result = closeTerminal(cwd, terminalTabId(url, body));
      jsonResponse(res, result, result.ok ? 200 : 400);
  }));
  routes.get("/api/git-diff", nodeRoute(async (req, res, url) => {
      try {
        const sessionId = String(
          url.searchParams.get("sessionId") || "",
        ).trim();
        const gitCwd = sessionId ? await gitSessionDir(sessionId) : currentProjectDir;
        const base = url.searchParams.get("base") || "";
        if (!base && url.searchParams.get("split") === "1") {
          return jsonResponse(res, await readGitWorkspace(gitCwd));
        }
        jsonResponse(res, await readGitDiffData(await gitRoot(gitCwd), {
          base,
          includeWorking: url.searchParams.get("working") === "1",
        }));
      } catch (error) {
        jsonResponse(res, { error: true, message: "Unable to load Git diff" }, error.statusCode || 500);
      }
      return;

  }));
  routes.post("/api/git/commit-message", nodeRoute(async (req, res) => {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once("close", cancel);
    try {
      const { sessionId, stagedVersion } = await readBody(req);
      const cwd = await gitSessionDir(sessionId);
      const config = await loadConfig();
      const message = await withTokenUsageSession(sessionId, () =>
        generateCommitMessage(cwd, { stagedVersion, config, signal: controller.signal }));
      if (!res.destroyed) jsonResponse(res, { message });
    } catch (error) {
      if (res.destroyed) return;
      const code = ["GIT_STALE", "CONFIG_REQUIRED"].includes(error.code) ? error.code : "GIT_GENERATION_FAILED";
      jsonResponse(res, { error: true, code, message: "Could not generate commit message" },
        code === "GIT_STALE" ? 409 : code === "CONFIG_REQUIRED" ? 400 : 502);
    } finally {
      res.off("close", cancel);
    }
  }));
  routes.post("/api/git/action", nodeRoute(async (req, res) => {
    try {
      const body = await readBody(req);
      const cwd = await gitSessionDir(body?.sessionId);
      try {
        jsonResponse(res, await performGitAction(cwd, body));
      } finally {
        // Linked worktrees share branch refs and the stash list.
        readGitInfoAsync.clear();
      }
    } catch (error) {
      jsonResponse(res, {
        error: true, code: error.code, message: error.statusCode ? error.message : "Git operation failed",
      }, error.statusCode || (error.code === "ENOENT" ? 404 : 500));
    }
  }));
  routes.post("/api/git-batch", nodeRoute(async (req, res, url) => {
      const { dirs, includeWorktrees = true } = await readBody(req);
      const result = await readGitInfoBatch(dirs, {
        reader: readGitInfoAsync,
        concurrency: 4,
        includeCounts: false,
        includeWorktrees: includeWorktrees !== false,
      });
      jsonResponse(res, result);
      return;

  }));
  routes.post("/api/git/worktrees", nodeRoute(async (req, res, url) => {
      const { projectDir, name, baseRef = "" } = await readBody(req);
      const targetDir = String(projectDir || "").trim();
      if (!targetDir || targetDir === "__codemini_general__") {
        jsonResponse(res, { error: true, message: "Missing projectDir" }, 400);
        return;
      }
      try {
        const result = await createGitWorktree(targetDir, { name, baseRef });
        readGitInfoAsync.invalidate?.(targetDir);
        if (result?.projectRoot) readGitInfoAsync.invalidate?.(result.projectRoot);
        jsonResponse(res, result, 201);
      } catch (err) {
        const statusCode = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
        jsonResponse(
          res,
          { error: true, message: err?.message || "Failed to create worktree" },
          statusCode,
        );
      }
      return;

  }));
  routes.get("/api/git/branches", nodeRoute(async (req, res, url) => {
      const targetDir = String(
        url.searchParams.get("projectDir") || currentProjectDir || "",
      ).trim();
      if (!targetDir || targetDir === "__codemini_general__") {
        jsonResponse(res, { current: "", branches: [] });
        return;
      }
      try {
        const result = await listGitBranches(targetDir);
        jsonResponse(res, result);
      } catch (err) {
        const statusCode = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
        jsonResponse(
          res,
          { error: true, message: err?.message || "Failed to list branches" },
          statusCode,
        );
      }
      return;

  }));
  routes.delete("/api/git/worktrees", nodeRoute(async (req, res, url) => {
      const {
        projectDir,
        worktreePath,
        force = false,
        deleteBranch = false,
      } = await readBody(req);
      const targetDir = String(projectDir || "").trim();
      const targetWorktree = String(worktreePath || "").trim();
      if (!targetDir || targetDir === "__codemini_general__" || !targetWorktree) {
        jsonResponse(
          res,
          { error: true, message: "Missing projectDir or worktreePath" },
          400,
        );
        return;
      }
      try {
        const result = await removeGitWorktree(targetDir, {
          worktreePath: targetWorktree,
          force: force === true,
          deleteBranch: deleteBranch === true,
          beforeRemove: async (validatedPath) => {
            const canonicalTarget = await canonicalDir(validatedPath);
            const busyStates = pool.listStates().filter((session) => session.busy && session.projectDir);
            const busyFlags = await Promise.all(busyStates.map(async (session) =>
              isPathInside(canonicalTarget, await canonicalDir(session.projectDir))));
            if (busyFlags.some(Boolean)) {
              const error = new Error("Finish or stop running sessions in this worktree before removing it.");
              error.statusCode = 409;
              throw error;
            }
            if (closeTerminalsUnderDir(validatedPath) > 0) {
              await new Promise((resolve) => setTimeout(resolve, 150));
            }
            closeProjectDatabasesUnderDir(validatedPath);
          },
        });
        readGitInfoAsync.invalidate?.(targetDir);
        readGitInfoAsync.invalidate?.(targetWorktree);
        if (result?.projectRoot) readGitInfoAsync.invalidate?.(result.projectRoot);
        jsonResponse(res, result, 200);
      } catch (err) {
        const statusCode = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
        jsonResponse(
          res,
          {
            error: true,
            dirty: Boolean(err?.dirty),
            message: err?.message || "Failed to remove worktree",
          },
          statusCode,
        );
      }
      return;

  }));
  routes.post("/api/project/open", nodeRoute(async (req, res, url) => {
      const {
        path: projectPath,
        newSession: forceNewSession = false,
        activateProject = true,
      } = await readBody(req);
      if (!projectPath) {
        jsonResponse(res, { error: true, message: "Missing path" }, 400);
        return;
      }
      try {
        // Client marker for general workspace
        const openingGeneral = projectPath === "__codemini_general__";
        const resolved = openingGeneral
          ? GENERAL_PROJECT_DIR
          : path.resolve(projectPath);
        const stat = await fs.stat(resolved);
        if (!stat.isDirectory()) throw new Error("Not a directory");
        let reusedSessionId = null;
        let session;
        if (!openingGeneral) {
          if (activateProject !== false) {
            await patchWebuiActiveProjects({
              action: "activate",
              projectDir: resolved,
            });
          }
          currentProjectDir = resolved;
        }
        if (openingGeneral || forceNewSession) {
          const allocated = await allocateEmptySession(
            openingGeneral ? GENERAL_PROJECT_DIR : currentProjectDir,
          );
          reusedSessionId = allocated.reused ? allocated.session.id : null;
          session = allocated.session;
        } else {
          reusedSessionId =
            await findPreferredSessionForProject(currentProjectDir);
          session = reusedSessionId
            ? await loadSession(reusedSessionId)
            : await createSession(currentProjectDir);
        }
        const targetBridge = (await ensurePooledSession(session.id)).bridge;
        bridge = targetBridge;
        currentProjectDir =
          normalizeProjectPath(session.projectDir) ||
          (openingGeneral ? GENERAL_PROJECT_DIR : resolved);
        if (!openingGeneral && session.projectDir !== currentProjectDir) {
          session.projectDir = currentProjectDir;
          try {
            await saveSession(session);
          } catch {}
        }
        const isGeneral = isGeneralProjectDir(currentProjectDir);
        jsonResponse(res, {
          ok: true,
          cwd: currentProjectDir,
          sessionId: session.id,
          isGeneral,
          reusedSession: Boolean(reusedSessionId),
          state: {
            ...targetBridge.getState(),
            cwd: currentProjectDir,
            isGeneral,
          },
          sessionData: {
            messages: targetBridge.getSessionMessages(),
            compact: targetBridge.getSessionCompactMeta(),
            uiMessages: await targetBridge.getUiMessages(session.id),
          },
        });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 400);
      }
      return;

  }));
  routes.post("/api/project/browse", nodeRoute(async (req, res, url) => {
      const { dir } = await readBody(req);
      const roots = await listProjectRoots();
      if (!dir && roots.length) {
        jsonResponse(res, { path: "", roots, dirs: [] });
        return;
      }
      const base = dir ? path.resolve(dir) : path.resolve("/");
      try {
        const entries = await fs.readdir(base, { withFileTypes: true });
        const dirs = entries
          .filter((e) => e.isDirectory() && !e.name.startsWith("."))
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((e) => ({
            name: e.name,
            path: path.join(base, e.name),
            isGit: false,
          }));
        // Check for .git directories asynchronously
        await Promise.all(
          dirs.map(async (d) => {
            try {
              await fs.access(path.join(d.path, ".git"));
              d.isGit = true;
            } catch {}
          }),
        );
        jsonResponse(res, { path: base, roots, dirs });
      } catch (err) {
        jsonResponse(res, { path: base, roots, dirs: [], error: err.message });
      }
      return;

  }));
  routes.post("/api/project/folders", nodeRoute(async (req, res) => {
    const { dir, name } = await readBody(req);
    try {
      jsonResponse(res, { folder: await createProjectFolder(dir, name) });
    } catch (error) {
      const status = {
        INVALID_PARENT: 400, INVALID_NAME: 400, ENAMETOOLONG: 400, EINVAL: 400,
        EEXIST: 409, ENOENT: 404, ENOTDIR: 404, EACCES: 403, EPERM: 403, EROFS: 403,
      }[error.code] || 500;
      jsonResponse(res, { error: true, code: error.code, message: error.message }, status);
    }
  }));
  const externalGrantProjectDir = async (sessionId) => {
    if (typeof sessionId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)) {
      throw Object.assign(new Error("A valid session ID is required."), { statusCode: 400 });
    }
    const session = await loadSession(sessionId).catch((error) => {
      if (error?.code !== "ENOENT") throw error;
      return null;
    });
    const projectDir = normalizeProjectPath(session?.projectDir);
    if (!projectDir) {
      throw Object.assign(new Error("Session project not found."), { statusCode: 404 });
    }
    return projectDir;
  };
  routes.get("/api/permissions/external-directories", nodeRoute(async (req, res, url) => {
    try {
      const projectDir = await externalGrantProjectDir(url.searchParams.get("sessionId"));
      const { listExternalDirectoryGrants } = await import("../src/core/permission/saved.js");
      const config = await loadConfig();
      const { fromConfig } = await import("../src/core/permission/evaluate.js");
      const configured = [...fromConfig(config.permission), ...fromConfig(config.permissions)]
        .filter((rule) => rule.action === "external_directory" && rule.effect === "allow")
        .map((rule) => ({ resource: rule.resource, scope: "global" }));
      jsonResponse(res, {
        projectDir,
        ...(await listExternalDirectoryGrants(projectDir)),
        configured,
      });
    } catch (err) {
      jsonResponse(res, { error: true, message: err.message }, err.statusCode || 500);
    }
  }));
  routes.post("/api/permissions/external-directories", nodeRoute(async (req, res) => {
    const body = await readBody(req);
    const target = typeof body?.path === "string" ? body.path.trim() : "";
    if (!path.isAbsolute(target) && !path.win32.isAbsolute(target) && !path.posix.isAbsolute(target)) {
      jsonResponse(res, { error: true, message: "An absolute directory path is required." }, 400);
      return;
    }
    try {
      const projectDir = await externalGrantProjectDir(body?.sessionId);
      const { appendSavedPermissions, externalDirectoryGrantRules, listExternalDirectoryGrants } = await import("../src/core/permission/saved.js");
      const { updateRuntimeSavedPermission } = await import("../src/core/chat-runtime.js");
      if (!path.isAbsolute(target) || /[*?\0]/.test(target) || !(await fs.stat(target).catch(() => null))?.isDirectory()) {
        jsonResponse(res, { error: true, message: "Choose an existing absolute directory without wildcards." }, 400);
        return;
      }
      const rules = externalDirectoryGrantRules(target);
      await appendSavedPermissions(projectDir, rules);
      for (const rule of rules) updateRuntimeSavedPermission(projectDir, rule, true);
      jsonResponse(res, { ok: true, projectDir, ...(await listExternalDirectoryGrants(projectDir)) });
    } catch (err) {
      jsonResponse(res, { error: true, message: err.message }, err.statusCode || 500);
    }
  }));
  routes.delete("/api/permissions/external-directories", nodeRoute(async (req, res) => {
    const body = await readBody(req);
    const target = typeof body?.path === "string" ? body.path.trim() : "";
    if (!path.isAbsolute(target) && !path.win32.isAbsolute(target) && !path.posix.isAbsolute(target)) {
      jsonResponse(res, { error: true, message: "An absolute directory path is required." }, 400);
      return;
    }
    try {
      const projectDir = await externalGrantProjectDir(body?.sessionId);
      const { listExternalDirectoryGrants, removeSavedPermission } = await import("../src/core/permission/saved.js");
      const { updateRuntimeSavedPermission } = await import("../src/core/chat-runtime.js");
      const before = await listExternalDirectoryGrants(projectDir);
      const group = before.paths.find((item) => item.path === target);
      for (const resource of group?.resources || [target]) {
        const rule = { action: "external_directory", resource };
        await removeSavedPermission(projectDir, rule);
        updateRuntimeSavedPermission(projectDir, rule, false);
      }
      jsonResponse(res, { ok: true, projectDir, removed: Boolean(group), ...(await listExternalDirectoryGrants(projectDir)) });
    } catch (err) {
      jsonResponse(res, { error: true, message: err.message }, err.statusCode || 500);
    }
  }));
  routes.get("/api/config/status", nodeRoute(async (req, res, url) => {
      const config = await loadConfig();
      jsonResponse(res, {
        ...getConfigStatus(config),
        windowsSandboxSetupAvailable: windowsSandboxSetup.canInstall(config, req),
      });
      return;

  }));
  routes.post("/api/sandbox/windows/setup", nodeRoute(async (req, res) => {
    const { status, body } = await windowsSandboxSetup.run(await loadConfig(), req);
    jsonResponse(res, body, status);
  }));
  routes.get("/api/sandbox/windows/powershell", nodeRoute(async (req, res) => {
    jsonResponse(res, { versions: await detectWindowsSandboxPowerShellVersions() });
  }));
  routes.get("/api/storage", nodeRoute(async (req, res, url) => {
      try {
        jsonResponse(res, await getSqliteStorageInfo(currentProjectDir));
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.post("/api/storage/open", nodeRoute(async (req, res, url) => {
      const { target } = await readBody(req);
      try {
        jsonResponse(
          res,
          await openSqliteStorageFolder(target, currentProjectDir),
        );
      } catch (err) {
        const status = String(err?.message || "").includes(
          "Invalid storage target",
        )
          ? 400
          : 500;
        jsonResponse(res, { error: true, message: err.message }, status);
      }
      return;

  }));
  routes.post("/api/files/open", nodeRoute(async (req, res, url) => {
      const { path: filePath, action = "open" } = await readBody(req);
      try {
        jsonResponse(
          res,
          await launchWorkspacePath(filePath, currentProjectDir, { action }),
        );
      } catch (err) {
        const message = String(err?.message || "Unable to open file");
        const status =
          /Missing|Invalid|outside|does not exist|not a file/i.test(message)
            ? 400
            : 500;
        jsonResponse(res, { error: true, message }, status);
      }
      return;

  }));
  const settingsConfig = (config) => ({
    ...publicConfig(config),
    // This view intentionally returns presence flags, never raw provider keys.
    model_profiles: getModelProfileSettings(config),
  });
  routes.get("/api/config", nodeRoute(async (req, res, url) => {
      const config = await loadConfig();
      jsonResponse(res, settingsConfig(config));
      return;

  }));
  routes.post("/api/config/test-connection", nodeRoute(async (req, res) => {
    // Only saved profiles may be tested using the saved gateway and credentials.
    const config = await loadConfig();
    const { gateway, sdk, model } = config;
    let profile;
    if (req.headers["content-type"]?.startsWith("application/json")) {
      try {
        const { profileId } = await readBody(req);
        profile = getModelProfileSettings(config).profiles.find(({ id }) => id === profileId);
        if (!profile) return jsonResponse(res, { ok: false }, 404);
      } catch {
        return jsonResponse(res, { ok: false }, 400);
      }
    }
    const options = profile
      ? resolveModelProfileRequest(config, profile)
      : { sdkProvider: sdk.provider, baseUrl: gateway.base_url, apiKey: gateway.api_key, model: model.name };
    const started = Date.now();
    const testBudget = profile ? Math.min(options.maxTokens || 1024, 1024) : 64;
    try {
      const { createChatCompletion } = await import("../src/core/provider/index.js");
      const reply = await createChatCompletion({
        ...options, messages: [{ role: "user", content: "Reply with OK." }],
        tools: [], maxTokens: testBudget, payloadExtras: { max_tokens: testBudget }, timeoutMs: 15000, maxRetries: 0,
      });
      jsonResponse(res, { ok: Boolean(reply?.text?.trim()), elapsedMs: Date.now() - started });
    } catch {
      jsonResponse(res, { ok: false }, 502);
    }
  }));
  routes.post("/api/config/model-connection", nodeRoute(async (req, res) => {
    const values = await readBody(req);
    let entries;
    try {
      entries = validateModelConnection(values);
      const current = await loadConfig();
      validatePresetConnection(current, values, gatewayCatalog.providers);
      if (current.gateway?.api_key && modelConnectionChanged(current, values) && !Object.hasOwn(values, "gateway.api_key")) {
        throw new Error("Enter an API key for the new connection or remove the saved key before changing the endpoint.");
      }
    } catch (error) {
      jsonResponse(res, { error: true, message: error.message }, 400);
      return;
    }
    await setConfigValues(entries);
    const config = await loadConfig();
    await pool.reloadConfig(Object.hasOwn(values, "model.name") && !getModelProfileSettings(config).enabled ? { model: config.model?.name } : {});
    jsonResponse(res, { ok: true, config: settingsConfig(config) });
  }));
  routes.post("/api/config/model-profiles", nodeRoute(async (req, res) => {
    let value;
    try {
      const submitted = await readBody(req);
      value = mergeModelProfileConnectionKeys(await loadConfig(), submitted);
    } catch (err) {
      return jsonResponse(res, { error: true, message: err.message }, 400);
    }
    await setConfigValue("model_profiles", value);
    const config = await loadConfig();
    // Runtime reload updates sessions following the default without overriding an explicit model.
    await pool.reloadConfig();
    return jsonResponse(res, { ok: true, config: settingsConfig(config) });
  }));
  routes.post("/api/config/set", nodeRoute(async (req, res, url) => {
      const { key, value } = await readBody(req);
      if (!key) {
        jsonResponse(res, { error: true, message: "Missing key" }, 400);
        return;
      }
      try { assertWebConfigWritable(key); } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 403);
        return;
      }
      try { validateWebConfigValue(key, value); } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 400);
        return;
      }
      try {
        await setConfigValue(key, value);
        const config = await loadConfig();
        await pool.reloadConfig(
          key === "model.name" && !getModelProfileSettings(config).enabled ? { model: config.model?.name } : {},
        );
        jsonResponse(res, { ok: true, config: settingsConfig(config) });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.get("/api/mcp/servers", nodeRoute(async (req, res, url) => {
      const config = await loadConfig();
      const servers = Array.isArray(config.mcp?.servers)
        ? config.mcp.servers.map(normalizeMcpServer)
        : [];
      jsonResponse(res, { servers });
      return;

  }));
  routes.post("/api/mcp/servers/test", nodeRoute(async (req, res, url) => {
      try {
        const body = await readBody(req);
        const result = await inspectMcpServer(body?.server || body || {});
        jsonResponse(res, result);
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 400);
      }
      return;

  }));
  routes.post("/api/mcp/servers", nodeRoute(async (req, res, url) => {
      try {
        const body = await readBody(req);
        const server = validateMcpServer(body?.server || body || {});
        const originalId = String(body?.originalId || server.id).trim();
        const config = await loadConfig();
        config.mcp = config.mcp || {};
        const servers = Array.isArray(config.mcp.servers)
          ? config.mcp.servers
          : [];
        const duplicate = servers.find(
          (item) =>
            String(item?.id || "").trim() === server.id &&
            String(item?.id || "").trim() !== originalId,
        );
        if (duplicate) {
          jsonResponse(
            res,
            {
              error: true,
              message: `MCP server id already exists: ${server.id}`,
            },
            409,
          );
          return;
        }
        const nextServer = server;
        config.mcp.servers = [
          ...servers.filter(
            (item) => String(item?.id || "").trim() !== originalId,
          ),
          nextServer,
        ];
        await saveConfig(config);
        await closeMcpClient(originalId);
        if (originalId !== server.id) await closeMcpClient(server.id);
        await pool.reloadConfig();
        jsonResponse(res, { ok: true, server: normalizeMcpServer(nextServer) });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 400);
      }
      return;

  }));
  routes.get("/api/webui/active-projects", nodeRoute(async (req, res, url) => {
      try {
        const projects = await loadWebuiActiveProjects();
        jsonResponse(res, projects);
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.patch("/api/webui/active-projects", nodeRoute(async (req, res, url) => {
      try {
        const body = await readBody(req);
        const projects = await patchWebuiActiveProjects(body || {});
        jsonResponse(res, { ok: true, ...projects });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.get("/api/memory", nodeRoute(async (req, res, url) => {
      const scope = normalizeMemoryScope(url.searchParams.get("scope"));
      const query = String(url.searchParams.get("q") || "").trim();
      try {
        const projectDirs = await parseProjectDirsParam(url, currentProjectDir);
        const items = await listMemoriesForProjectDirs({
          config: await loadConfig(),
          scope,
          query,
          projectDirs,
          fallbackDir: currentProjectDir,
        });
        jsonResponse(res, { scope, query, items });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.get("/api/memory/metrics", nodeRoute(async (req, res, url) => {
      const requestedScope = String(url.searchParams.get("scope") || "").trim().toLowerCase();
      const scope = MEMORY_SCOPES.has(requestedScope) ? requestedScope : "all";
      try {
        jsonResponse(res, getMemoryMetrics({ scope, workspaceRoot: currentProjectDir }));
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.get("/api/research/sessions", nodeRoute(async (req, res, url) => {
      const query = String(url.searchParams.get("q") || "").trim();
      jsonResponse(res, listResearchSessionsForApi({ query }));
      return;

  }));
  routes.post("/api/research/sessions", nodeRoute(async (req, res, url) => {
      try {
        const body = await readBody(req);
        jsonResponse(res, createResearchSessionForApi(body || {}));
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to create research session",
          },
          400,
        );
      }
      return;

  }));
  routes.get("/api/scrapbook/entries", nodeRoute(async (req, res, url) => {
      const query = String(url.searchParams.get("q") || "").trim();
      jsonResponse(res, listScrapbookEntriesForApi({ query }));
      return;

  }));
  routes.post("/api/scrapbook/entries/manual", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      try {
        jsonResponse(res, {
          ok: true,
          entry: createManualScrapbookEntry(body || {}),
        });
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to create scrapbook entry",
          },
          400,
        );
      }
      return;

  }));
  routes.post("/api/scrapbook/entries/url", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      try {
        jsonResponse(res, {
          ok: true,
          entry: createUrlScrapbookEntry(body || {}),
        });
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to import scrapbook URL",
          },
          400,
        );
      }
      return;

  }));
  routes.post("/api/scrapbook/entries/notebook", nodeRoute(async (req, res, url) => {
      try {
        const form = await readMultipartForm(req);
        const title = String(form.get("title") || "").trim();
        const contentText = String(form.get("contentText") || "").trim();
        const urls = form
          .getAll("urls")
          .map((value) => String(value || "").trim())
          .filter(Boolean);
        const files = form
          .getAll("files")
          .filter((item) => item && typeof item.arrayBuffer === "function");
        const sources = urls.map((sourceUrl) => ({
          type: "url",
          name: sourceUrl,
          url: sourceUrl,
        }));
        if (contentText) {
          sources.push({
            type: "manual",
            name: title || "Manual note",
            contentText,
          });
        }
        for (const file of files) {
          if (Number(file.size || 0) > 20 * 1024 * 1024) {
            throw new Error(`${file.name || "File"} exceeds the 20 MB limit`);
          }
          const name = safeUploadFileName(file.name || "source");
          const ext = path.extname(name).toLowerCase();
          if (!SCRAPBOOK_SOURCE_EXTENSIONS.has(ext)) {
            throw new Error(
              "Unsupported source type. Use PDF, Word, PowerPoint, Excel, TXT, or Markdown.",
            );
          }
          const buffer = Buffer.from(await file.arrayBuffer());
          const extractedText = scrapbookTextExtensions.has(ext)
            ? buffer.toString("utf8").trim()
            : await extractAttachmentText(buffer, ext);
          if (!extractedText)
            throw new Error(`No readable text found in ${name}`);
          sources.push({
            type: "file",
            name,
            mime: String(file.type || "application/octet-stream"),
            contentText: extractedText,
          });
        }
        const entry = createMultiSourceScrapbookEntry({ title, sources });
        const job = startScrapbookSummaryJob(entry.id);
        jsonResponse(res, { ok: true, entry, job });
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to create notebook",
          },
          400,
        );
      }
      return;

  }));
  routes.post("/api/scrapbook/entries/chat-answer", nodeRoute(async (req, res, url) => {
      const body = await readBody(req);
      try {
        jsonResponse(res, {
          ok: true,
          ...createChatAnswerScrapbookEntryWithSummary(body || {}),
        });
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to save scrapbook answer",
          },
          400,
        );
      }
      return;

  }));
  routes.get("/api/skills", nodeRoute(async (req, res, url) => {
      try {
        const skills = await listSkillsForProjectDirs([], currentProjectDir);
        jsonResponse(res, skills);
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.get("/api/skills/index", nodeRoute(async (req, res, url) => {
      try {
        const targetProjectDir = await resolveRequestProjectDir(
          url.searchParams.get("projectDir"),
          currentProjectDir,
        );
        const config = await loadConfig();
        const preview = await buildSkillIndexPreview(targetProjectDir, config);
        jsonResponse(res, {
          ...preview,
          projectDir: targetProjectDir,
        });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.post("/api/skills/create", nodeRoute(async (req, res, url) => {
      const { name, description, content, contexts } = await readBody(req);
      if (!name || !content) {
        jsonResponse(
          res,
          { error: true, message: "Missing name or content" },
          400,
        );
        return;
      }
      if (!isSafeSkillName(name)) {
        jsonResponse(res, { error: true, message: "Invalid skill name" }, 400);
        return;
      }
      try {
        const skillBaseDir = getSkillsDir();
        const skillDir = path.join(skillBaseDir, name);
        await fs.mkdir(skillDir, { recursive: true });
        const skillFile = path.join(skillDir, "SKILL.md");
        await fs.writeFile(skillFile, content, "utf8");
        const markdownMeta = metadataPatchFromSkillMarkdown(content);
        const catalogSeed = {
          description: description || markdownMeta.description || "",
          mode: markdownMeta.mode || "agent_requested",
          triggers: Array.isArray(markdownMeta.triggers)
            ? markdownMeta.triggers
            : [],
          enabled: markdownMeta.enabled !== false,
          ...(markdownMeta.priority !== undefined
            ? { priority: markdownMeta.priority }
            : { priority: 50 }),
        };
        await upsertSkillRegistryEntry(undefined, {
          name,
          version: "0.0.0",
          description: catalogSeed.description,
          enabled: catalogSeed.enabled,
          source: "web-create",
          entryFile: "SKILL.md",
          sha256: await computeFileSha256(skillFile),
          installedAt: new Date().toISOString(),
        });
        await upsertSkillCatalogMetadata(getSkillsDir(), name, catalogSeed);
        const config = await loadConfig();
        config.skills = config.skills || {};
        config.skills.enabled = config.skills.enabled || {};
        config.skills.contexts = config.skills.contexts || {};
        config.skills.enabled[name] = true;
        config.skills.contexts[name] =
          contexts !== undefined
            ? normalizeSkillContexts(contexts)
            : ["coding", "daily"];
        await saveConfig(config);
        await bridge.reloadConfig();
        await bridge.reloadCommandsAndSkills();
        jsonResponse(res, { ok: true, name });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.post("/api/skills/pick-folder", nodeRoute(async (req, res) => {
      const { title } = await readBody(req);
      try {
        const picked = await pickSkillFolder({ title });
        jsonResponse(res, {
          ok: true,
          cancelled: picked.cancelled === true,
          path: picked.path || "",
        });
      } catch (err) {
        jsonResponse(res, {
          error: true,
          code: err.code || "PICKER_FAILED",
          message: err.message,
        }, 500);
      }
  }));
  routes.post("/api/skills/stage-folder", nodeRoute(async (req, res) => {
      try {
        const body = await readLimitedJson(req);
        const staged = await stageSkillFolder(body.files);
        jsonResponse(res, {
          ok: true,
          path: staged.path,
          fileCount: staged.fileCount,
        });
      } catch (err) {
        const status = err.code === "FOLDER_TOO_LARGE" || err.code === "INVALID_FOLDER" || err.code === "FOLDER_EMPTY"
          ? 400
          : 500;
        jsonResponse(res, {
          error: true,
          code: err.code || "STAGE_FAILED",
          message: err.message,
        }, status);
      }
  }));
  routes.post("/api/skills/preview", nodeRoute(async (req, res, url) => {
      const { source } = await readBody(req);
      if (!source) {
        jsonResponse(res, { error: true, message: "Missing source" }, 400);
        return;
      }
      try {
        const preview = await previewSkillSource(source, {
          cwd: currentProjectDir || process.cwd(),
        });
        jsonResponse(res, { ok: true, ...preview });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.post("/api/skills/install", nodeRoute(async (req, res, url) => {
      const {
        source,
        contexts,
        includeHooks = false,
        skillNames = null,
      } = await readBody(req);
      if (!source) {
        jsonResponse(res, { error: true, message: "Missing source" }, 400);
        return;
      }
      try {
        const installed = await installSkillSource(source, {
          cwd: currentProjectDir,
          includeHooks: includeHooks === true,
          skillNames: Array.isArray(skillNames) ? skillNames : null,
          contexts:
            contexts !== undefined
              ? normalizeSkillContexts(contexts)
              : undefined,
        });
        if (contexts !== undefined) {
          const config = await loadConfig();
          config.skills = config.skills || {};
          config.skills.contexts = config.skills.contexts || {};
          const normalizedContexts = normalizeSkillContexts(contexts);
          for (const name of installed)
            config.skills.contexts[name] = normalizedContexts;
          await saveConfig(config);
        }
        await bridge.reloadConfig();
        await bridge.reloadCommandsAndSkills();
        jsonResponse(res, { ok: true, installed });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.post("/api/skills/update/preview", nodeRoute(async (req, res, url) => {
      const { name, projectDir } = await readBody(req);
      if (!name) {
        jsonResponse(res, { error: true, message: "Missing skill name" }, 400);
        return;
      }
      try {
        const targetProjectDir = await resolveRequestProjectDir(
          projectDir,
          currentProjectDir,
        );
        const preview = await previewSkillPackageUpdate({
          name,
          cwd: targetProjectDir,
        });
        jsonResponse(res, { ok: true, ...preview });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.post("/api/skills/update", nodeRoute(async (req, res, url) => {
      const {
        name,
        projectDir,
        skillNames = null,
        includeHooks,
        defaultContexts,
      } = await readBody(req);
      if (!name) {
        jsonResponse(res, { error: true, message: "Missing skill name" }, 400);
        return;
      }
      try {
        const targetProjectDir = await resolveRequestProjectDir(
          projectDir,
          currentProjectDir,
        );
        const result = await updateSkillPackage({
          name,
          cwd: targetProjectDir,
          skillNames: Array.isArray(skillNames) ? skillNames : null,
          includeHooks,
          defaultContexts,
        });
        await bridge.reloadConfig();
        await bridge.reloadCommandsAndSkills();
        jsonResponse(res, {
          ok: true,
          installed: result.installed,
          previouslyInstalled: result.previouslyInstalled,
          packageSource: result.packageSource,
          packageName: result.packageName,
        });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.get("/api/hooks", nodeRoute(async (req, res, url) => {
      try {
        const requestedScope = url.searchParams.get("scope");
        const scope =
          requestedScope === "global"
            ? "global"
            : requestedScope === "daily"
              ? "daily"
              : "coding";
        const loaded =
          scope === "global"
            ? await loadGlobalHooks({ rewriteMatchers: false })
            : await loadProjectHooks(currentProjectDir || process.cwd(), {
                rewriteMatchers: false,
                context: scope,
              });
        const rawHooks = await readWorkspaceHooksFile(loaded.filePath);
        jsonResponse(res, {
          scope,
          filePath: loaded.filePath,
          hooks: rawHooks,
        });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.get("/api/hook-profiles", nodeRoute(async (req, res, url) => {
      try {
        const cwd = currentProjectDir || process.cwd();
        const [globalLayer, codingLayer, dailyLayer, customProfiles, skills] =
          await Promise.all([
            loadGlobalHooks({ rewriteMatchers: false }),
            loadProjectHooks(cwd, {
              rewriteMatchers: false,
              context: "coding",
            }),
            loadProjectHooks(cwd, { rewriteMatchers: false, context: "daily" }),
            listCustomHookProfiles(cwd),
            listSkillEntries({ scope: "all", cwd }),
          ]);
        const legacyProfiles = [];
        for (const layer of [
          {
            id: "legacy-global",
            activation: "always",
            scope: "global",
            filePath: globalLayer.filePath,
          },
          {
            id: "legacy-coding",
            activation: "coding",
            scope: "project",
            filePath: codingLayer.filePath,
          },
          {
            id: "legacy-daily",
            activation: "daily",
            scope: "project",
            filePath: dailyLayer.filePath,
          },
        ]) {
          const hooks = await readWorkspaceHooksFile(layer.filePath);
          // Old workspace hook files remain editable, but empty scope layers are
          // headings rather than fake profiles in the new profile library.
          if (Object.keys(hooks).length === 0) continue;
          legacyProfiles.push({
            ...layer,
            name: "Legacy hooks",
            nameKey: "hooksLegacyProfile",
            kind: "workspace",
            enabled: true,
            editable: true,
            hooks,
          });
        }
        const profiles = [...legacyProfiles, ...customProfiles];
        for (const skill of skills) {
          const skillRoot = path.dirname(skill.path);
          const discovered = await discoverSkillHooks({ skillRoot });
          if (discovered.disabled) continue;
          const raw = await readHooksJsonRaw(
            path.join(skillRoot, "hooks", "hooks.json"),
          );
          const hooks = Object.keys(raw).length > 0 ? raw : discovered.hooks;
          if (Object.keys(hooks).length === 0) continue;
          const activation = hookActivationFromContexts(
            Array.isArray(skill.contexts) ? skill.contexts : [],
          );
          profiles.push({
            id: `skill:${skill.scope}:${skill.name}`,
            name: skill.name,
            kind: "skill",
            scope: skill.scope,
            activation,
            enabled: skill.enabled !== false,
            editable: skill.scope !== "builtin",
            hooks,
            skillName: skill.name,
            provenance: discovered.provenance || {},
          });
        }
        jsonResponse(res, { profiles });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.post("/api/hook-profiles", nodeRoute(async (req, res, url) => {
      try {
        const body = await readBody(req);
        const saved = await saveCustomHookProfile(
          body,
          currentProjectDir || process.cwd(),
        );
        await bridge.reloadCommandsAndSkills().catch(() => null);
        jsonResponse(res, { ok: true, profile: saved });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 400);
      }
      return;

  }));
  routes.put("/api/hook-profiles", nodeRoute(async (req, res, url) => {
      try {
        const profile = await readBody(req);
        const cwd = currentProjectDir || process.cwd();
        let saved = null;
        if (profile?.kind === "workspace") {
          if (profile.activation === "always")
            await saveGlobalHooks(profile.hooks || {});
          else
            await saveProjectHooks(
              cwd,
              profile.hooks || {},
              profile.activation,
            );
          saved = profile;
        } else if (profile?.kind === "skill") {
          const entries = await listSkillEntries({ scope: "all", cwd });
          const skill = entries.find((item) => item.name === profile.skillName);
          if (!skill || skill.scope === "builtin")
            throw new Error("Skill hook profile is not editable");
          await writeSkillHooksJson(
            path.dirname(skill.path),
            profile.hooks || {},
          );
          saved = profile;
        } else if (profile?.kind === "package") {
          const existing = (await listCustomHookProfiles(cwd)).find(
            (item) => item.id === profile.id && item.kind === "package",
          );
          if (!existing) throw new Error("Package hook profile not found");
          saved = await savePackageHookProfile(
            {
              ...existing,
              enabled: profile.enabled !== false,
              activation: profile.activation || existing.activation,
              hooks:
                profile.hooks && typeof profile.hooks === "object" && !Array.isArray(profile.hooks)
                  ? profile.hooks
                  : existing.hooks,
            },
            cwd,
          );
        } else {
          if (
            profile?.originalScope &&
            profile.originalScope !== profile.scope
          ) {
            await deleteCustomHookProfile(
              { id: profile.id, scope: profile.originalScope },
              cwd,
            );
          }
          saved = await saveCustomHookProfile(profile, cwd);
        }
        await bridge.reloadCommandsAndSkills().catch(() => null);
        jsonResponse(res, { ok: true, profile: saved });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 400);
      }
      return;

  }));
  routes.delete("/api/hook-profiles", nodeRoute(async (req, res, url) => {
      try {
        const body = await readBody(req);
        const cwd = currentProjectDir || process.cwd();
        if (body?.kind === "workspace") {
          if (body.activation === "always") await saveGlobalHooks({});
          else await saveProjectHooks(cwd, {}, body.activation);
        } else if (body?.kind === "skill") {
          const entries = await listSkillEntries({ scope: "all", cwd });
          const skill = entries.find(
            (item) =>
              item.name === body.skillName &&
              (!body.projectDir || item.projectDir === body.projectDir),
          );
          if (!skill || skill.scope === "builtin")
            throw new Error("Skill hook profile is not deletable");
          await disableSkillHooks(path.dirname(skill.path));
        } else {
          await deleteCustomHookProfile(body || {}, cwd);
        }
        await bridge.reloadCommandsAndSkills().catch(() => null);
        jsonResponse(res, { ok: true });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 400);
      }
      return;

  }));
  routes.put("/api/hooks", nodeRoute(async (req, res, url) => {
      try {
        const body = await readBody(req);
        const scope =
          body?.scope === "global"
            ? "global"
            : body?.scope === "daily"
              ? "daily"
              : "coding";
        const hooks =
          body?.hooks && typeof body.hooks === "object" ? body.hooks : {};
        const saved =
          scope === "global"
            ? await saveGlobalHooks(hooks)
            : await saveProjectHooks(
                currentProjectDir || process.cwd(),
                hooks,
                scope,
              );
        if (typeof bridge?.reloadCommandsAndSkills === "function") {
          await bridge.reloadCommandsAndSkills().catch(() => null);
        }
        jsonResponse(res, { ok: true, scope, hooks: saved });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  const SOUL_ERROR_STATUS = {
    soul_exists: 409,
    soul_builtin_conflict: 409,
    soul_builtin_readonly: 403,
    soul_not_found: 404,
    soul_content_missing: 400,
  };
  const soulErrorResponse = (res, err) => {
    const code = typeof err?.code === "string" && err.code.startsWith("soul_") ? err.code : "";
    const status = SOUL_ERROR_STATUS[code] || (code.startsWith("soul_name_") ? 400 : 500);
    jsonResponse(res, { error: true, message: err?.message || String(err), ...(code ? { code } : {}) }, status);
  };
  const decodeSoulName = (raw) => {
    try {
      return decodeURIComponent(raw);
    } catch {
      return "";
    }
  };
  routes.get("/api/souls", nodeRoute(async (req, res, url) => {
      try {
        const config = await loadConfig();
        jsonResponse(res, await listSouls(config));
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;

  }));
  routes.post("/api/souls/create", nodeRoute(async (req, res, url) => {
      const {
        name: rawName,
        content: soulContent,
        category,
      } = await readBody(req);
      if (!String(rawName || "").trim() || !String(soulContent || "").trim()) {
        jsonResponse(
          res,
          {
            error: true,
            code: String(rawName || "").trim() ? "soul_content_missing" : "soul_name_empty",
            message: "Missing name or content",
          },
          400,
        );
        return;
      }
      try {
        jsonResponse(
          res,
          await createSoul({ name: rawName, content: soulContent, category }),
        );
      } catch (err) {
        soulErrorResponse(res, err);
      }
      return;

  }));
  routes.post("/api/souls/activate", nodeRoute(async (req, res, url) => {
      if (bridge.isBusy()) {
        jsonResponse(res, { error: true, message: "Runtime is busy" }, 409);
        return;
      }
      const { name: sname, category } = await readBody(req);
      if (!sname) {
        jsonResponse(res, { error: true, message: "Missing name" }, 400);
        return;
      }
      try {
        const soul = await readSoulContent(sname, { preferCategory: category });
        const resolvedCategory = normalizeSoulCategory(
          category || soul.category,
          soul.category,
        );
        const config = await loadConfig();
        config.soul = config.soul || {};
        config.soul[resolvedCategory] = soul.name;
        config.soul.custom_path = "";
        // Keep legacy preset in sync for older readers.
        config.soul.preset = getActiveSoulName(config, resolvedCategory);
        await saveConfig(config);
        await pool.reloadConfig();
        jsonResponse(res, {
          ok: true,
          category: resolvedCategory,
          name: soul.name,
        });
      } catch (err) {
        soulErrorResponse(res, err);
      }
      return;

  }));

  const handleRequest = async (req, res) => {
    const url = new URL(req.url, `http://localhost:${args.port}`);

    if (await webSecurity.handle(req, res, url)) return;

    if (await runtimeApi(req, res)) return;
    if (await dispatchNodeRouter(routes, req, res)) return;
    // SSE
    // Handled by the global runtime API broker above.

    const attachmentFileMatch = url.pathname.match(
      /^\/api\/attachments\/([^/]+)\/([^/]+)\/file$/,
    );
    if (req.method === "GET" && attachmentFileMatch) {
      try {
        const sessionId = decodeURIComponent(attachmentFileMatch[1]);
        const id = decodeURIComponent(attachmentFileMatch[2]);
        let meta = loadAttachmentMetadata(sessionId, id);
        if (!meta) {
          meta = JSON.parse(
            await fs.readFile(attachmentMetaPath(sessionId, id), "utf8"),
          );
          if (meta?.path) saveAttachmentMetadata(sessionId, meta);
        }
        const filePath = path.resolve(meta.path || "");
        const uploadRoot = path.resolve(ATTACHMENT_UPLOAD_DIR);
        if (!isPathInside(uploadRoot, filePath)) {
          res.writeHead(403);
          res.end();
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        const contentType =
          meta.mime || MIME_TYPES[ext] || "application/octet-stream";
        const data = await fs.readFile(filePath);
        res.writeHead(200, {
          "Content-Type": contentType,
          "Content-Length": data.length,
          "Cache-Control": "private, max-age=86400",
        });
        res.end(data);
      } catch {
        jsonResponse(
          res,
          { error: true, message: "Attachment not found" },
          404,
        );
      }
      return;
    }

    // Static files
    if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
      let filePath;
      if (url.pathname === "/") {
        filePath = path.join(CLIENT_DIR, "index.html");
      } else {
        const relative = url.pathname.replace(/^\//, "");
        filePath = path.extname(relative)
          ? path.join(CLIENT_DIR, relative)
          : path.join(CLIENT_DIR, "index.html");
      }
      if (!filePath.startsWith(CLIENT_DIR)) {
        res.writeHead(403);
        res.end();
        return;
      }
      await serveStatic(res, filePath, req);
      return;
    }

    // ── Version ──





    // ── Project management ──



    // ── Project terminal (persistent PTY) ──



























    // ── Config management ──







    if (req.method === "GET" && url.pathname.startsWith("/api/config/get/")) {
      const key = url.pathname.slice("/api/config/get/".length);
      try { assertConfigPath(key); } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 400);
        return;
      }
      if (isSecretConfigKey(key.split(".").at(-1))) {
        jsonResponse(res, { key, hasApiKey: Boolean(await getConfigValue(key)) });
        return;
      }
      const safeConfig = publicConfig(await loadConfig());
      const value = key.split(".").reduce((obj, part) => obj && Object.hasOwn(obj, part) ? obj[part] : undefined, safeConfig);
      jsonResponse(res, { key, value });
      return;
    }

    // ── MCP server management ──



    if (
      req.method === "DELETE" &&
      url.pathname.startsWith("/api/mcp/servers/")
    ) {
      const id = decodeURIComponent(
        url.pathname.slice("/api/mcp/servers/".length),
      );
      if (!id) {
        jsonResponse(
          res,
          { error: true, message: "Missing MCP server id" },
          400,
        );
        return;
      }
      try {
        const config = await loadConfig();
        config.mcp = config.mcp || {};
        const servers = Array.isArray(config.mcp.servers)
          ? config.mcp.servers
          : [];
        config.mcp.servers = servers.filter(
          (item) => String(item?.id || "").trim() !== id,
        );
        await saveConfig(config);
        await closeMcpClient(id);
        await pool.reloadConfig();
        jsonResponse(res, { ok: true, id });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;
    }

    // ── Web UI active projects (stored in global config.json) ──



    // ── Memory management ──


    if (req.method === "DELETE" && url.pathname.startsWith("/api/memory/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/memory/".length));
      const scope = normalizeMemoryScope(url.searchParams.get("scope"));
      if (!id) {
        jsonResponse(res, { error: true, message: "Missing memory id" }, 400);
        return;
      }
      try {
        const workspaceRoot =
          scope === "project"
            ? await resolveRequestProjectDir(
                url.searchParams.get("projectDir"),
                currentProjectDir,
              )
            : currentProjectDir;
        const config = await loadConfig();
        const engine = sqliteMemoryForManagement(config, workspaceRoot);
        const targetScope = engine.scopes[scope];
        const fact = targetScope && engine.access.read(id, { scopes: [targetScope] });
        if (!fact) {
          jsonResponse(res, { error: true, message: "Memory not found" }, 404);
          return;
        }
        const result = engine.writer.remove({ factId: id, reason: "memory panel" });
        jsonResponse(res, { ok: true, scope, removed: result.deleted });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;
    }

    // ── Deep Research ──


    if (
      req.method === "GET" &&
      url.pathname.startsWith("/api/research/sessions/") &&
      url.pathname.endsWith("/stream")
    ) {
      const sessionId = decodeURIComponent(
        url.pathname.slice("/api/research/sessions/".length, -"/stream".length),
      );
      subscribeResearchRun(sessionId, res);
      return;
    }
    if (
      req.method === "POST" &&
      url.pathname.startsWith("/api/research/sessions/") &&
      url.pathname.endsWith("/run")
    ) {
      const sessionId = decodeURIComponent(
        url.pathname.slice("/api/research/sessions/".length, -"/run".length),
      );
      try {
        const body = await readBody(req);
        const config = await loadConfig();
        jsonResponse(
          res,
          await startResearchRunForApi(sessionId, {
            phase: body?.phase,
            userPrompt: body?.userPrompt,
            model: body?.model,
            config,
            workspaceRoot: currentProjectDir || process.cwd(),
          }),
        );
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to start research run",
          },
          400,
        );
      }
      return;
    }
    if (
      req.method === "POST" &&
      url.pathname.startsWith("/api/research/sessions/") &&
      url.pathname.endsWith("/abort")
    ) {
      const sessionId = decodeURIComponent(
        url.pathname.slice("/api/research/sessions/".length, -"/abort".length),
      );
      jsonResponse(res, abortResearchSessionForApi(sessionId));
      return;
    }
    if (
      req.method === "POST" &&
      url.pathname.startsWith("/api/research/sessions/") &&
      url.pathname.endsWith("/confirm-plan")
    ) {
      const sessionId = decodeURIComponent(
        url.pathname.slice(
          "/api/research/sessions/".length,
          -"/confirm-plan".length,
        ),
      );
      try {
        const body = await readBody(req);
        jsonResponse(res, confirmResearchPlanForApi(sessionId, body || {}));
      } catch (error) {
        jsonResponse(
          res,
          { error: true, message: error?.message || "Failed to confirm plan" },
          400,
        );
      }
      return;
    }
    if (
      req.method === "PATCH" &&
      url.pathname.startsWith("/api/research/sessions/") &&
      url.pathname.endsWith("/plan")
    ) {
      const sessionId = decodeURIComponent(
        url.pathname.slice("/api/research/sessions/".length, -"/plan".length),
      );
      try {
        const body = await readBody(req);
        jsonResponse(res, updateResearchPlanForApi(sessionId, body || {}));
      } catch (error) {
        jsonResponse(
          res,
          { error: true, message: error?.message || "Failed to update plan" },
          400,
        );
      }
      return;
    }
    if (
      req.method === "GET" &&
      url.pathname.startsWith("/api/research/sessions/")
    ) {
      const sessionId = decodeURIComponent(
        url.pathname.slice("/api/research/sessions/".length),
      );
      if (!sessionId.includes("/")) {
        const payload = getResearchSessionForApi(sessionId);
        if (!payload)
          jsonResponse(res, { error: true, message: "Not found" }, 404);
        else jsonResponse(res, payload);
        return;
      }
    }
    if (
      req.method === "DELETE" &&
      url.pathname.startsWith("/api/research/sessions/")
    ) {
      const sessionId = decodeURIComponent(
        url.pathname.slice("/api/research/sessions/".length),
      );
      if (!sessionId.includes("/")) {
        try {
          jsonResponse(res, deleteResearchSessionForApi(sessionId));
        } catch (error) {
          jsonResponse(
            res,
            { error: true, message: error?.message || "Failed to delete" },
            404,
          );
        }
        return;
      }
    }

    // ── Scrapbook ──





    if (
      req.method === "POST" &&
      /^\/api\/scrapbook\/entries\/[^/]+\/sources$/.test(url.pathname)
    ) {
      const entryId = decodeURIComponent(
        url.pathname.slice(
          "/api/scrapbook/entries/".length,
          -"/sources".length,
        ),
      );
      try {
        const body = await readBody(req);
        const result = addScrapbookSource(entryId, body || {});
        const job = startScrapbookSummaryJob(entryId);
        jsonResponse(res, { ok: true, ...result, job });
      } catch (error) {
        jsonResponse(
          res,
          { error: true, message: error?.message || "Failed to add source" },
          400,
        );
      }
      return;
    }
    if (
      req.method === "POST" &&
      /^\/api\/scrapbook\/entries\/[^/]+\/sources\/upload$/.test(url.pathname)
    ) {
      const entryId = decodeURIComponent(
        url.pathname.slice(
          "/api/scrapbook/entries/".length,
          -"/sources/upload".length,
        ),
      );
      try {
        const form = await readMultipartForm(req);
        const files = form
          .getAll("files")
          .filter((item) => item && typeof item.arrayBuffer === "function");
        if (!files.length) throw new Error("Missing source file");
        const sources = [];
        for (const file of files) {
          if (Number(file.size || 0) > 20 * 1024 * 1024) {
            throw new Error(`${file.name || "File"} exceeds the 20 MB limit`);
          }
          const name = safeUploadFileName(file.name || "source");
          const ext = path.extname(name).toLowerCase();
          if (!SCRAPBOOK_SOURCE_EXTENSIONS.has(ext)) {
            throw new Error(
              "Unsupported source type. Use PDF, Word, PowerPoint, Excel, TXT, or Markdown.",
            );
          }
          const buffer = Buffer.from(await file.arrayBuffer());
          const contentText = scrapbookTextExtensions.has(ext)
            ? buffer.toString("utf8").trim()
            : await extractAttachmentText(buffer, ext);
          if (!contentText)
            throw new Error(`No readable text found in ${name}`);
          const result = addScrapbookSource(entryId, {
            type: "file",
            name,
            mime: String(file.type || "application/octet-stream"),
            contentText,
          });
          sources.push(result.source);
        }
        const job = startScrapbookSummaryJob(entryId);
        jsonResponse(res, {
          ok: true,
          sources,
          entry: getScrapbookEntryForApi(entryId),
          job,
        });
      } catch (error) {
        jsonResponse(
          res,
          { error: true, message: error?.message || "Failed to upload source" },
          400,
        );
      }
      return;
    }
    if (
      req.method === "POST" &&
      /^\/api\/scrapbook\/entries\/[^/]+\/sources\/selection$/.test(
        url.pathname,
      )
    ) {
      const entryId = decodeURIComponent(
        url.pathname.slice(
          "/api/scrapbook/entries/".length,
          -"/sources/selection".length,
        ),
      );
      try {
        const body = await readBody(req);
        const entry = setScrapbookSourceSelection(
          entryId,
          body?.selectedSourceIds,
        );
        const job = startScrapbookSummaryJob(entryId);
        jsonResponse(res, { ok: true, entry, job });
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to update sources",
          },
          400,
        );
      }
      return;
    }
    if (
      req.method === "DELETE" &&
      /^\/api\/scrapbook\/entries\/[^/]+\/sources\/[^/]+$/.test(url.pathname)
    ) {
      const match = url.pathname.match(
        /^\/api\/scrapbook\/entries\/([^/]+)\/sources\/([^/]+)$/,
      );
      try {
        const entryId = decodeURIComponent(match[1]);
        const sourceId = decodeURIComponent(match[2]);
        const entry = removeScrapbookSource(entryId, sourceId);
        const job = entry.sources.length
          ? startScrapbookSummaryJob(entryId)
          : null;
        jsonResponse(res, { ok: true, entry, job });
      } catch (error) {
        jsonResponse(
          res,
          { error: true, message: error?.message || "Failed to remove source" },
          400,
        );
      }
      return;
    }
    if (
      req.method === "POST" &&
      /^\/api\/scrapbook\/entries\/[^/]+\/artifacts\/(mindmap|report)$/.test(
        url.pathname,
      )
    ) {
      const match = url.pathname.match(
        /^\/api\/scrapbook\/entries\/([^/]+)\/artifacts\/(mindmap|report)$/,
      );
      try {
        const result = await generateScrapbookArtifact(
          decodeURIComponent(match[1]),
          match[2],
        );
        jsonResponse(res, { ok: true, ...result });
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to generate artifact",
          },
          400,
        );
      }
      return;
    }
    if (
      req.method === "GET" &&
      url.pathname.startsWith("/api/scrapbook/entries/")
    ) {
      const askSuffix = "/ask-payload";
      const summarizeSuffix = "/summarize";
      if (
        url.pathname.endsWith(askSuffix) ||
        url.pathname.endsWith(summarizeSuffix)
      ) {
        // handled below
      } else {
        const entryId = decodeURIComponent(
          url.pathname.slice("/api/scrapbook/entries/".length),
        );
        const entry = getScrapbookEntryForApi(entryId);
        if (!entry)
          jsonResponse(
            res,
            { error: true, message: "Scrapbook entry not found" },
            404,
          );
        else jsonResponse(res, { ok: true, entry });
        return;
      }
    }
    if (
      req.method === "DELETE" &&
      url.pathname.startsWith("/api/scrapbook/entries/")
    ) {
      const entryId = decodeURIComponent(
        url.pathname.slice("/api/scrapbook/entries/".length),
      );
      const result = deleteScrapbookEntryForApi(entryId);
      if (!result.ok)
        jsonResponse(
          res,
          { error: true, message: "Scrapbook entry not found" },
          404,
        );
      else jsonResponse(res, result);
      return;
    }
    if (
      req.method === "POST" &&
      url.pathname.startsWith("/api/scrapbook/entries/") &&
      url.pathname.endsWith("/summarize")
    ) {
      const entryId = decodeURIComponent(
        url.pathname.slice(
          "/api/scrapbook/entries/".length,
          -"/summarize".length,
        ),
      );
      try {
        jsonResponse(res, { ok: true, job: startScrapbookSummaryJob(entryId) });
      } catch (error) {
        jsonResponse(
          res,
          {
            error: true,
            message: error?.message || "Failed to summarize scrapbook entry",
          },
          400,
        );
      }
      return;
    }
    if (
      req.method === "POST" &&
      url.pathname.startsWith("/api/scrapbook/entries/") &&
      url.pathname.endsWith("/ask-payload")
    ) {
      const entryId = decodeURIComponent(
        url.pathname.slice(
          "/api/scrapbook/entries/".length,
          -"/ask-payload".length,
        ),
      );
      try {
        jsonResponse(res, {
          ok: true,
          payload: buildScrapbookAskPayload(entryId),
        });
      } catch (error) {
        const status = error?.code === "SCRAPBOOK_SUMMARY_IN_PROGRESS" ? 409 : 400;
        jsonResponse(
          res,
          {
            error: true,
            code: error?.code || "SCRAPBOOK_ASK_FAILED",
            message: error?.message || "Failed to prepare scrapbook payload",
          },
          status,
        );
      }
      return;
    }
    if (
      req.method === "GET" &&
      url.pathname.startsWith("/api/scrapbook/summary-jobs/") &&
      url.pathname.endsWith("/stream")
    ) {
      const jobId = decodeURIComponent(
        url.pathname.slice(
          "/api/scrapbook/summary-jobs/".length,
          -"/stream".length,
        ),
      );
      const job = getScrapbookSummaryJobForApi(jobId);
      if (!job)
        jsonResponse(
          res,
          { error: true, message: "Scrapbook summary job not found" },
          404,
        );
      else subscribeScrapbookSummaryJob(jobId, res);
      return;
    }
    if (
      req.method === "GET" &&
      url.pathname.startsWith("/api/scrapbook/summary-jobs/")
    ) {
      const jobId = decodeURIComponent(
        url.pathname.slice("/api/scrapbook/summary-jobs/".length),
      );
      const job = getScrapbookSummaryJobForApi(jobId);
      if (!job)
        jsonResponse(
          res,
          { error: true, message: "Scrapbook summary job not found" },
          404,
        );
      else jsonResponse(res, { ok: true, job });
      return;
    }

    // ── Skills management ──


    if (
      req.method === "GET" &&
      url.pathname.startsWith("/api/skills/") &&
      url.pathname.endsWith("/content")
    ) {
      const name = decodeURIComponent(
        url.pathname.slice("/api/skills/".length, -"/content".length),
      );
      try {
        const entries = await listSkillEntries({
          scope: "all",
          cwd: currentProjectDir,
        });
        const skill = entries.find((s) => s.name === name);
        if (!skill) {
          jsonResponse(res, { error: true, message: "Skill not found" }, 404);
          return;
        }
        const content = await fs.readFile(skill.path, "utf8");
        jsonResponse(res, { name: skill.name, content });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;
    }





    if (
      req.method === "PUT" &&
      url.pathname.startsWith("/api/skills/") &&
      url.pathname.endsWith("/content")
    ) {
      const name = decodeURIComponent(
        url.pathname.slice("/api/skills/".length, -"/content".length),
      );
      const { content } = await readBody(req);
      if (!content) {
        jsonResponse(res, { error: true, message: "Missing content" }, 400);
        return;
      }
      try {
        const entries = await listSkillEntries({
          scope: "all",
          cwd: currentProjectDir,
        });
        const skill = entries.find((s) => s.name === name);
        if (!skill) {
          jsonResponse(res, { error: true, message: "Skill not found" }, 404);
          return;
        }
        if (skill.scope === "builtin") {
          jsonResponse(
            res,
            { error: true, message: "Cannot edit builtin skill" },
            403,
          );
          return;
        }
        if (canUpdateSkillPackage(skill)) {
          jsonResponse(
            res,
            {
              error: true,
              message: "Cannot edit remote package skill content",
            },
            403,
          );
          return;
        }
        await fs.writeFile(skill.path, content, "utf8");
        const markdownPatch = metadataPatchFromSkillMarkdown(content);
        if (Object.keys(markdownPatch).length > 0) {
          await upsertSkillRegistryEntry(undefined, {
            name,
            ...(markdownPatch.description !== undefined
              ? { description: markdownPatch.description }
              : {}),
            ...(markdownPatch.enabled !== undefined
              ? { enabled: markdownPatch.enabled }
              : {}),
            sha256: await computeFileSha256(skill.path),
          });
          await upsertSkillCatalogMetadata(getSkillsDir(), name, markdownPatch);
        } else {
          await upsertSkillRegistryEntry(undefined, {
            name,
            sha256: await computeFileSha256(skill.path),
          });
        }
        await bridge.reloadConfig();
        await bridge.reloadCommandsAndSkills();
        jsonResponse(res, { ok: true });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;
    }
    if (req.method === "DELETE" && url.pathname.startsWith("/api/skills/")) {
      const name = decodeURIComponent(
        url.pathname.slice("/api/skills/".length),
      );
      try {
        const entries = await listSkillEntries({
          scope: "all",
          cwd: currentProjectDir,
        });
        const skill = entries.find((s) => s.name === name);
        if (!skill) {
          jsonResponse(res, { error: true, message: "Skill not found" }, 404);
          return;
        }
        if (skill.scope === "builtin") {
          jsonResponse(
            res,
            { error: true, message: "Cannot delete builtin skill" },
            403,
          );
          return;
        }
        await fs.rm(path.join(getSkillsDir(), name), {
          recursive: true,
          force: true,
        });
        const registry = await readSkillRegistry();
        registry.skills = (registry.skills || []).filter(
          (s) => s.name !== name,
        );
        await writeSkillRegistry(undefined, registry);
        await deleteSkillCatalogMetadata(getSkillsDir(), name);
        const config = await loadConfig();
        if (config.skills?.enabled) delete config.skills.enabled[name];
        if (config.skills?.contexts) delete config.skills.contexts[name];
        await saveConfig(config);
        await bridge.reloadConfig();
        await bridge.reloadCommandsAndSkills();
        jsonResponse(res, { ok: true });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;
    }
    if (
      req.method === "PUT" &&
      url.pathname.startsWith("/api/skills/") &&
      url.pathname.endsWith("/metadata")
    ) {
      const name = decodeURIComponent(
        url.pathname.slice("/api/skills/".length, -"/metadata".length),
      );
      const body = await readBody(req);
      try {
        const entries = await listSkillEntries({
          scope: "all",
          cwd: currentProjectDir,
        });
        const skill = entries.find((s) => s.name === name);
        if (!skill) {
          jsonResponse(res, { error: true, message: "Skill not found" }, 404);
          return;
        }
        const routingLocked =
          canUpdateSkillPackage(skill) && skill.routingAuthorLocked === true;
        const requestedPatch = normalizeSkillMetadataPatch(body || {});
        if (routingLocked) {
          const blocked = Object.keys(requestedPatch).filter((key) =>
            AUTHOR_LOCKED_ROUTING_KEYS.has(key),
          );
          if (blocked.length > 0) {
            jsonResponse(
              res,
              {
                error: true,
                message:
                  "Remote skill routing is locked to the package author frontmatter",
              },
              403,
            );
            return;
          }
        }
        const normalizedPatch = requestedPatch;
        const contexts = normalizedPatch.contexts;
        const metadataPatch = { ...normalizedPatch };
        delete metadataPatch.contexts;
        let metadata = metadataPatch;
        if (
          skill.scope === "builtin" &&
          Object.keys(metadataPatch).some(key => !["mode", "triggers", "priority", "userInvocable"].includes(key))
        ) {
          jsonResponse(
            res,
            { error: true, message: "Cannot edit builtin skill metadata" },
            403,
          );
          return;
        }
        if (skill.scope !== "builtin") {
          await upsertSkillRegistryEntry(undefined, {
            name,
            ...(metadataPatch.description !== undefined
              ? { description: metadataPatch.description }
              : {}),
            ...(metadataPatch.enabled !== undefined
              ? { enabled: metadataPatch.enabled }
              : {}),
          });
          metadata = await upsertSkillCatalogMetadata(
            getSkillsDir(),
            name,
            body || {},
          );
        }
        if (
          skill.scope !== "builtin" &&
          Object.keys(metadataPatch).length > 0
        ) {
          const skillPath = path.join(getSkillsDir(), name, "SKILL.md");
          const currentContent = await fs.readFile(skillPath, "utf8");
          const nextContent = patchSkillMarkdownMetadata(
            currentContent,
            metadataPatch,
            name,
          );
          if (nextContent !== currentContent) {
            await fs.writeFile(skillPath, nextContent, "utf8");
          }
          await upsertSkillRegistryEntry(undefined, {
            name,
            sha256: await computeFileSha256(skillPath),
          });
        }
        if (skill.scope !== "builtin" && body?.enabled !== undefined) {
          const config = await loadConfig();
          config.skills = config.skills || {};
          config.skills.enabled = config.skills.enabled || {};
          config.skills.enabled[name] = body.enabled !== false;
          await saveConfig(config);
          const registry = await readSkillRegistry();
          const idx = registry.skills.findIndex((s) => s.name === name);
          if (idx !== -1) {
            registry.skills[idx].enabled = body.enabled !== false;
            await writeSkillRegistry(undefined, registry);
          }
        }
        const builtinRoute = skill.scope === "builtin" && Object.keys(metadataPatch).length > 0;
        if (contexts || builtinRoute) {
          const config = await loadConfig();
          config.skills ??= {};
          if (contexts) {
            config.skills.contexts ??= {};
            config.skills.contexts[name] = contexts;
          }
          if (builtinRoute) {
            const routes = config.skills.builtinRouting ??= {};
            metadata = { ...routes[name], ...metadataPatch };
            if (metadata.mode === "manual") metadata.userInvocable = true;
            routes[name] = metadata;
          }
          await saveConfig(config);
        }
        await bridge.reloadConfig();
        await bridge.reloadCommandsAndSkills();
        jsonResponse(res, { ok: true, name, metadata });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;
    }
    if (
      req.method === "POST" &&
      url.pathname.startsWith("/api/skills/") &&
      url.pathname.endsWith("/toggle")
    ) {
      const name = decodeURIComponent(
        url.pathname.slice("/api/skills/".length, -"/toggle".length),
      );
      const { enabled } = await readBody(req);
      try {
        const entries = await listSkillEntries({
          scope: "all",
          cwd: currentProjectDir,
        });
        const skill = entries.find((s) => s.name === name);
        if (!skill) {
          jsonResponse(res, { error: true, message: "Skill not found" }, 404);
          return;
        }
        const config = await loadConfig();
        config.skills = config.skills || {};
        config.skills.enabled = config.skills.enabled || {};
        config.skills.enabled[name] = !!enabled;
        await saveConfig(config);
        const registry = await readSkillRegistry();
        const idx = registry.skills.findIndex((s) => s.name === name);
        if (idx !== -1) {
          registry.skills[idx].enabled = !!enabled;
          await writeSkillRegistry(undefined, registry);
        }
        await bridge.reloadConfig();
        await bridge.reloadCommandsAndSkills();
        jsonResponse(res, { ok: true });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;
    }






    if (
      req.method === "GET" &&
      url.pathname.startsWith("/api/skills/") &&
      url.pathname.endsWith("/hooks")
    ) {
      const name = decodeURIComponent(
        url.pathname.slice("/api/skills/".length, -"/hooks".length),
      );
      try {
        const entries = await listSkillEntries({
          scope: "all",
          cwd: currentProjectDir,
        });
        const skill = entries.find((s) => s.name === name);
        if (!skill) {
          jsonResponse(res, { error: true, message: "Skill not found" }, 404);
          return;
        }
        const skillRoot = path.dirname(skill.path);
        const discovered = await discoverSkillHooks({ skillRoot });
        const editableHooks = await readHooksJsonRaw(
          path.join(skillRoot, "hooks", "hooks.json"),
        );
        jsonResponse(res, {
          name,
          hooks:
            Object.keys(editableHooks).length > 0
              ? editableHooks
              : discovered.hooks,
          provenance: discovered.provenance,
          disableModelInvocation: discovered.disableModelInvocation === true,
        });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;
    }
    if (
      req.method === "PUT" &&
      url.pathname.startsWith("/api/skills/") &&
      url.pathname.endsWith("/hooks")
    ) {
      const name = decodeURIComponent(
        url.pathname.slice("/api/skills/".length, -"/hooks".length),
      );
      const { hooks } = await readBody(req);
      try {
        const entries = await listSkillEntries({
          scope: "all",
          cwd: currentProjectDir,
        });
        const skill = entries.find((s) => s.name === name);
        if (!skill) {
          jsonResponse(res, { error: true, message: "Skill not found" }, 404);
          return;
        }
        if (skill.scope === "builtin") {
          jsonResponse(
            res,
            { error: true, message: "Cannot edit builtin skill" },
            403,
          );
          return;
        }
        const skillRoot = path.dirname(skill.path);
        const normalizedHooks = await writeSkillHooksJson(
          skillRoot,
          hooks || {},
        );
        await bridge.reloadConfig();
        await bridge.reloadCommandsAndSkills();
        jsonResponse(res, { ok: true, name, hooks: normalizedHooks });
      } catch (err) {
        jsonResponse(res, { error: true, message: err.message }, 500);
      }
      return;
    }

    // ── Souls management ──

    if (
      req.method === "GET" &&
      url.pathname.startsWith("/api/souls/") &&
      url.pathname.endsWith("/content")
    ) {
      const sname = decodeSoulName(
        url.pathname.slice("/api/souls/".length, -"/content".length),
      );
      try {
        jsonResponse(res, await readSoulContent(sname, {
          preferCategory: url.searchParams.get("category") || "",
        }));
      } catch (err) {
        soulErrorResponse(res, err);
      }
      return;
    }

    if (
      req.method === "PUT" &&
      url.pathname.startsWith("/api/souls/") &&
      url.pathname.endsWith("/content")
    ) {
      const sname = decodeSoulName(
        url.pathname.slice("/api/souls/".length, -"/content".length),
      );
      const { content: soulContent } = await readBody(req);
      try {
        jsonResponse(res, await updateSoulContent(sname, soulContent));
      } catch (err) {
        soulErrorResponse(res, err);
      }
      return;
    }
    if (req.method === "DELETE" && url.pathname.startsWith("/api/souls/")) {
      const sname = decodeSoulName(
        url.pathname.slice("/api/souls/".length),
      );
      try {
        await deleteSoul(sname);
        const config = await loadConfig();
        config.soul = config.soul || {};
        if (
          soulNameEquals(config.soul.coding, sname) ||
          soulNameEquals(config.soul.preset, sname)
        ) {
          config.soul.coding = "Default";
        }
        if (soulNameEquals(config.soul.daily, sname)) {
          config.soul.daily = "Default";
        }
        await saveConfig(config);
        await pool.reloadConfig();
        jsonResponse(res, { ok: true });
      } catch (err) {
        soulErrorResponse(res, err);
      }
      return;
    }


    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  };

  const app = new Hono();
  app.all("*", async (context) => {
    await handleRequest(context.env.incoming, context.env.outgoing);
    return new Response(null, {
      headers: { "x-hono-already-sent": "true" },
    });
  });
  const server = serve(
    { fetch: app.fetch, port: args.port, hostname: args.host, overrideGlobalObjects: false },
    () => {
    const startup = formatWebStartupBanner({
      host: args.host,
      port: args.port,
      projectDir: currentProjectDir,
      tokenPath: webSecurity.tokenPath,
      token: "",
      skipLoginInstructions: true,
      allowedHosts: args.allowedHosts,
    });
    console.log(startup.text);
    if (!process.env.CODEMINI_DEV_ORIGIN) {
      console.log(webSecurity.loginInstructions(startup.origins) + "\n");
    }
    process.send?.({ type: "web:ready", tokenPath: webSecurity.tokenPath });
    // Skip auto-open on non-loopback binds; xdg-open would fail or be useless on a headless server.
    if (!args.open || !startup.shouldAutoOpen) return;
    const openCmd =
      process.platform === "darwin"
        ? "open"
        : process.platform === "win32"
          ? "start"
          : "xdg-open";
    import("node:child_process").then(({ exec }) => {
      exec(`${openCmd} ${startup.openUrl}`, (err) => {
        if (err) console.log("  Could not auto-open browser.");
      });
    });
    },
  );

  const cleanup = createServerCleanup({
    runtimeEvictionTimer,
    disposeTerminals,
    pool,
    runtimeStatusStore,
    server,
  });
  server.once('close', scheduledNotifier.stop);
  server.once('close', unsubscribeAgentTerminals);
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
}

const isDirectRun = process.argv[1]
  ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;

if (isDirectRun) {
  main().catch((err) => {
    console.error("Failed to start:", err);
    process.exit(1);
  });
}
