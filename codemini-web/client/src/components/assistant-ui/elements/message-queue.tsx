"use client";

import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { field, mono, paper } from "./surfaces";

export interface QueuedMessage {
  id: string;
  text: string;
}

export function MessageQueue({
  running,
  queued,
  renderActions, runningLabel, countLabel, hint,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "running" | "queued" | "onCancel"
> & {
  running: string;
  queued: readonly QueuedMessage[];
  renderActions: (index: number) => ReactNode;
  runningLabel: string;
  countLabel: string;
  hint: string;
}) {
  return (
    <div
      data-slot="message-queue"
      className={cn("flex w-full max-w-sm flex-col gap-2", className)}

      {...props}
    >
      {running && <div className={cn(paper, "flex items-center gap-2.5 rounded-2xl p-3")}>
        <span className="relative flex size-2 shrink-0">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-blue-500/60 motion-reduce:hidden" />
          <span className="relative inline-flex size-2 rounded-full bg-blue-500 dark:bg-blue-400" />
        </span>
        <span className="text-foreground/90 min-w-0 flex-1 truncate text-[13.5px]">
          {running}
        </span>
        <span className={cn(mono, "text-muted-foreground shrink-0")}>
          {runningLabel}
        </span>
      </div>}

      {queued.length > 0 && (
        <div className="flex items-baseline justify-between px-1">
          <span className={cn(mono, "text-muted-foreground")}>
            {countLabel}
          </span>
          <span className={cn(mono, "text-muted-foreground")}>
            {hint}
          </span>
        </div>
      )}

      <ul className="max-h-[min(22dvh,180px)] overflow-y-auto flex flex-col gap-1.5">
        {queued.map((message, index) => (
          <li
            key={message.id} title={message.text}
            className={cn(
              field,
              "fade-in slide-in-from-bottom-1 animate-in fill-mode-both flex items-center gap-2.5 rounded-2xl py-2 pr-2 pl-3 duration-300 motion-reduce:animate-none",
            )}
          >
            <span
              className={cn(
                mono,
                "text-muted-foreground w-3 shrink-0 tabular-nums",
              )}
            >
              {index + 1}
            </span>
            <span className="text-foreground/60 min-w-0 flex-1 truncate text-[13.5px]">
              {message.text}
            </span>
            {renderActions(index)}
          </li>
        ))}
      </ul>
    </div>
  );
}
