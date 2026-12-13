# System prompt ownership and size

Keep shared rules in one owned layer. Review the assembled model request when
changing prompts; a short individual block can still repeat another layer.

| Layer | Owner | Content |
| --- | --- | --- |
| Shared base | `default-system-prompt.js`, `shell-profile.js` | Shell safety, source tools, editing rules, task lifecycle, tool argument examples, web tool discovery, writing, environment |
| Soul | `soul.js`, selected preset | Tone; coding presets may also influence engineering approach within correctness, security, and user constraints |
| Project and skills | `system-prompt-composer.js` | Project instructions and selected skill index, preserved as supplied |
| Execution mode | `chat-runtime.js:buildExecutionModePromptBlock` | Daily interaction/research or coding workflow, quality, delegation, and material decisions |
| Crew overlay | `crew-store.js:buildCrewModePromptBlock` | Coordinator workflow instead of ordinary daily/coding mode rules |
| Reply language | `reply-language.js` | Response and durable prose language, including memory; do not repeat language rules in the memory guide |
| Bootstrap memory | `memory-prompt.js`, `chat-runtime.js` | Session snapshot at the end when enabled; reused across turns and session reloads |

The shared base precedes the reply-language directive, Soul, project instructions,
and skill index. The runtime inserts the mode block just before bootstrap memory.
Turn-specific recall, hooks, and skill routing go in the user turn. The initial
project overview is retained in history; later turns can add refreshed matches.
Forks inherit the parent system text and tool definitions. Subagents assemble
their own shell prompt and carry the scoped task separately.

## Project rules

By default Codemini injects both `AGENTS.md` and `CLAUDE.md` from the session's
workspace before the first model request. Lowercase filenames and `Claude.md`
are accepted; canonical filenames win over aliases. Existing
`.agents/AGENTS.md`, `.agents/agents.md`, and `.codemini/AGENTS.md` are fallbacks
for the AGENTS slot in that same workspace. The loader does not search parent
directories or resolve project rules outside the workspace. Directory-specific
rules can still be attached to file reads by the existing nested loader.

Project instruction bodies share the `context.project_instructions_max_chars`
budget (12,000 by default). Prefer AGENTS.md if the project files conflict;
neither can grant permissions or change sandbox and approval policy. Edit the
files to update the instructions on the next turn.

To opt out, use Web Settings > Context > Load project instructions automatically,
or run `codemini config set context.project_instructions_enabled false`.
The existing switch also controls user-level and nested instruction loading.

`prompt-request-audit.js` compares normalized request sections and identifies
local changes. A deferred tool activation changes the tool list. Provider cache
use is reported separately by `model-usage.js`, which distinguishes missing cache
fields from a reported zero.

Do not deduplicate arbitrary supplied project, skill, or memory text by line or
substring. Repetition there may be intentional. Remove overlapping rules at
their authored source instead. Preserve platform-specific tool argument names,
sandbox boundaries, generated-file workflows, and Crew coordinator restrictions.

## 2026-10-26 size comparison

JavaScript string lengths in the same workspace, with sandbox disabled,
coding Soul `Default`, daily Soul `Soft`, Simplified Chinese reply language,
and no project, skill, or memory content. Counts include the shared base, Soul
and guard, execution mode, and reply-language directive. Workspace paths and
presets affect these totals; these are character counts, not tokenizer results
or measured billing/cache savings.

| Host / mode | Before | After | Reduction |
| --- | ---: | ---: | ---: |
| Windows / daily | 7,400 | 6,467 | 12.6% |
| Windows / coding | 9,269 | 7,297 | 21.3% |
| Linux / daily | 7,193 | 6,222 | 13.5% |
| Linux / coding | 9,012 | 7,052 | 21.7% |
| macOS / daily | 7,195 | 6,224 | 13.5% |
| macOS / coding | 9,014 | 7,054 | 21.7% |

The coding quality rules were added within this smaller total. Savings come
from shared tool/editing rules, compact delegation and decision guidance,
web examples, and removal of generic writing rules repeated in the default Soul.

## Verification

- `tests/system-prompt-composition.test.js`: assembled daily/coding layers for
  Windows, Linux, macOS and OS confinement configurations, plus Crew overlay,
  supplied instruction preservation, size budgets, memory placement, and
  tool examples checked against the registered schemas.
- `tests/memory-cache-prefix.test.js`: actual local model requests across turns,
  including full base prompts, project instructions, frozen memory, and exactly
  one execution-mode/language/Soul guard block.
- `tests/default-system-prompt.test.js` and `tests/workflow-route.test.js`:
  platform tools, sandbox restrictions, disabled search, and coding-only quality.

Use `node scripts/run-tests.js <test paths>` for focused checks and `npm test`
for the full suite; the wrapper isolates the real user configuration.
