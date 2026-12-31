import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { GitChangesPanel } from "@/components/GitChangesPanel.jsx";
import { t } from "../../i18n/index.js";

export function GitDiffDialog({ open, onOpenChange, sessionId }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="library-dialog flex h-[80dvh] flex-col overflow-hidden p-0 sm:max-w-[min(64rem,calc(100vw-2rem))]">
        <DialogHeader className="shrink-0 px-6">
          <DialogTitle>{t("gitDiffTitle")}</DialogTitle>
        </DialogHeader>
        <GitChangesPanel key={sessionId} sessionId={sessionId} showHeader={false} />
      </DialogContent>
    </Dialog>
  );
}
