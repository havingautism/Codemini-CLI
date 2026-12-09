import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { buildDefaultSystemPrompt } from '../src/core/default-system-prompt.js';
import { buildExecutionModePromptBlock } from '../src/core/chat-runtime.js';
import { composeSystemPrompt, insertBeforeVolatileTail } from '../src/core/system-prompt-composer.js';
import { resolveShellContext } from '../src/core/shell-profile.js';
import { buildCrewModePromptBlock } from '../src/core/crew-store.js';
import { getBuiltinTools } from '../src/core/tools.js';

// Check the assembled layers: individual prompt budgets miss repeated rules
// and mode leakage introduced by composition. Fixed fake root so budgets do
// not depend on where the suite runs.
const FAKE_ROOT = '/home/dev/project';
const environments = [
  ...['win32', 'linux', 'darwin'].map((platform) => ({ platform, backend: 'direct', sandbox: { enabled: false } })),
  { platform: 'win32', backend: 'os', sandbox: { enabled: true, backend: 'os', mode: 'workspace-write' } },
  { platform: 'linux', backend: 'os', sandbox: { enabled: true, backend: 'os', mode: 'read-only' } },
  { platform: 'darwin', backend: 'os', sandbox: { enabled: true, backend: 'os', mode: 'workspace-write' } },
];
for (const { platform, backend, sandbox } of environments) {
  for (const mode of ['normal', 'coding']) {
    test(`${platform}/${backend}/${mode} composes each owned layer once and keeps memory last`, async () => {
      const config = {
        sandbox,
        soul: { coding: 'Default', daily: 'Soft' },
        ui: { reply_language: 'zh' },
      };
      const project = '<project_instructions>Keep the local contract.</project_instructions>';
      const skills = '<skills>Use the selected workflow.</skills>';
      const memory = '<relevant_memory>Stable fixture memory.</relevant_memory>';
      const command = resolveShellContext(config, { platform, cwd: FAKE_ROOT });
      const composed = await composeSystemPrompt({
        shellRulesPrompt: await buildDefaultSystemPrompt(config, { platform, workspaceRoot: FAKE_ROOT }),
        config,
        workspaceRoot: FAKE_ROOT,
        soulContext: mode === 'coding' ? 'coding' : 'daily',
        projectInstructionsSnippet: project,
        skillsPrompt: skills,
        memorySnapshot: memory,
      });
      // Mirrors askModel: the mode block goes right before the memory tail.
      const prompt = insertBeforeVolatileTail(
        composed,
        buildExecutionModePromptBlock(mode, command.commandPlatform, command.shell, config),
      );
      const markers = ['# Tool discipline', '# Natural writing', '<environment>', '[Reply language]', project, skills, 'Execution Mode:', memory];
      for (const marker of markers) {
        assert.equal(prompt.split(marker).length - 1, 1, marker);
      }
      // Stable layers first, volatile last: core -> platform -> sandbox ->
      // env -> reply language -> soul -> AGENTS.md -> skills -> mode -> memory.
      for (let i = 1; i < markers.length; i += 1) {
        assert.ok(prompt.indexOf(markers[i - 1]) < prompt.indexOf(markers[i]), `${markers[i - 1]} before ${markers[i]}`);
      }
      assert.ok(prompt.endsWith(memory));
      // Everything above the mode block is identical across modes.
      assert.ok(prompt.startsWith(composed.slice(0, composed.indexOf(memory)).trimEnd()));
      assert.match(prompt, /Respond in Simplified Chinese/);
      if (command.commandPlatform === 'win32') {
        assert.match(prompt, /PowerShell coding guidelines/);
        assert.match(prompt, /"old_string":/);
      } else {
        assert.match(prompt, /Bash coding guidelines/);
        assert.match(prompt, /"old_string":/);
        assert.doesNotMatch(prompt, /apply_patch|PowerShell coding guidelines/);
      }
      assert.ok(prompt.length < (mode === 'coding' ? 7800 : 7000), `assembled prompt grew to ${prompt.length}`);
      if (mode === 'coding') {
        assert.match(prompt, /Implementation quality:/);
        // The bundled Default soul restates the base tone, so it is omitted.
        assert.doesNotMatch(prompt, /\[Soul preset:|\[Soul guard\]|Markdown images/);
      } else {
        assert.doesNotMatch(prompt, /Implementation quality:|Delegation:/);
        assert.equal(prompt.split('[Soul preset:').length - 1, 1);
        assert.match(prompt, /tone and personality only/);
        assert.ok(prompt.indexOf('[Reply language]') < prompt.indexOf('[Soul preset:'));
        assert.ok(prompt.indexOf('[Soul guard]') < prompt.indexOf(project));
        assert.match(prompt, /This UI renders Markdown images/);
      }
    });
  }
}

test('Crew composition keeps coordinator restrictions without ordinary coding or daily mode rules', async () => {
  const prompt = await composeSystemPrompt({
    shellRulesPrompt: await buildDefaultSystemPrompt({ sandbox: { enabled: false } }, { workspaceRoot: FAKE_ROOT }),
    config: { soul: { coding: 'Default' } },
    soulContext: 'coding',
    includeMemory: false,
    includeProjectInstructions: false,
    extraPrompts: [buildCrewModePromptBlock({ active: true, base: 'main' })],
  });
  assert.equal(prompt.split('Crew Mode: on').length - 1, 1);
  assert.doesNotMatch(prompt, /Execution Mode:|Implementation quality:|Delegation:/);
  assert.match(prompt, /Do not implement, answer the coding question yourself, or edit the main checkout/);
  assert.match(prompt, /fork_task is not available/);
});

test('composition preserves intentional repeats in supplied project and skill instructions', async () => {
  const instruction = 'Keep this project-specific rule verbatim.';
  const prompt = await composeSystemPrompt({
    shellRulesPrompt: 'BASE',
    includeSoul: false,
    includeMemory: false,
    projectInstructionsSnippet: `<project_instructions>${instruction}</project_instructions>`,
    skillsPrompt: `<skills>${instruction}</skills>`,
  });
  assert.equal(prompt.split(instruction).length - 1, 2);
  assert.doesNotMatch(prompt, /Soul guard|relevant_memory/);
});

for (const platform of ['win32', 'linux', 'darwin']) {
  test(`${platform} advertised example arguments match the registered tool schemas`, async () => {
    const config = { sandbox: { enabled: false } };
    const tools = getBuiltinTools({ config, workspaceRoot: FAKE_ROOT, platform });
    try {
      const system = await buildDefaultSystemPrompt(config, { platform, workspaceRoot: FAKE_ROOT });
      const examples = [...system.matchAll(/^Tool: (\w+)\((.+)\)$/gm)];
      assert.ok(examples.length, 'shared prompt advertises tool examples');
      for (const [, name, args] of examples) {
        const definition = tools.definitions.find((entry) => entry.function.name === name);
        assert.ok(definition, `${name} is shown as a direct tool`);
        const parsed = z.fromJSONSchema({ ...definition.function.parameters, additionalProperties: false })
          .safeParse(JSON.parse(args));
        assert.ok(parsed.success, `${name}: ${parsed.error?.message}`);
      }
    } finally {
      await tools.dispose?.();
    }
  });
}
