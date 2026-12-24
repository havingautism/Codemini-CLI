"use client";

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { paper } from "./surfaces";

// Codemini virtualizes each role separately. Streamdown owns the live reply.
export function MessagePair({ role, className, ...props }: ComponentProps<"div"> & {
  role: "user" | "assistant";
}) {
  return (
    <div
      data-slot="message-pair"
      data-role={role}
      className={cn(
        role === "user"
          ? cn(paper, "max-w-[85%] self-end rounded-2xl px-3.5 py-2 text-sm")
          : "group/message focus-visible:ring-foreground/20 flex min-w-0 flex-col rounded-lg outline-none focus-visible:ring-1",
        className,
      )}
      {...props}
    />
  );
}
