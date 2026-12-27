# Scheduled tasks

The Web sidebar's **Scheduled tasks / 定时任务** page manages durable tasks and their latest 100 run records. Each run creates a fresh session with a fixed prompt, project directory, and daily (`normal`) or coding (`code`, also accepts `plan`) mode. It uses the configured provider/model and the normal Soul, project, skills, memory, and permission machinery. Task mode does not update the user's global execution-mode preference.

## Optional Goal execution

Check **Enable Goal / 启用 Goal** to use the prompt as the objective. You can also specify acceptance criteria, constraints and a round limit. Each scheduled trigger and **Run now** starts a new goal with its own session and budget. The default is 20 rounds. Unlimited removes the round cap, while stalls, blockers, errors and successful verification still stop the loop. A long run can delay other tasks on the same worker.

The editor sends `goalOptions` with `criteria`, `constraints` and `roundLimit` (a positive integer or `null` for unlimited). The objective allows 4000 characters and each optional text field allows 2000. Setting `goalOptions` to `null` disables Goal. Omitting it on an update preserves the saved choice. Existing tasks run as ordinary prompts.

One round is an execution pass followed by an acceptance review. Enter one acceptance criterion per line. For a response delivered entirely in chat, the reviewer checks the answer and quotes it for each criterion. Goals that require external actions or checks still need successful tool evidence for each criterion. A progress report alone cannot verify a goal.

A denied operation stays blocked. The reviewer can accept a complete result if it verifies every criterion independently and identifies the denied operation as optional. If the review is interrupted after evidence was saved, resuming retries the review before running any more work.

Goal work uses the active model profile. Acceptance uses the background profile, falling back to the main profile when unassigned. Each request gets its own timeout and up to the configured number of retries for temporary failures. Zero disables those retries. A manual acceptance retry gets a fresh budget and uses the saved evidence. Interrupted replies with partial output use the separate auto-continue setting.

Only a verified goal counts as completed. Paused and exhausted goals appear under **Needs attention / 待处理**. Open the run's chat to inspect the goal card and resume manually. The next scheduled trigger always starts fresh. Failed goals appear as failed runs.

## Scheduling and background lifecycle

- Supports one-time timestamps, whole-minute intervals, daily times, and selected weekdays. Daily/weekly schedules store an explicit IANA timezone; one-time timestamps store an absolute instant.
- Daily/weekly schedules follow local wall-clock time. Missing times during a daylight-saving transition are skipped. A claimed local date is excluded from the next occurrence, so a repeated DST hour does not cause a second run that day.
- Tasks and run snapshots live in the global SQLite database (schema 23). Creation, edits, pause/resume, and due-run claims are transactional. Queued runs keep the task definition, including approval mode and Goal settings, they were created with.
- A detached, hidden Node process runs tasks independently of the browser and Web server. Creating/enabling a task, requesting a manual run, opening Web with pending work, or `codemini schedule start` starts it. No new package or OS service is installed.
- A SQLite lease elects one worker per global data directory. It renews every 10 seconds with a 90-second lease. Each task has at most one queued/running execution; the worker executes runs serially. Idle release and pending-work checks share one transaction to avoid losing a just-queued run.
- Closing the browser or Web server does not stop this worker. The computer must remain awake/on and have access to the configured provider. After reboot, open Web or run `codemini schedule start`; automatic OS-login startup is not installed.
- After downtime, an overdue task runs once. Repetitions missed during downtime are coalesced, and the next occurrence is calculated after the actual claim time. A late one-time task runs once, then disables itself.
- Pausing affects future scheduled claims. An already queued/running execution continues. Deletion is refused until queued/running executions finish; deletion removes the task and run records, retaining the generated chat sessions.
- After a worker crash or force termination, a replacement can start after the old lease expires. It marks abandoned executions interrupted and does not automatically replay partially executed work. Start the worker from Web or the CLI if it stopped unexpectedly. Diagnostics are in `<global-config-dir>/scheduled-worker.log`.

## Permissions and sessions

Each task offers the same Review, Auto, and Full access approval modes as the chat composer. The selected policy applies only to that task and its generated session; it does not change global preferences. Older tasks retain the configured policy until edited. An actual tool-approval request pauses the background turn in place and marks the run **Needs attention / 待处理**. A user-input request follows the same path. The task detail links to the chat, which displays a continuation action. That action submits a continuation request; the model requests any needed command approval again through the ordinary interactive dialog. It does not approve the command itself. Once the user resumes, the background record becomes **Continued in chat / 已转入会话** rather than staying in the attention queue.

The editor requires only task content, schedule, workspace, and mode choices. The configured fast/lite model generates an emoji title from new or changed task content, with the existing session-title fallback if generation fails. Schedule-only edits retain the title. Scheduled sessions have an alarm icon at the right of their sidebar row. Historical user bubbles omit internal memory blocks while stored model context remains intact.

The Web runtime refuses to load/write/delete a session while its scheduled run is actively writing it. Chat links in the task page become available after the run finishes, fails, or needs attention. This prevents concurrent Web/background writers from overwriting the same transcript. Other interactive sessions continue normally.

The existing SSE connection synchronizes background task changes across pages and browser tabs. While clients are connected, one server timer checks a fixed-size SQLite revision/worker-lease record every two seconds. Database triggers advance task/run revisions transactionally, including writes from detached workers. Transcript chunks and worker heartbeats do not advance these revisions. Idle checks emit no events, and no browsers means no database checks. Reconnection includes the current revisions so missed changes are recovered.

Task lists and open task details refresh on scheduler events instead of polling every five seconds. Sidebar refreshes only on session-related run changes, retains pagination, coalesces overlapping requests and skips Git scans. Reads use paginated session summaries plus indexed status lookups; scheduler notifications contain only revisions and worker availability, never prompts or transcripts. Scheduled sessions appear under their existing general/active-project group even before the first message is written, display running/attention states, and become openable after the background writer stops.

The first version does not provide forced cancellation of a running background task, cron-expression entry, automatic retry after ambiguous partial execution, OS-login startup, or external notifications. Results and actionable errors appear in the task page and its generated sessions.

## Entry points

- `src/core/task-schedule.js`: validation and timezone-aware next occurrence.
- `src/core/scheduled-task-store.js`: tasks, run snapshots, atomic claims, worker lease.
- `src/core/scheduled-worker.js`: execution and worker loop.
- `src/core/scheduled-worker-process.js`: detached process startup.
- `src/commands/schedule.js`: `codemini schedule start|status`.
- `codemini-web/lib/scheduled-task-api.js`: authenticated task-management routes (the ordinary Web security layer runs first).
- `codemini-web/client/src/components/ScheduledTasksPanel.jsx`: task editor, lifecycle controls, run records.

## Verification

### Web library layout (2026-11-01)

The task library follows the Scrapbook and Deep Research pages: a full-width toolbar with filters/search, grid/list views, sorting, a library title/count, and tinted cards with a separate actions menu. Task colors are stable across sorting. Run history has its own filter entry; opening a task loads that task's own recent records rather than filtering only the global latest 100 records.

Creation, editing and task details use the existing Dialog components. Background status stays compact, with operational details in a help popover. Mobile and collapsed-sidebar navigation use the same top bar as Scrapbook/Research. Completed one-time tasks show completed rather than paused; expired one-time tasks offer Reschedule, which opens an editable future-time proposal before saving. Editing other fields preserves an unchanged one-time instant, including seconds and DST ambiguity.

UI helpers, scoped API requests and existing scheduler regressions passed 22/22; the Web build and source design scan passed. Windows browser automation could not reliably identify its current URL and stopped, so rendered desktop/mobile appearance and pointer/keyboard interactions remain unverified.

Use `node scripts/run-tests.js tests/scheduled-tasks.test.js tests/scheduled-worker-web.test.js tests/sqlite-storage.test.js tests/runtime-pool.test.js`, `npm test`, and `npm run build:web`.

The integration test starts an isolated Web server and local simulated model, creates a task through HTTP, terminates that Web server before the due time, and verifies completion by the detached worker. It also verifies coding/daily prompt separation, unchanged global mode, single-run semantics under concurrent worker starts, stopping for user input, and refusing a tool approval without modifying its sentinel file. No real provider or real user's task configuration is used.

2026-10-31 verification: the focused storage/runtime/UI/API group passed 29/29, the latest execution-specific group passed 10/10, and the Web build passed. The full-suite snapshot was 1466 passed, 6 failed, 5 skipped. Five failures match the earlier welcome/disclosure, Crew events/review, and shell-wrapper failures; the additional terminal resize assertion is timing-sensitive (it passed in the preceding full run). This is not a clean full-suite result. Source UI scanning reported no findings; rendered browser verification could not run because the in-app browser's loopback connection timed out.


### Workspace and timezone pickers (2026-11-02)

The editor uses a shared Radix Popover + cmdk searchable selector. Project choices include active sidebar projects, the saved project (even if no longer active), an explicit general workspace, and a Browse action. Browsing reuses ProjectSelector without opening or switching the current chat. Explicitly saving an empty project now resets an edited task to the general workspace; omitted project fields retain the previous directory.

ProjectSelector is shared with Add Project: root locations are clickable, typed paths navigate on Enter, folder names can be filtered, and selecting the current directory requires a separate confirmation. Loading/errors are visible, unavailable paths cannot be confirmed, and stale navigation responses are discarded. Parent navigation handles Windows drives, UNC shares, and POSIX roots.

Timezones come from Intl.supportedValuesOf with common/local/current fallbacks, translated names, current UTC offsets, IANA identifiers, and common Chinese city keywords. Saved values remain IANA zones, so scheduling still observes DST.

Verification: 26/26 focused tests and Web build passed. Browser checks passed for Chinese city search, Enter selection without submitting, directory navigation/confirmation, invalid-path recovery, project backfill, and desktop/390px layout. Full suite: 1493 tests, 1480 passed, 8 failed, 5 skipped; failures were in chat-empty-state, crew-events, crew-mode, crew-review, web-disclosure-tree, web-terminal (2), and write-coordinator, outside the changed picker behavior.
