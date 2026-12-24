"use client";

import type { ComponentProps } from "react";
import { CircleAlertIcon, RefreshCwIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ErrorStateProps extends Omit<
  ComponentProps<"div">,
  "role"
> {
  title: string;
  retryLabel: string;
  onRetry?: () => void;
}

export function ErrorState({
  title,
  children,
  retryLabel,
  onRetry,
  className,
  ...props
}: ErrorStateProps) {
  return (
    <div
      data-slot="error-state"
      key="error"
      role="alert"
      className={cn(
        "fade-in animate-in flex w-full max-w-sm items-start gap-2.5 rounded-2xl bg-red-500/[0.06] px-4 py-3 text-sm duration-300 motion-reduce:animate-none dark:bg-red-500/10",
        className,
      )}
      {...props}
    >
      <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-red-500/80" />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-red-600 dark:text-red-400">{title}</p>
        <div className="mt-1 text-[13px] leading-snug wrap-anywhere">{children}</div>
      </div>
      {onRetry && <button
        type="button"
        onClick={onRetry}
        className="ms-auto flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium text-red-600 transition-colors hover:bg-red-500/10 dark:text-red-400"
      >
        <RefreshCwIcon className="size-3" />
        {retryLabel}
      </button>}
    </div>
  );
}
