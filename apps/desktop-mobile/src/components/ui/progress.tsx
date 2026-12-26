import * as React from "react";
import * as ProgressPrimitive from "@radix-ui/react-progress";
import { cn } from "@/lib/utils";

/** Monochrome progress bar: fill black when on/over track, gray when warning. */
export function Progress({
  value,
  tone = "solid",
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof ProgressPrimitive.Root> & { tone?: "solid" | "muted" }) {
  return (
    <ProgressPrimitive.Root
      className={cn("relative h-2 w-full overflow-hidden rounded-full bg-muted", className)}
      {...props}
    >
      <ProgressPrimitive.Indicator
        className={cn("h-full rounded-full transition-transform duration-300", tone === "solid" ? "bg-foreground" : "bg-chart-3")}
        style={{ transform: `translateX(-${100 - Math.min(100, Math.max(0, value ?? 0))}%)` }}
      />
    </ProgressPrimitive.Root>
  );
}
