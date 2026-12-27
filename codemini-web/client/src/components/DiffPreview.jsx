import { useMemo } from "react";
import { CodeDiff } from "./assistant-ui/elements/code-diff";
import { previewLines } from "@/lib/code-diff.js";
import { t } from "../../i18n/index.js";

export function DiffPreview({ path, action, preview, before, after, fallback, review = false, embedded = false, fillPanel = false }) {
  const lines = useMemo(() => previewLines({ action, preview, before, after, path }),
    [action, preview, before, after, path]);
  if (!lines.length) return fallback ?? <p className="p-3 text-xs text-muted-foreground">{t("noPreview")}</p>;
  const filename = path?.replaceAll("\\", "/").split("/").pop() || t("diffPreview");
  const contentOnly = review && Boolean(path) && lines.every(line => line.kind === "context");
  return (
    <div className={review || fillPanel ? "min-w-0" : "max-h-[420px] min-w-0 overflow-auto"}>
      {contentOnly && (
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("approvalFieldContent")}</p>
      )}
      <CodeDiff
        className={review ? `border-0 bg-foreground/[0.04] dark:bg-foreground/[0.06] ${contentOnly ? "py-2" : ""}` : undefined}
        filename={filename}
        embedded={embedded || contentOnly}
        lines={lines}
      />
    </div>
  );
}
