"use client";

import type { ComponentProps } from "react";
import {
  CheckIcon,
  CopyIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { iconSwap, iconSwapIn, iconSwapOut, messageIconButton } from "./surfaces";

export function MessageActions({
  copied, onCopy, copyLabel, disabled, children, className, ...props
}: Omit<ComponentProps<"div">, "onCopy"> & {
  copied: boolean;
  onCopy: () => void;
  copyLabel: string;
  disabled: boolean;
}) {
  const buttonClassName = messageIconButton;

  return (
    <div
      data-slot="message-actions"
      className={cn("flex items-center gap-1", className)}
      {...props}
    >
      <button
        type="button"
        aria-label={copyLabel}
        title={copyLabel}
        disabled={disabled}
        onClick={onCopy}
        className={cn(
          buttonClassName,
          "grid place-items-center",
          copied && "text-emerald-500",
        )}
      >
        <CopyIcon
          className={cn(
            iconSwap,
            "size-3.5",
            copied ? iconSwapOut : iconSwapIn,
          )}
        />
        <CheckIcon
          className={cn(
            iconSwap,
            "size-3.5",
            copied ? iconSwapIn : iconSwapOut,
          )}
        />
      </button>
      {children}
    </div>
  );
}
