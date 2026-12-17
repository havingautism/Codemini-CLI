import { useId, useMemo, useState } from "react";
import { Avatar, Style } from "@dicebear/core";
import bottts from "@dicebear/styles/bottts.json" with { type: "json" };
import {
  UserCircle,
} from "@/lib/icons";
import { SessionOrb } from "@/components/ui/spinner";
import { StreamdownRenderer } from "@/components/StreamdownRenderer.jsx";
import {
  DisclosureRowButton,
} from "@/components/DisclosureLeading.jsx";
import { TodoCard, TodoList } from "@/components/TodoList.jsx";
import { UsageBadge } from "@/components/UsageBadge.jsx";
import { ModelIdentityBadge } from "@/components/ModelIdentityBadge.jsx";
import { extractLatestTodoFromPlanSteps } from "@/lib/answer-process.js";
import { getTodoToolItems, parseMaybeJson } from "@/lib/tool-card-display.js";
import { cn } from "@/lib/utils";
import {
  planCardPresentation,
  isCompletedStatus,
  planPhaseTitle,
  shouldExpandPlanStep,
  stripDelegationTaskPrefix,
} from "@/lib/plan-ui-state.js";
import { describeCrewRunSubagent } from "../../../../src/core/tool-display.js";
import { shouldSuppressCrewTaskTodos } from "@/lib/crew-ui-state.js";
import { useApp } from "@/context/app-context.jsx";
import { t } from "../../i18n/index.js";

const SUBAGENT_AVATAR_STYLE = new Style(bottts);

const STATUS_DOT = {
  completed: "bg-[var(--accent-green)]",
  incomplete: "bg-amber-500",
  failed: "bg-[var(--accent-red)]",
  aborted: "bg-[var(--accent-orange)]",
  cancelled: "bg-[var(--accent-orange)]",
  waiting: "bg-[var(--accent-orange)]",
  blocked: "bg-[var(--accent-orange)]",
};

const STATUS_LABEL_KEY = {
  planning: "subagentStatusReady",
  executing: "subagentStatusRunning",
  waiting: "subagentStatusWaiting",
  completed: "subagentStatusDone",
  blocked: "subagentStatusBlocked",
  failed: "subagentStatusFailed",
  aborted: "subagentStatusAborted",
  cancelled: "subagentStatusCancelled",
};

const FORK_STATUS_LABEL_KEY = {
  planning: "forkStatusReady",
  executing: "forkStatusRunning",
  waiting: "forkStatusWaiting",
  completed: "forkStatusDone",
  blocked: "forkStatusBlocked",
  failed: "forkStatusFailed",
  aborted: "forkStatusAborted",
  cancelled: "forkStatusCancelled",
};

const INCOMPLETE_LABEL_KEY = {
  timeout: "delegationTimedOut",
  max_steps: "delegationStepLimit",
  doom_loop: "delegationRepeatedCall",
  incomplete_retries: "delegationRetryLimit",
  checkpoint: "delegationPaused",
};

function statusLabel(phase, kind = "subagent", stopReason = "") {
  if (phase === "incomplete") return t(INCOMPLETE_LABEL_KEY[stopReason] || "delegationIncomplete");
  if (phase === "returned") return t("delegationReturned");
  const keys = kind === "fork" ? FORK_STATUS_LABEL_KEY : STATUS_LABEL_KEY;
  return t(keys[phase] || (kind === "fork" ? "forkStatusReady" : "subagentStatusReady"));
}

function isRunSubagentCard(card) {
  return String(card?.name || "").toLowerCase() === "run_subagent";
}

function isForkCard(card) {
  return String(card?.name || "").toLowerCase() === "fork_task";
}

function isProcessSegment(segment) {
  return segment?.type === "thinking" || segment?.type === "tools";
}

function SubagentAvatar({ seed }) {
  const src = useMemo(
    () =>
      new Avatar(SUBAGENT_AVATAR_STYLE, {
        seed,
        size: 48,
        borderRadius: 50,
        backgroundColor: ["b6e3f4", "c0aede", "d1d4f9", "ffd5dc", "ffdfbf"],
      }).toDataUri(),
    [seed],
  );

  return <img src={src} alt="" className="size-5 shrink-0 rounded-full" />;
}

function splitStepSegments(segments = []) {
  const process = [];
  const answers = [];
  for (const segment of Array.isArray(segments) ? segments : []) {
    if (isProcessSegment(segment)) process.push(segment);
    else if (
      (segment?.type === "text" || segment?.type === "handoff") &&
      String(segment.text || "").trim()
    ) {
      answers.push(segment);
    }
  }
  return { process, answers };
}

function StepAnswer({ segment }) {
  const isHandoff = segment?.type === "handoff";
  const text = String(segment?.text || "").trim();
  if (!text) return null;

  if (!isHandoff) {
    return (
      <div className="text-[13px] leading-relaxed text-(--text-secondary)">
        <StreamdownRenderer
          text={text}
          streaming={segment.isStreaming}
          inlineEmbeds={false}
        />
      </div>
    );
  }

  return (
    <section className="min-w-0 break-words text-[13px] leading-relaxed text-(--text-secondary)" aria-label={t("subagentHandoff")}>
      <div className="mb-1 text-xs text-(--text-muted)">{t("subagentHandoff")}</div>
      <StreamdownRenderer text={text} streaming={false} inlineEmbeds={false} />
    </section>
  );
}

function StepBody({ step, Process }) {
  const segments = Array.isArray(step?.segments) ? step.segments : [];
  const { process, answers } = splitStepSegments(segments);
  const hasContent =
    process.length > 0 || answers.length > 0 || Boolean(step?.summary);
  const running = String(step?.status || "").toLowerCase() === "running";
  const waiting = String(step?.status || "").toLowerCase() === "waiting";

  if (!hasContent) {
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2 py-1 text-[12px] text-(--text-muted)">
          {running ? (
            <>
              <SessionOrb state="thinking" />
              <span>{t("thinking")}</span>
            </>
          ) : waiting ? (
            <>
              <span className="size-1.5 rounded-full bg-(--accent-orange)" />
              <span>{t("subagentStatusWaiting")}</span>
            </>
          ) : (
            "—"
          )}
        </div>
        {step?.usage ? (
          <div className="flex items-center justify-end gap-1">
            <ModelIdentityBadge
              sdkProvider={step.sdkProvider}
              model={step.model}
              showOnlyWhenDifferent
            />
            <UsageBadge usage={step.usage} />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      {process.length > 0 && Process && <Process segments={process} running={!isCompletedStatus(step?.status)} />}
      {answers.map((segment, index) => (
        <StepAnswer key={`ans-${index}`} segment={segment} />
      ))}
      {step?.summary && answers.length === 0 && (
        <div className="whitespace-pre-wrap text-[12px] text-(--text-secondary)">
          {step.summary}
        </div>
      )}
      {step?.usage ? (
        <div className="flex items-center justify-end gap-1">
          <ModelIdentityBadge
            sdkProvider={step.sdkProvider}
            model={step.model}
            showOnlyWhenDifferent
          />
          <UsageBadge usage={step.usage} />
        </div>
      ) : null}
    </div>
  );
}

function CrewWorkerMeta({ args, workers }) {
  const crew = describeCrewRunSubagent(args, { workers });
  if (!crew) return null;
  const paths = Array.isArray(args?.paths)
    ? args.paths.map((item) => String(item || "").trim()).filter(Boolean).join(", ")
    : "";
  const hint =
    crew.kind === "review"
      ? t("crewReviewHint")
      : crew.kind === "survey"
        ? t("crewSurveyHint")
        : t("crewWorkerHint");
  return (
    <div className="mb-1 px-1 text-[11px] leading-snug text-(--text-muted)">
      {hint}
      {paths ? ` · ${paths}` : ""}
    </div>
  );
}

function SubagentTaskDetails({ task }) {
  const text = String(task || "").trim();
  if (!text) return null;

  return (
    <details className="codemini-delegation-brief min-w-0">
      <summary className="cursor-pointer rounded-md px-1.5 py-0.5 text-xs leading-5 text-(--text-muted) hover:bg-(--bg-hover) focus-visible:outline-2 focus-visible:outline-(--accent-blue)">
        {t("planStepTask")}
      </summary>
      <div className="codemini-delegation-brief-content mt-0.5 max-h-48 overflow-y-auto break-words rounded-md bg-(--bg-subtle) px-2 py-1 text-(--text-secondary)">
        <StreamdownRenderer text={text} streaming={false} inlineEmbeds={false} />
      </div>
    </details>
  );
}

function SubagentDependencyDetails({ step, dependsOn = [] }) {
  const dependencies =
    Array.isArray(step?.dependsOn) && step.dependsOn.length
      ? step.dependsOn
      : Array.isArray(dependsOn)
        ? dependsOn
        : [];
  if (!dependencies.length) return null;
  const status = String(step?.status || "").toLowerCase();
  const label =
    status === "waiting"
      ? t("subagentDependencyWaiting")
      : status === "blocked"
        ? t("subagentDependencyBlocked")
        : t("subagentDependencyReceived");

  return (
    <div className="mb-1 flex min-h-8 items-center gap-2 px-1 text-[12px]">
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          status === "blocked" || status === "waiting"
            ? "bg-(--accent-orange)"
            : "bg-(--accent-green)",
        )}
      />
      <span className="shrink-0 text-(--text-muted)">{label}</span>
      <span className="min-w-0 truncate font-mono text-(--text-secondary)">
        {dependencies.join(", ")}
      </span>
    </div>
  );
}

function SubagentStepRow({ step, index, Process }) {
  const status = String(step?.status || "pending").toLowerCase();
  const [expanded, setExpanded] = useState(shouldExpandPlanStep(step));
  const open = status === "running" ? true : expanded;
  const persona = String(step?.role || "").trim();
  const title = stripDelegationTaskPrefix(step?.title) || `Task ${index + 1}`;

  return (
    <div className="codemini-task-row codemini-disclosure overflow-hidden" data-task-status={status}>
      <DisclosureRowButton
        className="codemini-task-trigger"
        open={open}
        onClick={() => setExpanded((value) => !value)}
        icon={
          status === "running" ? (
            <SessionOrb state="tool" />
          ) : (
            <span
              className={cn(
                "h-1.5 w-1.5 shrink-0 rounded-full",
                status === "done"
                  ? STATUS_DOT.completed
                  : status === "incomplete"
                    ? STATUS_DOT.incomplete
                    : status === "failed"
                    ? STATUS_DOT.failed
                    : status === "cancelled" || status === "canceled" || status === "aborted"
                      ? STATUS_DOT.cancelled
                    : status === "waiting" || status === "blocked"
                      ? STATUS_DOT[status]
                      : "bg-[var(--muted)]",
              )}
            />
          )
        }
      >
        <span className="min-w-0 flex-1 truncate leading-6">
          {persona ? (
            <span className="shrink-0 text-(--text-secondary)">{persona}</span>
          ) : null}
          {persona ? (
            <span className="msg-process-meta__detail mx-1">·</span>
          ) : null}
          <span className="msg-process-meta__detail">
            {title}
          </span>
        </span>
        {status === "incomplete" ? (
          <span className="codemini-task-status">
            {statusLabel(status, "subagent", step?.stopReason)}
          </span>
        ) : null}
      </DisclosureRowButton>
      {open ? (
        <div className="codemini-disclosure-tree">
          <StepBody step={step} Process={Process} />
        </div>
      ) : null}
    </div>
  );
}

export function PlanToolCard({ card, Process }) {
  const { state } = useApp();
  const crewWorkers = Array.isArray(state.runtimeState?.crewWorkers)
    ? state.runtimeState.crewWorkers
    : [];
  const suppressCrewTodos = shouldSuppressCrewTaskTodos({
    crewActive: Boolean(state.runtimeState?.crewActive),
  });
  const planRun = card?.planRun || null;
  const args = parseMaybeJson(card?.arguments) || {};
  const isSubagent = isRunSubagentCard(card);
  const isFork = isForkCard(card);
  const isDelegationCard = isSubagent || isFork;
  const rawSteps = Array.isArray(planRun?.steps) ? planRun.steps : [];
  const assignedTasks = Array.isArray(args.tasks) ? args.tasks : [];
  const assignedTasksCard = assignedTasks.length
    ? {
        id: `${card?.id || "subagent"}-assigned-tasks`,
        name: "tasks",
        status: "done",
        arguments: { tasks: assignedTasks },
      }
    : null;
  const { steps, todoCard } = isDelegationCard
    ? extractLatestTodoFromPlanSteps(rawSteps, assignedTasksCard)
    : { steps: rawSteps, todoCard: null };
  const todoItems = todoCard
    ? getTodoToolItems(todoCard.arguments, todoCard.result)
    : [];
  const todoCompleted = todoItems.filter(
    (item) => item.status === "completed",
  ).length;
  const { phase, stopReason } = planCardPresentation(card, {
    todoTotal: todoItems.length,
    todoCompleted,
  });
  const running = phase === "planning" || phase === "executing";
  const primary = steps[0] || null;
  const persona = String(
    primary?.role || args.name || args.role || "",
  ).trim();
  const goal = stripDelegationTaskPrefix(
    isDelegationCard
      ? args.prompt ||
          planRun?.goal ||
          args.goal ||
          card?.summary ||
          ""
      : planRun?.goal ||
          args.goal ||
          args.prompt ||
          card?.summary ||
          "",
  );
  const taskSummary = stripDelegationTaskPrefix(
    isDelegationCard
      ? args.summary || args.goal || goal
      : goal,
  );
  const title = isSubagent
    ? describeCrewRunSubagent(args, { workers: crewWorkers })?.label
      || persona
      || t("subagentWorker")
    : isFork
      ? t("forkBranch")
      : card?.displayName || planPhaseTitle(phase);
  const singleTask = steps.length <= 1;
  const [open, setOpen] = useState(!isDelegationCard && running);
  const expanded = open;
  const panelId = useId();

  return (
    <div className="codemini-task-row codemini-disclosure msg-process-meta relative w-full" data-task-status={phase}>
      <DisclosureRowButton
        className="codemini-task-trigger"
        open={expanded}
        aria-controls={expanded ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
        icon={
          running && phase !== "waiting" ? (
            <SessionOrb state="tool" />
          ) : (
            <span
              aria-hidden="true"
              className={cn(
                "h-1.5 w-1.5 shrink-0 rounded-full",
                STATUS_DOT[phase] || "bg-[var(--text-muted)]",
              )}
            />
          )
        }
      >
        {isSubagent ? (
          persona ? (
            <SubagentAvatar seed={persona} />
          ) : (
            <UserCircle size={15} aria-hidden="true" className="shrink-0 text-(--text-secondary)" />
          )
        ) : !isFork ? (
          <UserCircle size={15} aria-hidden="true" className="shrink-0 text-(--text-secondary)" />
        ) : null}
        <span className="shrink-0">{title}</span>
        {taskSummary ? (
          <>
            <span className="codemini-disclosure-sep" aria-hidden="true" />
            <span
              className="msg-process-meta__detail min-w-0 flex-1 truncate"
              title={taskSummary}
            >
              {taskSummary}
            </span>
          </>
        ) : (
          <span className="min-w-0 flex-1" />
        )}
        <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-(--text-secondary)">
          <span className="codemini-task-status">
            {isDelegationCard || phase === "incomplete"
              ? statusLabel(phase, isFork ? "fork" : "subagent", stopReason)
              : planPhaseTitle(phase)}
          </span>
          {isDelegationCard && todoItems.length > 0 && !suppressCrewTodos ? (
            <span className="tabular-nums text-(--text-muted)">
              {todoCompleted}/{todoItems.length}
            </span>
          ) : null}
        </span>
      </DisclosureRowButton>

      {expanded ? (
        <div id={panelId} className={cn("codemini-disclosure-tree min-w-0", isDelegationCard && "codemini-delegation-panel")}>
          {isSubagent ? (
            <CrewWorkerMeta args={args} workers={crewWorkers} />
          ) : null}
          {todoItems.length > 0 && !suppressCrewTodos ? (
            <section className="min-w-0" aria-label={t("tasksTitle")}>
              {todoItems.length <= 5
                ? <TodoList todos={todoItems} active={running} />
                : <TodoCard todos={todoItems} persistKey={`${card?.id}-delegated-tasks`} active={running} />}
            </section>
          ) : null}
          {isSubagent ? (
            <SubagentDependencyDetails
              step={primary}
              dependsOn={
                args.depends_on || args.dependsOn || []
              }
            />
          ) : null}
          {steps.length > 0 ? (
            singleTask ? (
              <StepBody step={primary} Process={Process} />
            ) : (
              <div className="flex flex-col gap-1">
                {steps.map((step, index) => (
                  <SubagentStepRow
                    key={`${step.toolCallId || step.index || index}-${step.role || "step"}`}
                    step={step}
                    index={index}
                    Process={Process}
                  />
                ))}
              </div>
            )
          ) : running ? (
            <div className="flex items-center gap-2 py-1 text-[12px] text-(--text-muted)">
              <SessionOrb state="thinking" />
              <span>{t("thinking")}</span>
            </div>
          ) : (
            <div className="py-1 text-xs text-(--text-muted)">
              {t("subagentNoDetails")}
            </div>
          )}
          {isDelegationCard ? <SubagentTaskDetails task={goal} /> : null}
        </div>
      ) : null}
    </div>
  );
}

export function PlanToolCardGroup({ cards = [], Process }) {
  const items = Array.isArray(cards) ? cards.filter(Boolean) : [];
  if (!items.length) return null;
  return (
    <div className="flex flex-col gap-2">
      {items.map((card) => (
        <PlanToolCard key={card.id || card.name} card={card} Process={Process} />
      ))}
    </div>
  );
}
