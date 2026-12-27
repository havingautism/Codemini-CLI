import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

test('conversation folds use a disclosure tree instead of nested surface cards', async () => {
  const css = await fs.readFile('codemini-web/client/style.css', 'utf8');
  const toolCard = await fs.readFile(
    'codemini-web/client/src/components/ToolCard.jsx',
    'utf8',
  );
  const bubble = await fs.readFile(
    'codemini-web/client/src/components/MessageBubble.jsx',
    'utf8',
  );
  const trajectory = await fs.readFile(
    'codemini-web/client/src/components/TrajectoryPanel.jsx',
    'utf8',
  );
  const todo = await fs.readFile(
    'codemini-web/client/src/components/TodoList.jsx',
    'utf8',
  );
  const plan = await fs.readFile(
    'codemini-web/client/src/components/PlanToolCard.jsx',
    'utf8',
  );
  const en = await fs.readFile('codemini-web/client/i18n/en.js', 'utf8');
  const zh = await fs.readFile('codemini-web/client/i18n/zh.js', 'utf8');

  assert.match(
    css,
    /\.codemini-disclosure-row \{[\s\S]*?color: var\(--text-process\);[\s\S]*?font-size: 13px;/,
  );
  assert.match(css, /\.codemini-disclosure-tree \{/);
  assert.match(
    css,
    /\.codemini-disclosure-tree \{[\s\S]*?padding-left: 16px;/,
  );
  assert.match(css, /border-left: 1px solid var\(--border-default\)/);
  assert.match(css, /\.codemini-disclosure-payload \{/);
  assert.match(
    css,
    /\.codemini-disclosure-payload\.codemini-disclosure-scroll \{[\s\S]*?overflow-y: auto;/,
  );
  assert.match(
    css,
    /\.codemini-disclosure-row:hover,\s*\.codemini-disclosure-row:active,\s*\.codemini-disclosure-row:focus-visible \{\s*background: transparent;\s*color: var\(--text-process-hover\);/,
  );
  assert.match(css, /--text-process-hover:/);

  assert.match(toolCard, /FILE_PATH_ARG_TOOLS/);
  assert.match(toolCard, /codemini-disclosure/);
  assert.doesNotMatch(
    toolCard,
    /embedded \? "rounded-md" : "codemini-message-surface"/,
    'tool rows must not wrap in message-surface cards',
  );

  assert.match(bubble, /codemini-disclosure-tree/);
  assert.match(
    toolCard,
    /card\.status === "running" \? \(\s*<Spinner/,
    'running tools use an inline dots loader instead of a trailing status layer',
  );
  assert.doesNotMatch(
    toolCard,
    /runningLabel/,
    'running tools should not render a text status layer under the row',
  );
  assert.match(css, /\.loading-dots--tool \{/);
  assert.match(css, /\.loading-dots--tool \{[\s\S]*?color: var\(--text-primary\);/);
  assert.match(
    bubble,
    /status === "running"\) \{\s*return <Spinner className="loading-dots--tool"/,
    'collapsed running tool groups use the same inline dots loader',
  );
  assert.match(bubble, /formatToolGroupSummaryLabel/);
  assert.match(plan, /<Process segments=\{process\} running=\{/);
  assert.match(bubble, /<PlanToolCardGroup cards=\{planCards\} Process=\{DelegatedWorkProcess\}/);
  assert.match(
    bubble,
    /function DelegatedWorkProcess[\s\S]*?if \(!running\) return <AnswerProcessFold[\s\S]*?return renderLiveGroups/,
    'delegated work shares the main live timeline and settled fold',
  );
  assert.match(bubble, /<AssistantToolGroup\s+className="codemini-answer-fold codemini-disclosure my-2 max-w-none"/);
  assert.match(bubble, /<ProcessTimeline groups=\{groups\} \/>\s*<\/AssistantToolGroup>/,
    'the process fold ends at the timeline without duplicate file chips');
  assert.match(bubble, /<FileChangesSummary changes=\{mergedFileChanges\} \/>/);
  const elements = 'codemini-web/client/src/components/assistant-ui/elements/';
  const group = await fs.readFile(elements + 'tool-group.tsx', 'utf8');
  const call = await fs.readFile(elements + 'tool-call.tsx', 'utf8');
  assert.doesNotMatch(group, /paper|CheckIcon|XIcon|border-t/);
  assert.match(call, /failed \? "bg-red-500" : "bg-emerald-500"/);
  assert.match(toolCard, /bg-amber-400/);
  assert.doesNotMatch(
    bubble,
    /before:absolute before:left-0 before:top-0 before:bottom-1 before:w-px/,
    'nested process folds should use the shared tree rail, not per-box borders',
  );

  assert.match(trajectory, /w-\[7\.5rem\]/);
  assert.doesNotMatch(trajectory, /trajectoryTokens/);
  assert.doesNotMatch(trajectory, /codemini-trajectory-cell/);
  assert.doesNotMatch(trajectory, /<ToolCard/);
  assert.doesNotMatch(trajectory, /conversationVisual/);
  assert.match(trajectory, /inspectToolName/);
  assert.match(trajectory, /sourceCard\?\.name/);
  assert.match(trajectory, /codemini-inspect-pane/);

  assert.match(todo, /<ToolGroup\s+className="codemini-answer-fold codemini-disclosure max-w-none"/);
  assert.match(todo, /<TodoList todos=\{displayTodos\} showProgress=\{false\}/);
  assert.doesNotMatch(todo, /codemini-disclosure-tree/);
  assert.match(todo, /variant === "dock"/);
  assert.match(todo, /codemini-message-surface/);
  assert.match(todo, /<AgentPlan/);
  const planRows = await fs.readFile('codemini-web/client/src/components/assistant-ui/elements/agent-plan.tsx', 'utf8');
  assert.match(planRows, /item.status === "in_progress"/);
  assert.match(planRows, /<Loader2Icon[\s\S]*?animate-spin motion-reduce:animate-none/);
  assert.match(plan, /DisclosureRowButton/);
  assert.doesNotMatch(plan, /codemini-message-surface/);
  assert.doesNotMatch(
    plan,
    /flex items-start gap-2 px-1 text-\[12px\] leading-relaxed/,
    'task details should stack label above payload, not sit inline',
  );
  assert.match(
    plan,
    /function SubagentTaskDetails[\s\S]*?codemini-delegation-brief[\s\S]*?planStepTask[\s\S]*?codemini-delegation-brief-content[^"]*max-h-48[^"]*overflow-y-auto/,
  );
  assert.doesNotMatch(
    plan,
    /function SubagentTaskDetails[\s\S]*?<(?:details|summary)[\s\S]*?function SubagentDependencyDetails/,
    'task details stay open instead of folding',
  );
  assert.match(
    plan,
    /isDelegationCard \? <SubagentTaskDetails task=\{goal\} \/> : null\}/,
  );
  assert.match(
    plan,
    /function StepAnswer[\s\S]*?<section[^>]*aria-label=\{t\("subagentHandoff"\)\}>[\s\S]*?<StreamdownRenderer text=\{text\} streaming=\{false\} inlineEmbeds=\{false\} className="codemini-compact-md" \/>[\s\S]*?function StepBody/,
    'handoffs should render as a static title and payload like task details',
  );
  assert.match(
    plan,
    /function StepAnswer[\s\S]*?codemini-delegation-frame[^"]*max-h-48[^"]*overflow-y-auto[\s\S]*?function StepUsage/,
    'long handoffs should scroll inside the same height limit as task details',
  );
  assert.doesNotMatch(
    plan,
    /function StepAnswer[\s\S]*?(?:DisclosureRowButton|setOpen|preview)[\s\S]*?function StepBody/,
    'handoffs should not expose preview text or disclosure state',
  );
  assert.match(en, /forkBranch: "Parallel task"/);
  assert.match(zh, /forkBranch: "并行任务"/);
  assert.match(plan, /: isFork\s*\? t\("forkBranch"\)/);
  assert.doesNotMatch(
    plan,
    /isSubagent \|\| isFork \? \([\s\S]*?<SubagentAvatar/,
    'parallel tasks should not render branch avatars',
  );
});
