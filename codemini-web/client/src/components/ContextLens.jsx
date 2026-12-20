import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ChartLine, Clock, X } from "@/lib/icons";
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
  const color = pct < 40 ? "var(--accent-green)" : pct < 75 ? "var(--accent-orange)" : "var(--accent-red)";
  const last = runtime.lastCompaction;
  const locale = getLocale() === "zh" ? "zh-CN" : "en-US";
  const format = value => value.toLocaleString(locale);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <button type="button" className="inline-flex shrink-0 items-center gap-1 rounded-md px-1 py-1 hover:bg-(--bg-hover) data-[state=open]:text-(--accent-blue)"
        title={t("lensTitle")}>
        <ChartLine size={13} className="hidden sm:block" /> CTX
        <span className="hidden h-2 w-12 overflow-hidden rounded-full bg-(--border-default) lg:block">
          <span className="block h-full rounded-full transition-all" style={{ width: pct + "%", background: color }} />
        </span>
        <span>{estimated && used > 0 ? "≈" : ""}{pct}%</span>
      </button>
    </PopoverTrigger>
    <PopoverContent side="top" align="start" collisionPadding={12} aria-label={t("lensTitle")}
      className="max-h-[var(--radix-popover-content-available-height)] w-[min(370px,calc(100vw-24px))] overflow-y-auto rounded-2xl border border-(--border-default) p-5 text-[13px] tabular-nums">
      <div className="flex items-center gap-2">
        <h3 className="grow font-semibold">{t("lensTitle")}</h3>
        <small className="text-(--text-muted)">{t(estimated ? "lensEstimated" : "lensReported")}</small>
        <button type="button" aria-label={t("close")} className="rounded-md p-1 hover:bg-(--bg-hover)" onClick={() => setOpen(false)}><X size={15} /></button>
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-3">
        <strong className="text-[28px] font-semibold tracking-tight">{pct}%</strong>
        <span className="text-xs text-(--text-secondary)">{format(used)} / {format(max)} tokens</span>
      </div>
      <div aria-hidden="true" className="my-3 flex h-3 gap-0.5 overflow-hidden rounded-md">
        {rows.filter(row => row.value > 0).map(row =>
          <span key={row.key} style={{ flex: row.value, background: row.color }} />)}
      </div>
      {rows.map(({ key, value, color }) => <div key={key} className="flex items-center gap-2 py-1">
        <span className="size-2.5 rounded-[3px]" style={{ background: color }} />
        <span className="grow">{t(labels[key])}</span>
        <span>{format(value)}</span>
        <span className="w-11 text-right text-xs text-(--text-muted)">{Math.round(value / max * 100)}%</span>
      </div>)}
      {split && <p className="mt-2 text-xs leading-5 text-(--text-muted)">{t("lensNote")}</p>}
      {last?.at > 0 && <div className="mt-3 border-t border-(--border-default) pt-3 text-xs text-(--text-secondary)">
        <div className="flex flex-wrap items-center gap-2"><Clock size={14} />{t("lensLast")}
          <span className="ml-auto">{new Date(last.at).toLocaleString(locale)}</span>
        </div>
        {last.tokensSaved > 0 && <div className="mt-2 text-(--accent-green)">{t("lensSaved").replace("{count}", format(last.tokensSaved))}</div>}
      </div>}
    </PopoverContent>
  </Popover>;
}
