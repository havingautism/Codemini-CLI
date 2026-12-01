import { ChatText, ShieldWarning } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { t } from "../../i18n/index.js";

const LABELS = {
  reviewing_access: "sessionReviewingAccess",
  waiting_approval: "sessionWaitingApproval",
  waiting_input: "sessionWaitingInput",
};

export function SessionInteractionLabel({ status }) {
  return (
    <span className={status === "reviewing_access" ? "text-(--text-secondary)" : "text-(--accent-amber)"}>
      {t(LABELS[status])}
    </span>
  );
}

export function SessionInteractionIcon({ status }) {
  const evaluating = status === "reviewing_access";
  const Icon = status === "waiting_input" ? ChatText : ShieldWarning;
  return (
    <span
      aria-hidden="true"
      className={cn("relative inline-flex size-3.5 shrink-0 items-center justify-center", evaluating ? "text-(--text-secondary)" : "text-(--accent-amber)")}
    >
      {evaluating && (
        <span className="absolute -inset-px rounded-full border border-transparent border-t-current motion-safe:animate-spin" />
      )}
      <Icon size={evaluating ? 9 : 12} />
    </span>
  );
}
