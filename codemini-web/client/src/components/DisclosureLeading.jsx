import { DisclosureChevron } from "@/components/assistant-ui/elements/tool-group";
import { cn } from "@/lib/utils";

export function DisclosureLeading({
  open = false,
  expandable = true,
  children,
}) {
  return (
    <>
      {expandable && <DisclosureChevron open={open} />}
      {children && <span className="codemini-disclosure-leading">{children}</span>}
    </>
  );
}

export function DisclosureRowButton({
  open = false,
  expandable = true,
  onClick,
  icon,
  className,
  children,
  ...props
}) {
  return (
    <button
      type="button"
      className={cn("codemini-disclosure-row msg-process-row", className)}
      onClick={onClick}
      aria-expanded={expandable ? Boolean(open) : undefined}
      {...props}
    >
      <DisclosureLeading open={open} expandable={expandable}>
        {icon}
      </DisclosureLeading>
      {children}
    </button>
  );
}
