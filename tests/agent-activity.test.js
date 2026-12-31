import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { getGlobalDatabase, closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { listAgentActivity } from '../src/core/session-sqlite-store.js';
import { buildActivity } from '../codemini-web/client/src/lib/agent-activity.js';
import { reduceSessionRuntimeEvent } from '../codemini-web/client/src/lib/session-state.js';

test('activity merges live interactions, scheduled and crew sessions without duplicating or counting idle drafts', () => {
  const snapshot = [
    { id: 'a', status: 'completed' },
    { id: 'b', scheduledStatus: 'needs_attention' },
    { id: 'c', status: 'completed', updatedAt: '2025-02-02' },
    { id: 'd', status: 'failed', updatedAt: '2025-02-03' },
    { id: 'e', specStatus: 'pending_approval' },
  ];
  const live = {
    a: { status: 'running', pendingApprovals: [{ id: 'request' }] },
    z: { status: 'waiting_input', updatedAt: 10 },
    y: { status: 'queued', updatedAt: 15 },
    crew: { status: 'completed', crewWorkersInFlight: 2 },
  };
  const groups = buildActivity(snapshot, [{ id: 'a', title: 'Live' }, { id: 'draft' }, { id: 'crew' }], live);
  assert.deepEqual(groups.attention.map(row => row.reason), ['waiting_input', 'waiting_approval', 'needs_attention', 'spec']);
  assert.equal(groups.attention[1].title, 'Live');
  assert.deepEqual(groups.recent.map(row => row.id), ['d', 'c']);
  assert.deepEqual(groups.running.map(row => row.reason), ['queued', 'crew']);
  const next = reduceSessionRuntimeEvent({ sessionRuntimeById: {} }, { type: 'goal:card', sessionId: 'a', goalState: { status: 'exhausted' } });
  assert.equal(buildActivity(snapshot, [], next.sessionRuntimeById).attention[0].reason, 'exhausted');
});

test('live decisions supersede persisted pending states, and visiting a session does not move its result', () => {
  const groups = buildActivity([
    { id: 'approved', status: 'completed', specStatus: 'pending_approval', updatedAt: 4 },
    { id: 'visit', status: 'idle', runtimeAt: 50, lastRole: 'assistant', updatedAt: 1 },
    { id: 'ask', status: 'waiting_input', updatedAt: 2 },
  ], [], { approved: { pendingSpecApproval: null, status: 'completed' } });
  assert.deepEqual(groups.attention.map(row => row.id), ['ask']);
  assert.deepEqual(groups.recent.map(row => row.id), ['approved', 'visit']);
});

test('activity snapshot keeps older paused goals outside the recent window and omits private payloads', async t => {
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-activity-'));
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    closeSqliteDatabasesForTests(dir);
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const db = getGlobalDatabase();
  const insert = db.prepare('INSERT INTO sessions(id, created_at, updated_at, title, message_count) VALUES (?, ?, ?, ?, 1)');
  for (let i = 0; i < 155; i++) insert.run('s' + i, '2025', new Date(i * 1000).toISOString(), 'Title');
  db.prepare('INSERT INTO session_goal_states(session_id, id, revision, payload_json) VALUES (?, ?, ?, ?)').run(
    's0', 'g', 1, JSON.stringify({ status: 'paused', objective: 'private' }));
  const rows = listAgentActivity();
  assert.equal(rows.find(row => row.id === 's0').goalStatus, 'paused');
  assert.equal(JSON.stringify(rows).includes('private'), false);
  assert.equal(rows.some(row => row.id === 's1'), false);
});
