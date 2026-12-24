import { ComposerContext, ComposerContextRing } from "@/components/assistant-ui/elements/composer";
import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Clock } from "@/lib/icons";
import { contextLens } from "@/lib/context-lens.js";
import { getLocale, t } from "../../i18n/index.js";

const labels = {
  history: "lensHistory", results: "lensResults", system: "lensSystem", memory: "lensMemory",
  schemas: "lensSchemas", free: "lensFree", used: "usageContextUsed",
};

export function ContextLens({ runtime, compaction }) {
  const [open, setOpen] = useState(false);
  const lens = contextLens(runtime, compaction);
  if (!lens) return null;
  const { rows, used, max, pct, estimated, split } = lens;
  const last = runtime.lastCompaction;
  const locale = getLocale() === "zh" ? "zh-CN" : "en-US";
  const format = value => value.toLocaleString(locale);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <button type="button" className="inline-flex shrink-0 items-center gap-1 rounded-md px-1 py-1 hover:bg-(--bg-hover) data-[state=open]:text-(--accent-blue)"
        title={t("lensTitle")}>
        <ComposerContextRing percent={pct} /> CTX
        <span>{estimated && used > 0 ? "≈" : ""}{pct}%</span>
      </button>
    </PopoverTrigger>
    <PopoverContent side="top" align="start" collisionPadding={12} aria-label={t("lensTitle")}
      className="max-h-[var(--radix-popover-content-available-height)] w-[min(320px,calc(100vw-24px))] overflow-y-auto rounded-2xl border border-border/60 bg-background p-4 dark:bg-popover">
      <ComposerContext
        usage={{ percent: pct, total: max, rows: rows.map(row => ({ ...row, label: t(labels[row.key]) })) }}
        title={t("lensTitle")}
        format={format}
        closeLabel={t("close")}
        onClose={() => setOpen(false)}
        totalLabel={<>
          <span className="text-muted-foreground">{t(estimated ? "lensEstimated" : "lensReported")}</span>
          <span className="font-mono text-xs tabular-nums">{format(used)} / {format(max)} tokens</span>
        </>}
      >
        {split && <p className="text-xs leading-5 text-(--text-muted)">{t("lensNote")}</p>}
        {last?.at > 0 && <div className="border-t border-(--border-default) pt-3 text-xs text-(--text-secondary)">
          <div className="flex flex-wrap items-center gap-2"><Clock size={14} />{t("lensLast")}
            <span className="ml-auto">{new Date(last.at).toLocaleString(locale)}</span>
          </div>
          {last.tokensSaved > 0 && <div className="mt-2 text-(--accent-green)">{t("lensSaved").replace("{count}", format(last.tokensSaved))}</div>}
        </div>}
      </ComposerContext>
    </PopoverContent>
  </Popover>;
}
