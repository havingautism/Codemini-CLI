import { t } from "../../i18n/index.js";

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

export function statusLabel(phase, kind = "subagent", stopReason = "") {
  if (phase === "incomplete") return t(INCOMPLETE_LABEL_KEY[stopReason] || "delegationIncomplete");
  if (phase === "returned") return t("delegationReturned");
  const keys = kind === "fork" ? FORK_STATUS_LABEL_KEY : STATUS_LABEL_KEY;
  return t(keys[phase] || (kind === "fork" ? "forkStatusReady" : "subagentStatusReady"));
}
