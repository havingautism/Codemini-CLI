# assistant-ui Elements in Codemini

These are the React sources distributed by the [assistant-ui registry](https://www.assistant-ui.com/components) under the [MIT license](./LICENSE). Vite includes a copy of the license from `client/public/assistant-ui-LICENSE.txt`.

Fetch individual registry entries from `https://r.assistant-ui.com/styles/new-york/{name}.json`. The original entries are `elements-approval-card`, `elements-composer`, `elements-elicitation-form`, `elements-option-list`, `elements-reasoning`, `elements-tool-call`, `elements-tool-group`, `tooltip-icon-button`, `elements-file-tree`, `elements-message-queue` and their shared helpers. The dialog content, header and title are extracted from `assistant-modal`. They use Radix Dialog for focus trapping and centered positioning. Codemini supplies the content in place of the floating Thread widget.

Keep local changes when updating these files. The composer uses a textarea. The interaction components expose translated labels, disabled states and controlled answers. Tool rows support file actions and diff previews. Radix publishes its open state via `data-state`. Codemini owns the conversation stream, permission decisions, and draft storage.

FileTree supports collapsible directories and custom preview rows. MessageQueue accepts local reorder actions. ToolGroup is rendered without a card around the process.
