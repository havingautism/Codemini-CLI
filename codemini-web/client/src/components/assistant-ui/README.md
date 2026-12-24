# assistant-ui Elements in Codemini

These are the React sources distributed by the [assistant-ui registry](https://www.assistant-ui.com/components) under the [MIT license](./LICENSE). Vite includes a copy of the license from `client/public/assistant-ui-LICENSE.txt`.

Fetch individual registry entries from `https://r.assistant-ui.com/styles/new-york/{name}.json`. The original entries are `elements-approval-card`, `elements-composer`, `elements-elicitation-form`, `elements-option-list`, `elements-reasoning`, `elements-tool-call`, `elements-tool-group`, `tooltip-icon-button`, `elements-file-tree`, `elements-message-queue` and their shared helpers. The dialog content, header and title are extracted from `assistant-modal`. They use Radix Dialog for focus trapping and centered positioning. Codemini supplies the content in place of the floating Thread widget.

Keep local changes when updating these files. The composer uses a textarea. The interaction components expose translated labels, disabled states and controlled answers. Tool rows support file actions and diff previews. Radix publishes its open state via `data-state`. Codemini owns the conversation stream, permission decisions, and draft storage.

FileTree supports collapsible directories and custom preview rows. MessageQueue accepts local reorder actions. ToolGroup is rendered without a card around the process.

## Additional Elements

The [Elements catalog](https://www.assistant-ui.com/elements) uses the same registry. Each local filename corresponds to an upstream entry prefixed with elements-.

- MessagePair renders one role per virtualized message. Streamdown and the session runtime still own token order. MessageActions provides copy feedback and slots for the existing fork, note and retry controls.
- AgentPlan receives each task's recorded status independently. AgentStatus, ThinkingIndicator and GenerationLoader describe runtime or loading state. ErrorState receives the existing retry handler.
- ThreadList is split into reusable ThreadRow components so projects can retain their grouping and paging. ThreadSearch uses server-ranked results, supports keyboard navigation and skips locked sessions.
- EmptyState retains the activity graph. Sources, MemoryChips and ArtifactCard use local data, localized labels and the existing isolated HTML viewer.
- SettingsPanel's segmented selector and switch are extracted for schema-driven settings and use Radix for keyboard and form behavior.
- ComposerContext uses the measured or estimated context total and the existing breakdown. A Radix popover keeps the panel operable on touch screens.
- CodeDiff renders the compact patch view for approvals, tools, session changes and Git. The inline view shows line numbers and Shiki syntax colors without Git transport headers. A write without a known original shows proposed content without claiming a net addition.
