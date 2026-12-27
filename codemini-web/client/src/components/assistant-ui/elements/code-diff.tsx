"use client";

import { useEffect, useMemo, useState, type ComponentProps } from "react";
import { highlightCodeLines, languageFromPath } from "@/lib/shiki-plugin.js";
import { t } from "../../../../i18n/index.js";
import { cn } from "@/lib/utils";
import { codeScroll, codeSurface, mono, paper } from "./surfaces";

export type DiffKind = "context" | "added" | "removed";

export interface DiffLine {
  kind: DiffKind;
  text: string;
  number?: number;
}

const GUTTER: Record<DiffKind, string> = {
  context: "",
  added: "+",
  removed: "−",
};

export function CodeDiff({
  filename,
  lines,
  className,
  embedded = false,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "filename" | "lines"
> & {
  filename: string;
  embedded?: boolean;
  lines: readonly DiffLine[];
}) {
  const [limit, setLimit] = useState(300);
  const visible = useMemo(() => lines.slice(0, limit), [lines, limit]);
  const language = languageFromPath(filename);
  const [highlight, setHighlight] = useState<{
    rows: readonly DiffLine[];
    tokens: Awaited<ReturnType<typeof highlightCodeLines>>["lines"];
  }>();
  useEffect(() => {
    if (!language || visible.length > 1500 || visible.some(line => line.text.length > 2000)) return;
    let cancelled = false;
    highlightCodeLines(visible.map(line => line.text).join("\n"), language)
      .then(result => {
        if (!cancelled) setHighlight({ rows: visible, tokens: result.lines });
      })
      .catch(() => {}); // Plain source remains visible if a grammar fails to load.
    return () => { cancelled = true; };
  }, [visible, language]);
  const tokens = highlight?.rows === visible ? highlight.tokens : undefined;
  const digits = visible.reduce((width, line) => Math.max(width, String(line.number ?? "").length), 0);
  const additions = lines.reduce((n, line) => n + Number(line.kind === "added"), 0);
  const deletions = lines.reduce((n, line) => n + Number(line.kind === "removed"), 0);
  return (
    <div
      data-slot="code-diff"
      className={cn(
        embedded ? "rounded-lg" : cn(paper, "rounded-2xl"),
        "w-full min-w-0 overflow-hidden font-mono text-[13px]",
        className,
      )}
      {...props}
    >
      {!embedded && (
        <div className="flex items-center gap-2 px-3.5 py-2">
          <span className="min-w-0 flex-1 truncate text-foreground/90" title={filename}>{filename}</span>
          {(additions > 0 || deletions > 0) && <span className={cn(mono, "shrink-0 tabular-nums")}>
            <span className="text-emerald-600 dark:text-emerald-400">
              +{additions}
            </span>{" "}
            <span className="text-red-600 dark:text-red-400">−{deletions}</span>
          </span>}
        </div>
      )}
      <div className={codeScroll}>
        <div className={codeSurface}>
          {visible.map((line, i) => (
            <div
              key={i}
              data-kind={line.kind}
              className={cn(
                "flex min-h-[22px] items-baseline border-s-2 ps-3 pe-4 leading-[22px] whitespace-pre",
                line.kind === "context" && "border-transparent",
                line.kind === "added" && "border-emerald-500/70 bg-emerald-500/10",
                line.kind === "removed" && "border-red-500/70 bg-red-500/10",
              )}
            >
              {digits > 0 && (
                <span aria-hidden className="me-3 shrink-0 select-none text-end text-[11px] text-muted-foreground tabular-nums"
                  style={{ width: digits + "ch" }}>{line.number}</span>
              )}
              <span className={cn("w-5 shrink-0 select-none font-medium",
                line.kind === "added" && "text-emerald-700 dark:text-emerald-400",
                line.kind === "removed" && "text-red-700 dark:text-red-400")}>
                {GUTTER[line.kind]}
              </span>
              <span className="codemini-file-preview-source text-foreground/95">
                {tokens?.[i]?.map((token, index) => (
                  <span key={index} style={token.htmlStyle ?? { color: token.color }}>{token.content}</span>
                )) ?? line.text}
              </span>
            </div>
          ))}
        </div>
      </div>
      {lines.length > limit && (
        <button type="button" className="w-full py-2 text-muted-foreground hover:text-foreground" onClick={() => setLimit(n => n + 300)}>
          {t("diffMoreLines").replace("{count}", String(lines.length - limit))}
        </button>
      )}
    </div>
  );
}
