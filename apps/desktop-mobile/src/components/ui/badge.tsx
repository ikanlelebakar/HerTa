import * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = {
  solid: "bg-primary text-primary-foreground",
  soft: "bg-secondary text-foreground",
  outline: "border border-border text-foreground",
  strong: "border-2 border-foreground text-foreground",
} as const;

export function Badge({
  variant = "soft",
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { variant?: keyof typeof badgeVariants }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide",
        badgeVariants[variant],
        className,
      )}
      {...props}
    />
  );
}
