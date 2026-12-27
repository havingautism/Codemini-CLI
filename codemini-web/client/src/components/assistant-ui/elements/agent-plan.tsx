"use client";

import type { ComponentProps } from "react";
import { CheckIcon, Loader2Icon } from "lucide-react";
import { cn } from "@/lib/utils";
import { announced, pct } from "../utils/range";

export type AgentPlanStep = {
  id?: string | undefined;
  label: string;
  status: string;
  statusLabel: string;
};

export function AgentPlan({
  steps,
  title = "Plan",
  showProgress = true,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children" | "steps"> & {
  steps: readonly AgentPlanStep[];
  title?: string | undefined;
  showProgress?: boolean;
}) {
  const total = steps.length;
  const completed = steps.filter(item => item.status === "completed").length;
  const progress = pct(completed, total);

  return (
    <div
      data-slot="agent-plan"
      className={cn("flex w-full max-w-sm flex-col gap-3", className)}
      {...props}
    >
      <div
        role="progressbar"
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={announced(progress)}
        aria-valuetext={completed + " / " + total}
        className={showProgress ? "bg-foreground/[0.06] inset-ring-border h-[3px] w-full overflow-hidden rounded-full inset-ring forced-colors:outline" : "sr-only"}
      >
        <span
          aria-hidden
          className="bg-foreground/80 block h-full rounded-full transition-[width] duration-500 forced-color-adjust-none motion-reduce:transition-none"
          style={{ width: `${progress}%` }}
        />
      </div>
      <ul className="flex flex-col gap-2.5">
        {steps.map((item, i) => {
          const done = item.status === "completed";
          const active = item.status === "in_progress";
          return (
            <li
              key={item.id ?? i}
              data-task-status={item.status}
              className={cn(
                "flex gap-2.5 text-[13.5px]",
                "items-start wrap-anywhere",
              )}
            >
              <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                {done ? (
                  <CheckIcon
                    aria-hidden
                    className="text-muted-foreground size-3.5"
                  />
                ) : active ? (
                  <Loader2Icon
                    aria-hidden
                    className="text-foreground/90 size-3.5 animate-spin motion-reduce:animate-none"
                  />
                ) : (
                  <span
                    aria-hidden
                    className="bg-foreground/15 inset-ring-border size-1.5 rounded-full inset-ring forced-colors:border"
                  />
                )}
              </span>
              <span className="min-w-0">
                <span
                  className={cn(
                    done && "text-muted-foreground",
                    active && "text-foreground/90",
                    !done && !active && "text-muted-foreground",
                  )}
                >
                  {item.label}
                </span>
                <span className="sr-only">{item.statusLabel}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
