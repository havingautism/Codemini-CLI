import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useApp } from "@/context/app-context.jsx";
import { t } from "../../../i18n/index.js";

export function WindowsSandboxSetup({ availability, disabled = false, compact = false }) {
  const { state, actions } = useApp();
  const setup = state.windowsSandboxSetup;
  const pending = setup?.status === "pending";
  const ready = setup?.status === "ready";
  if (!state.configStatus?.windowsSandboxSetupAvailable || (!setup && availability?.confineAvailable !== false)) {
    return null;
  }

  return (
    <div className={compact ? "mx-1 mb-1.5 flex flex-col items-start gap-1.5 px-2" : "flex flex-col items-start gap-1.5"}>
      {!ready && (
        <Button
          type="button"
          variant="outline"
          size={compact ? "xs" : "sm"}
          disabled={disabled || pending}
          aria-busy={pending}
          onClick={actions.setupWindowsSandbox}
        >
          {pending && <Spinner data-icon="inline-start" />}
          {t(pending ? "windowsSandboxSetupPending" : "windowsSandboxSetupEnable")}
        </Button>
      )}
      <p role={setup?.status === "failed" ? "alert" : "status"} className="text-xs leading-snug text-(--text-secondary) wrap-break-word max-w-full">
        {ready ? t("windowsSandboxSetupReady")
          : setup?.status === "cancelled" ? t("windowsSandboxSetupCancelled")
            : setup?.status === "failed" ? `${t("windowsSandboxSetupFailed")} ${setup.message || ""}`
              : t("windowsSandboxSetupRequiresAdmin")}
      </p>
    </div>
  );
}
