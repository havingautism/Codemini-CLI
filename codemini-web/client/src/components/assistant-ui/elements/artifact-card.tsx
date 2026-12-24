"use client";

import type { ComponentProps } from "react";
import { FileTextIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { mono } from "./surfaces";

export function ArtifactCard({
  title,
  meta,
  children,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "title"
> & {
  title: string;
  meta: string;
}) {
  return (
    <div
      data-slot="artifact-card"
      className={cn(
        "group flex w-full items-center gap-2 p-3.5",
        className,
      )}
      {...props}
    >
      <span className="bg-foreground/[0.05] text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-xl">
        <FileTextIcon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-medium">{title}</p>
        <p title={meta} className={cn(mono, "truncate text-muted-foreground")}>{meta}</p>
      </div>
      {children}
    </div>
  );
}
