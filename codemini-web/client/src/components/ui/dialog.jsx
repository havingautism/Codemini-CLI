"use client"

import * as React from "react"
import { AssistantModalContent, AssistantModalHeader, AssistantModalTitle } from "@/components/assistant-ui/elements/assistant-modal"
import { t } from "../../../i18n/index.js"
import { Dialog as DialogPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

function Dialog({
  ...props
}) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({
  ...props
}) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  ...props
}) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({
  ...props
}) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/35 backdrop-blur-[6px] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
        className
      )}
      {...props} />
  );
}

// Avoid opening the close tooltip when it would be the initial focus target.
function focusDialogTitle(event) {
  const header = event.currentTarget.querySelector('[data-slot="dialog-header"]');
  const firstButton = header?.querySelector("button:enabled");
  if (!firstButton?.matches('[data-slot="dialog-close"]')) return;
  const title = header.querySelector('[data-slot="dialog-title"]');
  if (!title) return;
  event.preventDefault();
  title.focus({ preventScroll: true });
}

function DialogContent({
  className,
  children,
  closeOnOutsideClick = false,
  onOpenAutoFocus = focusDialogTitle,
  ...props
}) {
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <AssistantModalContent
        data-slot="dialog-content"
        aria-describedby={undefined}
        onOpenAutoFocus={onOpenAutoFocus}
        onInteractOutside={(e) => {
          if (!closeOnOutsideClick) e.preventDefault();
        }}
        onPointerDownOutside={(e) => {
          if (!closeOnOutsideClick) e.preventDefault();
        }}
        className={cn(
          "fixed top-1/2 left-1/2 grid w-full max-w-[calc(100vw-1.5rem)] -translate-x-1/2 -translate-y-1/2 gap-0 px-6 pt-0 pb-6 sm:max-w-lg",
          className
        )}
        {...props}>
        {children}
      </AssistantModalContent>
    </DialogPortal>
  );
}

function DialogHeader({
  className,
  showCloseButton = true,
  children,
  ...props
}) {
  return (
    <AssistantModalHeader
      data-slot="dialog-header"
      closeLabel={showCloseButton ? t("close") : undefined}
      className={cn("border-b-0 py-3.5 text-left", className)}
      {...props}
    >
      <div className="flex min-w-0 flex-col gap-1">{children}</div>
    </AssistantModalHeader>
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex flex-col-reverse gap-2 border-t border-(--line) pt-4 sm:flex-row sm:justify-end", className)}
      {...props}>
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({
  className,
  ...props
}) {
  return (
    <AssistantModalTitle
      data-slot="dialog-title"
      tabIndex={-1}
      className={cn("text-[15px] font-semibold leading-6 text-foreground", className)}
      {...props} />
  );
}

function DialogDescription({
  className,
  ...props
}) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-[12px] leading-5 text-(--text-secondary)", className)}
      {...props} />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
