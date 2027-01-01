import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  GENERAL_WORKSPACE_KEY,
  VISUAL_FEEDBACK_TAB_ID,
  closeProjectTab,
  closeSessionVisualFeedback,
  createEmptyProjectRail,
  createEmptySessionRail,
  hideSessionAgentTab,
  openProjectTool,
  openSessionVisualFeedback,
  openWorkspacePicker,
  readRailWidth,
  resolveWorkspaceActiveId,
  saveRailWidth,
  selectWorkspaceSurface,
  updateKeyedState,
  workspaceProjectKey,
} from '../codemini-web/client/src/lib/workspace-rail-state.js';

function store() {
  return { projects: {}, sessions: {} };
}

test('workspace width persists per project without storing tabs or opening the rail', () => {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const alpha = workspaceProjectKey({ cwd: '/workspace/a' });
  const beta = workspaceProjectKey({ cwd: '/workspace/b' });
  saveRailWidth(alpha, 660, storage);
  saveRailWidth(GENERAL_WORKSPACE_KEY, 420, storage);
  assert.equal(readRailWidth(alpha, storage), 660);
  assert.equal(readRailWidth(beta, storage), 500);
  assert.equal(readRailWidth(GENERAL_WORKSPACE_KEY, storage), 420);
  assert.deepEqual([...values.values()], ['660', '420']);
  saveRailWidth(alpha, 500, storage);
  assert.equal(readRailWidth(alpha, storage), 500);
  assert.equal(createEmptyProjectRail().sideRailOpen, false);
});

test('rail width ignores invalid or unavailable browser storage', () => {
  for (const invalid of ['0', '339', '5px', 'Infinity', '-450', '380.5']) {
    assert.equal(readRailWidth('a', { getItem: () => invalid }), 500);
  }
  const blocked = () => { throw new Error('Blocked'); };
  assert.equal(readRailWidth('a', { getItem: blocked }), 500);
  assert.doesNotThrow(() => saveRailWidth('a', 600, { setItem: blocked }));
});

function projectOf(state, key) {
  return state.projects[key] || createEmptyProjectRail();
}

function sessionOf(state, id) {
  return state.sessions[id] || createEmptySessionRail();
}

function setProject(state, key, updater) {
  state.projects = updateKeyedState(state.projects, key, updater, createEmptyProjectRail);
}

function setSession(state, id, updater) {
  state.sessions = updateKeyedState(state.sessions, id, updater, createEmptySessionRail);
}

function chooseTool(state, key, sessionId, type, terminalId) {
  if (type === VISUAL_FEEDBACK_TAB_ID) {
    setSession(state, sessionId, openSessionVisualFeedback);
    return;
  }
  setProject(state, key, (rail) => openProjectTool(rail, type, terminalId));
  setSession(state, sessionId, (session) => ({ ...session, overlayId: null }));
}

function selectTab(state, key, sessionId, activeId, agentIds = []) {
  const next = selectWorkspaceSurface(projectOf(state, key), sessionOf(state, sessionId), activeId, agentIds);
  setProject(state, key, () => next.projectRail);
  setSession(state, sessionId, () => next.sessionRail);
}

function activeOf(state, key, sessionId, agentIds = []) {
  return resolveWorkspaceActiveId({
    projectRail: projectOf(state, key),
    sessionRail: sessionOf(state, sessionId),
    agentCommandIds: agentIds,
  });
}

test('workspaceProjectKey uses the normalized path and isolates same-named folders', () => {
  assert.equal(workspaceProjectKey({ isGeneral: true, cwd: '/tmp/anything' }), GENERAL_WORKSPACE_KEY);
  assert.equal(workspaceProjectKey({ cwd: '/Users/bruce/App/' }), '/Users/bruce/App');
  assert.equal(workspaceProjectKey({ cwd: 'E:\\Work\\App\\' }), 'e:/Work/App');
  assert.notEqual(
    workspaceProjectKey({ cwd: '/repos/one/app' }),
    workspaceProjectKey({ cwd: '/repos/two/app' }),
  );
  assert.equal(workspaceProjectKey({ cwd: '' }), '');
  assert.equal(workspaceProjectKey({ projectDir: '/opt/src' }), '/opt/src');
});

test('same project keeps terminal tabs, preview, width and active tab across sessions', () => {
  const key = workspaceProjectKey({ cwd: '/repo/demo' });
  const state = store();
  chooseTool(state, key, 'sess-a', 'files');
  chooseTool(state, key, 'sess-a', 'terminal', 'term-1');
  setProject(state, key, (rail) => openWorkspacePicker(openProjectTool(rail, 'git')));
  chooseTool(state, key, 'sess-a', 'terminal', 'term-2');
  setProject(state, key, (rail) => ({
    ...rail,
    panelWidth: 640,
    gitSelectedFile: 'src/app.js',
    fileTree: { browsePath: 'src', mode: 'preview', preview: { path: 'src/app.js', kind: 'text', content: 'ok' }, searchTerm: '' },
  }));
  selectTab(state, key, 'sess-a', 'term-2');

  // Switch to another session in the same project: no new bucket, same tab list.
  const afterSwitch = projectOf(state, key);
  assert.deepEqual(afterSwitch.tabs.map((tab) => tab.id), ['files', 'term-1', 'git', 'term-2']);
  assert.equal(afterSwitch.tabs.find((tab) => tab.id === 'term-1').number, 1);
  assert.equal(afterSwitch.tabs.find((tab) => tab.id === 'term-2').number, 2);
  assert.equal(activeOf(state, key, 'sess-b'), 'term-2');
  assert.equal(afterSwitch.panelWidth, 640);
  assert.equal(afterSwitch.gitSelectedFile, 'src/app.js');
  assert.equal(afterSwitch.fileTree.preview.path, 'src/app.js');
  assert.equal(projectOf(state, key), afterSwitch);
});

test('different projects keep isolated rails', () => {
  const alpha = workspaceProjectKey({ cwd: '/work/alpha' });
  const beta = workspaceProjectKey({ cwd: '/work/beta' });
  const state = store();
  chooseTool(state, alpha, 'a1', 'files');
  chooseTool(state, alpha, 'a1', 'terminal', 'alpha-term');
  setProject(state, alpha, (rail) => ({ ...rail, panelWidth: 700, sideRailOpen: true }));
  chooseTool(state, beta, 'b1', 'git');

  assert.deepEqual(projectOf(state, alpha).tabs.map((tab) => tab.id), ['files', 'alpha-term']);
  assert.deepEqual(projectOf(state, beta).tabs.map((tab) => tab.id), ['git']);
  assert.equal(projectOf(state, alpha).panelWidth, 700);
  assert.equal(projectOf(state, beta).panelWidth, 500);
  assert.equal(projectOf(state, alpha).sideRailOpen, true);
  assert.equal(projectOf(state, beta).sideRailOpen, false);
  assert.equal(activeOf(state, alpha, 'a2'), 'alpha-term');
  assert.equal(activeOf(state, beta, 'b1'), 'git');
});

test('visual feedback tab follows the current session and stays off the project tab list', () => {
  const key = workspaceProjectKey({ cwd: '/work/app' });
  const state = store();
  chooseTool(state, key, 'sess-a', 'files');
  chooseTool(state, key, 'sess-a', VISUAL_FEEDBACK_TAB_ID);
  assert.equal(sessionOf(state, 'sess-a').visualFeedbackOpen, true);
  assert.equal(activeOf(state, key, 'sess-a'), VISUAL_FEEDBACK_TAB_ID);
  assert.ok(!projectOf(state, key).tabs.some((tab) => tab.type === VISUAL_FEEDBACK_TAB_ID));

  // Session B in the same project does not inherit the preview tab.
  assert.equal(sessionOf(state, 'sess-b').visualFeedbackOpen, false);
  assert.equal(activeOf(state, key, 'sess-b'), 'files');

  // Returning to A restores that session's visual-feedback tab.
  assert.equal(activeOf(state, key, 'sess-a'), VISUAL_FEEDBACK_TAB_ID);

  selectTab(state, key, 'sess-a', 'files');
  assert.equal(activeOf(state, key, 'sess-a'), 'files');
  assert.equal(sessionOf(state, 'sess-a').visualFeedbackOpen, true);

  setSession(state, 'sess-a', closeSessionVisualFeedback);
  assert.equal(sessionOf(state, 'sess-a').visualFeedbackOpen, false);
  assert.equal(activeOf(state, key, 'sess-a'), 'files');
});

test('agent tab dismissal stays on the session that hid it', () => {
  const key = workspaceProjectKey({ cwd: '/work/app' });
  const state = store();
  const agentId = 'agent-1';
  chooseTool(state, key, 'sess-a', 'files');
  selectTab(state, key, 'sess-a', agentId, [agentId]);
  assert.equal(activeOf(state, key, 'sess-a', [agentId]), agentId);
  setSession(state, 'sess-a', (session) => hideSessionAgentTab(session, agentId));
  assert.deepEqual(sessionOf(state, 'sess-a').hiddenAgentTabs, [agentId]);
  assert.deepEqual(sessionOf(state, 'sess-b').hiddenAgentTabs, []);
  assert.equal(activeOf(state, key, 'sess-a', [agentId]), 'files');
  assert.equal(activeOf(state, key, 'sess-b', [agentId]), 'files');
});

test('closing a files tab clears the project preview and empty keys are ignored', () => {
  const key = workspaceProjectKey({ cwd: '/work/app' });
  const state = store();
  chooseTool(state, key, 's', 'files');
  setProject(state, key, (rail) => ({
    ...rail,
    fileTree: { browsePath: '', mode: 'preview', preview: { path: 'README.md' }, searchTerm: '' },
  }));
  setProject(state, key, (rail) => closeProjectTab(rail, 'files'));
  assert.equal(projectOf(state, key).fileTree.preview, null);
  assert.equal(projectOf(state, key).filesVisited, false);
  assert.deepEqual(projectOf(state, key).tabs.map((tab) => tab.id), ['new']);

  const before = { ...state.projects };
  state.projects = updateKeyedState(state.projects, '', (rail) => ({ ...rail, panelWidth: 1 }), createEmptyProjectRail);
  assert.deepEqual(state.projects, before);
});

test('general chat sessions share one in-memory rail', () => {
  assert.equal(workspaceProjectKey({ isGeneral: true, cwd: '/cfg/workspace' }), GENERAL_WORKSPACE_KEY);
  const state = store();
  chooseTool(state, GENERAL_WORKSPACE_KEY, 'g1', 'terminal', 'shared-term');
  assert.equal(activeOf(state, GENERAL_WORKSPACE_KEY, 'g2'), 'shared-term');
});

test('App mounts the rail by project key and keeps visual feedback on the session', () => {
  const app = readFileSync(new URL('../codemini-web/client/src/App.jsx', import.meta.url), 'utf8');
  const rail = readFileSync(new URL('../codemini-web/client/src/components/WorkspaceRail.jsx', import.meta.url), 'utf8');
  const terminal = readFileSync(new URL('../codemini-web/client/src/components/TerminalPanel.jsx', import.meta.url), 'utf8');
  const files = readFileSync(new URL('../codemini-web/client/src/components/FileTreePanel.jsx', import.meta.url), 'utf8');
  const git = readFileSync(new URL('../codemini-web/client/src/components/GitChangesPanel.jsx', import.meta.url), 'utf8');

  assert.match(app, /key=\{projectKey \|\| "no-project"\}/);
  assert.equal(app.includes('key={workspaceSessionId}'), false);
  assert.equal(app.includes('workspaceTabsBySession'), false);
  assert.match(app, /visualFeedbackOpen=\{sessionRail\.visualFeedbackOpen\}/);
  assert.match(app, /updateSessionRail\(openSessionVisualFeedback\)/);
  assert.match(app, /const newWorkspaceTab = useCallback\(\(\) => \{\s*updateProjectRail\(openWorkspacePicker\);\s*clearWorkspaceOverlay\(\);/);
  assert.match(app, /readRailWidth\(projectKey\)/);
  assert.match(app, /saveRailWidth\(projectKey, panelWidth\)/);

  assert.match(rail, /visualFeedbackOpen \? \(/);
  assert.match(terminal, /openTerminalStream\(sessionIdRef\.current, terminalId\)/);
  assert.match(terminal, /\[disabled, fitAndSync, projectCwd, queueInput, terminalId\]/);
  assert.equal(terminal.includes('[disabled, fitAndSync, projectCwd, queueInput, sessionId, terminalId]'), false);
  assert.equal(files.includes('[sessionId, projectCwd, disabled]'), false);
  assert.match(git, /}, \[projectCwd\]\);/);
  assert.equal(git.includes('[sessionId, projectCwd]'), false);
});
