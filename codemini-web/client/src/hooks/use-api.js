const JSON_HEADERS = { 'Content-Type': 'application/json' };

export async function fetchScheduledTasks(taskId = '') {
  const query = taskId ? `?taskId=${encodeURIComponent(taskId)}` : '';
  return readJsonOrThrow(await api(`/api/scheduled-tasks${query}`));
}

export async function saveScheduledTask(task, id = '') {
  return readJsonOrThrow(await api(`/api/scheduled-tasks${id ? `/${encodeURIComponent(id)}` : ''}`, {
    method: id ? 'PUT' : 'POST', headers: JSON_HEADERS, body: JSON.stringify(task),
  }));
}

export async function deleteScheduledTask(id) {
  return readJsonOrThrow(await api(`/api/scheduled-tasks/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}

export async function runScheduledTask(id) {
  return readJsonOrThrow(await api(`/api/scheduled-tasks/${encodeURIComponent(id)}/run`, { method: 'POST' }));
}

export async function startScheduledWorker() {
  return readJsonOrThrow(await api('/api/scheduled-tasks/worker/start', { method: 'POST' }));
}

async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  if (res.status === 401 && typeof window !== 'undefined' && window.location.pathname !== '/login') {
    window.location.replace('/login');
  }
  return res;
}

async function readJsonResponse(res) {
  const text = await res.text();
  if (!text) {
    return res.ok ? {} : { error: true, message: `Request failed (${res.status})` };
  }
  try {
    return JSON.parse(text);
  } catch {
    return {
      error: true,
      message: text.trim() || `Request failed (${res.status})`,
    };
  }
}

async function readJsonOrThrow(res) {
  const data = await readJsonResponse(res);
  if (!res.ok || data?.error === true) {
    const error = new Error(
      String(data?.message || data?.error || `Request failed (${res.status})`),
    );
    if (data?.code) error.code = data.code;
    throw error;
  }
  return data;
}

export async function fetchEmbed(url) {
  const target = String(url || '').trim();
  if (!target) return { error: true, message: 'Missing url' };
  const res = await api(`/api/embed?url=${encodeURIComponent(target)}`);
  return res.json();
}

export async function fetchVersion() {
  const res = await api('/api/version');
  return res.json();
}

export async function runUpdate() {
  const res = await api('/api/update', { method: 'POST' });
  return res.json();
}

function withSessionQuery(path, sessionId) {
  const params = new URLSearchParams({ sessionId });
  return `${path}?${params.toString()}`;
}

export async function fetchActivity(signal) {
  return readJsonOrThrow(await api('/api/activity', { signal }));
}

export async function fetchRuntimeSessions() {
  const res = await api('/api/runtime/sessions');
  return res.json();
}

export async function fetchTokenActivity(signal, { year, month } = {}) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const params = new URLSearchParams({ timeZone });
  if (year) params.set('year', String(year));
  if (month) params.set('month', String(month));
  const res = await api(`/api/usage/activity?${params}`, { signal });
  return readJsonOrThrow(res);
}

export async function fetchSessionTokenUsage(sessionId, signal) {
  const res = await api(`/api/usage/session?${new URLSearchParams({ sessionId })}`, { signal });
  return readJsonOrThrow(res);
}

export async function fetchState(sessionId) {
  const res = await api(withSessionQuery('/api/state', sessionId));
  return res.json();
}

export async function fetchStartupEvents(sessionId) {
  const res = await api(withSessionQuery('/api/startup-events', sessionId));
  return res.json();
}

export async function fetchHistory(sessionId) {
  const res = await api(withSessionQuery('/api/history', sessionId));
  return res.json();
}

export async function fetchSessions(limit = 200) {
  const params = new URLSearchParams();
  const numericLimit = Number(limit);
  if (Number.isFinite(numericLimit) && numericLimit > 0) params.set('limit', String(Math.round(numericLimit)));
  const res = await api(params.size ? `/api/sessions?${params.toString()}` : '/api/sessions');
  return res.json();
}

export async function fetchSessionSidebar() {
  return readJsonOrThrow(await api('/api/sessions/sidebar'));
}

export async function setupWindowsSandbox() {
  return readJsonOrThrow(await api('/api/sandbox/windows/setup', { method: 'POST' }));
}

export async function fetchSessionPage(groupKey, cursor) {
  const params = new URLSearchParams({ groupKey });
  if (cursor) params.set('cursor', cursor);
  return readJsonOrThrow(await api(`/api/sessions/page?${params}`));
}

export async function fetchSidebarSessionSearch(query, cursor, signal) {
  const params = new URLSearchParams({ q: query });
  if (cursor) params.set('cursor', cursor);
  return readJsonOrThrow(await api(`/api/sessions/search?${params}`, { signal }));
}

export async function fetchSessionMessages(sessionId) {
  const res = await api(withSessionQuery('/api/session/messages', sessionId));
  return res.json();
}

export async function fetchSessionUiMessages(sessionId) {
  const res = await api(withSessionQuery('/api/session/ui-messages', sessionId));
  return res.json();
}

export async function fetchSpecs(sessionId) {
  const res = await api(withSessionQuery('/api/specs', sessionId));
  return res.json();
}

export async function openSpecReview(sessionId, path) {
  const res = await api('/api/specs/open', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, path })
  });
  return res.json();
}

export async function submitLine(sessionId, line, options = {}) {
  const res = await api('/api/submit', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      sessionId,
      line,
      ...(Array.isArray(options.attachmentIds) && options.attachmentIds.length
        ? { attachmentIds: options.attachmentIds }
        : {})
    })
  });
  return res;
}

export async function submitMessage(sessionId, body = {}) {
  return api('/api/chat/message', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, ...body })
  });
}

export async function fetchVisualFeedbackStatus(sessionId, options = {}) {
  const params = new URLSearchParams({ sessionId: sessionId || '' });
  if (options.locale) params.set('locale', options.locale);
  return readJsonOrThrow(await api(`/api/visual-feedback/status?${params}`));
}

export async function openVisualFeedback(sessionId, options = {}) {
  return readJsonOrThrow(await api('/api/visual-feedback/open', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, ...options }),
  }));
}

export async function closeVisualFeedback(sessionId, options = {}) {
  return readJsonOrThrow(await api('/api/visual-feedback/close', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, ...options }),
  }));
}

export async function controlGoal(sessionId, action, id, options) {
  return readJsonOrThrow(await api('/api/chat/goal/control', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, action, id, ...options }),
  }));
}

export async function drainCrewPendingWakes(sessionId) {
  const res = await api('/api/chat/crew-wakes/drain', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId })
  });
  return readJsonResponse(res);
}

export async function submitChatAction(sessionId, name, payload = {}) {
  const res = await api('/api/chat/action', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, name, payload })
  });
  return res.json();
}

export async function uploadAttachments(sessionId, files = []) {
  const form = new FormData();
  for (const file of files) {
    form.append('files', file);
  }
  const res = await api(withSessionQuery('/api/attachments', sessionId), {
    method: 'POST',
    body: form
  });
  return res.json();
}

export async function abortRequest(sessionId, { continueInPlace } = {}) {
  const res = await api('/api/abort', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      sessionId,
      ...(continueInPlace ? { continueInPlace: true } : {}),
    })
  });
  if (res.ok) return;

  let message = '';
  try {
    const body = await res.clone().json();
    message = String(body?.message || body?.error || '').trim();
  } catch {
    try {
      message = String(await res.text()).trim();
    } catch {}
  }
  throw new Error(message || `Abort request failed (${res.status})`);
}

export async function setExecutionMode(sessionId, mode) {
  const res = await api('/api/execution-mode', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, mode })
  });
  return res.json();
}

export async function setCrewMode(sessionId, active) {
  const res = await api('/api/crew-mode', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, active: !!active })
  });
  return readJsonResponse(res);
}

export async function setApprovalMode(sessionId, mode) {
  const res = await api('/api/approval-mode', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, mode })
  });
  return res.json();
}

export async function setSandboxMode(sessionId, mode) {
  const res = await api('/api/sandbox-mode', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, mode })
  });
  return res.json();
}

export async function updatePendingReflect(sessionId, draft) {
  const res = await api('/api/pending-reflect', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, ...(draft || {}) })
  });
  return res.json();
}

export async function updatePendingSpec(sessionId, spec) {
  const res = await api('/api/pending-spec', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, ...(spec || {}) })
  });
  return res.json();
}

export async function deletePendingSpec(sessionId) {
  const res = await api(withSessionQuery('/api/pending-spec', sessionId), { method: 'DELETE' });
  return res.json();
}

export async function submitApproval(sessionId, id, approved) {
  await api('/api/approval', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, id, approved })
  });
}

export async function submitUserInput(sessionId, id, response = {}) {
  const res = await api('/api/user-input', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, id, ...response })
  });
  return readJsonResponse(res);
}

export async function cancelCrewWorker(sessionId, workerId) {
  const res = await api('/api/crew-cancel', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, workerId }),
  });
  return res.json().catch(() => ({}));
}

export async function switchSession(sessionId) {
  const res = await api('/api/sessions/switch', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId })
  });
  return res.json();
}

export async function deleteSession(sessionId) {
  const res = await api(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  return res.json();
}

export async function regenerateSessionTitle(sessionId) {
  const res = await api(`/api/sessions/${encodeURIComponent(sessionId)}/title/regenerate`, {
    method: 'POST'
  });
  return res.json();
}

export async function renameSessionTitle(sessionId, title) {
  const res = await api(`/api/sessions/${encodeURIComponent(sessionId)}/title`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ title })
  });
  return res.json();
}

export async function newSession(projectDir) {
  const res = await api('/api/sessions/new', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ projectDir })
  });
  return res.json();
}

export async function forkSession(sessionId, messageId, title) {
  const res = await api('/api/sessions/fork', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, messageId, title })
  });
  return res.json();
}

export async function fetchConfig() {
  const res = await api('/api/config');
  return res.json();
}

export async function fetchConfigStatus() {
  const res = await api('/api/config/status');
  return res.json();
}

export async function fetchWindowsSandboxPowerShellVersions(signal) {
  const res = await api('/api/sandbox/windows/powershell', { signal });
  return (await readJsonOrThrow(res)).versions;
}

export async function fetchExternalDirectoryGrants(sessionId) {
  const query = new URLSearchParams({ sessionId });
  const res = await api(`/api/permissions/external-directories?${query}`);
  return readJsonResponse(res);
}

export async function addExternalDirectoryGrant(sessionId, target) {
  const res = await api('/api/permissions/external-directories', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, path: target }),
  });
  return readJsonResponse(res);
}

export async function deleteExternalDirectoryGrant(sessionId, target) {
  const res = await api('/api/permissions/external-directories', {
    method: 'DELETE',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, path: target }),
  });
  return readJsonResponse(res);
}

export async function fetchStorageInfo() {
  const res = await api('/api/storage');
  return readJsonResponse(res);
}

export async function openStorageFolder(target) {
  const res = await api('/api/storage/open', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ target }),
  });
  return readJsonResponse(res);
}

export async function setConfig(key, value) {
  const res = await api('/api/config/set', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ key, value })
  });
  const result = await res.json().catch(() => ({}));
  if (result?.error) {
    throw new Error(result.message || `Failed to save config: ${key}`);
  }
  return result;
}

export async function setRuntimeReasoning(sessionId, purpose, effort) {
  return readJsonOrThrow(await api('/api/runtime/reasoning', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, purpose, effort }),
  }));
}

export async function testSavedConnection(profileId) {
  return readJsonOrThrow(await api('/api/config/test-connection', {
    method: 'POST',
    ...(profileId ? { headers: JSON_HEADERS, body: JSON.stringify({ profileId }) } : {}),
  }));
}

export async function setModelProfiles(value) {
  return readJsonOrThrow(await api('/api/config/model-profiles', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(value),
  }));
}

export async function setModelConnection(values) {
  return readJsonOrThrow(await api('/api/config/model-connection', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(values),
  }));
}

export async function fetchWebuiActiveProjects() {
  const res = await api('/api/webui/active-projects');
  return res.json();
}

export async function patchWebuiActiveProject(action, projectDir) {
  const res = await api('/api/webui/active-projects', {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ action, projectDir })
  });
  return res.json();
}

export async function replaceWebuiActiveProjects(active) {
  const res = await api('/api/webui/active-projects', {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ active })
  });
  return res.json();
}

// ── MCP ──
export async function fetchMcpServers() {
  const res = await api('/api/mcp/servers');
  return readJsonResponse(res);
}

export async function testMcpServer(server) {
  const res = await api('/api/mcp/servers/test', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ server })
  });
  return readJsonResponse(res);
}

export async function saveMcpServer(server, originalId = '') {
  const res = await api('/api/mcp/servers', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ server, originalId })
  });
  return readJsonResponse(res);
}

export async function deleteMcpServer(id) {
  const res = await api(`/api/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return readJsonResponse(res);
}

export async function fetchProject() {
  const res = await api('/api/project');
  return res.json();
}

export async function fetchGitInfo(sessionId) {
  const path = sessionId ? withSessionQuery('/api/git', sessionId) : '/api/git';
  const res = await api(path);
  return res.json();
}

export async function fetchGitDiff(sessionId, { base, includeWorking, signal } = {}) {
  const query = new URLSearchParams();
  if (sessionId) query.set('sessionId', sessionId);
  if (base) query.set('base', base);
  else query.set('split', '1');
  if (includeWorking) query.set('working', '1');
  const res = await api('/api/git-diff?' + query, { signal });
  if (!res.ok) throw new Error(res.statusText);
  return res.json();
}

export async function generateGitMessage(sessionId, stagedVersion, signal) {
  return readJsonOrThrow(await api('/api/git/commit-message', {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ sessionId, stagedVersion }), signal,
  }));
}

export async function gitAction(sessionId, version, params) {
  return readJsonOrThrow(await api('/api/git/action', {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...params, sessionId, version }),
  }));
}

export async function undoSessionChange(sessionId, id) {
  const res = await api(withSessionQuery(`/api/session-changes/${encodeURIComponent(id)}/undo`, sessionId), { method: 'POST' });
  return res.json();
}

export async function fetchSessionChanges(sessionId) {
  const res = await api(withSessionQuery('/api/session-changes', sessionId));
  return res.json();
}

export async function fetchSessionChangePatch(sessionId, id) {
  const res = await api(
    withSessionQuery(`/api/session-changes/${encodeURIComponent(id)}/patch`, sessionId),
  );
  return res.json();
}

export async function undoSessionChanges(sessionId, ids) {
  const res = await api('/api/session-changes/undo', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, ids })
  });
  return res.json();
}

export async function fetchGitBatch(dirs, { includeWorktrees = true } = {}) {
  const res = await api('/api/git-batch', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ dirs, includeWorktrees: includeWorktrees !== false })
  });
  return res.json();
}

export async function createGitWorktree({ projectDir, name, baseRef = '' }) {
  return readJsonOrThrow(await api('/api/git/worktrees', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ projectDir, name, baseRef }),
  }));
}

export async function fetchGitBranches(projectDir) {
  const qs = new URLSearchParams({ projectDir: String(projectDir || '') });
  return readJsonOrThrow(await api(`/api/git/branches?${qs.toString()}`));
}

export async function removeGitWorktree({
  projectDir,
  worktreePath,
  force = false,
  deleteBranch = false,
}) {
  const res = await api('/api/git/worktrees', {
    method: 'DELETE',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      projectDir,
      worktreePath,
      force: Boolean(force),
      deleteBranch: Boolean(deleteBranch),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    const err = new Error(data?.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.dirty = Boolean(data?.dirty);
    throw err;
  }
  return data;
}

export async function openProject(path, { newSession = false, activateProject = true } = {}) {
  const res = await api('/api/project/open', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      path,
      newSession: Boolean(newSession),
      activateProject: activateProject !== false,
    })
  });
  return res.json();
}

export async function browseDir(dir) {
  const res = await api('/api/project/browse', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ dir })
  });
  return res.json();
}

export async function createProjectFolder(dir, name) {
  const res = await api('/api/project/folders', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ dir, name }),
  });
  const result = await readJsonResponse(res);
  if (!res.ok || result.error) {
    throw Object.assign(new Error(result.message || 'Could not create folder'), { code: result.code });
  }
  return result.folder;
}

// ── Skills ──
function appendProjectDirs(params, projectDirs = []) {
  const dirs = Array.isArray(projectDirs)
    ? projectDirs.map((item) => String(item || '').trim()).filter(Boolean)
    : [];
  if (dirs.length > 0) params.set('projects', JSON.stringify(dirs));
}

function withProjectDirQuery(path, projectDir) {
  const dir = String(projectDir || '').trim();
  if (!dir) return path;
  const params = new URLSearchParams({ projectDir: dir });
  return `${path}?${params.toString()}`;
}

export async function fetchSkills() {
  const res = await api('/api/skills');
  return res.json();
}

export async function fetchCommands(sessionId) {
  const params = new URLSearchParams();
  if (sessionId) params.set('sessionId', sessionId);
  const suffix = params.toString();
  const res = await api(`/api/commands${suffix ? `?${suffix}` : ''}`);
  return readJsonResponse(res);
}

export async function fetchSkillIndex(projectDir) {
  const res = await api(withProjectDirQuery('/api/skills/index', projectDir));
  return readJsonResponse(res);
}

export async function fetchSkillContent(name) {
  const res = await api(`/api/skills/${encodeURIComponent(name)}/content`);
  return readJsonResponse(res);
}

export async function createSkill({ name, description, content, contexts }) {
  const res = await api('/api/skills/create', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ name, description, content, contexts })
  });
  return readJsonResponse(res);
}

export async function pickSkillFolder({ title = '' } = {}) {
  return readJsonOrThrow(await api('/api/skills/pick-folder', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ title }),
  }));
}

export async function stageSkillFolder(files) {
  return readJsonOrThrow(await api('/api/skills/stage-folder', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ files }),
  }));
}

export async function previewSkillSource(source) {
  const res = await api('/api/skills/preview', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ source })
  });
  return readJsonResponse(res);
}

export async function installSkill({ source, contexts, includeHooks = false, skillNames = null }) {
  const res = await api('/api/skills/install', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ source, contexts, includeHooks, skillNames })
  });
  return readJsonResponse(res);
}

export async function previewSkillPackageUpdate({ name }) {
  const res = await api('/api/skills/update/preview', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ name })
  });
  return readJsonResponse(res);
}

export async function updateSkillPackage({
  name,
  skillNames = null,
  includeHooks,
  defaultContexts,
}) {
  const res = await api('/api/skills/update', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ name, skillNames, includeHooks, defaultContexts })
  });
  return readJsonResponse(res);
}

export async function updateSkillContent(name, content) {
  const res = await api(`/api/skills/${encodeURIComponent(name)}/content`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ content })
  });
  return res.json();
}

export async function updateSkillMetadata(name, metadata) {
  const res = await api(`/api/skills/${encodeURIComponent(name)}/metadata`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(metadata || {})
  });
  return res.json();
}

export async function deleteSkill(name) {
  const res = await api(`/api/skills/${encodeURIComponent(name)}`, {
    method: 'DELETE'
  });
  return res.json();
}

export async function toggleSkill(name, enabled) {
  const res = await api(`/api/skills/${encodeURIComponent(name)}/toggle`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ enabled })
  });
  return res.json();
}

export async function fetchSkillHooks(name) {
  const res = await api(`/api/skills/${encodeURIComponent(name)}/hooks`);
  return readJsonResponse(res);
}

export async function updateSkillHooks(name, hooks) {
  const res = await api(`/api/skills/${encodeURIComponent(name)}/hooks`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ hooks })
  });
  return readJsonResponse(res);
}

export async function fetchWorkspaceHooks(scope = 'global') {
  const params = new URLSearchParams({ scope });
  const res = await api(`/api/hooks?${params.toString()}`);
  return readJsonResponse(res);
}

export async function updateWorkspaceHooks(scope = 'global', hooks = {}) {
  const res = await api('/api/hooks', {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ scope, hooks })
  });
  return readJsonResponse(res);
}

export async function fetchHookProfiles() {
  const res = await api('/api/hook-profiles');
  return readJsonResponse(res);
}

export async function createHookProfile(profile) {
  const res = await api('/api/hook-profiles', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(profile || {}),
  });
  return readJsonResponse(res);
}

export async function updateHookProfile(profile) {
  const res = await api('/api/hook-profiles', {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(profile || {}),
  });
  return readJsonResponse(res);
}

export async function deleteHookProfile(profile) {
  const res = await api('/api/hook-profiles', {
    method: 'DELETE',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      id: profile?.id,
      scope: profile?.scope,
      kind: profile?.kind,
      activation: profile?.activation,
      skillName: profile?.skillName,
      projectDir: profile?.projectDir,
    }),
  });
  return readJsonResponse(res);
}

// ── Memory ──
export async function fetchMemories({ scope = 'user', query = '', projectDirs = [] } = {}) {
  const params = new URLSearchParams({ scope });
  if (query.trim()) params.set('q', query.trim());
  appendProjectDirs(params, projectDirs);
  const res = await api(`/api/memory?${params.toString()}`);
  return res.json();
}

export async function forgetMemory(scope, id, projectDir) {
  const params = new URLSearchParams({ scope });
  if (projectDir) params.set('projectDir', projectDir);
  const res = await api(`/api/memory/${encodeURIComponent(id)}?${params.toString()}`, {
    method: 'DELETE'
  });
  return res.json();
}

// ── Scrapbook ──
export async function fetchScrapbookEntries(query = '') {
  const params = new URLSearchParams();
  if (String(query || '').trim()) params.set('q', String(query).trim());
  const queryString = params.toString();
  const res = await api(`/api/scrapbook/entries${queryString ? `?${queryString}` : ''}`);
  return res.json();
}

export async function createManualScrapbookEntry(payload) {
  const res = await api('/api/scrapbook/entries/manual', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload || {}),
  });
  return res.json();
}

export async function createUrlScrapbookEntry(payload) {
  const res = await api('/api/scrapbook/entries/url', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload || {}),
  });
  return res.json();
}

export async function createMultiSourceScrapbookEntry({
  title = '',
  urls = [],
  contentText = '',
  files = [],
} = {}) {
  const form = new FormData();
  form.set('title', title);
  form.set('contentText', contentText);
  for (const url of urls) form.append('urls', url);
  for (const file of files) form.append('files', file);
  const res = await api('/api/scrapbook/entries/notebook', {
    method: 'POST',
    body: form,
  });
  return res.json();
}

export async function createChatAnswerScrapbookEntry(payload) {
  const res = await api('/api/scrapbook/entries/chat-answer', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload || {}),
  });
  return res.json();
}

export async function addScrapbookSource(entryId, payload) {
  const res = await api(`/api/scrapbook/entries/${encodeURIComponent(entryId)}/sources`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload || {}),
  });
  return res.json();
}

export async function uploadScrapbookSources(entryId, files = []) {
  const form = new FormData();
  for (const file of files) form.append('files', file);
  const res = await api(`/api/scrapbook/entries/${encodeURIComponent(entryId)}/sources/upload`, {
    method: 'POST',
    body: form,
  });
  return res.json();
}

export async function setScrapbookSourceSelection(entryId, selectedSourceIds) {
  const res = await api(`/api/scrapbook/entries/${encodeURIComponent(entryId)}/sources/selection`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ selectedSourceIds }),
  });
  return res.json();
}

export async function removeScrapbookSource(entryId, sourceId) {
  const res = await api(
    `/api/scrapbook/entries/${encodeURIComponent(entryId)}/sources/${encodeURIComponent(sourceId)}`,
    { method: 'DELETE' },
  );
  return res.json();
}

export async function generateScrapbookArtifact(entryId, kind) {
  const res = await api(
    `/api/scrapbook/entries/${encodeURIComponent(entryId)}/artifacts/${encodeURIComponent(kind)}`,
    { method: 'POST' },
  );
  return res.json();
}

export async function fetchScrapbookEntry(entryId) {
  const res = await api(`/api/scrapbook/entries/${encodeURIComponent(entryId)}`);
  return res.json();
}

export async function deleteScrapbookEntry(entryId) {
  const res = await api(`/api/scrapbook/entries/${encodeURIComponent(entryId)}`, {
    method: 'DELETE',
  });
  return res.json();
}

export async function summarizeScrapbookEntry(entryId) {
  const res = await api(`/api/scrapbook/entries/${encodeURIComponent(entryId)}/summarize`, {
    method: 'POST',
  });
  return res.json();
}

export async function fetchScrapbookSummaryJob(jobId) {
  const res = await api(`/api/scrapbook/summary-jobs/${encodeURIComponent(jobId)}`);
  return res.json();
}

export function openScrapbookSummaryJobStream(jobId) {
  return new EventSource(`/api/scrapbook/summary-jobs/${encodeURIComponent(jobId)}/stream`);
}

export async function buildScrapbookAskPayload(entryId) {
  const res = await api(`/api/scrapbook/entries/${encodeURIComponent(entryId)}/ask-payload`, {
    method: 'POST',
  });
  return res.json();
}

// ── Deep Research ──
export async function fetchResearchSessions(query = '', { signal } = {}) {
  const q = String(query || '').trim();
  const queryString = q ? `q=${encodeURIComponent(q)}` : '';
  const res = await api(`/api/research/sessions${queryString ? `?${queryString}` : ''}`, { signal });
  return readJsonOrThrow(res);
}

export async function fetchResearchSession(sessionId, { signal } = {}) {
  const res = await api(`/api/research/sessions/${encodeURIComponent(sessionId)}`, { signal });
  return readJsonOrThrow(res);
}

export async function createResearchSession(payload = {}) {
  const res = await api('/api/research/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return readJsonOrThrow(res);
}

export async function updateResearchPlan(sessionId, plan) {
  const res = await api(`/api/research/sessions/${encodeURIComponent(sessionId)}/plan`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ plan }),
  });
  return readJsonOrThrow(res);
}

export async function confirmResearchPlan(sessionId, plan) {
  const res = await api(`/api/research/sessions/${encodeURIComponent(sessionId)}/confirm-plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(plan ? { plan } : {}),
  });
  return readJsonOrThrow(res);
}

export async function startResearchRun(sessionId, payload = {}) {
  const res = await api(`/api/research/sessions/${encodeURIComponent(sessionId)}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return readJsonOrThrow(res);
}

export async function abortResearchRun(sessionId) {
  const res = await api(`/api/research/sessions/${encodeURIComponent(sessionId)}/abort`, {
    method: 'POST',
  });
  return readJsonOrThrow(res);
}

export async function deleteResearchSession(sessionId) {
  const res = await api(`/api/research/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });
  return readJsonOrThrow(res);
}

export function openResearchRunStream(sessionId) {
  return new EventSource(`/api/research/sessions/${encodeURIComponent(sessionId)}/stream`);
}

// ── Souls ──
export async function fetchSouls() {
  const res = await api('/api/souls');
  return res.json();
}

export async function fetchSoulContent(name, category = '') {
  const query = category ? `?category=${encodeURIComponent(category)}` : '';
  const res = await api(`/api/souls/${encodeURIComponent(name)}/content${query}`);
  return res.json();
}

export async function createSoul({ name, content, category = "daily" }) {
  const res = await api('/api/souls/create', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ name, content, category })
  });
  return readJsonOrThrow(res);
}

export async function updateSoulContent(name, content) {
  const res = await api(`/api/souls/${encodeURIComponent(name)}/content`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ content })
  });
  return readJsonOrThrow(res);
}

export async function deleteSoul(name) {
  const res = await api(`/api/souls/${encodeURIComponent(name)}`, {
    method: 'DELETE'
  });
  return readJsonOrThrow(res);
}

export async function activateSoul(name, category) {
  const res = await api('/api/souls/activate', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ name, category })
  });
  return readJsonOrThrow(res);
}

export async function openWorkspaceFile(path, action = 'open') {
  const res = await api('/api/files/open', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ path, action }),
  });
  return readJsonResponse(res);
}

export function openTerminalStream(sessionId, terminalId = '') {
  const params = new URLSearchParams({ sessionId });
  if (terminalId) params.set('terminalId', terminalId);
  return new EventSource(`/api/terminal/stream?${params}`);
}

export async function fetchTerminalSnapshot(sessionId) {
  const res = await api(withSessionQuery('/api/terminal', sessionId));
  return readJsonResponse(res);
}

export async function runTerminalCommand(sessionId, command) {
  const res = await api('/api/terminal/run', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, command }),
  });
  return readJsonResponse(res);
}

export async function resolveTerminalApproval(sessionId, id, approved) {
  const res = await api('/api/terminal/approve', {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, id, approved }),
  });
  return readJsonResponse(res);
}

export async function stopTerminalCommand(sessionId, terminalId = '') {
  const res = await api('/api/terminal/stop', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, terminalId }),
  });
  return readJsonResponse(res);
}

export async function writeTerminalInput(sessionId, data, terminalId = '') {
  const res = await api('/api/terminal/input', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, data, terminalId }),
  });
  return readJsonResponse(res);
}

export async function resizeTerminalSession(sessionId, cols, rows, terminalId = '') {
  const res = await api('/api/terminal/resize', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, cols, rows, terminalId }),
  });
  return readJsonResponse(res);
}

export async function clearTerminalSession(sessionId, terminalId = '') {
  const res = await api('/api/terminal/clear', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, terminalId }),
  });
  return readJsonResponse(res);
}

export async function restartTerminalSession(sessionId, terminalId = '') {
  const res = await api('/api/terminal/restart', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, terminalId }),
  });
  return readJsonResponse(res);
}

export async function closeTerminalSession(sessionId, terminalId) {
  return readJsonOrThrow(await api('/api/terminal/close', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId, terminalId }),
  }));
}

export async function fetchAgentTerminals(sessionId, { id, signal } = {}) {
  const params = new URLSearchParams({ sessionId });
  if (id) params.set('id', id);
  const response = await api(`/api/agent-terminals?${params}`, { signal, cache: 'no-store' });
  if (id && response.status === 404) return { command: null };
  return readJsonOrThrow(response);
}

export async function fetchWorkspaceTree(sessionId, relativePath = '') {
  const params = new URLSearchParams();
  if (sessionId) params.set('sessionId', sessionId);
  const normalized = String(relativePath || '').trim();
  if (normalized) params.set('path', normalized);
  const query = params.toString();
  const res = await api(query ? `/api/workspace/tree?${query}` : '/api/workspace/tree');
  return readJsonResponse(res);
}

export async function searchWorkspaceFiles(sessionId, query = '') {
  const params = new URLSearchParams();
  if (sessionId) params.set('sessionId', sessionId);
  params.set('q', String(query || '').trim());
  const res = await api(`/api/workspace/search?${params.toString()}`);
  return readJsonResponse(res);
}

export async function fetchWorkspacePreview(sessionId, relativePath = '') {
  const params = new URLSearchParams();
  if (sessionId) params.set('sessionId', sessionId);
  params.set('path', String(relativePath || '').trim());
  const res = await api(`/api/workspace/preview?${params.toString()}`);
  return readJsonResponse(res);
}

export function buildHtmlArtifactUrl(sessionId, relativePath, revision = 0) {
  const params = new URLSearchParams();
  if (sessionId) params.set('sessionId', sessionId);
  params.set('path', String(relativePath || '').trim());
  if (revision) params.set('revision', String(revision));
  return `/api/artifacts/html?${params.toString()}`;
}
