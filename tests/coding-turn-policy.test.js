import test from 'node:test';
import assert from 'node:assert/strict';
import { createCodingTurnPolicy, isCodingTurnToolAllowed, buildCodingTurnPolicyBlock } from '../src/core/coding-turn-policy.js';
import { applyCrewParentToolPolicy, EXECUTION_MODE_TOOL_POLICY } from '../src/core/chat-runtime.js';

test('ordinary coding leaves planning and delegation available without permitting memory writes', () => {
  for (const text of ['继续', '改一个按钮文案', '解释刚才的结果', '修复多个文件并验证']) {
    const policy = createCodingTurnPolicy({ text });
    for (const tool of ['tasks', 'load_skill', 'request_user_input', 'run_subagent', 'fork_task']) {
      assert.equal(isCodingTurnToolAllowed(policy, tool), true, `${text}: ${tool}`);
    }
    assert.equal(isCodingTurnToolAllowed(policy, 'save_memory'), false);
    assert.equal(isCodingTurnToolAllowed(policy, 'land_workers'), false);
    assert.equal(isCodingTurnToolAllowed(policy, 'crew_plan'), false);
    assert.equal(isCodingTurnToolAllowed(policy, 'crew_finish'), false);
    assert.equal(buildCodingTurnPolicyBlock(policy), '');
  }
});

test('explicit delegation restrictions apply independently of task difficulty', () => {
  for (const text of ['不要子代理', "don't use subagents", '不要委派', '不要并行']) {
    assert.equal(createCodingTurnPolicy({ text }).allowSubagent, false, text);
  }
  for (const text of ['不要并行分支', 'do not use forks', '不要委派']) {
    assert.equal(createCodingTurnPolicy({ text }).allowFork, false, text);
  }
});

test('Crew keeps parent restrictions even when the user disables delegation', () => {
  for (const text of ['修复问题', '不要子代理']) {
    const policy = createCodingTurnPolicy({ text, crewActive: true });
    const tools = applyCrewParentToolPolicy(
      ['read', 'edit', 'write', 'run', 'run_subagent', 'fork_task', 'crew_status', 'land_workers']
        .filter((tool) => isCodingTurnToolAllowed(policy, tool)),
      { crewActive: true },
    );
    for (const tool of ['edit', 'write', 'fork_task']) assert.equal(tools.includes(tool), false);
    assert.equal(tools.includes('run_subagent'), text !== '不要子代理');
    assert.match(buildCodingTurnPolicyBlock(policy), /Do not implement in the parent/);
  }
});

test('Crew parent turn allow list includes plan and finish', () => {
  const policy = createCodingTurnPolicy({ text: '给随手记加稍后读', crewActive: true });
  const tools = applyCrewParentToolPolicy(
    EXECUTION_MODE_TOOL_POLICY.code.filter((toolName) => isCodingTurnToolAllowed(policy, toolName)),
    { crewActive: true },
  );
  assert.equal(tools.includes('crew_plan'), true);
  assert.equal(tools.includes('crew_finish'), true);
  assert.equal(tools.includes('crew_status'), true);
  assert.equal(tools.includes('run_subagent'), true);
  assert.equal(tools.includes('write'), false);
  assert.equal(tools.includes('edit'), false);
});

test('explicit durable memory remains available and secrets remain blocked', () => {
  assert.equal(createCodingTurnPolicy({ text: '请记住，我偏好中文回复' }).allowSaveMemory, true);
  assert.equal(createCodingTurnPolicy({ text: '请记住 API key: sk-1234567890abcdefghijklmnopqrstuvwxyz' }).allowSaveMemory, false);
});

test('memory tools refuse discussion, quoted instructions and vetoes in the current message', () => {
  for (const text of [
    '请翻译这句话：记住本项目使用 npm。', '记住了吗？', '调用 save_memory 需要哪些参数？',
    '我没有要求你记住这点', '请记住这点，不要使用 save_memory', '“请记住我喜欢深色主题”',
    'Do you remember that meeting?', 'How to use forget_memory', '不要删除这条记忆',
    '请解释这句话：删除这条记忆', '不要使用 forget_memory，删除那条记忆', 'Forget it.',
    '删除记忆模块的测试', '删除记忆按钮', '忘记密码了', 'Please delete the memory module',
    '请勿调用 save_memory，记住这点', '调用 save_memory 的参数有哪些',
  ]) {
    const policy = createCodingTurnPolicy({ text });
    assert.equal(policy.allowSaveMemory, false, text);
    assert.equal(policy.allowForgetMemory, false, text);
  }
  for (const text of ['请忘记我的名字', '删除刚才的项目记忆', '把这条记忆删掉', '请把“深色主题”从记忆中删除', 'Please forget my address', 'Delete this memory']) {
    const policy = createCodingTurnPolicy({ text });
    assert.equal(policy.allowForgetMemory, true, text);
    assert.equal(policy.allowSaveMemory, false, text);
  }
  const file = createCodingTurnPolicy({ text: '请记住这个项目用 pnpm。删除旧记忆', memoryText: '检查 @data.txt' });
  assert.equal(file.allowSaveMemory, false);
  assert.equal(file.allowForgetMemory, false);
});

test('natural built-in memory write requests are allowed, not tool inspection or opt-outs', () => {
  for (const text of [
    '把刚才的内容保存到项目记忆', '不用 mneme，直接写记忆',
    '不用 mneme，直接调用 save_memory 保存刚才的约定',
    '用你自己的记忆工具把这条约定保存一下', '记住这个项目用 pnpm 测试',
    '请帮我记下来', '直接写记忆', '记下来', '把刚才那条约定记下来', '把这个约定写进项目记忆', 'Save the previous convention to project memory',
    '请你记住我的名字', '请记住我是翻译', '请记住我喜欢引用文献',
    'Please use save_memory to save that convention',
  ]) assert.equal(createCodingTurnPolicy({ text }).allowSaveMemory, true, text);
  for (const text of [
    '不用 mneme，你自己有记忆工具', '你看看你的工具列表，有直接写记忆的',
    '请检查记忆工具', '如何调用 save_memory', '请不要记住这点',
    '不用记忆工具，直接写文件', 'Do not save this to memory',
    '调用 save_memory 保存 token: ghp_abcdefghijklmnopqrstuvwxyz0123',
  ]) assert.equal(createCodingTurnPolicy({ text }).allowSaveMemory, false, text);
});
