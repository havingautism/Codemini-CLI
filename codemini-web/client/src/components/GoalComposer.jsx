import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CircleNotch, Target } from "@/lib/icons";
import { StreamdownRenderer } from "@/components/StreamdownRenderer.jsx";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { goalResumeKey, goalStatusKey } from "@/lib/goal-display.js";
import { cn } from "@/lib/utils";
import { DEFAULT_GOAL_ROUND_LIMIT, isGoalRoundLimit } from "../../../../src/core/goal-rounds.js";
import { t } from "../../i18n/index.js";

const EMPTY_GOAL = { objective: "", criteria: "", constraints: "" };
const EDITOR_STYLE = "field-sizing-fixed resize-none rounded-2xl border-(--border-default) bg-(--bg-primary) px-4 py-3.5 text-[15px] leading-6 shadow-none hover:border-(--border-strong) focus-visible:border-primary/55 focus-visible:ring-2 focus-visible:ring-primary/15";
export function GoalComposer({ disabled, initialObjective, onSubmit }) {
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState(false);
  const [draft, setDraft] = useState(EMPTY_GOAL);
  const [roundMode, setRoundMode] = useState("default");
  const [customRounds, setCustomRounds] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [autoContinue, setAutoContinue] = useState(false);
  const [error, setError] = useState("");
  const fieldRef = useRef(null);
  const acceptedRef = useRef(false);
  const objectiveId = useId();
  const criteriaId = useId();
  const constraintsId = useId();
  const roundModeId = useId();
  const customRoundsId = useId();
  const autoContinueId = useId();
  const descriptionId = useId();
  const seededRef = useRef(false);
  const objective = draft.objective.trim();
  const roundLimit = roundMode === "unlimited" ? null
    : roundMode === "custom" ? Number(customRounds) : DEFAULT_GOAL_ROUND_LIMIT;
  const validRounds = isGoalRoundLimit(roundLimit);

  function changeStep(next) {
    setDetails(next);
    setError("");
    requestAnimationFrame(() => fieldRef.current?.focus());
  }

  function advance() {
    if (!objective || submitting || !validRounds) return;
    if (details) void start(true);
    else changeStep(true);
  }

  function changeOpen(next) {
    if (submitting) return;
    if (next && !seededRef.current) {
      setDraft({ ...EMPTY_GOAL, objective: initialObjective.slice(0, 4000) });
      seededRef.current = true;
    }
    if (next) setError("");
    setOpen(next);
  }

  async function start(includeDetails) {
    if (!objective || submitting || !validRounds) return;
    setSubmitting(true);
    setError("");
    acceptedRef.current = false;
    try {
      await onSubmit({
        objective,
        criteria: includeDetails ? draft.criteria.trim() : "",
        constraints: includeDetails ? draft.constraints.trim() : "",
        roundLimit,
        autoContinue,
      }, () => {
        acceptedRef.current = true;
        seededRef.current = false;
        setOpen(false);
        setDetails(false);
        setDraft(EMPTY_GOAL);
        setRoundMode("default");
        setCustomRounds("");
        setAutoContinue(false);
      });
    } catch (err) {
      if (!acceptedRef.current) setError(err?.message || t("actionFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          title={t("goalTitle")}
          aria-label={t("goalTitle")}
          disabled={disabled || submitting}
          className="inline-flex h-8 min-w-8 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-secondary) transition-colors hover:text-(--text-primary) focus-visible:outline-2 focus-visible:outline-(--accent-blue) disabled:opacity-50"
        >
          <Target size={15} />
        </button>
      </DialogTrigger>
      <DialogContent
        className="flex max-h-[min(760px,calc(100dvh-1rem))] flex-col overflow-hidden rounded-2xl p-0 sm:max-w-[680px]"
        aria-describedby={descriptionId}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          fieldRef.current?.focus();
        }}
      >
        <DialogHeader showCloseButton={!submitting} className="shrink-0 border-b border-(--separator) px-5 py-5 sm:px-7 sm:py-6">
          <div className="flex items-start gap-3.5">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/14 text-primary ring-1 ring-primary/15 sm:size-11">
              <Target size={22} weight="duotone" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <DialogTitle className="text-lg leading-6 sm:text-xl">{t("goalTitle")}</DialogTitle>
              <DialogDescription id={descriptionId} className="mt-0.5 text-[13px] leading-5">
                {t(details ? "goalDetailsHint" : "goalObjectiveHint")}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            advance();
          }}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              advance();
            }
          }}
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-7 sm:py-6">
            <ol className="mb-5 flex items-center gap-2.5 text-xs font-medium text-(--text-secondary)">
              <li aria-current={details ? undefined : "step"} className="flex items-center gap-2.5">
                <span className={!details ? "text-(--text-primary)" : undefined}>{t("goalCardTitle")}</span>
                <ArrowRight size={12} aria-hidden="true" />
              </li>
              <li aria-current={details ? "step" : undefined} className={details ? "text-(--text-primary)" : undefined}>{t("goalDetailDisclosure")}</li>
            </ol>
            {details ? (
              <FieldGroup className="gap-4">
                <p className="line-clamp-2 whitespace-pre-wrap break-words rounded-xl bg-(--bg-subtle) px-4 py-3 text-[13px] leading-5 text-(--text-secondary)">{objective}</p>
                <h3 className="text-[15px] font-semibold">{t("goalDetails")}</h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field className="flex-col gap-1.5">
                    <FieldLabel className="w-auto font-medium text-(--text-primary)" htmlFor={criteriaId}>{t("goalCriteria")}</FieldLabel>
                    <Textarea className={cn(EDITOR_STYLE, "min-h-32")} ref={fieldRef} id={criteriaId} rows={4} maxLength={2000} value={draft.criteria} disabled={submitting}
                      placeholder={t("goalCriteriaExample")} onChange={(event) => setDraft({ ...draft, criteria: event.target.value })} />
                  </Field>
                  <Field className="flex-col gap-1.5">
                    <FieldLabel className="w-auto font-medium text-(--text-primary)" htmlFor={constraintsId}>{t("goalConstraints")}</FieldLabel>
                    <Textarea className={cn(EDITOR_STYLE, "min-h-32")} id={constraintsId} rows={4} maxLength={2000} value={draft.constraints} disabled={submitting}
                      placeholder={t("goalConstraintsExample")} onChange={(event) => setDraft({ ...draft, constraints: event.target.value })} />
                  </Field>
                </div>
              </FieldGroup>
            ) : (
              <Field className="flex-col gap-2">
                <FieldLabel className="w-auto text-[15px] font-semibold text-(--text-primary)" htmlFor={objectiveId}>{t("goalObjective")}</FieldLabel>
                <Textarea className={cn(EDITOR_STYLE, "min-h-40 sm:min-h-52")} ref={fieldRef} id={objectiveId} rows={6} maxLength={4000} required value={draft.objective} disabled={submitting}
                  placeholder={t("goalObjectiveExample")} onChange={(event) => setDraft({ ...draft, objective: event.target.value })} />
              </Field>
            )}
            <FieldGroup className="mt-5 flex-row flex-wrap items-center gap-x-3 gap-y-2 border-t border-(--separator) pt-4">
              <Field className="w-auto items-center gap-2">
                <FieldLabel className="w-auto font-medium text-(--text-primary)" htmlFor={roundModeId}>{t("goalRoundLimit")}</FieldLabel>
                <Select value={roundMode} onValueChange={setRoundMode} disabled={submitting}>
                  <SelectTrigger id={roundModeId}><SelectValue /></SelectTrigger>
                  <SelectContent position="popper">
                    <SelectGroup>
                      <SelectItem value="default">{t("goalDefaultRounds").replace("{limit}", DEFAULT_GOAL_ROUND_LIMIT)}</SelectItem>
                      <SelectItem value="custom">{t("goalCustomRounds")}</SelectItem>
                      <SelectItem value="unlimited">{t("goalUnlimitedRounds")}</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              {roundMode === "custom" && (
                <Field className="w-auto">
                  <FieldLabel className="sr-only" htmlFor={customRoundsId}>{t("goalCustomRoundValue")}</FieldLabel>
                  <Input id={customRoundsId} type="text" inputMode="numeric" maxLength={16}
                    className="w-28 tabular-nums" value={customRounds} disabled={submitting}
                    placeholder={t("goalCustomRoundValue")}
                    aria-invalid={!validRounds}
                    aria-describedby={!validRounds ? customRoundsId + "-error" : undefined}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (/^\d*$/.test(value)) setCustomRounds(value);
                    }} />
                </Field>
              )}
            </FieldGroup>
            {!validRounds && (
              <p id={customRoundsId + "-error"} role="alert" className="mt-2 text-xs text-(--accent-red)">{t("goalInvalidRounds")}</p>
            )}
            <div className="mt-4 flex items-start gap-2.5">
              <Checkbox id={autoContinueId} className="mt-0.5 focus-visible:ring-2 focus-visible:ring-primary/50" checked={autoContinue} disabled={submitting}
                aria-describedby={autoContinueId + "-hint"} onCheckedChange={(checked) => setAutoContinue(checked === true)} />
              <div>
                <label className="cursor-pointer text-sm font-medium text-(--text-primary)" htmlFor={autoContinueId}>{t("goalAutoContinue")}</label>
                <p id={autoContinueId + "-hint"} className="mt-0.5 text-xs leading-5 text-(--text-secondary)">{t("goalAutoContinueHint")}</p>
              </div>
            </div>
            {error && <p role="alert" className="mt-4 rounded-xl bg-(--accent-red-bg) px-3 py-2 text-sm text-(--accent-red)">{error}</p>}
          </div>
          <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-end border-(--separator) px-5 py-4 sm:px-7">
            {details ? (
              <Button type="button" variant="tab" className="me-auto h-10 rounded-full" disabled={submitting} onClick={() => changeStep(false)}>
                <ArrowLeft data-icon="inline-start" />{t("goalBack")}
              </Button>
            ) : (
              <Button type="button" variant="tab" className="h-10 rounded-full px-4" disabled={!objective || submitting || !validRounds} onClick={() => void start(false)}>
                {t("goalSkip")}
              </Button>
            )}
            <Button type="submit" size="lg" className="min-w-28 rounded-full" disabled={!objective || submitting || !validRounds}>
              {t(submitting ? "goalStartBusy" : details ? "goalStart" : "goalNext")}
              {submitting ? <CircleNotch data-icon="inline-end" className="motion-safe:animate-spin" /> : !details && <ArrowRight data-icon="inline-end" />}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GoalDisclosure({ label, children }) {
  return (
    <details className="mt-1 min-w-0 text-xs text-(--text-secondary)">
      <summary className="w-fit cursor-pointer rounded-sm px-1 py-1 font-medium hover:text-(--text-primary) focus-visible:outline-2 focus-visible:outline-(--accent-blue)">
        {label}
      </summary>
      <div className="codemini-goal-detail mt-1 min-w-0 rounded-lg border border-(--border-default) bg-(--bg-subtle) px-3 py-2.5">
        {children}
      </div>
    </details>
  );
}

function GoalMarkdown({ children }) {
  return (
    <StreamdownRenderer
      text={children}
      streaming={false}
      inlineEmbeds={false}
      showImages={false}
      className="codemini-goal-md"
    />
  );
}

export function GoalMessageCard({ goalState, turnActive, onControl, children, docked = false, onResumingChange }) {
  const [pendingAction, setPendingAction] = useState("");
  const [error, setError] = useState("");
  const [resumeChoice, setResumeChoice] = useState(null);
  const [requestedResume, setRequestedResume] = useState(null);
  const resumeChoiceId = useId();
  const { status, iteration, iterationLimit, reason, id } = goalState;
  const roundLabel = t(iterationLimit === null ? "goalRoundUnlimited" : "goalRound")
    .replace("{current}", iteration).replace("{limit}", iterationLimit);
  const canResume = status === "paused" || status === "exhausted";
  const showControls = id && (status === "active" || canResume);
  const selectedAutoContinue = resumeChoice?.state === goalState ? resumeChoice.checked : goalState.autoContinue === true;
  const resuming = pendingAction === "resume" || (canResume && requestedResume === goalState && turnActive);

  useEffect(() => {
    onResumingChange?.(resuming ? goalState : null);
  }, [goalState, resuming, onResumingChange]);

  async function control(action) {
    setPendingAction(action);
    setError("");
    try {
      const result = await onControl(action, id, action === "resume" ? { autoContinue: selectedAutoContinue } : undefined);
      if (action === "resume" && result?.accepted) setRequestedResume(goalState);
    } catch (err) {
      setError(err?.message || t("actionFailed"));
    } finally {
      setPendingAction("");
    }
  }

  return (
    <article aria-label={t("goalCardTitle")} className={cn(docked ? "w-full" : "w-[29rem]", "max-w-full rounded-2xl border border-(--border-default) bg-(--bg-primary) px-4 py-3 text-(--text-primary)")}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold">
          <Target size={14} />{t("goalCardTitle")}
        </h3>
        <span role="status" className={cn(
          "text-xs font-medium",
          status === "active" ? "text-(--accent-blue)" : "text-(--text-secondary)",
        )}>
          {t(goalStatusKey(goalState, resuming))}
        </span>
      </div>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6">{goalState.objective}</p>
      {children && <div className="mt-2 flex flex-col gap-2">{children}</div>}
      {(goalState.criteria || goalState.constraints || goalState.progressMarkdown) && (
        <div className="mt-2 min-w-0">
          {(goalState.criteria || goalState.constraints) && (
            <GoalDisclosure label={t("goalDetailDisclosure")}>
              <dl className="flex min-w-0 flex-col gap-2.5">
                {[[goalState.criteria, "goalCriteria"], [goalState.constraints, "goalConstraints"]].map(([value, label]) =>
                  value ? (
                    <div key={label} className="min-w-0">
                      <dt className="mb-1 font-semibold text-(--text-primary)">{t(label)}</dt>
                      <dd className="min-w-0"><GoalMarkdown>{value}</GoalMarkdown></dd>
                    </div>
                  ) : null
                )}
              </dl>
            </GoalDisclosure>
          )}
          {goalState.progressMarkdown && (
            <GoalDisclosure label={t("goalProgressDisclosure")}>
              <GoalMarkdown>{goalState.progressMarkdown}</GoalMarkdown>
            </GoalDisclosure>
          )}
        </div>
      )}
      {reason && status !== "active" && !resuming && (
        <p role={goalState.retryAcceptance ? "alert" : undefined} className="mt-2 break-words text-xs leading-5 text-(--text-secondary)">{reason}</p>
      )}
      {goalState.permissionBlock && (
        <p className="mt-1 break-words text-xs leading-5 text-(--text-secondary)">{t("goalPreviousBlock")}{goalState.permissionBlock}</p>
      )}
      {(iteration > 0 || showControls) && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-(--border-default) pt-2">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-(--text-secondary)">
            {iteration > 0 && <span className="tabular-nums">{roundLabel}</span>}
            {canResume ? (
              <div className="flex items-center gap-1.5">
                <Checkbox id={resumeChoiceId} className="size-3.5 focus-visible:ring-2 focus-visible:ring-primary/50"
                  checked={selectedAutoContinue} disabled={Boolean(pendingAction) || turnActive}
                  onCheckedChange={(checked) => setResumeChoice({ state: goalState, checked: checked === true })} />
                <label className="cursor-pointer" htmlFor={resumeChoiceId}>{t("goalAutoContinue")}</label>
              </div>
            ) : goalState.autoContinue ? <span>{t("goalAutoContinue")}</span> : null}
          </div>
          {showControls && (
            <div className="flex items-center gap-1">
              {canResume && <Button type="button" variant="tab" size="sm" disabled={Boolean(pendingAction)} onClick={() => void control("clear")}>{t("goalClear")}</Button>}
              <Button type="button" variant="outline" size="sm" disabled={Boolean(pendingAction) || (canResume && turnActive)}
                onClick={() => void control(canResume ? "resume" : "pause")}>
                {t(canResume ? goalResumeKey(goalState, resuming) : "goalPause")}
              </Button>
            </div>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-xs leading-5 text-(--accent-red)">{error}</p>}
    </article>
  );
}
