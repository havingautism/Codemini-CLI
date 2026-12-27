"use client";

import type { ComponentProps } from "react";
import { Dialog } from "radix-ui";
import { XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { TooltipIconButton } from "./tooltip-icon-button";

// Extracted from assistant-modal.aui.tsx. Codemini supplies the active session
// and opens centered Radix dialogs instead of a second floating thread.
export function AssistantModalContent({
  className,
  ...props
}: ComponentProps<typeof Dialog.Content>) {
  return (
    <Dialog.Content
      className={cn(
        "group/modal aui-root aui-modal-content bg-popover text-popover-foreground",
        "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:slide-out-to-bottom-2",
        "ring-foreground/10 z-50 flex flex-col overscroll-contain rounded-xl antialiased shadow-[0_16px_48px_-24px_rgb(0_0_0/0.25)] ring-1 transition-none ease-[cubic-bezier(0.32,0.72,0,1)] outline-none data-[state=closed]:duration-200 data-[state=open]:duration-300 motion-reduce:animate-none dark:shadow-[0_16px_48px_-24px_rgb(0_0_0/0.6)]",
        className,
      )}
      {...props}
    />
  );
}

export function AssistantModalHeader({
  children,
  className,
  closeLabel,
  ...props
}: ComponentProps<"div"> & { closeLabel?: string }) {
  return (
    <div
      className={cn("aui-modal-header border-foreground/10 flex min-h-11 shrink-0 items-center gap-2 border-b ps-3.5 pe-2", className)}
      {...props}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {closeLabel && (
        <Dialog.Close asChild>
          <TooltipIconButton
            type="button"
            tooltip={closeLabel}
            data-slot="dialog-close"
            className="aui-modal-close size-7 shrink-0 rounded-md bg-transparent text-muted-foreground shadow-none hover:text-foreground"
          >
            <XIcon className="size-[0.875rem]" />
          </TooltipIconButton>
        </Dialog.Close>
      )}
    </div>
  );
}

export function AssistantModalTitle({ className, ...props }: ComponentProps<typeof Dialog.Title>) {
  return (
    <Dialog.Title
      className={cn("aui-modal-title min-w-0 flex-1 text-[13px] font-medium outline-none", className)}
      {...props}
    />
  );
}
