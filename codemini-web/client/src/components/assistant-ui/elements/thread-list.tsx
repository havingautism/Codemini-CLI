"use client";

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { field } from "./surfaces";

// Project groups and pagination are owned by Sidebar.
export function ThreadRow({ active, className, children, ...props }: ComponentProps<"div"> & {
  active: boolean;
}) {
  return (
    <div
      data-slot="thread-row"
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-start text-[13.5px] transition-colors",
        active ? field : "hover:bg-foreground/[0.03]",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
