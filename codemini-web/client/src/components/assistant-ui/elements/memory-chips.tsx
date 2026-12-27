"use client";

import type { ComponentProps, ReactNode } from "react";
import { BrainIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { field, mono } from "./surfaces";

export function MemoryChips({
  label, chips, className, ...props
}: ComponentProps<"div"> & {
  label: string;
  chips: { id: string; text: ReactNode }[];
}) {
  return (
    <div
      data-slot="memory-chips"
      className={cn("flex w-full max-w-sm flex-col gap-2", className)}
      {...props}
    >
      <div className="flex items-center gap-1.5">
        <BrainIcon className="text-muted-foreground size-3.5" />
        <span className={cn(mono, "text-muted-foreground")}>
          {label}
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {chips.map((chip) => (
          <div
            key={chip.id}
            className={cn(
              "fade-in zoom-in-95 animate-in fill-mode-both group flex items-center gap-1 py-1.5 text-xs duration-300 motion-reduce:animate-none",
              field, "max-w-full rounded-xl px-2.5 text-muted-foreground wrap-anywhere",
            )}
          >
            {chip.text}
          </div>
        ))}
      </div>
    </div>
  );
}
