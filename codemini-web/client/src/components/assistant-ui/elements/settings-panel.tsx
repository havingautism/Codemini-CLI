"use client";

import { Switch as SwitchPrimitive, ToggleGroup } from "radix-ui";
import { field } from "./surfaces";
import { cn } from "@/lib/utils";

export function SettingsSegmentedControl({
  value,
  onValueChange,
  options = [],
  disabled = false,
  idPrefix = "settings-segmented",
  label,
  className,
}: {
  value: string;
  onValueChange: (value: string) => void;
  options?: { label: string; value: string }[];
  disabled?: boolean;
  idPrefix?: string;
  label?: string;
  className?: string;
}) {
  return (
    <ToggleGroup.Root
      id={idPrefix}
      aria-label={label}
      type="single"
      value={value}
      onValueChange={(next) => next && onValueChange?.(next)}
      disabled={disabled}
      className={cn(
        field, "settings-segmented flex w-full items-stretch gap-0.5 rounded-full p-0.5",
        className,
      )}
    >
      {options.map((opt) => (
        <ToggleGroup.Item
          key={opt.value}
          id={`${idPrefix}-${opt.value}`}
          value={opt.value}
          className="settings-segmented-item min-h-8 min-w-0 flex-1 rounded-full px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50 data-[state=on]:bg-background data-[state=on]:text-foreground/90"
        >
          {opt.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

function SettingsSwitch({
  className,
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-foreground/15 p-0.5 transition-colors duration-200 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-foreground/80",
        className
      )}
      {...props}>
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none block size-4 rounded-full bg-background transition-transform duration-200 motion-reduce:transition-none data-[state=checked]:translate-x-4"
        )} />
    </SwitchPrimitive.Root>
  );
}

export { SettingsSwitch }
