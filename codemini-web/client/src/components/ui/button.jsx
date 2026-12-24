import * as React from "react"
import { variants } from "@/lib/variants";
import { Slot } from "radix-ui"
import { cn } from "@/lib/utils"

const buttonVariants = variants(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-(--radius-control) text-sm font-medium whitespace-nowrap transition-[background-color,color,border-color,box-shadow,opacity,transform] duration-150 motion-reduce:transition-none outline-none cursor-pointer disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-(--text-primary) text-(--bg-primary) hover:opacity-[0.86] active:scale-[0.98]",
        destructive: "bg-(--accent-red-bg) text-(--accent-red) shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--accent-red)_18%,transparent)] hover:bg-[color-mix(in_srgb,var(--accent-red)_16%,var(--accent-red-bg))]",
        outline: "border-0 bg-(--control-fill) text-(--text-primary) shadow-[inset_0_0_0_1px_var(--line)] hover:bg-(--control-fill-hover)",
        secondary: "bg-(--control-fill) text-(--text-primary) hover:bg-(--control-fill-hover)",
        ghost: "bg-transparent text-(--text-secondary) shadow-none hover:bg-(--control-hover) hover:text-(--text-primary) active:scale-[0.97]",
        tab: "border-0 bg-transparent text-(--text-secondary) shadow-none hover:bg-(--control-hover) hover:text-(--text-primary) aria-pressed:bg-(--control-selected) aria-pressed:text-(--text-primary)",
        close: "border-0 bg-transparent text-(--text-secondary) shadow-none hover:bg-(--control-hover) hover:text-(--text-primary) active:scale-95",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-[32px] px-[14px] py-1.5 text-[13px] has-[>svg]:px-2.5",
        xs: "h-[24px] gap-1 px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-[28px] gap-1.5 px-[12px] text-[13px] has-[>svg]:px-2",
        lg: "h-[40px] px-6 has-[>svg]:px-4",
        icon: "size-[32px] rounded-full",
        "icon-xs": "size-[24px] rounded-full [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-[28px] rounded-full",
        "icon-lg": "size-[40px] rounded-full",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({ className, variant = "default", size = "default", asChild = false, ...props }) {
  const Comp = asChild ? Slot.Root : "button"
  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
