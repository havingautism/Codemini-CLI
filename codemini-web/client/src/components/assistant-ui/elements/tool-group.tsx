"use client";

import type { ComponentProps, ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function DisclosureChevron({ open, className }: { open?: boolean; className?: string }) {
  return (
    <ChevronRightIcon
      aria-hidden="true"
      className={cn(
        "text-muted-foreground size-[12px] shrink-0 transition-transform duration-200 motion-reduce:transition-none",
        open && "rotate-90",
        className,
      )}
    />
  );
}

export function ToolGroup({
  label,
  children,
  open,
  onOpenChange,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "label" | "open" | "onOpenChange"
> & {
  label: string;
  children: ReactNode;
  open: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const headerClassName = cn(
    "flex items-center gap-2 py-1 text-start text-muted-foreground",
    onOpenChange && "hover:text-foreground transition-colors",
  );
  const header = (
    <>
      <DisclosureChevron open={open} />
      <span className="min-w-0 flex-1 truncate text-[13.5px]">{label}</span>
    </>
  );

  return (
    <div
      data-slot="tool-group"
      className={cn(
        "flex w-full max-w-sm flex-col min-w-0",
        className,
      )}

      {...props}
    >
      {onOpenChange ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
          className={headerClassName}
        >
          {header}
        </button>
      ) : (
        <div className={headerClassName}>{header}</div>
      )}

      {open && (
        <div className="fade-in slide-in-from-top-1 animate-in flex flex-col ps-4 duration-200">
          {children}
        </div>
      )}
    </div>
  );
}
