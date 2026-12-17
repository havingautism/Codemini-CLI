import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyPlanEventToMessage,
  mergeSubagentStepSegments,
  applyStreamEventToPlanRun,
  findMessageOwningPlanCard,
  findPlanStepMessageId,
  findActivePlanParentMessage,
  findRestorableActiveMessageId,
  isLegacyFinalPlanStep,
  planCardPresentation,
  planPhaseTitle,
  planRunFromTranscript,
  reconcileLeakedPlanDispatchCards,
  settleCompletedPlanToolCards,
  settleRunningCreatePlanCards,
  shouldNestStreamEventInPlan,
  stripDelegationTaskPrefix,
  updatePlanOverviewStepStatus,
} from '../codemini-web/client/src/lib/plan-ui-state.js';

test('delegation task labels omit generated branch prefixes', () => {
  assert.equal(stripDelegationTaskPrefix('子代理 B：检查文件'), '检查文件');
  assert.equal(stripDelegationTaskPrefix('分支-a: 检查缓存'), '检查缓存');
  assert.equal(stripDelegationTaskPrefix('Parallel task 2: run tests'), 'run tests');
  assert.equal(stripDelegationTaskPrefix('分支策略：比较实现'), '分支策略：比较实现');
});

test('planPhaseTitle maps phases', () => {
  assert.equal(planPhaseTitle('planning'), 'Subagent · 准备');
  assert.equal(planPhaseTitle('executing'), 'Subagent · 运行中');
  assert.equal(planPhaseTitle('completed'), 'Subagent · 完成');
  assert.equal(planPhaseTitle('failed'), 'Subagent · 失败');
  assert.equal(planPhaseTitle('aborted'), 'Subagent · 已中止');
  assert.equal(planPhaseTitle('cancelled'), 'Subagent · 已取消');
});

test('applyPlanEventToMessage keeps plan progress on create_plan card', () => {
  let message = {
    id: 'parent',
    role: 'general',
    segments: [
      {
        type: 'tools',
        cards: [
          {
            id: 'call-1',
            name: 'create_plan',
            status: 'running',
            arguments: { goal: 'Add three features' },
          },
        ],
      },
    ],
  };

  message = applyPlanEventToMessage(message, {
    type: 'plan:steps',
    goal: 'Add three features',
    steps: [
      { index: 1, role: 'explorer', title: 'Inspect' },
      { index: 2, role: 'summarizer', title: 'Synthesize' },
    ],
  });
  assert.equal(message.segments[0].cards[0].planRun.phase, 'executing');
  assert.equal(message.segments[0].cards[0].displayName, 'Subagent · 运行中');

  message = applyPlanEventToMessage(message, {
    type: 'plan:step_start',
    step: 1,
    role: 'explorer',
    title: 'Inspect',
  });
  assert.equal(message.segments[0].cards[0].planRun.steps[0].status, 'running');

  message = applyPlanEventToMessage(message, {
    type: 'plan:step_done',
    step: 1,
    role: 'explorer',
    title: 'Inspect',
    status: 'done',
    output: 'Handoff done',
    sdkProvider: 'openai-compatible',
    model: 'lite-model',
    usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100, requests: 1 },
    usageScope: 'subagent',
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_done',
    step: 2,
    role: 'summarizer',
    title: 'Synthesize',
    status: 'done',
    output: 'Internal summary',
  });

  const card = message.segments[0].cards[0];
  assert.equal(card.status, 'done');
  assert.equal(card.planRun.phase, 'completed');
  assert.equal(card.displayName, 'Subagent · 完成');
  assert.equal(card.planRun.steps[0].usage.totalTokens, 100);
  assert.equal(card.planRun.steps[0].sdkProvider, 'openai-compatible');
  assert.equal(card.planRun.steps[0].model, 'lite-model');
  assert.equal(card.planRun.steps[1].segments[0].type, 'text');
  // Parent message usage stays unset; subagent tokens live on the step only.
  assert.equal(message.usage, undefined);
});

test('planRunFromTranscript builds completed card state', () => {
  const planRun = planRunFromTranscript('Goal', [
    { step: 1, role: 'coder', title: 'Edit', status: 'done', segments: [] },
  ]);
  assert.equal(planRun.goal, 'Goal');
  assert.equal(planRun.steps[0].role, 'coder');
});

test('findPlanStepMessageId scopes lookup to the current plan overview', () => {
  const messages = [
    {
      id: 'overview-1',
      role: 'plan-overview',
      planOverview: { steps: [{ status: 'done' }] },
    },
    {
      id: 'plan1-step-5',
      planStep: { step: 5, role: 'summarizer', status: 'done' },
    },
    {
      id: 'overview-2',
      role: 'plan-overview',
      planOverview: { steps: [{ status: 'running' }] },
    },
    {
      id: 'plan2-step-5',
      planStep: { step: 5, role: 'summarizer', status: 'running' },
    },
  ];

  assert.equal(findPlanStepMessageId(messages, 'overview-2', 5), 'plan2-step-5');
  assert.equal(findPlanStepMessageId(messages, 'overview-1', 5), 'plan1-step-5');
});

test('settleRunningCreatePlanCards stops running steps and nested tools', () => {
  const message = {
    id: 'parent',
    role: 'general',
    segments: [
      {
        type: 'tools',
        cards: [
          {
            id: 'c1',
            name: 'create_plan',
            status: 'running',
            planRun: {
              phase: 'executing',
              steps: [
                {
                  status: 'running',
                  segments: [
                    {
                      type: 'tools',
                      cards: [{ id: 't1', name: 'read', status: 'running' }],
                    },
                  ],
                },
                { status: 'pending', segments: [] },
              ],
            },
          },
        ],
      },
    ],
  };
  const next = settleRunningCreatePlanCards(message, { reason: 'aborted' });
  const card = next.segments[0].cards[0];
  assert.equal(card.status, 'done');
  assert.equal(card.planRun.phase, 'aborted');
  assert.equal(card.planRun.steps[0].status, 'failed');
  assert.equal(card.planRun.steps[1].status, 'failed');
  assert.equal(card.planRun.steps[0].segments[0].cards[0].status, 'error');
});

test('settleCompletedPlanToolCards repairs a duplicated sibling tool from an old snapshot', () => {
  const messages = [
    {
      id: 'parent',
      role: 'general',
      isComplete: true,
      segments: [
        {
          type: 'tools',
          cards: [
            {
              id: 'subagent',
              name: 'run_subagent',
              status: 'done',
              planRun: {
                phase: 'completed',
                steps: [
                  {
                    status: 'done',
                    segments: [
                      {
                        type: 'tools',
                        cards: [{ id: 'list', name: 'list', status: 'done', result: 'files' }],
                      },
                    ],
                  },
                ],
              },
            },
            { id: 'list', name: 'list', status: 'running' },
          ],
        },
      ],
    },
  ];

  const [message] = settleCompletedPlanToolCards(messages);
  const [subagent, list] = message.segments[0].cards;
  assert.equal(list.status, 'done');
  assert.equal(list.result, 'files');
  assert.deepEqual(subagent.planRun.steps[0].segments, []);
});

test('isLegacyFinalPlanStep ignores one-step run_subagent completion', () => {
  assert.equal(
    isLegacyFinalPlanStep({ type: 'plan:step_done', step: 1, total: 1, role: 'Kai' }),
    false,
  );
  assert.equal(
    isLegacyFinalPlanStep({ type: 'plan:step_done', step: 5, total: 5, role: 'summarizer' }),
    true,
  );
  assert.equal(
    isLegacyFinalPlanStep({ type: 'plan:step_done', step: 3, total: 3, role: 'coder' }),
    true,
  );
});

test('shouldNestStreamEventInPlan follows parentToolCallId before steps exist', () => {
  const message = {
    id: 'parent',
    segments: [
      {
        type: 'tools',
        cards: [
          {
            id: 'subagent-1',
            name: 'run_subagent',
            status: 'running',
            planRun: { phase: 'planning', steps: [] },
          },
        ],
      },
    ],
  };
  assert.equal(
    shouldNestStreamEventInPlan(message, {
      type: 'tool:start',
      id: 'read-1',
      name: 'read',
      parentToolCallId: 'subagent-1',
    }),
    true,
  );
  assert.equal(
    shouldNestStreamEventInPlan(message, {
      type: 'tool:start',
      id: 'list-1',
      name: 'list',
    }),
    false,
  );
});

test('applyStreamEventToPlanRun nests child tools before plan steps exist', () => {
  let message = {
    id: 'parent',
    role: 'general',
    segments: [
      {
        type: 'tools',
        cards: [
          {
            id: 'subagent-1',
            name: 'run_subagent',
            status: 'running',
            planRun: { phase: 'planning', steps: [] },
          },
        ],
      },
    ],
  };
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'read-1',
    name: 'read',
    parentToolCallId: 'subagent-1',
  });
  const nested = message.segments[0].cards[0].planRun.steps[0].segments
    .filter((segment) => segment.type === 'tools')
    .flatMap((segment) => segment.cards);
  assert.equal(nested[0]?.id, 'read-1');
  assert.equal(
    message.segments[0].cards.some((card) => card.id === 'read-1'),
    false,
  );
});

test('applyStreamEventToPlanRun nests thinking and tools into the running step', () => {
  let message = {
    id: 'parent',
    role: 'general',
    segments: [
      {
        type: 'tools',
        cards: [
          {
            id: 'call-1',
            name: 'create_plan',
            status: 'running',
            planRun: {
              phase: 'executing',
              goal: 'Ship it',
              steps: [
                {
                  index: 1,
                  role: 'explorer',
                  title: 'Inspect',
                  status: 'running',
                  segments: [],
                },
              ],
            },
          },
        ],
      },
    ],
  };

  message = applyStreamEventToPlanRun(message, {
    type: 'assistant:reasoning_delta',
    text: 'Let me look around',
  });
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'tool-1',
    name: 'read',
    displayName: 'Read',
  });

  const step = message.segments[0].cards[0].planRun.steps[0];
  assert.equal(step.segments[0].type, 'thinking');
  assert.match(step.segments[0].text, /look around/);
  assert.equal(step.segments[1].type, 'tools');
  assert.equal(step.segments[1].cards[0].name, 'read');
  // Parent message body stays free of nested plan activity.
  assert.equal(
    message.segments.filter((segment) => segment.type === 'thinking').length,
    0,
  );
});

test('upsert keeps one card per tool call id', () => {
  let message = {
    id: 'parent',
    role: 'general',
    segments: [
      {
        type: 'tools',
        cards: [
          {
            id: 'real-call',
            name: 'create_plan',
            status: 'running',
            planRun: {
              phase: 'executing',
              goal: 'Goal',
              steps: [{ index: 1, role: 'coder', title: 'Do', status: 'pending', segments: [] }],
            },
          },
        ],
      },
    ],
  };

  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'real-call',
    name: 'create_plan',
    displayName: 'Plan',
  });

  const planCards = message.segments
    .filter((segment) => segment.type === 'tools')
    .flatMap((segment) => segment.cards)
    .filter((card) => card.name === 'create_plan' || card.name === 'run_subagent');
  assert.equal(planCards.length, 1);
  assert.equal(planCards[0].id, 'real-call');
  assert.equal(planCards[0].planRun.phase, 'executing');
});

test('different tool call ids create separate cards', () => {
  let message = { id: 'parent', role: 'general', segments: [] };
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'call-1',
    name: 'run_subagent',
  });
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'call-2',
    name: 'run_subagent',
  });
  const cards = message.segments
    .filter((segment) => segment.type === 'tools')
    .flatMap((segment) => segment.cards)
    .filter((card) => card.name === 'run_subagent');
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map((card) => card.id).sort(), ['call-1', 'call-2']);
});

test('fork_task tool:start creates a plan card that plan steps update', () => {
  let message = { id: 'parent', role: 'general', segments: [] };

  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'fork-1',
    name: 'fork_task',
    displayName: 'Fork · frontend',
    arguments: { prompt: 'Check the frontend', name: 'frontend' },
  });
  let cards = message.segments
    .filter((segment) => segment.type === 'tools')
    .flatMap((segment) => segment.cards || []);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].name, 'fork_task');
  assert.equal(cards[0].status, 'running');
  assert.ok(cards[0].planRun, 'fork card must get a planRun');

  message = applyPlanEventToMessage(message, {
    type: 'plan:step_start',
    step: 1,
    toolCallId: 'fork-1',
    role: 'frontend',
    title: 'Check the frontend',
    status: 'running',
    model: 'mock-model',
  });
  cards = message.segments
    .filter((segment) => segment.type === 'tools')
    .flatMap((segment) => segment.cards || []);
  assert.equal(cards[0].planRun.steps[0].role, 'frontend');
  assert.equal(cards[0].planRun.steps[0].status, 'running');
  assert.equal(cards[0].planRun.steps[0].model, 'mock-model');
});

test('blocked delegation inside fork branches does not create subagent cards', () => {
  let message = { id: 'parent', role: 'general', segments: [] };
  for (const id of ['fork-a', 'fork-b']) {
    message = applyStreamEventToPlanRun(message, {
      type: 'tool:start',
      id,
      name: 'fork_task',
      arguments: { prompt: `Inspect ${id}`, name: id },
    });
    message = applyStreamEventToPlanRun(message, {
      type: 'tool:blocked',
      id: `blocked-${id}`,
      name: 'run_subagent',
      arguments: {},
      parentToolCallId: id,
    });
  }

  const cards = message.segments
    .filter((segment) => segment.type === 'tools')
    .flatMap((segment) => segment.cards || []);
  assert.deepEqual(cards.map((card) => card.name), ['fork_task', 'fork_task']);
});

test('fork branch child tools nest inside the fork card step', () => {
  let message = { id: 'parent', role: 'general', segments: [] };
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'fork-1',
    name: 'fork_task',
    displayName: 'Fork · backend',
    arguments: { prompt: 'Check the backend', name: 'backend' },
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_start',
    step: 1,
    toolCallId: 'fork-1',
    role: 'backend',
    title: 'Check the backend',
  });

  // A tool the branch itself ran, tagged with the fork card's parentToolCallId.
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'branch-read-1',
    parentToolCallId: 'fork-1',
    name: 'read',
    arguments: { file_path: 'src/backend/main.js' },
  });
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:end',
    id: 'branch-read-1',
    parentToolCallId: 'fork-1',
    name: 'read',
    summary: 'Read src/backend/main.js',
  });

  const card = message.segments
    .filter((segment) => segment.type === 'tools')
    .flatMap((segment) => segment.cards || [])
    .find((item) => item.id === 'fork-1');
  const nested = (card?.planRun?.steps || [])
    .flatMap((step) => step.segments || [])
    .filter((segment) => segment.type === 'tools')
    .flatMap((segment) => segment.cards || []);
  assert.equal(nested.length, 1);
  assert.equal(nested[0].name, 'read');
  assert.equal(nested[0].id, 'branch-read-1');
});

test('fork plan:step_done carries usage onto the fork card step', () => {
  let message = { id: 'parent', role: 'general', segments: [] };
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'fork-1',
    name: 'fork_task',
    displayName: 'Fork · tests',
    arguments: { prompt: 'Run the tests', name: 'tests' },
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_start',
    step: 1,
    toolCallId: 'fork-1',
    role: 'tests',
    title: 'Run the tests',
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_done',
    step: 1,
    toolCallId: 'fork-1',
    role: 'tests',
    title: 'Run the tests',
    status: 'done',
    output: 'Fork branch "tests" finished.',
    sdkProvider: 'openai-compatible',
    model: 'mock-model',
    usage: { inputTokens: 5000, outputTokens: 200, totalTokens: 5200, cachedInputTokens: 4800, requests: 1 },
    usageScope: 'fork',
  });

  const card = message.segments
    .filter((segment) => segment.type === 'tools')
    .flatMap((segment) => segment.cards || [])
    .find((item) => item.id === 'fork-1');
  assert.equal(card.status, 'done');
  assert.equal(card.planRun.phase, 'completed');
  assert.equal(card.planRun.steps[0].status, 'done');
  assert.equal(card.planRun.steps[0].usage.totalTokens, 5200);
  assert.equal(card.planRun.steps[0].usage.cachedInputTokens, 4800);
  assert.equal(card.planRun.steps[0].usage.requests, 1);
  assert.equal(card.planRun.steps[0].sdkProvider, 'openai-compatible');
  assert.equal(card.planRun.steps[0].model, 'mock-model');
  // Parent message usage stays unset; fork tokens live on the step only.
  assert.equal(message.usage, undefined);
});

test('fork_task uses the Parallel task product label', () => {
  assert.equal(planPhaseTitle('executing', { toolName: 'fork_task' }), 'Parallel task · 运行中');
  assert.equal(planPhaseTitle('completed', { toolName: 'fork_task' }), 'Parallel task · 完成');
});

test('normal fork return with unfinished assigned tasks stays neutral and preserves their status', () => {
  let message = { id: 'parent', role: 'general', segments: [] };
  const tasks = [
    { content: 'List files', status: 'in_progress' },
    { content: 'Return results', status: 'pending' },
  ];
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'fork-1',
    name: 'fork_task',
    arguments: { prompt: 'Inspect files', name: 'files', tasks },
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_start',
    step: 1,
    toolCallId: 'fork-1',
    role: 'files',
    title: 'Inspect files',
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_done',
    step: 1,
    toolCallId: 'fork-1',
    role: 'files',
    title: 'Inspect files',
    status: 'done',
  });

  const card = message.segments[0].cards[0];
  assert.equal(card.status, 'done');
  assert.deepEqual(
    card.arguments.tasks.map((task) => task.status),
    ['in_progress', 'pending'],
  );
  assert.deepEqual(planCardPresentation(card, { todoTotal: 2, todoCompleted: 0 }), {
    phase: 'returned', stopReason: '',
  });
  assert.equal(planCardPresentation(card, { todoTotal: 2, todoCompleted: 2 }).phase, 'completed');
});

test('normal fork return does not complete the nested checklist', () => {
  let message = { id: 'parent', role: 'general', segments: [] };
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'fork-1',
    name: 'fork_task',
    arguments: { prompt: 'Inspect files', name: 'files' },
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_start',
    step: 1,
    toolCallId: 'fork-1',
    role: 'files',
    title: 'Inspect files',
  });
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'todo-1',
    parentToolCallId: 'fork-1',
    name: 'tasks',
    arguments: {
      tasks: [
        { content: '搜索工作区所有 .py 文件', status: 'completed' },
        { content: '读取其中一个文件的头部内容并摘要', status: 'completed' },
        { content: '返回简短结论', status: 'in_progress' },
      ],
    },
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_done',
    step: 1,
    toolCallId: 'fork-1',
    role: 'files',
    title: 'Inspect files',
    status: 'done',
    output: '并行分支任务完成',
  });

  const card = message.segments[0].cards[0];
  const nested = card.planRun.steps[0].segments
    .filter((segment) => segment.type === 'tools')
    .flatMap((segment) => segment.cards)
    .find((item) => item.name === 'tasks');
  assert.equal(card.status, 'done');
  assert.deepEqual(
    nested.arguments.tasks.map((task) => task.status),
    ['completed', 'completed', 'in_progress'],
  );
});

test('failed fork branches leave nested leftover tasks incomplete', () => {
  let message = { id: 'parent', role: 'general', segments: [] };
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'fork-1',
    name: 'fork_task',
    arguments: { prompt: 'Inspect files', name: 'files' },
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_start',
    step: 1,
    toolCallId: 'fork-1',
    role: 'files',
    title: 'Inspect files',
  });
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'todo-1',
    parentToolCallId: 'fork-1',
    name: 'tasks',
    arguments: {
      tasks: [{ content: '返回简短结论', status: 'in_progress' }],
    },
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_done',
    step: 1,
    toolCallId: 'fork-1',
    role: 'files',
    title: 'Inspect files',
    status: 'failed',
  });

  const nested = message.segments[0].cards[0].planRun.steps[0].segments
    .filter((segment) => segment.type === 'tools')
    .flatMap((segment) => segment.cards)
    .find((item) => item.name === 'tasks');
  assert.equal(nested.arguments.tasks[0].status, 'in_progress');
});

test('successful parent completion does not claim success for a fork with no outcome', () => {
  let message = { id: 'parent', role: 'general', segments: [] };
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'fork-1',
    name: 'fork_task',
    arguments: {
      prompt: 'Inspect files',
      name: 'files',
      tasks: [{ content: 'List files', status: 'in_progress' }],
    },
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_start',
    step: 1,
    toolCallId: 'fork-1',
    role: 'files',
    title: 'Inspect files',
  });
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'todo-1',
    parentToolCallId: 'fork-1',
    name: 'tasks',
    arguments: {
      tasks: [{ content: '返回简短结论', status: 'in_progress' }],
    },
  });

  message = settleRunningCreatePlanCards(message, { reason: 'completed' });
  const card = message.segments[0].cards[0];
  const nested = card.planRun.steps[0].segments
    .filter((segment) => segment.type === 'tools')
    .flatMap((segment) => segment.cards)
    .find((item) => item.name === 'tasks');
  assert.equal(card.arguments.tasks[0].status, 'in_progress');
  assert.equal(nested.arguments.tasks[0].status, 'in_progress');
  assert.equal(card.planRun.phase, 'incomplete');
  assert.equal(nested.status, 'error');
});

test('fork cards render a Parallel task identity while subagent cards stay Subagent', () => {
  const runCard = (name) => {
    let message = { id: 'parent', role: 'general', segments: [] };
    message = applyStreamEventToPlanRun(message, {
      type: 'tool:start',
      id: `${name}-1`,
      name,
      displayName: name === 'fork_task' ? 'Fork · tests' : 'Subagent · Mira',
      arguments: { name: name === 'fork_task' ? 'tests' : 'Mira', prompt: 'Do the thing' },
    });
    message = applyPlanEventToMessage(message, {
      type: 'plan:step_start',
      step: 1,
      toolCallId: `${name}-1`,
      role: name === 'fork_task' ? 'tests' : 'Mira',
      title: 'Do the thing',
    });
    message = applyPlanEventToMessage(message, {
      type: 'plan:step_done',
      step: 1,
      toolCallId: `${name}-1`,
      role: name === 'fork_task' ? 'tests' : 'Mira',
      title: 'Do the thing',
      status: 'done',
    });
    return message.segments[0].cards[0];
  };

  const forkCard = runCard('fork_task');
  assert.equal(forkCard.name, 'fork_task');
  assert.equal(forkCard.displayName, 'Parallel task · 完成');

  const subagentCard = runCard('run_subagent');
  assert.equal(subagentCard.name, 'run_subagent');
  assert.equal(subagentCard.displayName, 'Subagent · 完成');
});

test('findActivePlanParentMessage ignores background run_subagent cards', () => {
  const dispatch = {
    id: 'dispatch',
    segments: [{
      type: 'tools',
      cards: [{
        id: 'sub-1',
        name: 'run_subagent',
        status: 'running',
        arguments: { name: 'mira', paths: ['docs/a.md'] },
        planRun: { phase: 'executing', steps: [{ status: 'running' }] },
      }],
    }],
  };
  const plan = {
    id: 'plan',
    segments: [{
      type: 'tools',
      cards: [{
        id: 'plan-1',
        name: 'create_plan',
        status: 'running',
        planRun: { phase: 'executing', steps: [{ status: 'running' }] },
      }],
    }],
  };
  assert.equal(findActivePlanParentMessage([dispatch]), undefined);
  assert.equal(findActivePlanParentMessage([dispatch, plan])?.id, 'plan');
});

test('history restore does not keep a finished crew dispatch live', () => {
  const dispatch = {
    id: 'dispatch',
    role: 'general',
    isComplete: true,
    segments: [{
      type: 'tools',
      cards: [{
        id: 'call-mira',
        name: 'run_subagent',
        status: 'running',
        planRun: { phase: 'executing', steps: [{ status: 'running' }] },
      }],
    }],
  };
  const fork = {
    id: 'fork',
    role: 'general',
    isComplete: true,
    segments: [{
      type: 'tools',
      cards: [{ id: 'fork-1', name: 'fork_task', status: 'running' }],
    }],
  };
  assert.equal(findRestorableActiveMessageId([dispatch], false), null);
  assert.equal(findRestorableActiveMessageId([dispatch], true), null);
  assert.equal(findRestorableActiveMessageId([fork], true), null);
  assert.equal(
    findRestorableActiveMessageId([
      { id: 'older', role: 'general', isComplete: true, segments: [] },
      dispatch,
    ], true),
    null,
  );
});

test('history restore still follows an in-progress coding or plan turn', () => {
  const coding = {
    id: 'coding',
    role: 'general',
    isComplete: false,
    segments: [{
      type: 'tools',
      cards: [{ id: 'sub-1', name: 'run_subagent', status: 'running' }],
    }],
  };
  const paused = {
    id: 'paused',
    role: 'general',
    isComplete: true,
    segments: [{ type: 'text', text: 'between calls', isStreaming: false }],
  };
  const editing = {
    id: 'editing',
    role: 'general',
    isComplete: true,
    segments: [{
      type: 'tools',
      cards: [{ id: 'edit-1', name: 'edit', status: 'running' }],
    }],
  };
  const planStep = {
    id: 'step',
    role: 'general',
    isComplete: true,
    planStep: { step: 1, status: 'running' },
    segments: [],
  };
  assert.equal(findRestorableActiveMessageId([coding], false), 'coding');
  assert.equal(findRestorableActiveMessageId([paused], true), 'paused');
  assert.equal(findRestorableActiveMessageId([paused], false), null);
  assert.equal(findRestorableActiveMessageId([editing], false), 'editing');
  assert.equal(findRestorableActiveMessageId([planStep], false), 'step');
  assert.equal(findRestorableActiveMessageId([{
    id: 'plan',
    role: 'general',
    isComplete: true,
    segments: [{
      type: 'tools',
      cards: [{ id: 'plan-1', name: 'create_plan', status: 'running' }],
    }],
  }], false), 'plan');
  assert.equal(findRestorableActiveMessageId([
    { id: 'you', role: 'you', isComplete: true },
    { id: 'wake', role: 'divider', dividerType: 'crew-wake' },
  ], true), null);
});

test('plan:step_done does not create an empty run_subagent card', () => {
  let message = { id: 'parent', role: 'general', segments: [] };
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_done',
    toolCallId: 'missing',
    step: 1,
    status: 'done',
  });
  assert.equal((message.segments || []).length, 0);
});

test('findMessageOwningPlanCard prefers spawn arguments over an earlier leak', () => {
  const leaked = {
    id: 'first',
    segments: [{
      type: 'tools',
      cards: [{
        id: 'call-txt',
        name: 'run_subagent',
        arguments: {},
        planRun: { phase: 'executing', steps: [{ role: 'Doc-txt', status: 'running' }] },
      }],
    }],
  };
  const spawn = {
    id: 'second',
    segments: [{
      type: 'tools',
      cards: [{
        id: 'call-txt',
        name: 'run_subagent',
        arguments: { name: 'doc-txt', paths: ['docs/test.txt'], prompt: 'write txt' },
        planRun: { phase: 'executing', steps: [] },
      }],
    }],
  };
  assert.equal(findMessageOwningPlanCard([leaked, spawn], 'call-txt')?.id, 'second');
  assert.equal(findMessageOwningPlanCard([spawn, leaked], 'call-txt')?.id, 'second');
});

test('reconcileLeakedPlanDispatchCards drops empty-arg duplicates and keeps spawn args', () => {
  const leaked = {
    id: 'first',
    segments: [{
      type: 'tools',
      cards: [{
        id: 'call-txt',
        name: 'run_subagent',
        status: 'done',
        arguments: {},
        planRun: {
          phase: 'completed',
          steps: [{ toolCallId: 'call-txt', role: 'Doc-txt', status: 'done', segments: [{ type: 'handoff', text: 'wrote txt' }] }],
        },
      }],
    }],
  };
  const spawn = {
    id: 'second',
    segments: [{
      type: 'tools',
      cards: [{
        id: 'call-txt',
        name: 'run_subagent',
        status: 'running',
        arguments: { name: 'doc-txt', paths: ['docs/test.txt'] },
        planRun: { phase: 'executing', steps: [] },
      }],
    }],
  };
  const next = reconcileLeakedPlanDispatchCards([leaked, spawn]);
  assert.equal(next[0].segments.length, 0);
  const card = next[1].segments[0].cards[0];
  assert.equal(card.arguments.name, 'doc-txt');
  assert.equal(card.planRun.phase, 'completed');
  assert.equal(card.planRun.steps[0].status, 'done');
});

test('settleRunningCreatePlanCards can mark a completed crew card cancelled', () => {
  const message = {
    id: 'parent',
    segments: [{
      type: 'tools',
      cards: [{
        id: 'call-html',
        name: 'run_subagent',
        status: 'done',
        arguments: { name: 'doc-html', paths: ['docs/test.html'] },
        planRun: {
          phase: 'completed',
          steps: [{ status: 'done', role: 'doc-html' }],
        },
      }],
    }],
  };
  const next = settleRunningCreatePlanCards(message, {
    reason: 'cancelled',
    match: (card) => card.id === 'call-html',
  });
  const card = next.segments[0].cards[0];
  assert.equal(card.status, 'done');
  assert.equal(card.planRun.phase, 'cancelled');
  assert.equal(card.planRun.steps[0].status, 'cancelled');
});

test('cancelled plan:step_done settles the card as cancelled not completed', () => {
  let message = { id: 'parent', role: 'general', segments: [] };
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'call-html',
    name: 'run_subagent',
    arguments: { name: 'doc-html', paths: ['docs/test.html'], prompt: 'write html' },
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_start',
    toolCallId: 'call-html',
    step: 1,
    role: 'doc-html',
    title: 'Crew worker · doc-html',
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_done',
    toolCallId: 'call-html',
    step: 1,
    status: 'cancelled',
    role: 'doc-html',
    title: 'Crew worker · doc-html',
  });
  const card = message.segments[0].cards[0];
  assert.equal(card.status, 'done');
  assert.equal(card.planRun.phase, 'cancelled');
  assert.equal(card.planRun.steps[0].status, 'cancelled');
});

test('tool:end preserves a cancelled planRun phase after plan:step_done', () => {
  let message = { id: 'parent', role: 'general', segments: [] };
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:start',
    id: 'call-html',
    name: 'run_subagent',
    arguments: { name: 'doc-html', paths: ['docs/test.html'], prompt: 'write html' },
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_done',
    toolCallId: 'call-html',
    step: 1,
    status: 'cancelled',
    role: 'doc-html',
    title: 'Crew worker · doc-html',
  });
  message = applyStreamEventToPlanRun(message, {
    type: 'tool:end',
    id: 'call-html',
    name: 'run_subagent',
  });
  const card = message.segments[0].cards[0];
  assert.equal(card.planRun.phase, 'cancelled');
  assert.equal(card.displayName, planPhaseTitle('cancelled'));
});

test('mergeSubagentStepSegments places submit_crew_review and crew_complete after other tools', () => {
  const merged = mergeSubagentStepSegments(
    [{ type: 'tools', cards: [{ id: 'a', name: 'read', status: 'done' }] }],
    [{
      type: 'tools',
      cards: [
        { id: 'b', name: 'submit_crew_review', status: 'done' },
        { id: 'a', name: 'read', status: 'done' },
        { id: 'c', name: 'crew_complete', status: 'done' },
      ],
    }],
  );
  const tools = merged.find((segment) => segment.type === 'tools');
  assert.deepEqual(
    tools.cards.map((card) => card.name),
    ['read', 'submit_crew_review', 'crew_complete'],
  );
});

test('mergeSubagentStepSegments keeps streamed tools and adds authoritative crew_complete', () => {
  const streamed = [
    {
      type: 'tools',
      cards: [
        { id: 'call-bash', name: 'bash', status: 'done', result: 'ok' },
      ],
    },
  ];
  const authoritative = [
    {
      type: 'tools',
      cards: [
        { id: 'call-bash', name: 'bash', status: 'done', result: 'ok' },
        { id: 'call-complete', name: 'crew_complete', status: 'done', result: '{"outcome":"done"}' },
      ],
    },
  ];
  const merged = mergeSubagentStepSegments(streamed, authoritative);
  const tools = merged.find((segment) => segment.type === 'tools');
  assert.equal(tools.cards.length, 2);
  assert.deepEqual(
    tools.cards.map((card) => card.name).sort(),
    ['bash', 'crew_complete'],
  );
});

test('plan:step_done applies stepSegments so worker card includes crew_complete', () => {
  let message = {
    role: 'assistant',
    segments: [
      {
        type: 'tools',
        cards: [
          {
            id: 'parent-call',
            name: 'run_subagent',
            status: 'running',
            planRun: {
              phase: 'executing',
              steps: [
                {
                  index: 1,
                  status: 'running',
                  toolCallId: 'parent-call',
                  segments: [
                    {
                      type: 'tools',
                      cards: [{ id: 't1', name: 'read', status: 'done' }],
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    ],
  };
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_done',
    toolCallId: 'parent-call',
    step: 1,
    status: 'done',
    stepSegments: [
      {
        type: 'tools',
        cards: [
          { id: 't1', name: 'read', status: 'done' },
          { id: 't2', name: 'crew_complete', status: 'done', result: '{}' },
        ],
      },
    ],
  });
  const card = message.segments[0].cards[0];
  const stepTools = card.planRun.steps[0].segments.find((segment) => segment.type === 'tools');
  assert.equal(stepTools.cards.length, 2);
  assert.equal(stepTools.cards[1].name, 'crew_complete');
});


test('reconnect never completes a running sibling based on another card', () => {
  const branch = {
    id: 'b',
    name: 'fork_task',
    status: 'running',
    arguments: { tasks: Array.from({ length: 5 }, (_, index) => ({ content: `Task ${index + 1}`, status: 'pending' })) },
    planRun: { phase: 'executing', steps: [{ status: 'running' }] },
  };
  const done = { id: 'a', name: 'run_subagent', status: 'running', planRun: { phase: 'executing', steps: [{ status: 'done' }] } };
  for (const cards of [[done, branch], [branch, done]]) {
    const before = [{ id: 'm', isComplete: true, segments: [{ type: 'tools', cards }] }];
    const [restored] = settleCompletedPlanToolCards(JSON.parse(JSON.stringify(before)));
    assert.equal(restored.segments[0].cards.find((card) => card.id === 'a').planRun.phase, 'completed');
    assert.deepEqual(restored.segments[0].cards.find((card) => card.id === 'b'), branch);
  }
});

for (const stopReason of ['timeout', 'max_steps', 'incomplete_retries', 'checkpoint', 'doom_loop']) {
  test(`delegation keeps ${stopReason} through generic tool end, error, and snapshot repair`, () => {
    const started = applyStreamEventToPlanRun({ id: 'm', segments: [] }, {
      type: 'tool:start', id: 'branch', name: 'fork_task',
      arguments: JSON.stringify({ tasks: [{ content: 'Build', status: 'completed' }, { content: 'Test', status: 'in_progress' }] }),
    });
    const stopped = applyPlanEventToMessage(started, {
      type: 'plan:step_done', toolCallId: 'branch', step: 1, total: 1,
      status: 'incomplete', stopReason,
    });
    let settled = stopped;
    for (const type of ['tool:end', 'tool:error', 'tool:result']) {
      settled = applyStreamEventToPlanRun(settled, { type, id: 'branch', name: 'fork_task', content: 'partial handoff' });
      const card = settled.segments[0].cards[0];
      assert.equal(card.status, 'incomplete');
      assert.deepEqual(planCardPresentation(card, { todoTotal: 2, todoCompleted: 1 }), { phase: 'incomplete', stopReason });
      assert.equal(JSON.parse(card.arguments).tasks[1].status, 'in_progress');
    }
    const reopened = settleCompletedPlanToolCards([JSON.parse(JSON.stringify(settled))]);
    assert.equal(reopened[0].segments[0].cards[0].planRun.stopReason, stopReason);
  });
}

test('legacy pipeline checkpoint does not complete steps that never started', () => {
  let message = applyStreamEventToPlanRun({ id: 'legacy', segments: [] }, {
    type: 'tool:start', id: 'legacy-call', name: 'create_plan',
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:steps', toolCallId: 'legacy-call',
    steps: [{ role: 'runner' }, { role: 'summarizer' }],
  });
  message = applyPlanEventToMessage(message, {
    type: 'plan:step_done', step: 1, status: 'incomplete', stopReason: 'max_steps',
  });
  message = settleRunningCreatePlanCards(message, { reason: 'completed' });
  const card = message.segments[0].cards[0];
  assert.equal(card.status, 'incomplete');
  assert.equal(card.planRun.stopReason, 'max_steps');
  assert.deepEqual(card.planRun.steps.map((step) => step.status), ['incomplete', 'pending']);
});

test('child final snapshots update all live tool groups without flattening or duplicating them', () => {
  const streamed = [
    { type: 'tools', cards: [{ id: 'a', name: 'read', startedAt: 'first' }] },
    { type: 'thinking', text: 'checking' },
    { type: 'tools', cards: [{ id: 'b', name: 'read' }] },
    { type: 'handoff', text: 'done' },
  ];
  const snapshot = [{ type: 'tools', cards: [
    { id: 'a', name: 'read', status: 'done' },
    { id: 'b', name: 'read', status: 'done' },
  ] }];
  const merged = mergeSubagentStepSegments(streamed, snapshot);
  assert.deepEqual(merged.map(segment => segment.type), ['tools', 'thinking', 'tools', 'handoff']);
  assert.deepEqual(merged.filter(segment => segment.type === 'tools').flatMap(segment => segment.cards)
    .map(card => [card.id, card.status]), [['a', 'done'], ['b', 'done']]);
  assert.equal(merged[0].cards[0].startedAt, 'first');
});
