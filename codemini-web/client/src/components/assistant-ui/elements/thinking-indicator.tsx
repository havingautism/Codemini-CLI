"use client";

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { mono } from "./surfaces";

export function ThinkingIndicator({
  label,
  elapsed,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children" | "label" | "elapsed"> & {
  label: string;
  elapsed?: string;
}) {
  return (
    <div
      data-slot="thinking-indicator"
      className={cn(
        "text-muted-foreground flex items-center gap-2.5 text-[13.5px]",
        className,
      )}
      {...props}
    >
      <span aria-hidden className="inline-flex shrink-0 motion-safe:[&>span]:animate-[linear-dot-pulse_1.35s_ease-in-out_infinite]">
        <span>.</span>
        <span style={{ animationDelay: "180ms" }}>.</span>
        <span style={{ animationDelay: "360ms" }}>.</span>
      </span>
      <span className="min-w-0 truncate text-[13.5px] leading-tight">{label.replace(/(?:…+|\.{3,})\s*$/, "")}</span>
      {elapsed !== undefined && (
        <span
          className={cn(mono, "text-muted-foreground shrink-0 tabular-nums")}
        >
          {elapsed}
        </span>
      )}
    </div>
  );
}
