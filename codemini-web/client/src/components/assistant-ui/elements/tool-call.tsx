"use client";

import type { ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  CollapsibleRoot as Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./collapsible-root";
import {
  collapsePanel,
  field,
  mono,
  ShimmerLabel,
  SwapLabel,
} from "./surfaces";

export interface ToolCallProps {
  label: string;
  activeLabel: string;
  query?: ReactNode;
  icon?: ReactNode;
  request?: string;
  requestLabel?: string;
  resultLabel?: string;
  resultAction?: ReactNode;
  result?: string;
  children?: ReactNode;
  actions?: ReactNode;
  status?: ReactNode;
  statusLabel?: string;
  collapsible?: boolean;
  running: boolean;
  failed?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  className?: string;
}

export function ToolCall({
  label,
  activeLabel,
  query,
  icon,
  request,
  requestLabel = "Request",
  resultLabel = "Result",
  resultAction,
  result,
  children,
  actions,
  status,
  statusLabel,
  collapsible = true,
  running,
  failed = false,
  open,
  onOpenChange,
  className,
}: ToolCallProps) {
  return (
    <Collapsible
      data-slot="tool-call"
      open={open}
      onOpenChange={onOpenChange}
      className={cn("w-full max-w-sm", className)}
    >
      <div className="flex min-w-0 items-center gap-2">
        <CollapsibleTrigger disabled={!collapsible} className="group/trigger min-w-0 flex-1 disabled:cursor-default text-muted-foreground hover:text-foreground/90 flex w-full items-center gap-2 rounded-md py-1 text-[13.5px] transition-colors outline-none">
          <span className="hidden shrink-0 aui-step-icon">{icon}</span>
          {collapsible && <ChevronRightIcon className="aui-step-chevron size-3.5 shrink-0 opacity-60 transition-transform duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] group-data-[state=open]/trigger:rotate-90 group-data-panel-open/trigger:rotate-90 motion-reduce:transition-none" />}
          <SwapLabel
            active={running ? 0 : 1}
            className="max-w-[60%] shrink-0 text-start whitespace-nowrap"
          >
            <ShimmerLabel
              active={running}
              className="relative inline-block leading-none"
            >
              {activeLabel}
            </ShimmerLabel>
            <>{label}</>
          </SwapLabel>
          {query && <span
            title={typeof query === "string" ? query : undefined}
            className={cn(
              mono,
              "bg-foreground/[0.06] text-foreground/70 min-w-0 truncate rounded-md px-1.5 py-0.5",
            )}
          >
            {query}
          </span>}
          {statusLabel && <span className="sr-only">{statusLabel}</span>}
        </CollapsibleTrigger>
        {actions}
        <span data-slot="tool-status" className="flex w-4 shrink-0 items-center justify-end" title={statusLabel}>
          {status ?? (!running && (
            <span aria-hidden="true" className={cn("size-1.5 rounded-full", failed ? "bg-red-500" : "bg-emerald-500")} />
          ))}
        </span>
      </div>
      {(children || request || result) && (
        <CollapsibleContent className={cn(collapsePanel, "outline-none")}>
          {children ?? (
            <div className={cn(field, "mt-2 overflow-hidden rounded-2xl text-xs")}>
              {request && (
                <>
                  <div className="px-3.5 pt-2.5 pb-2">
                    <p className={cn(mono, "text-muted-foreground mb-1")}>{requestLabel}</p>
                    <pre className="text-foreground/90 max-h-80 overflow-auto font-mono whitespace-pre-wrap wrap-anywhere">{request}</pre>
                  </div>
                  <div className="bg-foreground/[0.06] mx-3.5 h-px" />
                </>
              )}
              <div className="px-3.5 pt-2 pb-2.5">
                <div className={cn(mono, "text-muted-foreground mb-1 flex items-center justify-between")}>
                  {resultLabel}
                  {resultAction}
                </div>
                <pre className="text-foreground/90 max-h-80 overflow-auto whitespace-pre-wrap wrap-anywhere">{result}</pre>
              </div>
            </div>
          )}
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}
