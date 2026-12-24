"use client";

import { Fragment, useId, type ComponentProps, type ReactNode } from "react";
import { CheckIcon, Loader2Icon, TerminalIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { field, ghostButton, inkButton, paper } from "./surfaces";
import { useReceiptFocus } from "./receipt-focus";

export type ApprovalState = "request" | "running" | "done" | "denied";

const receiptText: Record<Exclude<ApprovalState, "request">, string> = {
  running: "Approved, running",
  done: "Finished",
  denied: "Denied",
};

export function ApprovalCard({
  state,
  children,
  disabled,
  headerAction,
  statusInfo,
  alwaysAllowTitle,
  commandAction,
  actions,
  notice,
  command,
  title,
  subtitle,
  description,
  details,
  variant = "default",
  icon,
  onAllowOnce,
  onAlwaysAllow,
  onDeny,
  allowOnceLabel = "Allow once",
  alwaysAllowLabel = "Always allow",
  denyLabel = "Deny",
  statusLabel,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  | "children"
  | "state"
  | "command"
  | "title"
  | "subtitle"
  | "description"
  | "details"
  | "variant"
  | "icon"
  | "onAllowOnce"
  | "onAlwaysAllow"
  | "onDeny"
  | "allowOnceLabel"
  | "alwaysAllowLabel"
  | "denyLabel"
  | "statusLabel"
> & {
  state: ApprovalState;
  children?: ReactNode;
  disabled?: boolean;
  headerAction?: ReactNode;
  statusInfo?: ReactNode;
  alwaysAllowTitle?: string;
  commandAction?: ReactNode;
  actions?: ReactNode;
  notice?: ReactNode;
  command?: string | undefined;
  title: string;
  subtitle?: ReactNode;
  description?: string | undefined;
  details?: readonly { label: string; value: string; path?: boolean }[] | undefined;
  variant?: "default" | "destructive" | undefined;
  icon?: ReactNode | undefined;
  onAllowOnce?: (() => void) | undefined;
  onAlwaysAllow?: (() => void) | undefined;
  onDeny?: (() => void) | undefined;
  allowOnceLabel?: string | undefined;
  alwaysAllowLabel?: string | undefined;
  denyLabel?: string | undefined;
  statusLabel?: string | undefined;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const { receiptRef, focusHandlers } = useReceiptFocus<HTMLDivElement>(props);

  return (
    <div
      {...props}
      {...focusHandlers}
      role="group"
      data-variant={variant}
      data-slot="approval-card"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      className={cn(
        paper,
        "flex w-full max-w-sm flex-col gap-3.5 rounded-[20px] p-4",
        className,
      )}
    >
      <div className="flex shrink-0 items-center gap-3">
        <span
          aria-hidden
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-xl",
            variant === "destructive"
              ? "bg-red-600/10 text-red-600 dark:bg-red-400/10 dark:text-red-400"
              : "bg-foreground/[0.05] text-muted-foreground",
          )}
        >
          {icon ?? <TerminalIcon className="size-4" />}
        </span>
        <div className="flex min-w-0 flex-1 flex-col wrap-anywhere">
          <p id={titleId} className="text-sm font-medium">
            {title}
          </p>
          {subtitle && <div className="text-muted-foreground text-xs">{subtitle}</div>}
        </div>
        {statusInfo}
        {headerAction}
      </div>

      <div data-slot="approval-body" className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto overscroll-contain">
        {description ? (
          <p id={descriptionId} className="text-foreground/60 text-[13px]">
            {description}
          </p>
        ) : null}

        {command ? (
          <div
            data-slot="approval-command"
            className={cn(
              field,
              "group/command relative rounded-[12px] ps-3.5 pe-9 py-2.5 font-mono text-xs text-foreground/70 whitespace-pre-wrap wrap-anywhere",
            )}
          >
            {command}
            {commandAction && (
              <span className="absolute end-1.5 top-1.5 rounded-md bg-popover pointer-fine:opacity-0 group-hover/command:opacity-100 focus-within:opacity-100">
                {commandAction}
              </span>
            )}
          </div>
        ) : null}

        {details?.length ? (
          <dl className="space-y-2.5">
            {details.map((detail, index) => (
              <div key={index} className="min-w-0 space-y-1.5 text-xs">
                <dt className="font-medium text-muted-foreground">{detail.label}</dt>
                <dd
                  className={cn(
                    field,
                    "m-0 rounded-xl px-3.5 py-2 text-foreground/90 leading-5 whitespace-pre-wrap wrap-anywhere",
                    detail.path && "font-mono text-[12.5px]",
                  )}
                >
                  {detail.path
                    ? detail.value.split(/(?<=[/\\])/).map((part, i) => (
                        <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>
                      ))
                    : detail.value}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}

        {children}
      </div>
      {notice}
      <div data-slot="approval-actions" className="flex min-h-8 shrink-0 flex-wrap items-center justify-end gap-2">
        {actions ?? (state === "request" ? (
          <>
            {onDeny && (
              <button
                type="button"
                data-slot="approval-card-deny"
                disabled={disabled}
                onClick={onDeny}
                className={cn(
                  ghostButton,
                  "h-8 px-3.5 text-xs font-medium whitespace-nowrap",
                )}
              >
                {denyLabel}
              </button>
            )}
            {onAlwaysAllow && (
              <button
                type="button"
                data-slot="approval-card-always-allow"
                disabled={disabled}
                title={alwaysAllowTitle}
                onClick={onAlwaysAllow}
                className={cn(
                  ghostButton,
                  "h-8 px-3.5 text-xs font-medium whitespace-nowrap",
                )}
              >
                {alwaysAllowLabel}
              </button>
            )}
            {onAllowOnce && (
              <button
                type="button"
                data-slot="approval-card-allow-once"
                disabled={disabled}
                onClick={onAllowOnce}
                className={cn(
                  variant === "destructive"
                    ? "text-background bg-red-600 transition-[background-color,scale] duration-150 hover:bg-red-600/90 active:scale-[0.96] motion-reduce:transition-none dark:bg-red-400 dark:text-red-950 dark:hover:bg-red-400/90"
                    : inkButton,
                  "flex h-8 items-center rounded-full px-3.5 text-xs font-medium whitespace-nowrap",
                )}
              >
                {allowOnceLabel}
              </button>
            )}
          </>
        ) : (
          <div
            key={state}
            ref={receiptRef}
            tabIndex={-1}
            role="status"
            className="fade-in animate-in text-muted-foreground flex items-center gap-2 text-xs duration-300 motion-reduce:animate-none"
          >
            {state === "running" ? (
              <>
                <Loader2Icon className="text-muted-foreground size-3.5 animate-spin motion-reduce:animate-none" />
                {statusLabel ?? receiptText.running}
              </>
            ) : state === "denied" ? (
              <>
                <XIcon className="text-muted-foreground size-3.5" />
                {statusLabel ?? receiptText.denied}
              </>
            ) : (
              <>
                <CheckIcon className="size-3.5 text-emerald-500" />
                {statusLabel ?? receiptText.done}
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
