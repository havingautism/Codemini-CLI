import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export function SettingsNumberPresets({
  label, options, value, onChange, disabled, ...inputProps
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <Input {...inputProps} type="number" value={value} disabled={disabled}
        className="flex-[1_1_7rem]" onChange={(event) => onChange(event.target.value)} />
      <div role="group" aria-label={label} className="ml-auto flex flex-wrap items-center justify-end gap-0.5">
        {options.map(({ label: text, value: option }) => {
          const selected = value !== "" && value != null && Number(value) === option;
          return (
            <Button key={option} type="button" variant="ghost" size="sm"
              disabled={disabled} aria-pressed={selected} title={String(option)}
              className="settings-field-action w-10 px-1 text-xs font-medium tabular-nums text-(--text-secondary) aria-pressed:bg-(--bg-subtle) aria-pressed:text-(--text-primary) aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-(--control-border-hover)"
              onClick={() => onChange(String(option))}>
              {text}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
